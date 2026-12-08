import { sanitizeDrawPick, sanitizePick, type DrawPick, type ParentPick } from '../core/chat';

/**
 * The last picks of model a parent made in their own chats: one for the text modes and tools
 * (`pick`), one for drawing (`drawPick`). A new parent's own chat starts with them; a chat that
 * exists keeps its own. Kept on the phone apart from the settings, so the parent area's "save"
 * (which writes back the settings it loaded) can't undo a newer pick. Never in a backup (a backup
 * reads only the chat store), removed by "delete all" and by forgetting the setup, and read only
 * for a parent's own chat in a parent's own use: `callFor` ignores any pick anywhere else.
 */
export const LAST_PICKS_KEY = 'kid-llm.lastPicks.v1';

export interface LastPicks {
  pick?: ParentPick;
  drawPick?: DrawPick;
}

type KeyValue = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The saved last picks, each checked like a chat's own; none when there are none or they can't be read. */
export function loadLastPicks(storage: KeyValue = localStorage): LastPicks {
  try {
    const saved = storage.getItem(LAST_PICKS_KEY);
    if (!saved) return {};
    const value: unknown = JSON.parse(saved);
    if (!value || typeof value !== 'object') return {};
    const { pick, drawPick } = value as Record<string, unknown>;
    const text = sanitizePick(pick);
    const draw = sanitizeDrawPick(drawPick);
    return { ...(text ? { pick: text } : {}), ...(draw ? { drawPick: draw } : {}) };
  } catch {
    return {};
  }
}

/** Saves the last picks, checked first; removes the entry when there are none. If the phone refuses, nothing else depends on it. */
export function saveLastPicks(picks: LastPicks, storage: KeyValue = localStorage): void {
  const text = sanitizePick(picks.pick);
  const draw = sanitizeDrawPick(picks.drawPick);
  try {
    if (!text && !draw) storage.removeItem(LAST_PICKS_KEY);
    else storage.setItem(LAST_PICKS_KEY, JSON.stringify({ ...(text ? { pick: text } : {}), ...(draw ? { drawPick: draw } : {}) }));
  } catch {
    // Not saved: the next new chat starts with the parent area's models.
  }
}

/** Removes the last picks ("delete all", forgetting the setup). False when the phone refused. */
export function clearLastPicks(storage: KeyValue = localStorage): boolean {
  try {
    storage.removeItem(LAST_PICKS_KEY);
    return true;
  } catch {
    return false;
  }
}
