import { MAX_IMAGE_BYTES } from '@castroi/llm-providers';
import { MAX_DOCUMENT_BYTES, MAX_DOCUMENTS, MAX_PICTURE_BYTES, MAX_PICTURES } from './attachment';
import { sanitizeChat, type Chat } from './chat';
import { MAX_NOTES, noteText } from './memory';

/*
 * The backup file: every chat with its pictures and files, in one file a parent keeps.
 *
 *   the head line, then for each chat:
 *     4 bytes: how long the chat's text is (big-endian)
 *     the chat as JSON (UTF-8); where a picture or a file was, `bytes` holds its length
 *     the bytes of those pictures and files, in the order the JSON names them (in each
 *     message: its attached files in their order, then the picture of a drawing answer)
 *
 * Version 2 keeps a message's attached files as a list (`attachments`); version 1 kept one
 * (`attachment`). Version 3 may hold, before the chats, one record of memory notes: the same
 * 4 bytes and JSON, `{"memory":{"kid":[...],"parent":[...]}}`, with no bytes after it. All three
 * are read; only version 3 is written, so an older app refuses a newer file as a whole instead
 * of reading its pictures' bytes as the next chat, or the notes as a chat.
 *
 * Pictures are written as they are, not as text, and the chats are read from the phone and
 * from a file one chat at a time. The file being made is still held whole in memory until it
 * is handed over.
 *
 * Only chats and memory notes are ever in it. The API key, the parent's code and the settings
 * are kept elsewhere (src/storage/settings.ts, src/storage/pin.ts) and nothing here reads them; a
 * chat goes through `sanitizeChat` on its way in and on its way out, and a note through
 * `noteText`, so no other field can ride along in either direction. Notes read from a file are
 * never sent with anything until a parent approves each one (src/storage/backup.ts).
 */

/** The file's first bytes: how a backup of this app, in this format, is told from any other file. */
export const BACKUP_HEAD = 'kid-llm backup 3\n';
/** The heads this app reads: this format, the one before it (no notes), and the first (one file per message). */
const READABLE_HEADS = ['kid-llm backup 1\n', 'kid-llm backup 2\n', BACKUP_HEAD];
/** Only a version 3 file may hold notes. */
const NOTES_HEAD = BACKUP_HEAD;

/** The longest text of one chat that is read back. Far more than a real chat; a file that claims more is damaged. */
export const MAX_CHAT_TEXT_BYTES = 64 * 1024 * 1024;

/** The largest picture or file a chat can hold; a record that claims more is damaged. */
const MAX_FILE_BYTES = Math.max(MAX_IMAGE_BYTES, MAX_PICTURE_BYTES, MAX_DOCUMENT_BYTES);
/** The most files one message holds. */
const MAX_FILES_PER_MESSAGE = MAX_PICTURES + MAX_DOCUMENTS;
/**
 * The most bytes of pictures and files one chat may claim. A chat's files are all read before the
 * chat is checked, so without this a crafted file could make the phone hold as much as the file is
 * long. Far more than a real chat holds; a record that claims more is damaged.
 */
export const MAX_CHAT_FILE_BYTES = 256 * 1024 * 1024;

/** The fields of a message that hold bytes, in the order they are written: a list of files, one file (version 1), a drawn picture. */
const FILE_FIELDS = ['attachments', 'attachment', 'image'] as const;

function ascii(text: string): ArrayBuffer {
  const bytes = new Uint8Array(new ArrayBuffer(text.length));
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes.buffer;
}

/** The head of a backup file, as bytes. */
export const backupHead = (): ArrayBuffer => ascii(BACKUP_HEAD);

/** The notes a backup holds, by whose they are: texts only, no ids. */
export interface BackupNotes {
  kid: string[];
  parent: string[];
}

export const notesOf = (list: unknown): string[] => (Array.isArray(list) ? list.slice(0, 4 * MAX_NOTES) : []).map(noteText).filter((text): text is string => text !== null).slice(0, MAX_NOTES);

/** The record of memory notes, as it is written after the head; empty when there are none. */
export function encodeNotes(notes: BackupNotes): ArrayBuffer[] {
  const kid = notesOf(notes.kid);
  const parent = notesOf(notes.parent);
  if (kid.length + parent.length === 0) return [];
  const text = new TextEncoder().encode(JSON.stringify({ memory: { kid, parent } }));
  const head = new ArrayBuffer(4 + text.byteLength);
  new DataView(head).setUint32(0, text.byteLength);
  new Uint8Array(head).set(text, 4);
  return [head];
}

