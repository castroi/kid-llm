import { sanitizeMemory, type MemoryNotes } from '../core/memory';

/**
 * The memory notes (src/core/memory.ts), kept on the phone apart from the settings and the chats,
 * so the parent area's "save" (which writes back the settings it loaded) can't undo a note. Written
 * into a backup (src/core/backup.ts), and an imported backup's notes wait for a parent's approval.
 * Removed by "delete all" and by forgetting the setup.
 */
export const MEMORY_KEY = 'kid-llm.memory.v1';

type KeyValue = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const empty = (): MemoryNotes => ({ kid: [], parent: [], pending: [] });

/** The saved notes, checked; none when there are none or they can't be read. */
export function loadMemory(storage: KeyValue = localStorage): MemoryNotes {
  try {
    const saved = storage.getItem(MEMORY_KEY);
    return saved ? sanitizeMemory(JSON.parse(saved)) : empty();
  } catch {
    return empty();
  }
}

/** Saves the notes, checked first; removes the entry when there are none. False when the phone refused. */
export function saveMemory(notes: MemoryNotes, storage: KeyValue = localStorage): boolean {
  const kept = sanitizeMemory(notes);
  try {
    if (kept.kid.length + kept.parent.length + kept.pending.length === 0) storage.removeItem(MEMORY_KEY);
    else storage.setItem(MEMORY_KEY, JSON.stringify(kept));
    return true;
  } catch {
    return false;
  }
}

/** Removes every note ("delete all", forgetting the setup). False when the phone refused. */
export function clearMemory(storage: KeyValue = localStorage): boolean {
  try {
    storage.removeItem(MEMORY_KEY);
    return true;
  } catch {
    return false;
  }
}
