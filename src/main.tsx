import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { checkConnection, checkEnclave, generateImage, listModels, listTools, sendChat } from './ai/send';
import { App } from './app/App';
import type { ParentServices } from './app/parentServices';
import { noteSendProblem, recentSendProblems } from './app/sendProblems';
import { noteToolProblems, recentToolProblems } from './app/toolProblems';
import type { Services } from './app/useChat';
import type { UpdateServices } from './app/useUpdateCheck';
import { prepareAttachment, type PickedFile } from './core/attachment';
import { fetchDeployedCommit } from './core/update';
import { APP_COMMIT, APP_VERSION } from './core/version';
import { THUMBNAIL_QUALITY, THUMBNAIL_SIDE } from './core/trim';
import { exportChats, handOver, importChats } from './storage/backup';
import { openChatStore, requestPersistence, type ChatStore } from './storage/chatStore';
import { checkPin, hasPin, lockedFor, setPin } from './storage/pin';
import { clearLastPicks, loadLastPicks, saveLastPicks } from './storage/lastPicks';
import { loadStarredModels, saveStarredModels } from './storage/starredModels';
import { forgetSetup, hasSetup, loadApiKey, loadSettings, saveApiKey, saveSettings, textHasSecret } from './storage/settings';
import { clearToolLog, loadToolLog, logToolCall, logToolCallEnd } from './storage/toolLog';
import { clearMemory, loadMemory, saveMemory } from './storage/memory';
import { addNote, withPending } from './core/memory';
import type { NoteSaved } from './app/useChat';
import { applyTheme, loadTheme } from './storage/theme';
import { trimOldFiles } from './storage/trimFiles';
import { countMessage, resetUsage, sentToday } from './storage/usage';
import './styles.css';

/** Smaller than this the provider refuses a picture. */
const MIN_PICTURE_SIDE = 64;

/** More dots than any phone's camera makes; a picture that claims more is not drawn (it could use up the phone's memory). */
const MAX_PICTURE_PIXELS = 50_000_000;
/** Opening and redrawing a photo takes a moment; after this long it is given up on. */
const REDRAW_TIMEOUT_MS = 20_000;

async function redraw(address: string, maxSide: number, quality: number): Promise<ArrayBuffer> {
  const picture = new Image();
  const opened = new Promise<void>((resolve, reject) => {
    picture.onload = () => resolve();
    picture.onerror = () => reject(new Error('cannot open the picture'));
  });
  picture.src = address;
  await opened;
  // Its size is known before any of it is drawn.
  const { naturalWidth, naturalHeight } = picture;
  if (Math.min(naturalWidth, naturalHeight) < MIN_PICTURE_SIDE) throw new Error('picture too small');
  if (naturalWidth * naturalHeight > MAX_PICTURE_PIXELS) throw new Error('picture too large');
  const scale = Math.min(1, maxSide / Math.max(naturalWidth, naturalHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(naturalWidth * scale);
  canvas.height = Math.round(naturalHeight * scale);
  const pen = canvas.getContext('2d');
  if (!pen) throw new Error('no canvas');
  // A see-through background would turn black in a JPEG; paper is white.
  pen.fillStyle = 'white';
  pen.fillRect(0, 0, canvas.width, canvas.height);
  pen.drawImage(picture, 0, 0, canvas.width, canvas.height);
  const jpeg = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', quality));
  // iOS keeps a canvas's memory until it is made empty; several photos in a row could use it up.
  canvas.width = 0;
  canvas.height = 0;
  if (!jpeg) throw new Error('no picture');
  return await jpeg.arrayBuffer();
}

/**
 * Redraws a picture she picked as a JPEG whose longest side is at most `maxSide` (src/core/attachment.ts
 * says how long: shorter when the message has more than one picture). Only what is seen
 * is drawn, so the new picture has none of the photo's hidden data (where and when it was
 * taken, the phone's model). Rejects when the browser can't open the picture, when it is
 * far too large to draw, or when it takes too long.
 */
async function encodeImage(file: PickedFile, maxSide: number, quality = 0.85): Promise<ArrayBuffer> {
  const address = URL.createObjectURL(file as Blob);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const tooSlow = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('the picture took too long')), REDRAW_TIMEOUT_MS);
  });
  try {
    return await Promise.race([redraw(address, maxSide, quality), tooSlow]);
  } finally {
    clearTimeout(timer);
    URL.revokeObjectURL(address);
  }
}

/** Adds a note to her list or a parent's, read and written in one step, after every check. */
function saveNote(audience: 'kid' | 'parent', text: string): NoteSaved {
  const added = addNote(loadMemory(), audience, text, crypto.randomUUID(), (t) => textHasSecret(t));
  if (!added.ok) return added.why;
  return saveMemory(added.notes) ? 'saved' : 'failed';
}

/** Writes down a tool call as it goes out, then how it ended. A call the phone refuses to write down is named among the tool problems. */
const recordToolCall: NonNullable<Services['logToolCall']> = (call, parentUse) => {
  const id = crypto.randomUUID();
  const orSay = (saved: boolean) => {
    if (!saved) noteToolProblems([`${call.name}: called, but the phone could not keep the record`]);
  };
  orSay(logToolCall({ ...call, id, at: Date.now(), parentUse }));
  return (end) => orSay(logToolCallEnd(id, end));
};

