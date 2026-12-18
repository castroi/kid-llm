import { AI_PROVIDERS, type AiProviderId } from '@castroi/llm-providers';
import { isModelId } from '@castroi/llm-providers';

/**
 * The models a parent starred in the model picker of a parent's own chat, for each provider apart
 * (a model's name belongs to one provider). Starred models are shown first in that provider's list.
 * Only names: a star picks nothing and carries no tag, so a call never reads it. Kept on the phone
 * apart from the settings (so the parent area's "save" can't undo a newer star), never in a backup
 * (a backup reads only the chat store), and removed by forgetting the setup.
 */
export const STARRED_MODELS_KEY = 'kid-llm.starredModels.v1';

/** Half of the models the picker shows, so starred models never crowd out the rest; a longer list kept on the phone is cut here. */
export const MAX_STARRED_PER_PROVIDER = 20;

export type StarredModels = Readonly<Record<AiProviderId, readonly string[]>>;

type KeyValue = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const PROVIDERS = Object.keys(AI_PROVIDERS) as AiProviderId[];

/** The stars as they may be kept: for each provider, model names only, each once, at most `MAX_STARRED_PER_PROVIDER`. */
function checked(raw: unknown): StarredModels {
  const value = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  return Object.fromEntries(
    PROVIDERS.map((id) => {
      const list = Array.isArray(value[id]) ? (value[id] as unknown[]) : [];
      return [id, [...new Set(list.filter(isModelId))].slice(0, MAX_STARRED_PER_PROVIDER)];
    }),
  ) as Record<AiProviderId, string[]>;
}

/** The saved stars, checked; none when there are none or they can't be read. */
export function loadStarredModels(storage: KeyValue = localStorage): StarredModels {
  try {
    const saved = storage.getItem(STARRED_MODELS_KEY);
    return checked(saved ? JSON.parse(saved) : null);
  } catch {
    return checked(null);
  }
}

/** Saves the stars, checked first; removes the entry when there are none. If the phone refuses, the stars last until the app closes. */
export function saveStarredModels(starred: StarredModels, storage: KeyValue = localStorage): void {
  const kept = checked(starred);
  try {
    if (PROVIDERS.every((id) => kept[id].length === 0)) storage.removeItem(STARRED_MODELS_KEY);
    else storage.setItem(STARRED_MODELS_KEY, JSON.stringify(kept));
  } catch {
    // Not saved; nothing else depends on it.
  }
}

/** The stars with `model` of `provider` starred or not. A new star goes last; past the limit it is not added. */
export function withStar(starred: StarredModels, provider: AiProviderId, model: string, on: boolean): StarredModels {
  const list = starred[provider].filter((id) => id !== model);
  const next = on && isModelId(model) && list.length < MAX_STARRED_PER_PROVIDER ? [...list, model] : list;
  return { ...starred, [provider]: next };
}

/** The models with the starred ones first, in the list's own order, then the rest in the list's own order. */
export function starredFirst<T extends { id: string }>(models: readonly T[], starred: readonly string[]): T[] {
  if (starred.length === 0) return [...models];
  const stars = new Set(starred);
  return [...models.filter((m) => stars.has(m.id)), ...models.filter((m) => !stars.has(m.id))];
}
