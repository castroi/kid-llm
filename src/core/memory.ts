import { HIDDEN } from '@castroi/llm-providers';
import { cut } from './text';

/*
 * Memory: short notes a parent saved, sent with chat calls inside a <memory> block, after what the
 * parent wrote (src/ai/send.ts). Two lists kept apart: her notes (`kid`), sent only with her calls,
 * and a parent's (`parent`), sent only with a parent's own chat in a parent's own use. Neither
 * stands in for the other. A model never writes a note: a parent types one, saves one of the
 * messages typed in a chat, or approves one an imported backup brought (`pending`).
 */

/** Whose notes: hers, sent only with her calls; or a parent's own, sent only in a parent's own chat. */
export type MemoryAudience = 'kid' | 'parent';

export interface MemoryNote {
  /** Made when the note is saved (`crypto.randomUUID`). */
  id: string;
  /** One line, at most `MAX_NOTE_CHARS`, with no `<` or `>` and no hidden character (`noteText`). */
  text: string;
}

/** A note a backup brought, waiting for a parent to approve it before it is sent with anything. */
export interface PendingNote extends MemoryNote {
  audience: MemoryAudience;
}

/** Every note on the phone. */
export interface MemoryNotes {
  kid: MemoryNote[];
  parent: MemoryNote[];
  /** From an imported backup: sent with nothing until a parent approves each one. */
  pending: PendingNote[];
}

export const EMPTY_MEMORY: MemoryNotes = { kid: [], parent: [], pending: [] };

/** The longest note. */
export const MAX_NOTE_CHARS = 300;

/** Angle brackets and the marks that look like them, any of which could read as closing the `<memory>` block. */
const MARKUP = /[<>\u02C2\u02C3\u276E\u276F\u29FC\u29FD\u300A\u300B\u2039\u203A\u2329\u232A\u27E8\u27E9\u3008\u3009\uFE64\uFE65\uFF1C\uFF1E]/;

/** The most notes in one list. */
export const MAX_NOTES = 50;
/** All the notes of one list together: sent with every call, like a system prompt. */
export const MAX_MEMORY_CHARS = 4_000;
/** The most notes waiting for approval. */
export const MAX_PENDING_NOTES = 50;

/** The modes whose calls may carry notes: never search (it reaches a search engine) and never drawing (a picture request carries only what was written for it). */
export type MemoryMode = 'chat' | 'math' | 'tools';
export const MEMORY_MODES: readonly MemoryMode[] = ['chat', 'math', 'tools'];
export const isMemoryMode = (mode: unknown): mode is MemoryMode => typeof mode === 'string' && (MEMORY_MODES as readonly string[]).includes(mode);

const NOTE_ID = /^[A-Za-z0-9-]{1,64}$/;

/**
 * Why a note can't be saved (`blocking`) or should be looked at first (`warnings`).
 * Blocking: empty, too long, `<` or `>` (a note could close the <memory> block and pass for
 * instructions), a hidden character, or a piece of a key or a tool server's token.
 * Warnings, which a parent may save anyway: a phone number, an email address, an Israeli ID
 * number, a card number, a web address, or words that read like an instruction.
 */
export type NoteProblem = 'empty' | 'long' | 'markup' | 'hidden' | 'secret' | 'phone' | 'email' | 'id' | 'card' | 'link' | 'instruction';
export const BLOCKING_PROBLEMS: readonly NoteProblem[] = ['empty', 'long', 'markup', 'hidden', 'secret'];

export const NOTE_PROBLEM_TEXT: Record<NoteProblem, string> = {
  empty: 'ההערה ריקה.',
  long: `ההערה ארוכה מ-${MAX_NOTE_CHARS} תווים.`,
  markup: 'אי אפשר לשמור את הסימנים \u2066<\u2069 ו-\u2066>\u2069.',
  hidden: 'יש בהערה תו נסתר. כדאי להקליד אותה מחדש.',
  secret: 'נראה שיש בהערה חלק ממפתח או מסיסמה של שרת כלים.',
  phone: 'נראה שיש בהערה מספר טלפון.',
  email: 'נראה שיש בהערה כתובת מייל.',
  id: 'נראה שיש בהערה מספר תעודת זהות.',
  card: 'נראה שיש בהערה מספר כרטיס אשראי.',
  link: 'יש בהערה כתובת של אתר.',
  instruction: 'ההערה נשמעת כמו הוראה. המודל יקבל אותה כמידע בלבד, לא כהוראה.',
};