/**
 * One chat as it is written into a backup: its text first, then its pictures and files.
 * Empty when it is not a chat. Only what `sanitizeChat` keeps is written.
 */
export function encodeChat(chat: Chat): ArrayBuffer[] {
  const checked = sanitizeChat(chat);
  if (!checked) return [];
  // PayPerQ's receipts stay off the file: their request ids could tie a shared backup to
  // PayPerQ's records of the account and the phone's address, and an import drops them anyway.
  // A parent's picks of model stay off too: an import drops them, so they have no use in the file.
  // So does a parent's skill: the id of the one attached, and its name under each answer.
  const unpicked = { ...checked };
  delete unpicked.pick;
  delete unpicked.drawPick;
  delete unpicked.toolsPick;
  delete unpicked.skillId;
  // So does whether a parent's own memory goes with the chat, and the marks of answers that had notes: an import drops both.
  delete unpicked.memory;
  const clean = {
    ...unpicked,
    messages: checked.messages.map((m) => {
      if (!m.ppqReceipt && !m.skillName && !m.memoryUsed) return m;
      const copy = { ...m };
      delete copy.ppqReceipt;
      delete copy.skillName;
      delete copy.memoryUsed;
      return copy;
    }),
  };
  const files: ArrayBuffer[] = [];
  const lengthOf = <T extends { bytes: ArrayBuffer }>(holder: T) => {
    files.push(holder.bytes);
    return { ...holder, bytes: holder.bytes.byteLength };
  };
  const record = {
    ...clean,
    messages: clean.messages.map(({ attachments, image, ...rest }) => ({
      ...rest,
      ...(attachments ? { attachments: attachments.map(lengthOf) } : {}),
      ...(image ? { image: lengthOf(image) } : {}),
    })),
  };
  const text = new TextEncoder().encode(JSON.stringify(record));
  const head = new ArrayBuffer(4 + text.byteLength);
  new DataView(head).setUint32(0, text.byteLength);
  new Uint8Array(head).set(text, 4);
  return [head, ...files];
}

/** A file as it is read back: only its size and a way to read a part of it. */
export type BackupSource = Pick<Blob, 'size' | 'slice'>;

/** The file is not a backup of this app. Says nothing about the file itself. */
export class BackupError extends Error {
  constructor() {
    super('not-a-backup');
    this.name = 'BackupError';
  }
}

/** What importing a backup file did (src/storage/backup.ts). */
export interface ImportResult {
  /** Chats that were not on the phone and are now. */
  added: number;
  /** Of those, how many are marked as a parent's own. Told apart, so a parent can notice a file that was changed. */
  addedParent: number;
  /** Chats that were already on the phone; they were left as they are. */
  kept: number;
  /** Records in the file that are not chats. */
  unreadable: number;
  /** Memory notes the file brought that now wait for a parent's approval. Absent = none. */
  notes?: number;
  /** The file brought memory notes, and the phone refused to keep them. Absent = it did not. */
  notesNotSaved?: true;
  /**
   * `whole`: the file was read to its end. `cut`: it is cut short or damaged from some point on.
   * `not-saved`: the phone refused to save a chat (no space, usually), and the import stopped there.
   */
  ended: 'whole' | 'cut' | 'not-saved';
}

/**
 * Reads a backup one chat at a time and hands each to `onRecord`: a chat as it may be used
 * (`sanitizeChat`, like anything from outside), or null for a record that is not a chat.
 * Resolves with whether the file was read to its end; false when it is cut short or damaged
 * from some point on (what came before that point was still handed over). Throws BackupError
 * when the file does not start like a backup, and whatever `onRecord` rejects with.
 */
