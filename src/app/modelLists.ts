import type { AiProviderId } from '../ai/catalog';
import type { ModelInfo } from '../ai/models';

/** One provider's list of models, as the model picker of a parent's own chat last got it. */
export interface ModelList {
  /** The newest list that came, cleaned (src/ai/models.ts); null before any came. */
  readonly models: readonly ModelInfo[] | null;
  /** A request for it is on its way. */
  readonly loading: boolean;
  /** The newest request failed; `models` is then the one before, if any. */
  readonly failed: boolean;
  /** A count of the requests that ended, of any provider, when this one's last ended: it only grows. */
  readonly done: number;
}

export type ModelLists = Readonly<Record<AiProviderId, ModelList>>;

/**
 * The providers' lists of models, kept in memory for the model picker so it opens with them
 * instead of loading again: never written anywhere, gone when the app closes, and thrown away
 * (`clear`) when the app changes hands or the parent area closes. Read with `useSyncExternalStore`.
 */
export interface ModelListCache {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ModelLists;
  /** Asks for the provider's list again, unless a request for it is already on its way. */
  refresh: (provider: AiProviderId) => void;
  /** Forgets every list and stops the requests on their way: what they bring is not kept. */
  clear: () => void;
}

/** Makes an empty cache. Each app (and each test) makes its own: nothing is shared between them. */
export function createModelListCache(listModels: (provider: AiProviderId, signal: AbortSignal) => Promise<ModelInfo[]>): ModelListCache {
  let ended = 0;
  const empty = (): ModelList => ({ models: null, loading: false, failed: false, done: ended });
  let lists: ModelLists = { venice: empty(), payperq: empty() };
  // Raised by `clear`: a request made before it brings nothing in.
  let generation = 0;
  const inFlight = new Map<AiProviderId, AbortController>();
  const listeners = new Set<() => void>();
  const set = (provider: AiProviderId, next: ModelList) => {
    lists = { ...lists, [provider]: next };
    for (const listener of listeners) listener();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => lists,
    refresh: (provider) => {
      if (inFlight.has(provider)) return;
      const controller = new AbortController();
      inFlight.set(provider, controller);
      const mine = generation;
      set(provider, { ...lists[provider], loading: true });
      const end = (models: readonly ModelInfo[] | null) => {
        if (mine !== generation) return;
        inFlight.delete(provider);
        ended += 1;
        set(provider, { models: models ?? lists[provider].models, loading: false, failed: models === null, done: ended });
      };
      let request: Promise<ModelInfo[]>;
      try {
        request = listModels(provider, controller.signal);
      } catch (err) {
        request = Promise.reject(err);
      }
      request.then(end, () => end(null));
    },
    clear: () => {
      generation += 1;
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      lists = { venice: empty(), payperq: empty() };
      for (const listener of listeners) listener();
    },
  };
}