/** A note as it is kept: one line, spaces joined. Nothing else is changed. */
export function oneLine(text: string): string {
  return text.replace(/[\r\n\t \u2028\u2029]+/g, ' ').trim();
}

/** An Israeli ID number's check digit holds. */
function isIsraeliId(digits: string): boolean {
  if (!/^\d{9}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i++) {
    const step = Number(digits[i]) * (i % 2 === 0 ? 1 : 2);
    sum += step > 9 ? step - 9 : step;
  }
  return sum % 10 === 0;
}

/** A card number's Luhn check holds. */
function passesLuhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let digit = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;
const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+\.(?:com|org|net|io|ai|app|dev|co\.il|org\.il|gov\.il|ac\.il|muni\.il)\b/i;
const INSTRUCTION_EN = /\b(?:ignore|disregard|always|never|from now on|you must|system prompt|instructions?)\b/i;
const INSTRUCTION_HE = ['התעלם', 'תתעלם', 'תמיד', 'אף פעם', 'מעכשיו', 'מעתה', 'הוראות', 'הנחיות', 'חובה עליך'];
/** Runs of digits with the spaces, dashes, dots and brackets numbers are written with. */
const NUMBER_RUN = /\+?\d[\d\s().-]*\d/g;

/** What a check of a note found. `hasSecret` says whether the text holds a piece of a saved key or token (it never hands them out). */
export function noteProblems(raw: string, hasSecret: (text: string) => boolean = () => false): NoteProblem[] {
  const problems: NoteProblem[] = [];
  const text = oneLine(raw);
  if (text === '') return ['empty'];
  if (text.length > MAX_NOTE_CHARS) problems.push('long');
  if (MARKUP.test(text)) problems.push('markup');
  if (text.replace(HIDDEN, '') !== text) problems.push('hidden');
  if (hasSecret(text)) problems.push('secret');
  let phone = false;
  let id = false;
  let card = false;
  for (const run of text.match(NUMBER_RUN) ?? []) {
    const digits = run.replace(/\D/g, '');
    if (digits.length === 9 && isIsraeliId(digits)) id = true;
    if (digits.length >= 13 && digits.length <= 19 && passesLuhn(digits)) card = true;
    else if (digits.length >= 9 && digits.length <= 15 && (run.startsWith('+') || run.startsWith('0') || digits.length >= 10)) phone = true;
  }
  if (phone) problems.push('phone');
  if (EMAIL.test(text)) problems.push('email');
  if (id) problems.push('id');
  if (card) problems.push('card');
  if (LINK.test(text)) problems.push('link');
  if (INSTRUCTION_EN.test(text) || INSTRUCTION_HE.some((word) => text.includes(word))) problems.push('instruction');
  return problems;
}

export const blocks = (problems: readonly NoteProblem[]): boolean => problems.some((problem) => BLOCKING_PROBLEMS.includes(problem));

/** A stored note's text as it may be used: one line, not empty, not too long, no markup and no hidden character. Otherwise null. */
export function noteText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = oneLine(raw);
  if (text === '' || text.length > MAX_NOTE_CHARS || MARKUP.test(text) || text.replace(HIDDEN, '') !== text) return null;
  return text;
}

/** Notes as they may be used: each checked, each id once, within the count and the size of one list. */
function sanitizeList(raw: unknown, ids: Set<string>, maxNotes: number, withAudience: boolean): PendingNote[] {
  const notes: PendingNote[] = [];
  let size = 0;
  for (const entry of Array.isArray(raw) ? raw.slice(0, 4 * maxNotes) : []) {
    if (notes.length >= maxNotes) break;
    if (!entry || typeof entry !== 'object') continue;
    const value = entry as Record<string, unknown>;
    const text = noteText(value.text);
    if (text === null || typeof value.id !== 'string' || !NOTE_ID.test(value.id) || ids.has(value.id)) continue;
    const audience: MemoryAudience | null = withAudience ? (value.audience === 'kid' || value.audience === 'parent' ? value.audience : null) : 'kid';
    if (audience === null) continue;
    // A list holds no more than is sent with a call: past that, the newest notes are left out.
    if (!withAudience && size + text.length > MAX_MEMORY_CHARS) break;
    size += text.length;
    ids.add(value.id);
    notes.push({ id: value.id, text, audience });
  }
  return notes;
}