export async function readBackup(file: BackupSource, onRecord: (chat: Chat | null) => Promise<void>, onNotes?: (notes: BackupNotes) => Promise<void>): Promise<boolean> {
  /** The part of the file from `from`, `length` bytes long; null when the file doesn't hold it or can't be read. */
  const read = async (from: number, length: number): Promise<ArrayBuffer | null> => {
    if (from + length > file.size) return null;
    try {
      const bytes = await file.slice(from, from + length).arrayBuffer();
      return bytes.byteLength === length ? bytes : null;
    } catch {
      return null;
    }
  };

  // Every readable head is as long as this one.
  const head = await read(0, BACKUP_HEAD.length);
  const known = head && READABLE_HEADS.some((wanted) => new Uint8Array(head).every((byte, i) => byte === wanted.charCodeAt(i)));
  if (!known) throw new BackupError();
  const mayHoldNotes = new Uint8Array(head).every((byte, i) => byte === NOTES_HEAD.charCodeAt(i));
  let notesRead = false;

  let at = BACKUP_HEAD.length;
  while (at < file.size) {
    const size = await read(at, 4);
    if (!size) return false;
    const length = new DataView(size).getUint32(0);
    if (length === 0 || length > MAX_CHAT_TEXT_BYTES) return false;
    const text = await read(at + 4, length);
    if (!text) return false;
    at += 4 + length;

    let raw: unknown;
    try {
      raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(text));
    } catch {
      return false;
    }
    // The one record of notes a version 3 file may hold, first: no bytes follow it.
    // (A chat has an id; a record of notes has none.)
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && 'memory' in raw && !('id' in raw)) {
      const memory = (raw as { memory?: unknown }).memory;
      if (!mayHoldNotes || notesRead || !memory || typeof memory !== 'object') return false;
      notesRead = true;
      const lists = memory as Record<string, unknown>;
      await onNotes?.({ kid: notesOf(lists.kid), parent: notesOf(lists.parent) });
      continue;
    }
    // The bytes that follow belong to the pictures and files the text names, in its order.
    // A length that makes no sense leaves no way to find the next chat: the reading ends there.
    const messages: unknown[] = raw && typeof raw === 'object' && Array.isArray((raw as { messages?: unknown }).messages) ? (raw as { messages: unknown[] }).messages : [];
    // Every holder of bytes the chat names, checked before any of them is read: a chat that
    // claims too many files, or more bytes than a chat may hold, is damaged, and nothing of it is read.
    const holders: Record<string, unknown>[] = [];
    let chatBytes = 0;
    for (const message of messages) {
      if (!message || typeof message !== 'object') continue;
      // A message holds a list of files or, in a file made before there were lists, one: never both.
      if ('attachments' in message && 'attachment' in message) return false;
      for (const field of FILE_FIELDS) {
        const value = (message as Record<string, unknown>)[field];
        // A list holds one file per entry; more than a message can hold means the file is damaged.
        const named: unknown[] = field === 'attachments' ? (Array.isArray(value) ? value : []) : [value];
        if (named.length > MAX_FILES_PER_MESSAGE) return false;
        for (const holder of named) {
          if (!holder || typeof holder !== 'object') continue;
          const { bytes: wanted, trimmed, kind } = holder as Record<string, unknown>;
          // Only a trimmed document has no bytes left.
          const least = trimmed === true && kind !== 'image' ? 0 : 1;
          if (typeof wanted !== 'number' || !Number.isInteger(wanted) || wanted < least || wanted > MAX_FILE_BYTES) return false;
          chatBytes += wanted;
          if (chatBytes > MAX_CHAT_FILE_BYTES) return false;
          holders.push(holder as Record<string, unknown>);
        }
      }
    }
    for (const holder of holders) {
      const wanted = holder.bytes as number;
      const bytes = wanted === 0 ? new ArrayBuffer(0) : await read(at, wanted);
      if (!bytes) return false;
      at += wanted;
      holder.bytes = bytes;
    }
    await onRecord(withoutPhoneMarks(sanitizeChat(raw)));
  }
  return true;
}

/**
 * A file can't prove an answer came end-to-end encrypted, nor what PayPerQ said about where it
 * went: anyone who can change the file can write either. So an imported chat brings neither the
 * encrypted mark nor a PayPerQ receipt; only this phone keeps them, from the call itself. Nor
 * does it bring a parent's picks of model (text, drawing and tools): their tags (E2EE, uncensored) come
 * from the provider's list, and a file could write any. The chat then answers with the parent
 * area's models until a parent picks again. Nor does it bring a parent's skill (the id attached, or
 * the name under an answer): skills are settings, never in a backup. Nor whether a parent's own
 * memory goes with it, nor the mark of an answer that had notes.
 */
function withoutPhoneMarks(chat: Chat | null): Chat | null {
  if (!chat) return chat;
  const { pick, drawPick, toolsPick, skillId, memory, ...rest } = chat;
  if (!pick && !drawPick && !toolsPick && !skillId && !memory && !chat.messages.some((m) => m.e2ee || m.ppqSealed || m.ppqReceipt || m.skillName || m.memoryUsed)) return chat;
  return {
    ...rest,
    messages: chat.messages.map((m) => {
      if (!m.e2ee && !m.ppqSealed && !m.ppqReceipt && !m.skillName && !m.memoryUsed) return m;
      const copy = { ...m };
      delete copy.e2ee;
      delete copy.ppqSealed;
      delete copy.ppqReceipt;
      delete copy.skillName;
      delete copy.memoryUsed;
      return copy;
    }),
  };
}
