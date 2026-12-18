import type { AiProviderId } from '@castroi/llm-providers';
import type { ModelInfo } from '@castroi/llm-providers';

/** One provider's list of models, as the model picker of a parent's own chat last got it. */
export interface ModelList {
  /** The newest list that came, cleaned (packages/llm-providers/src/models.ts); null before any came. */
  readonly models: readonly ModelInfo[] | null;
  /** A request for it is on its way. */
  readonly loading: boolean;
  /** The newest request failed; `models` is then the one before, if any. */
  readonly failed: boolean;
  /** The number of the request that ended last (see `asked`); 0 before any ended. */
  readonly from: number;
}

export interface ModelLists {
  readonly venice: ModelList;
  readonly payperq: ModelList;
  /** How many times the lists were forgotten (`clear`): a picker open then asks again. */
  readonly cleared: number;
}

/**
 * The providers' lists of models, kept in memory for the model picker so it opens with them
 * instead of loading again: never written anywhere, gone when the app closes, and thrown away
 * (`clear`) when the app changes hands, the parent area closes, or another tab changes the settings.
 * Read with `useSyncExternalStore`.
 */
export interface ModelListCache {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => ModelLists;
  /** The number of the newest request made so far: a list `from` a greater one was asked for after this. */
  asked: () => number;
  /** Asks for the provider's list again; a request for it still on its way is stopped and what it brings is not kept. */
  refresh: (provider: AiProviderId) => void;
  /** Forgets every list and stops the requests on their way: what they bring is not kept. */
  clear: () => void;
}

const EMPTY: ModelList = { models: null, loading: false, failed: false, from: 0 };

/**
 * Makes an empty cache. Each app (and each test) makes its own: nothing is shared between them.
 * `allowed` is asked before every request and when one ends: only while it says yes (the saved
 * settings say a parent's own use) is a list asked for or kept, whatever order the screen renders in.
 */
export function createModelListCache(listModels: (provider: AiProviderId, signal: AbortSignal) => Promise<ModelInfo[]>, allowed: () => boolean = () => true): ModelListCache {
  let lists: ModelLists = { venice: EMPTY, payperq: EMPTY, cleared: 0 };
  // Every request has a number, counted up and never reused, also across `clear`.
  let count = 0;
  const inFlight = new Map<AiProviderId, AbortController>();
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const set = (provider: AiProviderId, next: ModelList) => {
    lists = { ...lists, [provider]: next };
    tell();
  };

  return {
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getSnapshot: () => lists,
    asked: () => count,
    refresh: (provider) => {
      if (!allowed()) return;
      inFlight.get(provider)?.abort();
      const controller = new AbortController();
      inFlight.set(provider, controller);
      count += 1;
      const number = count;
      set(provider, { ...lists[provider], loading: true });
      const end = (models: readonly ModelInfo[] | null) => {
        // Only the newest request of this provider, and none made before a `clear`, brings anything in.
        if (inFlight.get(provider) !== controller) return;
        inFlight.delete(provider);
        if (!allowed()) {
          set(provider, EMPTY);
          return;
        }
        set(provider, { models: models ?? lists[provider].models, loading: false, failed: models === null, from: number });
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
      for (const controller of inFlight.values()) controller.abort();
      inFlight.clear();
      lists = { venice: EMPTY, payperq: EMPTY, cleared: lists.cleared + 1 };
      tell();
    },
  };
}