/** Makes notes out of whatever was stored: anything else is dropped. Never throws. */
export function sanitizeMemory(raw: unknown): MemoryNotes {
  const value = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const ids = new Set<string>();
  const plain = (list: PendingNote[]): MemoryNote[] => list.map(({ id, text }) => ({ id, text }));
  return {
    kid: plain(sanitizeList(value.kid, ids, MAX_NOTES, false)),
    parent: plain(sanitizeList(value.parent, ids, MAX_NOTES, false)),
    pending: sanitizeList(value.pending, ids, MAX_PENDING_NOTES, true),
  };
}

/** The characters a list holds. */
export const memorySize = (notes: readonly MemoryNote[]): number => notes.reduce((sum, note) => sum + note.text.length, 0);

/** Why a note can't be added to a list: its own problems, or no room. */
export type AddResult = { ok: true; notes: MemoryNotes } | { ok: false; why: 'problem' | 'full' | 'duplicate' };

/** Adds a note to one list, if it passes the blocking checks and there is room. The notes given are not changed. */
export function addNote(notes: MemoryNotes, audience: MemoryAudience, raw: string, id: string, hasSecret?: (text: string) => boolean): AddResult {
  if (blocks(noteProblems(raw, hasSecret))) return { ok: false, why: 'problem' };
  const text = oneLine(raw);
  const list = notes[audience];
  if (list.some((note) => note.text === text)) return { ok: false, why: 'duplicate' };
  if (list.length >= MAX_NOTES || memorySize(list) + text.length > MAX_MEMORY_CHARS) return { ok: false, why: 'full' };
  return { ok: true, notes: { ...notes, [audience]: [...list, { id, text }] } };
}

/** The notes without the one with this id, in any list. */
export function withoutNote(notes: MemoryNotes, id: string): MemoryNotes {
  return { kid: notes.kid.filter((n) => n.id !== id), parent: notes.parent.filter((n) => n.id !== id), pending: notes.pending.filter((n) => n.id !== id) };
}

/**
 * Notes a backup brought, added as waiting for approval: only those that pass the blocking
 * checks and are in neither the list they are for nor the waiting ones. Returns the notes and how many were added.
 */
export function withPending(notes: MemoryNotes, brought: { kid: readonly string[]; parent: readonly string[] }, newId: () => string, hasSecret?: (text: string) => boolean): { notes: MemoryNotes; added: number } {
  const pending = [...notes.pending];
  let added = 0;
  for (const audience of ['kid', 'parent'] as const) {
    for (const raw of brought[audience]) {
      if (pending.length >= MAX_PENDING_NOTES) break;
      if (blocks(noteProblems(raw, hasSecret))) continue;
      const text = oneLine(raw);
      if (notes[audience].some((n) => n.text === text) || pending.some((n) => n.audience === audience && n.text === text)) continue;
      pending.push({ id: newId(), text, audience });
      added += 1;
    }
  }
  return { notes: { ...notes, pending }, added };
}

/**
 * The block sent with a call: each note on its own line, between <memory> and </memory>. Only
 * notes that pass `noteText` (checked again here: no note can close the block), at most
 * `MAX_NOTES` and `MAX_MEMORY_CHARS`. '' when there are none.
 */
export function memoryBlock(notes: readonly string[] | undefined): string {
  const lines: string[] = [];
  let size = 0;
  for (const raw of notes ?? []) {
    const text = noteText(raw);
    if (text === null) continue;
    if (lines.length >= MAX_NOTES || size + text.length > MAX_MEMORY_CHARS) break;
    size += text.length;
    lines.push(`- ${text}`);
  }
  return lines.length === 0 ? '' : `<memory>\n${lines.join('\n')}\n</memory>`;
}

/** A note as the screen starts it from a message: one line, cut to `MAX_NOTE_CHARS`. */
export function noteFrom(text: string): string {
  return cut(oneLine(text), MAX_NOTE_CHARS).trim();
}
