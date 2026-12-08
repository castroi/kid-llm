import { sanitizeChat, summaryOf, type Chat, type ChatSummary } from '../core/chat';

/**
 * Her chats, and the chats of a parent's own use (marked `parentUse`), kept in this browser's
 * IndexedDB: on the phone only, never sent to the website. Each chat is one record with its messages.
 * The store gives every chat; which of them she may see is decided in src/app/useChat.ts. The API key is NOT here
 * (src/storage/settings.ts), so a backup of the chats can never carry it.
 */
export interface ChatStore {
  /** Every chat without its messages, most recently used first. */
  list(): Promise<ChatSummary[]>;
  get(id: string): Promise<Chat | undefined>;
  /** Every chat with its messages (backup, and counting for the daily limit). */
  all(): Promise<Chat[]>;
  /** Adds the chat, or replaces the one with the same id. */
  save(chat: Chat): Promise<void>;
  /**
   * Adds the chat only if no chat with its id is on the phone, and says whether it was added.
   * For importing a backup: a chat that is already here is never replaced.
   */
  add(chat: Chat): Promise<boolean>;
  /**
   * Replaces the chat only if it is still on the phone, and says whether it was. For the
   * end of an answer: if a parent deleted the chats meanwhile, it must not come back.
   */
  update(chat: Chat): Promise<boolean>;
  /**
   * Gives a chat another name and changes nothing else, in one step: a save of its messages
   * that lands just before or after can't be lost. Says whether the chat was there.
   */
  rename(id: string, title: string): Promise<boolean>;
  /**
   * Reads the chat and writes what `change` makes of it, in one step, so no other save can land
   * in between: `change` sees the chat as it is now and gives it back changed, or null to leave
   * it as it is. Says whether it was written.
   */
  edit(id: string, change: (chat: Chat) => Chat | null): Promise<boolean>;
  /** Deletes every chat, hers and a parent's own ("מחיקת כל השיחות" in the parent area). There is no deleting one chat: she can't, by design. */
  clear(): Promise<void>;
  close(): void;
}

export const DB_NAME = 'kid-llm';
const DB_VERSION = 1;
const CHATS = 'chats';

function result<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function finished(tx: IDBTransaction): Promise<void> {
  const failed = () => tx.error ?? new DOMException('The change was not saved', 'AbortError');
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(failed());
    tx.onabort = () => reject(failed());
  });
}

/** How long opening may take; a blocked open would otherwise wait for ever. */
export const OPEN_TIMEOUT_MS = 5_000;

function openDb(factory: IDBFactory, timeoutMs: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const open = factory.open(DB_NAME, DB_VERSION);
    // Once given up on, a connection that still arrives is closed, not left open with nobody holding it.
    let gaveUp = false;
    const timer = setTimeout(() => {
      gaveUp = true;
      reject(new DOMException('Opening the storage took too long', 'TimeoutError'));
    }, timeoutMs);
    open.onupgradeneeded = () => {
      open.result.createObjectStore(CHATS, { keyPath: 'id' });
    };
    // Another open tab holds an older version; it has to close first.
    open.onblocked = () => {
      clearTimeout(timer);
      gaveUp = true;
      reject(new DOMException('The storage is in use by another tab', 'InvalidStateError'));
    };
    open.onerror = () => {
      clearTimeout(timer);
      reject(open.error);
    };
    open.onsuccess = () => {
      clearTimeout(timer);
      const db = open.result;
      if (gaveUp) {
        db.close();
        return;
      }
      // A newer version of the app wants to upgrade: step aside instead of blocking it.
      db.onversionchange = () => db.close();
      resolve(db);
    };
  });
}

/** Opens (and on first use creates) the chat store. Rejects when the browser has no usable storage. */
export async function openChatStore(factory: IDBFactory = indexedDB, timeoutMs: number = OPEN_TIMEOUT_MS): Promise<ChatStore> {
  const db = await openDb(factory, timeoutMs);

  // `async`, so a closed database gives a rejected promise, never a thrown error.
  const read = async <T>(work: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> => result(work(db.transaction(CHATS, 'readonly').objectStore(CHATS)));
  // Resolves only once the change is really written, not just asked for.
  const write = async (work: (store: IDBObjectStore) => void): Promise<void> => {
    const tx = db.transaction(CHATS, 'readwrite');
    const done = finished(tx);
    work(tx.objectStore(CHATS));
    await done;
  };
  // What is read back is checked like anything from outside: a damaged or restored record can't break a screen or a call.
  const usable = (records: unknown[]): Chat[] => records.map(sanitizeChat).filter((chat): chat is Chat => chat !== null);

  const all = async () => usable(await read<unknown[]>((store) => store.getAll()));
  return {
    all,
    async list() {
      // One record at a time, keeping only its summary: the pictures inside the chats are
      // never all in memory together just to show the list.
      const summaries: ChatSummary[] = [];
      const tx = db.transaction(CHATS, 'readonly');
      const done = finished(tx);
      const walk = tx.objectStore(CHATS).openCursor();
      walk.onsuccess = () => {
        const cursor = walk.result;
        if (!cursor) return;
        const chat = sanitizeChat(cursor.value);
        if (chat) summaries.push(summaryOf(chat));
        cursor.continue();
      };
      await done;
      return summaries.sort((a, b) => b.updatedAt - a.updatedAt);
    },
    async get(id) {
      return sanitizeChat(await read<unknown>((store) => store.get(id))) ?? undefined;
    },
    // An incognito chat is never written, whoever asks (`incognito` on the chat, src/core/chat.ts).
    save: async (chat) => {
      if (chat.incognito !== true) await write((store) => store.put(chat));
    },
    async add(chat) {
      if (chat.incognito === true) return false;
      let free = false;
      // The check and the write share one transaction, so a save of the same chat can't slip in between.
      await write((store) => {
        const existing = store.getKey(chat.id);
        existing.onsuccess = () => {
          free = existing.result === undefined;
          if (free) store.put(chat);
        };
      });
      return free;
    },
    async update(chat) {
      if (chat.incognito === true) return false;
      let found = false;
      // The check and the write share one transaction, so a delete can't slip in between.
      await write((store) => {
        const existing = store.getKey(chat.id);
        existing.onsuccess = () => {
          found = existing.result !== undefined;
          if (found) store.put(chat);
        };
      });
      return found;
    },
    async rename(id, title) {
      let found = false;
      // Read and written in one transaction, so no other save can land in between.
      await write((store) => {
        const existing = store.get(id);
        existing.onsuccess = () => {
          const chat = sanitizeChat(existing.result);
          found = chat !== null;
          if (chat) store.put({ ...chat, title });
        };
      });
      return found;
    },
    async edit(id, change) {
      let written = false;
      // Read and written in one transaction; `change` runs inside it and must not wait for anything.
      await write((store) => {
        const existing = store.get(id);
        existing.onsuccess = () => {
          const chat = sanitizeChat(existing.result);
          const changed = chat ? change(chat) : null;
          if (changed) {
            store.put(changed);
            written = true;
          }
        };
      });
      return written;
    },
    clear: () => write((store) => store.clear()),
    close: () => db.close(),
  };
}

/**
 * Asks the browser not to delete this site's data when the phone runs low on space.
 * Safari also deletes a website's data after about a week without a visit unless the
 * app was added to the home screen; that is why the app asks to be installed.
 * Resolves with whether the data is now protected.
 */
export async function requestPersistence(storage: Pick<StorageManager, 'persist'> | undefined = navigator.storage): Promise<boolean> {
  try {
    return (await storage?.persist?.()) ?? false;
  } catch {
    return false;
  }
}
