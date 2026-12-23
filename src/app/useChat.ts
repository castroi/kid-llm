import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiProviderId } from '@castroi/llm-providers';
import { alwaysSearches, type ModelInfo } from '@castroi/llm-providers';
import { receiptIsForCall, type PpqReceipt } from '@castroi/llm-providers';
import { AiError, type AiErrorReason, type EnclaveReport, type GeneratedImage } from '@castroi/llm-providers';
import type { ChatAnswer, ChatRequest, ImageRequest } from '../ai/send';
import type { SentToolCall, Source, ToolCallEnd } from '@castroi/llm-providers';
import { forgetParsed } from '../core/answerText';
import { canAttachIn, withinLimits, type Attachment } from '../core/attachment';
import { endsWithFilesAlone, MAX_CONTEXT_CHARS, MAX_MESSAGE_CHARS, newChat, sanitizeDrawPick, sanitizePick, sanitizeToolsPick, titleFrom, toolTurnsFrom, toProviderMessages, withMessage, withNewestFilesRefused, withUpdatedMessage, type Chat, type ChatSummary, type DrawPick, type ParentPick, type StoredMessage, type ToolsPick, type ToolTurn } from '../core/chat';
import type { MemoryAudience, MemoryNotes } from '../core/memory';
import { cut } from '../core/text';
import { DEFAULT_MODE, isReady, type ModeId } from '../core/modes';
import type { ChatStore } from '../storage/chatStore';
import type { LastPicks } from '../storage/lastPicks';
import type { StarredModels } from '../storage/starredModels';
import { callFor, instructionsFor, isE2ee, isZdr, memoryFor, missingForCall, skillFor, type Call, type Settings } from '../storage/settings';

/** A chat with the picks of model of `from` (or none), and everything else as it was. */
function withPicks(chat: Chat, from: LastPicks): Chat {
  const { pick: _pick, drawPick: _drawPick, toolsPick: _toolsPick, ...rest } = chat;
  void _pick;
  void _drawPick;
  void _toolsPick;
  return { ...rest, ...(from.pick ? { pick: from.pick } : {}), ...(from.drawPick ? { drawPick: from.drawPick } : {}), ...(from.toolsPick ? { toolsPick: from.toolsPick } : {}) };
}

/** A chat with the skill `skillId` attached (none when absent), and everything else as it was. */
function withSkill(chat: Chat, skillId: string | undefined): Chat {
  const { skillId: _skillId, ...rest } = chat;
  void _skillId;
  return skillId ? { ...rest, skillId } : rest;
}

/** A chat with memory on or off (a parent's own chat only), and everything else as it was. */
function withMemory(chat: Chat, on: boolean): Chat {
  const { memory: _memory, ...rest } = chat;
  void _memory;
  return on ? { ...rest, memory: true } : rest;
}

/** What saving a note did: saved, refused by a check, already there, no room, or the phone refused. */
export type NoteSaved = 'saved' | 'problem' | 'duplicate' | 'full' | 'failed';

/** Everything the chat needs from outside, so tests can stand in for the phone and the provider. */
export interface Services {
  /** null when the browser has no usable storage: she can still chat, but nothing is kept. */
  store: ChatStore | null;
  loadSettings: () => Settings;
  loadApiKey: (provider: AiProviderId) => string;
  sendChat: (request: ChatRequest) => Promise<ChatAnswer>;
  /**
   * Checks an end-to-end encrypted model's enclave now, for the parent's panel (src/ai/send.ts,
   * `checkEnclave`): the call carries the key and a fresh nonce, nothing of hers. Absent where
   * there is no such check; then the panel is not offered.
   */
  checkEnclave?: (provider: AiProviderId, model: string, apiKey: string, signal: AbortSignal) => Promise<EnclaveReport>;
  /**
   * The provider's list of models, for the model picker of a parent's own chat (src/ai/send.ts,
   * `listModels`): the call carries the saved key and nothing else (PayPerQ's, none). The list is
   * cleaned there and never stored: kept only in memory (src/app/modelLists.ts) until the app
   * changes hands or the parent area closes. Absent where there is no such list; then no picker is offered.
   */
  listModels?: (provider: AiProviderId, signal: AbortSignal) => Promise<ModelInfo[]>;
  /**
   * A parent's last picks of model (src/storage/lastPicks.ts): a new parent's own chat starts with
   * them. Absent where nothing is kept; then a new chat starts with the parent area's models.
   */
  loadLastPicks?: () => LastPicks;
  saveLastPicks?: (picks: LastPicks) => void;
  /**
   * The models a parent starred in the model picker (src/storage/starredModels.ts): names only,
   * shown first there. Absent where nothing is kept; then the picker offers no stars.
   */
  loadStarredModels?: () => StarredModels;
  saveStarredModels?: (starred: StarredModels) => void;
  /**
   * The memory notes on the phone (src/storage/memory.ts), read again at every call. Absent where
   * nothing is kept; then no call carries notes.
   */
  loadMemory?: () => MemoryNotes;
  /**
   * Adds a note to her list or a parent's (src/core/memory.ts `addNote`), after the checks, a key
   * or a tool server's token included (which the screen never holds). Absent where nothing is kept.
   */
  addNote?: (audience: MemoryAudience, text: string) => NoteSaved;
  /** Whether a text holds a piece of a saved key or a tool server's token; the screen gets only the answer. */
  noteHasSecret?: (text: string) => boolean;
  /** Keeps why a message failed (reason and detail), for the parent area: in memory only (src/app/sendProblems.ts). */
  noteSendProblem?: (problem: string) => void;
  /** Keeps why tool calls of an answer were refused or failed, for the parent area: in memory only (src/app/toolProblems.ts). */
  noteToolProblems?: (problems: readonly string[]) => void;
  /** Writes down a tool call as it goes out, for the parent area, and then how it ended (src/storage/toolLog.ts). */
  logToolCall?: (call: SentToolCall, parentUse: boolean) => (end: ToolCallEnd) => void;
  /**
   * Makes a file she picked ready to attach (src/core/attachment.ts); a picture is redrawn
   * smaller when `smaller` (the message has more than one). Rejects with an AttachmentError.
   */
  prepareAttachment: (file: File, smaller: boolean) => Promise<Attachment>;
  /** Makes one picture of what she wrote (drawing mode). */
  generateImage: (request: ImageRequest) => Promise<GeneratedImage>;
  /** How many messages she has sent today, and counting one more (src/storage/usage.ts). */
  sentToday: () => number;
  /** False when the phone refused to write the count. */
  countMessage: () => boolean;
  now: () => number;
  newId: () => string;
  copyText: (text: string) => Promise<void>;
  /**
   * Trims the files that are older than two weeks in every chat but the one on the screen
   * (src/storage/trimFiles.ts). Absent when nothing is kept on this phone.
   */
  trimOldFiles?: (skip: (chatId: string) => boolean) => Promise<unknown>;
}