/** The real phone and the real provider behind the app (tests give their own). */
function browserServices(store: ChatStore | null): Services {
  return {
    store,
    loadSettings: () => loadSettings(),
    loadApiKey: (provider) => loadApiKey(provider),
    sendChat,
    checkEnclave: (provider, model, apiKey, signal) => checkEnclave(provider, model, apiKey, { signal }),
    noteToolProblems,
    logToolCall: recordToolCall,
    noteSendProblem,
    prepareAttachment: (file, smaller) => prepareAttachment(file, encodeImage, smaller),
    generateImage,
    sentToday: () => sentToday(Date.now()),
    countMessage: () => countMessage(Date.now()),
    now: () => Date.now(),
    newId: () => crypto.randomUUID(),
    copyText: (text) => navigator.clipboard.writeText(text),
    // The model picker of a parent's own chat: the saved key goes from storage straight to the call.
    listModels: (provider, signal) => listModels(provider, loadApiKey(provider), { signal }),
    // A parent's last picks of model, for the next new parent's own chat (src/storage/lastPicks.ts).
    loadLastPicks: () => loadLastPicks(),
    saveLastPicks: (picks) => saveLastPicks(picks),
    // The models a parent starred in the model picker (src/storage/starredModels.ts).
    loadStarredModels: () => loadStarredModels(),
    saveStarredModels: (starred) => saveStarredModels(starred),
    // The memory notes (src/storage/memory.ts): read at every call; a note is added only after every check.
    loadMemory: () => loadMemory(),
    addNote: saveNote,
    noteHasSecret: (text) => textHasSecret(text),
    // The small copy of an old picture is drawn the same way as any picture she attaches: only what is seen.
    ...(store
      ? {
          trimOldFiles: (skip: (chatId: string) => boolean) =>
            trimOldFiles({ store, now: () => Date.now(), thumbnail: (bytes) => encodeImage(new Blob([bytes], { type: 'image/jpeg' }), THUMBNAIL_SIDE, THUMBNAIL_QUALITY) }, skip),
        }
      : {}),
  };
}

/** The parent area's side of the phone. The saved key goes from storage straight to the provider call; the screen never holds it. */
function browserParentServices(store: ChatStore | null): ParentServices {
  return {
    loadSettings: () => loadSettings(),
    saveSettings: (settings) => saveSettings(settings),
    hasApiKey: (provider) => loadApiKey(provider) !== '',
    saveApiKey: (provider, apiKey) => saveApiKey(provider, apiKey),
    checkConnection: (provider, typedKey) => checkConnection(provider, typedKey.trim() || loadApiKey(provider)),
    listModels: (provider, typedKey) => listModels(provider, typedKey.trim() || loadApiKey(provider)),
    listTools: (url, token) => listTools(url, token),
    recentToolProblems: () => recentToolProblems(),
    loadToolLog: () => loadToolLog(),
    recentSendProblems: () => recentSendProblems(),
    hasSetup: () => hasSetup(),
    forgetSetup: () => forgetSetup(),
    hasPin: () => hasPin(),
    setPin: (pin) => setPin(pin),
    checkPin: (pin) => checkPin(pin, Date.now()),
    lockedFor: () => lockedFor(Date.now()),
    sentToday: () => sentToday(Date.now()),
    resetUsage: () => resetUsage(Date.now()),
    deleteAllChats: async () => {
      // Every memory note first, hers and a parent's, with those waiting for approval: a failure then leaves the chats too, so the message that it failed is true.
      if (!clearMemory()) throw new Error('memory not cleared');
      if (!clearToolLog()) throw new Error('tool calls not cleared');
      await store?.clear();
      // Again: an answer still being written may have called a tool while the chats were being deleted.
      if (!clearToolLog()) throw new Error('tool calls not cleared');
      // A parent's last picks of model go too: nothing of the chats that were is left to start a new one with.
      clearLastPicks();
    },
    loadMemory: () => loadMemory(),
    saveMemory: (notes) => saveMemory(notes),
    noteHasSecret: (text) => textHasSecret(text),
    makeBackup: async () => {
      if (!store) throw new Error('no storage');
      const { kid, parent } = loadMemory();
      return exportChats(store, Date.now(), { kid: kid.map((note) => note.text), parent: parent.map((note) => note.text) }, (text) => textHasSecret(text));
    },
    saveBackup: (backup) => handOver(backup),
    importBackup: async (file) => {
      if (!store) throw new Error('no storage');
      // Notes a file brought wait for a parent's approval: added to the waiting ones, read and written in one step.
      return importChats(store, file, (brought) => {
        const { notes, added } = withPending(loadMemory(), brought, () => crypto.randomUUID(), (t) => textHasSecret(t));
        if (added === 0) return 0;
        return saveMemory(notes) ? added : 'not-saved';
      });
    },
    version: APP_VERSION,
  };
}

/** The site's side of the update notice: which commit it serves now, asked of its own origin only. */
const updates: UpdateServices = {
  current: APP_COMMIT,
  deployed: () => fetchDeployedCommit((input, init) => fetch(input, init)),
  reload: () => window.location.reload(),
  isOnline: () => navigator.onLine,
};

async function start() {
  // Before the first paint, so a dark phone doesn't flash white while the chats load.
  applyTheme(loadTheme());
  // Without usable storage she can still chat; the app says that the chat wasn't saved.
  const store = await openChatStore().catch(() => null);
  void requestPersistence();
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App services={browserServices(store)} parent={browserParentServices(store)} updates={updates} />
    </StrictMode>,
  );
}

void start();
