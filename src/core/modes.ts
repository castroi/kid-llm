/**
 * What she picks instead of a model. The parent decides which model is behind each
 * mode (parent area); she only ever sees these names.
 */
export type ModeId = 'chat' | 'search' | 'math' | 'draw' | 'tools';

export interface Mode {
  id: ModeId;
  name: string;
  /** One short line under the name, in her words. */
  description: string;
}

export const MODES: readonly Mode[] = [
  { id: 'chat', name: 'שיחה', description: 'לדבר על כל דבר' },
  { id: 'search', name: 'חיפוש', description: 'למצוא תשובות באינטרנט' },
  { id: 'math', name: 'חשבון', description: 'עזרה בתרגילים' },
  { id: 'draw', name: 'ציור', description: 'ליצור תמונה' },
  // Tools the parent turned on (packages/llm-providers/src/tools.ts), such as train and bus times.
  { id: 'tools', name: 'כלים', description: 'נסיעות ועוד' },
];

/**
 * The modes offered in a parent's own chat: the model picker sets the model and web search
 * there, so chat stands for every text mode, and search and maths are not offered apart.
 * Her use, and her chats opened in a parent's own use, keep every mode.
 */
export const PARENT_CHAT_MODES: readonly ModeId[] = ['chat', 'draw', 'tools'];

/** The modes to offer: all of them, or in a parent's own chat only those of `PARENT_CHAT_MODES`. */
export function modesFor(parentChat: boolean): readonly Mode[] {
  return parentChat ? MODES.filter((m) => PARENT_CHAT_MODES.includes(m.id)) : MODES;
}

/** She never has to choose before typing. */
export const DEFAULT_MODE: ModeId = 'chat';

/**
 * The modes that work today: all of them. A mode added to MODES before its provider call
 * exists is left out here; she then sees it marked "בקרוב" and can't pick it.
 */
export const READY_MODES: readonly ModeId[] = ['chat', 'search', 'math', 'draw', 'tools'];

export function isReady(mode: ModeId): boolean {
  return READY_MODES.includes(mode);
}

export function modeName(mode: ModeId): string {
  return MODES.find((m) => m.id === mode)?.name ?? '';
}