/**
 * How many times the app asks again by itself for one message of hers, when the phone cut
 * the answer because the app left the screen. Past this she gets the usual "try again".
 */
export const MAX_RESUMES = 3;

/** An answer the phone cut while the app was off the screen: how the chat was left, and whether the next call still has to be counted. */
interface Cut {
  chat: Chat;
  countOnFirstPiece: boolean;
  /** Why the call ended, for the notice she gets if the app does not ask again after all. */
  reason: AiErrorReason;
}

export type Notice = { kind: 'error'; reason: AiErrorReason } | { kind: 'limit' } | null;

export interface ChatController {
  chat: Chat;
  mode: ModeId;
  /** An answer is being written right now. */
  writing: boolean;
  notice: Notice;
  /** The chat on the screen is not on the phone: the last save failed, the browser has no storage, or the chat is incognito. */
  notSaved: boolean;
  /** The chat on the screen is a parent's incognito chat: never written to the phone (`incognito` on the chat). */
  incognito: boolean;
  setMode: (mode: ModeId) => void;
  /**
   * Sends her message, with the files she attached, in their order. False when nothing was sent
   * (empty, not set up, over the limit, an answer is being written, or files where none can go
   * or more than one message can carry).
   */
  send: (text: string, attachments?: readonly Attachment[]) => boolean;
  /** Her "עצירה": ends the answer; what was written stays. */
  stop: () => void;
  /** Asks again for an answer to her last message, replacing the last answer. */
  retry: () => void;
  startNewChat: () => void;
  /**
   * A parent's own use only: puts a new incognito chat on the screen, a parent's own chat that is
   * never written to the phone, in no list of chats and no backup. False in her use.
   */
  startIncognitoChat: () => boolean;
  /**
   * A parent's own use only: saves the incognito chat on the screen as an ordinary parent's own
   * chat, with everything in it, and keeps it on the screen. It is written first and only then
   * loses the incognito mark, so a failed write leaves it incognito. False, with nothing written,
   * while an answer is being written, in her use, for an empty chat, for a chat that isn't
   * incognito, when nothing is kept on this phone, or when the write failed. Nothing else
   * (sending, "try again", a pick) happens while it is being written.
   */
  saveIncognito: () => Promise<boolean>;
  /** The saved chats, most recently used first: hers, and in a parent's own use the parent's too. Empty when nothing is kept on this phone. */
  listChats: () => Promise<ChatSummary[]>;
  /** Puts a saved chat on the screen. False when it is no longer on the phone, or is a parent's own and the app is in her use. */
  openChat: (id: string) => Promise<boolean>;
  /** Gives a saved chat another name. False when it wasn't saved (also while its answer is being written). */
  renameChat: (id: string, title: string) => Promise<boolean>;
  /**
   * A parent's own use only: picks the provider, model and web search for the chat on the screen
   * (`pick` on the chat), or takes the pick away (null) so the parent area's models answer again.
   * False when nothing changed: the app or the chat is hers, an answer is being written, or the
   * pick isn't one that may be kept (`sanitizePick`).
   */
  setPick: (pick: ParentPick | null) => boolean;
  /** As `setPick`, for drawing (`drawPick` on the chat): only a provider whose pictures can be checked. */
  setDrawPick: (pick: DrawPick | null) => boolean;
  /** As `setPick`, for the tools mode (`toolsPick` on the chat): only a model that can call tools. */
  setToolsPick: (pick: ToolsPick | null) => boolean;
  /**
   * A parent's own use only: attaches one of the parent's skills to the chat on the screen
   * (`skillId` on the chat), or takes it away (null). False when nothing changed: the app or the
   * chat is hers, an answer is being written, or the settings hold no skill with that id. Never a
   * last pick: a new chat starts with none.
   */
  setSkill: (id: string | null) => boolean;
  /**
   * A parent's own use only: whether a parent's own memory notes go with the chat on the screen
   * (`memory` on the chat). False when nothing changed: the app or the chat is hers, or an answer
   * is being written.
   */
  setMemory: (on: boolean) => boolean;
  /**
   * The screen says the app changed hands (a parent's own use switched on or off, or the setup
   * forgotten): an answer being written calls no more tools and asks no more (src/ai/send.ts),
   * and an answer cut meanwhile is not asked again.
   */
  changedHands: () => void;
}

/**
 * A new chat. One started in a parent's own use is a parent's chat from its first message to its
 * last, and starts with the parent's last picks of model; hers starts with none.
 */
function freshChat(services: Services, mode: ModeId, incognito = false): Chat {
  const settings = services.loadSettings();
  const parentUse = settings.parentUse === true;
  // Only a parent's own chat can be incognito (`newChat` gives none in her use).
  const chat = newChat(mode, services.now(), services.newId(), parentUse, incognito);
  const picked = parentUse && services.loadLastPicks ? withPicks(chat, services.loadLastPicks()) : chat;
  // A parent's own chat starts with memory as the parent area says; an incognito one always with it off.
  return parentUse && !incognito && settings.memoryDefault === true ? withMemory(picked, true) : picked;
}

export function useChat(services: Services): ChatController {
  const [chat, setChat] = useState<Chat>(() => freshChat(services, DEFAULT_MODE));
  const [mode, setModeState] = useState<ModeId>(DEFAULT_MODE);
  const [writing, setWriting] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  // The chat whose last save failed. The notice belongs to that chat only.
  const [unsavedId, setUnsavedId] = useState<string | null>(null);
  // Messages the phone refused to count; the limit still holds until the app is closed.
  const uncounted = useRef(0);

  // What the screen shows now, for the steps that run while an answer is being written.
  const shown = useRef(chat);
  const stopper = useRef<AbortController | null>(null);
  const busy = useRef(false);

  const show = useCallback((next: Chat) => {
    shown.current = next;
    setChat(next);
  }, []);

  /**
   * Saves to the phone. `created` is her new message (the chat may be new); otherwise it is
   * the end of an answer, written only if the chat is still there, so a chat the parent
   * deleted meanwhile ("delete all") doesn't come back.
   *
   * `parentUse`: the call was made while a parent used the app themself. A chat is written
   * only by the side it belongs to: a parent's own chat (marked `parentUse`) in a parent's own
   * use, hers in her use. What a parent adds to one of her chats is not written, so her list
   * of chats never holds an answer that was written without the child instructions; the
   * screen says that the chat isn't saved.
   */
  const keep = useCallback(
    (toSave: Chat, created: boolean, parentUse: boolean) => {
      // An incognito chat is never written: it lives on the screen only.
      if (!services.store || toSave.incognito === true) return;
      if ((toSave.parentUse === true) !== parentUse) return setUnsavedId(toSave.id);
      const saving: Promise<boolean> = created ? services.store.save(toSave).then(() => true) : services.store.update(toSave);
      saving.then(
        // "Saved" only after a write that really happened; update() writes nothing when the chat is gone.
        (written) => {
          if (written) setUnsavedId((id) => (id === toSave.id ? null : id));
        },
        () => setUnsavedId(toSave.id),
      );
    },
    [services.store],
  );

  const count = useCallback(() => {
    if (!services.countMessage()) uncounted.current += 1;
  }, [services]);

  // The app leaving the screen and coming back (home screen, another app, a locked phone).
  // iOS stops a web app's code and its connection soon after it leaves, so an answer being
  // written then is cut; nothing in a web page can keep it going.
  /** How many times the app left the screen or came back. */
  const flips = useRef(0);
  /**
   * How many times the app changed hands (a parent's own use switched on or off), as the screen
   * tells it (`changedHands`). An answer compares it with the count at its start, so a change
   * undone during the answer still counts.
   */
  const hands = useRef(0);
  const changedHands = useCallback(() => {
    hands.current += 1;
  }, []);
  /** Saves what was written so far, for the answer being written now. */
  const onHide = useRef<(() => void) | null>(null);
  /** Calls waiting for the app to be back on the screen. */
  const waiting = useRef<(() => void)[]>([]);
  useEffect(() => {
    const onChange = () => {
      flips.current += 1;
      if (document.visibilityState === 'hidden') onHide.current?.();
      else for (const go of waiting.current.splice(0)) go();
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, []);
  /** Resolves once the app is on the screen: at once when it already is. */
  const backOnScreen = useCallback(
    () =>
      new Promise<void>((resolve) => {
        if (document.visibilityState === 'hidden') waiting.current.push(resolve);
        else resolve();
      }),
    [],
  );

  /**
   * One call to the provider for the answer to `base` (which ends with her message), written
   * as it arrives. Resolves with a `Cut` when the phone cut the call because the app left the
   * screen and `mayResume` allows asking again; with null in every other case.
   */
  const attempt = useCallback(
    async (base: Chat, forMode: ModeId, settings: Settings, call: Call, apiKey: string, replaced: readonly StoredMessage[], countOnFirstPiece: boolean, mayResume: boolean): Promise<Cut | null> => {
      // Whose hands the app is in now: once that changes, sendChat calls no more tools and asks no more.
      const handsAtStart = hands.current;
      const parentUseAtStart = settings.parentUse === true;
      // Read from the stored settings too: the parent area saves the switch at once, before the screen hears of it.
      const stillSameHands = () => hands.current === handsAtStart && (services.loadSettings().parentUse === true) === parentUseAtStart;
      // What a chat call carries. A search call carries only what she wrote in search mode (and
      // its answers): what she said in other modes of the same chat is not handed to a search engine.
      // Pictures go only as many as the model for files reads now (the parent may have picked another since).
      const talk = forMode === 'draw' ? [] : toProviderMessages(forMode === 'search' ? base.messages.filter((m) => m.mode === 'search') : base.messages, MAX_CONTEXT_CHARS, call.pictureLimit);
      // A call that carries a file goes to the model the parent chose for files (in a parent's own
      // chat with a pick, the picked model when it reads pictures). With none, the file stays on
      // the phone and only the text goes.
      const fileModel = canAttachIn(forMode) ? call.fileModel : '';
      // Counted as sendChat counts it: only her messages carry files.
      const withFile = fileModel !== '' && talk.some((m) => m.role === 'user' && (m.files ?? []).length > 0);
      // The model this call goes to; its name is kept with the answer and shown under it.
      const model = withFile ? fileModel : call.model;
      // A call with files never searches: the files are what was asked about, and a search call sends no files.
      // The newest files of a chat go again with later messages, so those go without search too.
      const webSearch = withFile || call.search === 'off' ? false : call.search === 'auto' ? ('auto' as const) : true;
      // The skill this call goes with, as the settings hold it now: only in a parent's own use and
      // on a parent's own chat, and never with a picture request.
      const skill = forMode === 'draw' ? undefined : skillFor(settings, base);
      // In a parent's own chat the answer keeps which provider wrote it, and with which skill (labels only).
      const reply: StoredMessage = {
        id: services.newId(),
        role: 'assistant',
        text: '',
        at: services.now(),
        mode: forMode,
        ...(model ? { model } : {}),
        ...(base.parentUse === true ? { provider: call.provider } : {}),
        ...(skill ? { skillName: skill.name } : {}),
      };
      let current = withMessage(base, reply);
      let text = '';
      let image: GeneratedImage | undefined;
      let sources: Source[] | undefined;
      let toolTurns: ToolTurn[] | undefined;
      // Set only by the E2EE path, once the attestation passed and the call left encrypted.
      let e2ee = false;
      // Set only by PayPerQ's path, once its enclave was checked and the answer opened from its seal.
      let ppqSealed = false;
      // Set only once sendChat sent memory notes with the call.
      let memoryUsed = false;
      // What PayPerQ said about where the call went (unchecked); in the tools mode, the newest that came.
      let receipt: PpqReceipt | undefined;
      // If she moved to another chat meanwhile, this one keeps being written in the background only.
      const put = (next: Chat) => {
        current = next;
        if (shown.current.id === next.id) show(next);
      };
      const write = (state?: StoredMessage['state']) =>
        put(withUpdatedMessage(current, { ...reply, text, ...(image ? { image } : {}), ...(sources ? { sources } : {}), ...(toolTurns ? { toolTurns } : {}), ...(e2ee ? { e2ee: true as const } : {}), ...(ppqSealed ? { ppqSealed: true as const } : {}), ...(receipt ? { ppqReceipt: receipt } : {}), ...(memoryUsed ? { memoryUsed: true as const } : {}), ...(state ? { state } : {}) }));
      // Nothing new was written: the empty answer goes, and an answer this call was meant to replace comes back.
      const drop = () => put({ ...current, messages: [...base.messages, ...replaced] });

      const controller = new AbortController();
      stopper.current = controller;
      busy.current = true;
      setWriting(true);
      setNotice(null);
      put(current);
      // `flips` as it was when the last piece arrived on a screen she could see. A call that
      // fails with a different count was cut by leaving: nothing arrived since she came back.
      let flipsSeen = flips.current;
      // The app is leaving the screen: iOS may close it for good, so what was written so far is
      // saved now, marked as cut off. The end of the answer, if it comes, is saved over it.
      const saveWritten = () => {
        // Written only by the side the chat belongs to (see `keep`): not even half of what a
        // parent adds to one of her chats reaches the phone.
        // Nor anything of an incognito chat.
        if (text === '' || !services.store || current.incognito === true || (current.parentUse === true) !== (settings.parentUse === true)) return;
        void services.store.update(withUpdatedMessage(current, { ...reply, text, ...(e2ee ? { e2ee: true as const } : {}), ...(ppqSealed ? { ppqSealed: true as const } : {}), ...(receipt ? { ppqReceipt: receipt } : {}), ...(memoryUsed ? { memoryUsed: true as const } : {}), state: 'failed' })).catch(() => undefined);
      };
      onHide.current = saveWritten;
      let cut: Cut | null = null;
      try {
        if (forMode === 'draw') {
          // A picture is made from her last message alone; nothing else of the chat is sent.
          image = await services.generateImage({
            provider: call.provider,
            model,
            prompt: base.messages[base.messages.length - 1].text,
            apiKey,
            signal: controller.signal,
          });
          // Another picture for the same request counts toward the day once it really arrives.
          if (countOnFirstPiece) count();
        } else {
          // Files alone, and this call can't carry them (no model for files now, or another mode): nothing of hers would go but a fixed line.
          if (!withFile && endsWithFilesAlone(base.messages)) throw new AiError('bad-request', 'files alone, and this call carries no files');
          const result = await services.sendChat({
            provider: call.provider,
            model,
            // What the parent wrote for whoever holds the app now, and never the other text. In a
            // parent's own use it comes with the mark that leaves the child baseline out, and with
            // the skill attached to a parent's own chat, read from the settings now.
            ...instructionsFor(settings, base),
            // The memory notes for whoever holds the app now and this chat, read from the phone now
            // (sendChat picks again by the same switch, and sends none with a search, nor to a
            // model that always searches).
            ...(alwaysSearches(model) ? {} : memoryFor(forMode, settings, base, services.loadMemory?.() ?? { kid: [], parent: [], pending: [] })),
            onMemory: () => {
              memoryUsed = true;
            },
            // A call without a file sends no file; tool turns go as they are (send.ts sends them only with tools).
            messages: withFile ? talk : talk.map(({ role, content, toolCalls, toolCallId }) => ({ role, content, ...(toolCalls ? { toolCalls } : {}), ...(toolCallId !== undefined ? { toolCallId } : {}) })),
            apiKey,
            webSearch,
            // Only the tools mode offers tools: those the parent turned on, for a model that can call them.
            // (`callFor`: the parent area's model, or a parent's pick the provider's list said can call them.)
            ...(forMode === 'tools' ? { tools: call.tools } : {}),
            stillSameHands,
            // A tool turned off, or a server marked otherwise, during the answer is not called.
            ...(forMode === 'tools' ? { toolsNow: () => callFor(forMode, services.loadSettings(), base).tools } : {}),
            // Every call that goes out is written down for the parent area, but for an incognito chat's: it leaves nothing on the phone.
            ...(services.logToolCall && base.incognito !== true ? { onToolCall: (sent: SentToolCall) => services.logToolCall!(sent, parentUseAtStart) } : {}),
            // By the provider's tag saved with the choice (or with the pick); send.ts leaves it off for a search or a file.
            ...((call.picked ? call.e2ee : isE2ee(model, settings)) ? { e2ee: true } : {}),
            // By PayPerQ's `zdr` tag saved with the choice (or with the pick): the call asks for zero data retention.
            ...((call.picked ? call.zdr : isZdr(model, settings)) ? { zdr: true } : {}),
            signal: controller.signal,
            onAttestedEncryption: (kind) => {
              if (kind === 'e2ee-to-attested-model') e2ee = true;
              else ppqSealed = true;
            },
            onReceipt: (given) => {
              // In the tools mode the newest call's receipt is kept, but never one that isn't tied
              // to its call in place of one that is.
              if (receipt && receiptIsForCall(receipt) && !receiptIsForCall(given)) return;
              receipt = given;
            },
            onDelta: (piece) => {
              // Another answer to the same message counts toward the day only once it really arrives.
              if (countOnFirstPiece && text === '') count();
              text += piece;
              write();
              if (document.visibilityState !== 'hidden') flipsSeen = flips.current;
            },
          });
          // The sites a search answer came from are kept with it once it ended well; an answer
          // she stopped or that failed has none.
          if (webSearch !== false && result.sources && result.sources.length > 0) sources = result.sources;
          // What tools said is kept with the answer, so a follow-up has it. Why a tool call failed
          // goes to the parent area's memory only, never into the chat.
          if (forMode === 'tools') {
            const turns = toolTurnsFrom(result.toolTurns);
            if (turns.length > 0) toolTurns = turns;
            if (result.toolProblems && result.toolProblems.length > 0) services.noteToolProblems?.(result.toolProblems);
          }
        }
        write();
      } catch (err) {
        // Anything unexpected is shown like a broken answer; the provider's own text never reaches her.
        const reason: AiErrorReason = err instanceof AiError ? err.reason : 'bad-response';
        // For the parent area: what failed, with the detail she never sees (kept in memory only).
        if (reason !== 'cancelled') {
          const detail = err instanceof AiError ? err.revealDetail() : '';
          services.noteSendProblem?.(detail ? `${reason}: ${detail}` : reason);
        }
        if (reason === 'cancelled') {
          if (text) write('stopped');
          else drop();
        } else {
          if (text) write('failed');
          else drop();
          // The provider would not take the request that carried her files (a model that reads no
          // files, or a file it can't open): they are not sent again, so the chat isn't stuck on them.
          if (reason === 'bad-request' && withFile) put({ ...current, messages: withNewestFilesRefused(current.messages) });
          // The phone cut the call while the app was off the screen: she gets no error for
          // switching apps; the app asks again by itself. Never after her stop (that is `cancelled`).
          const cutByLeaving = mayResume && (reason === 'network' || reason === 'timeout') && flips.current !== flipsSeen && shown.current.id === current.id;
          // A call that was to be counted when its answer arrived, and got nothing, is still to be counted.
          if (cutByLeaving) cut = { chat: current, countOnFirstPiece: countOnFirstPiece && text === '', reason };
          else if (shown.current.id === current.id) setNotice({ kind: 'error', reason });
        }
      } finally {
        if (onHide.current === saveWritten) onHide.current = null;
        if (stopper.current === controller) {
          stopper.current = null;
          busy.current = false;
          setWriting(false);
        }
        keep(current, false, settings.parentUse === true);
      }
      return cut;
    },
    [services, show, keep, count],
  );

  /**
   * Asks the provider for the answer to `base` and writes it as it arrives. When the phone
   * cut the answer because the app left the screen, asks again once she is back, up to
   * MAX_RESUMES times: the same messages, free of the daily count, replacing what was cut.
   */
  const answer = useCallback(
    async (base: Chat, forMode: ModeId, settings: Settings, call: Call, apiKey: string, replaced: readonly StoredMessage[] = [], countOnFirstPiece = false) => {
      // Whose hands the app was in when this was asked: a re-ask never goes out in other hands.
      const parentUse = settings.parentUse === true;
      const handsAtStart = hands.current;
      for (let resumes = 0; ; resumes++) {
        const cut = await attempt(base, forMode, settings, call, apiKey, replaced, countOnFirstPiece, resumes < MAX_RESUMES);
        if (!cut) return;
        await backOnScreen();
        // Only if nothing else happened meanwhile: the same chat is on the screen, as the call left it
        // (and still incognito or not, as it was: a re-ask must not put the mark back on a chat that was saved).
        if (busy.current || shown.current.id !== cut.chat.id || shown.current.messages !== cut.chat.messages || (shown.current.incognito === true) !== (cut.chat.incognito === true)) return;
        // A new call, so it goes with the settings, the pick and the key as they are now: a parent
        // may have changed the provider, the model or the instructions, or taken the key away, meanwhile.
        settings = services.loadSettings();
        // The picks and the skill as the chat holds them now.
        base = withMemory(withSkill(withPicks(base, shown.current), shown.current.skillId), shown.current.memory === true);
        call = callFor(forMode, settings, base);
        apiKey = services.loadApiKey(call.provider);
        // The app changed hands while she was away (a parent's own use switched on or off). The
        // chat on the screen is about to be replaced by a new one (App.tsx), and its question must
        // not be asked again with the other instructions, or saved into the other person's chat.
        if ((settings.parentUse === true) !== parentUse || hands.current !== handsAtStart) return;
        if (!isReady(forMode) || missingForCall(forMode, call, apiKey)) {
          // Nothing to ask with any more: she gets the usual notice, and what was cut stays.
          setNotice({ kind: 'error', reason: cut.reason });
          return;
        }
        // What was cut is replaced by the new answer, and comes back if the new call brings nothing.
        replaced = cut.chat.messages.slice(base.messages.length);
        countOnFirstPiece = cut.countOnFirstPiece;
      }
    },
    [services, attempt, backOnScreen],
  );

  /** True (with the kind notice) when she has used up the day. */
  const overLimit = useCallback(
    (settings: Settings): boolean => {
      if (settings.dailyLimit === null || services.sentToday() + uncounted.current < settings.dailyLimit) return false;
      setNotice({ kind: 'limit' });
      return true;
    },
    [services],
  );

  const send = useCallback(
    (text: string, attachments: readonly Attachment[] = []): boolean => {
      const mine = text.trim();
      // Files alone are a message too; nothing at all is not.
      if ((!mine && attachments.length === 0) || busy.current || !isReady(mode)) return false;
      const settings = services.loadSettings();
      const call = callFor(mode, settings, shown.current);
      // The key of the provider this call goes to: a pick of the other provider uses that provider's key.
      const apiKey = services.loadApiKey(call.provider);
      if (missingForCall(mode, call, apiKey)) return false;
      // Files go only in the modes that take them, only when the parent chose a model for files,
      // and only as many as one message can carry.
      if (attachments.length > 0 && (!canAttachIn(mode) || !call.fileModel)) return false;
      if (withinLimits(attachments, call.pictureLimit).length !== attachments.length) return false;

      if (overLimit(settings)) return false;
      const base = withMessage(shown.current, { id: services.newId(), role: 'user', text: cut(mine, MAX_MESSAGE_CHARS), at: services.now(), mode, ...(attachments.length > 0 ? { attachments: [...attachments] } : {}) });
      count();
      show(base);
      keep(base, true, settings.parentUse === true);
      void answer(base, mode, settings, call, apiKey);
      return true;
    },
    [services, mode, show, keep, answer, overLimit, count],
  );

  const stop = useCallback(() => stopper.current?.abort(), []);

  const retry = useCallback(() => {
    if (busy.current) return;
    const messages = shown.current.messages;
    let last = messages.length - 1;
    while (last >= 0 && messages[last].role !== 'user') last--;
    if (last < 0) return;
    // Asked again in the mode her message was written in, whatever the picker shows now:
    // a question from plain chat is never sent to a web search by "try again".
    const forMode = messages[last].mode;
    if (!isReady(forMode)) return;
    const settings = services.loadSettings();
    const call = callFor(forMode, settings, shown.current);
    const apiKey = services.loadApiKey(call.provider);
    if (missingForCall(forMode, call, apiKey)) return;
    // The answers after her last message are replaced by the new one, once it starts to arrive.
    const base = { ...shown.current, messages: messages.slice(0, last + 1) };
    const replaced = messages.slice(last + 1);
    if (forMode !== 'draw' && toProviderMessages(base.messages, MAX_CONTEXT_CHARS, call.pictureLimit).length === 0) return;
    // Files alone go again only to a model that reads them.
    if (endsWithFilesAlone(base.messages) && !(canAttachIn(forMode) && call.fileModel !== '')) return;
    // Trying again after a failure is free. Asking for another answer when one arrived is
    // a paid call like any message: it stops at the limit, and counts once the new answer arrives.
    const hadAnswer = replaced.some((m) => (m.text.trim() !== '' || m.image !== undefined) && m.state !== 'failed');
    if (hadAnswer && overLimit(settings)) return;
    void answer(base, forMode, settings, call, apiKey, replaced, hadAnswer);
  }, [services, answer, overLimit]);

  /** Leaves the chat on the screen: an answer being written is stopped (what was written is kept with its chat). */
  const leave = useCallback(() => {
    stopper.current?.abort();
    stopper.current = null;
    busy.current = false;
    setWriting(false);
    setNotice(null);
    forgetParsed();
  }, []);

  const startNewChat = useCallback(() => {
    leave();
    show(freshChat(services, mode));
  }, [services, mode, show, leave]);

  const startIncognitoChat = useCallback((): boolean => {
    // Her use never gets one: her chats are always kept, so a parent can see what she wrote.
    if (services.loadSettings().parentUse !== true) return false;
    leave();
    show(freshChat(services, mode, true));
    return true;
  }, [services, mode, show, leave]);

  const saveIncognito = useCallback(async (): Promise<boolean> => {
    const on = shown.current;
    if (busy.current || !services.store || services.loadSettings().parentUse !== true) return false;
    if (on.incognito !== true || on.parentUse !== true || on.messages.length === 0) return false;
    const { incognito: _incognito, ...plain } = on;
    void _incognito;
    // Nothing else changes the chat while it is being written (`send`, `retry` and the picks wait on `busy`).
    busy.current = true;
    let written: boolean;
    try {
      // Added, never put over: its id was never on the phone, and if one is, nothing is replaced.
      written = await services.store.add(plain);
    } catch {
      written = false;
    } finally {
      // Only while this chat is still the one on the screen: if the app changed hands meanwhile,
      // `leave()` already let go, and `busy` may now belong to an answer for the new chat.
      if (shown.current.id === on.id) busy.current = false;
    }
    // Still the same incognito chat on the screen (the app may have changed hands meanwhile): it loses the mark.
    if (written && shown.current.id === on.id && shown.current.incognito === true) {
      const { incognito: _mark, ...now } = shown.current;
      void _mark;
      show(now);
    }
    return written;
  }, [services, show]);

  // A parent sees every chat, hers and their own. She sees only hers: a chat written without
  // the child instructions is in no list of hers.
  const listChats = useCallback(async (): Promise<ChatSummary[]> => {
    if (!services.store) return [];
    const chats = await services.store.list();
    return services.loadSettings().parentUse === true ? chats : chats.filter((summary) => summary.parentUse !== true);
  }, [services]);

  const openChat = useCallback(
    async (id: string): Promise<boolean> => {
      if (id === shown.current.id) return true;
      const found = await services.store?.get(id).catch(() => undefined);
      // A parent's own chat opens only in a parent's own use; for her it is as if it weren't there.
      if (!found || (found.parentUse === true && services.loadSettings().parentUse !== true)) return false;
      leave();
      show(found);
      // What is on the screen now is exactly what is on the phone, whatever was said of this chat before.
      setUnsavedId((unsaved) => (unsaved === found.id ? null : unsaved));
      if (isReady(found.mode)) setModeState(found.mode);
      return true;
    },
    [services, show, leave],
  );

  const renameChat = useCallback(
    async (id: string, title: string): Promise<boolean> => {
      // While its answer is being written the chat is about to be saved again; the name waits.
      if (!services.store || !title.trim() || (busy.current && shown.current.id === id)) return false;
      try {
        const name = titleFrom(title);
        const written = await services.store.rename(id, name);
        if (written && shown.current.id === id) show({ ...shown.current, title: name });
        return written;
      } catch {
        return false;
      }
    },
    [services.store, show],
  );

  const setMode = useCallback((next: ModeId) => {
    if (isReady(next)) setModeState(next);
  }, []);

  /**
   * Puts the picks `change` gives on the chat on the screen, and keeps the one that changed as the
   * parent's last pick for its modes (`remember`), so the next new parent's own chat starts with it.
   */
  const putPicks = useCallback(
    (change: (on: Chat) => LastPicks | null, remember: (last: LastPicks, picks: LastPicks) => LastPicks): boolean => {
      // Not while an answer is being written: its end would be saved with the pick it started with.
      if (busy.current) return false;
      const on = shown.current;
      // A parent's own use and a parent's own chat only: her chats never hold a pick.
      if (services.loadSettings().parentUse !== true || on.parentUse !== true) return false;
      const picks = change(on);
      if (picks === null) return false;
      const next = withPicks(on, picks);
      show(next);
      // The next new parent's own chat starts with it; the chats already there keep their own.
      // A pick made in an incognito chat leaves nothing on the phone, not even as a last pick.
      if (services.saveLastPicks && on.incognito !== true) services.saveLastPicks(remember(services.loadLastPicks?.() ?? {}, picks));
      // A chat with no message yet is saved with its first one; one that is on the phone is updated now.
      if (next.messages.length > 0) keep(next, false, true);
      return true;
    },
    [services, show, keep],
  );

  const setPick = useCallback(
    (given: ParentPick | null): boolean =>
      putPicks((on) => {
        const pick = given === null ? undefined : sanitizePick(given);
        return pick === null ? null : { pick, drawPick: on.drawPick, toolsPick: on.toolsPick };
      }, (last, picks) => ({ ...last, pick: picks.pick })),
    [putPicks],
  );

  const setDrawPick = useCallback(
    (given: DrawPick | null): boolean =>
      putPicks((on) => {
        const drawPick = given === null ? undefined : sanitizeDrawPick(given);
        return drawPick === null ? null : { pick: on.pick, drawPick, toolsPick: on.toolsPick };
      }, (last, picks) => ({ ...last, drawPick: picks.drawPick })),
    [putPicks],
  );

  const setToolsPick = useCallback(
    (given: ToolsPick | null): boolean =>
      putPicks((on) => {
        const toolsPick = given === null ? undefined : sanitizeToolsPick(given);
        return toolsPick === null ? null : { pick: on.pick, drawPick: on.drawPick, toolsPick };
      }, (last, picks) => ({ ...last, toolsPick: picks.toolsPick })),
    [putPicks],
  );

  const setSkill = useCallback(
    (id: string | null): boolean => {
      // Not while an answer is being written: its end would be saved with the skill it started with.
      if (busy.current) return false;
      const on = shown.current;
      const settings = services.loadSettings();
      // A parent's own use and a parent's own chat only: her chats never hold a skill.
      if (settings.parentUse !== true || on.parentUse !== true) return false;
      if (id !== null && !skillFor(settings, { parentUse: true, skillId: id })) return false;
      const next = withSkill(on, id ?? undefined);
      show(next);
      // A chat with no message yet is saved with its first one; one that is on the phone is updated
      // now (an incognito chat never is: `keep` skips it).
      if (next.messages.length > 0) keep(next, false, true);
      return true;
    },
    [services, show, keep],
  );

  const setMemory = useCallback(
    (on: boolean): boolean => {
      // Not while an answer is being written: its end would be saved with the switch it started with.
      if (busy.current) return false;
      const current = shown.current;
      // A parent's own use and a parent's own chat only: her chats never hold the switch.
      if (services.loadSettings().parentUse !== true || current.parentUse !== true) return false;
      if ((current.memory === true) === on) return false;
      const next = withMemory(current, on);
      show(next);
      // A chat with no message yet is saved with its first one (an incognito chat never is).
      if (next.messages.length > 0) keep(next, false, true);
      return true;
    },
    [services, show, keep],
  );

  const incognito = chat.incognito === true;
  const notSaved = services.store === null || unsavedId === chat.id || incognito;
  return { chat, mode, writing, notice, notSaved, incognito, setMode, send, stop, retry, startNewChat, startIncognitoChat, saveIncognito, listChats, openChat, renameChat, setPick, setDrawPick, setToolsPick, setSkill, setMemory, changedHands };
}
