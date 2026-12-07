import { describe, expect, it, vi } from 'vitest';
import type { ModelInfo } from '../ai/models';
import { createModelListCache } from './modelLists';

function model(id: string): ModelInfo {
  return { id, name: id, kind: 'text', privacy: null, uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null };
}

/** A request the test answers when it wants. */
function deferred() {
  let resolve: (models: ModelInfo[]) => void = () => undefined;
  let reject: (err: unknown) => void = () => undefined;
  const promise = new Promise<ModelInfo[]>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

describe('the model list cache', () => {
  it('starts empty, keeps a list that came, and tells its listeners', async () => {
    const cache = createModelListCache(async () => [model('a')]);
    const listener = vi.fn();
    cache.subscribe(listener);
    expect(cache.getSnapshot().venice).toEqual({ models: null, loading: false, failed: false, done: 0 });
    cache.refresh('venice');
    expect(cache.getSnapshot().venice.loading).toBe(true);
    await settle();
    expect(cache.getSnapshot().venice).toEqual({ models: [model('a')], loading: false, failed: false, done: 1 });
    expect(cache.getSnapshot().payperq.models).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('gives the same snapshot until something changes, as useSyncExternalStore needs', async () => {
    const cache = createModelListCache(async () => [model('a')]);
    const first = cache.getSnapshot();
    expect(cache.getSnapshot()).toBe(first);
    cache.refresh('payperq');
    expect(cache.getSnapshot()).not.toBe(first);
  });

  it('asks only once while a request for that provider is on its way', async () => {
    const pending = deferred();
    const listModels = vi.fn(() => pending.promise);
    const cache = createModelListCache(listModels);
    cache.refresh('venice');
    cache.refresh('venice');
    expect(listModels).toHaveBeenCalledTimes(1);
    cache.refresh('payperq');
    expect(listModels).toHaveBeenCalledTimes(2);
    pending.resolve([model('a')]);
    await settle();
    cache.refresh('venice');
    expect(listModels).toHaveBeenCalledTimes(3);
  });

  it('keeps the list before when a new request fails, and says it failed', async () => {
    let fail = false;
    const cache = createModelListCache(async () => {
      if (fail) throw new Error('offline');
      return [model('a')];
    });
    cache.refresh('venice');
    await settle();
    fail = true;
    cache.refresh('venice');
    await settle();
    expect(cache.getSnapshot().venice).toEqual({ models: [model('a')], loading: false, failed: true, done: 2 });
  });

  it('counts a request that throws at once as failed', async () => {
    const cache = createModelListCache(() => {
      throw new Error('no');
    });
    cache.refresh('venice');
    await settle();
    expect(cache.getSnapshot().venice).toMatchObject({ models: null, failed: true });
  });

  it('forgets every list on clear, stops the requests on their way, and keeps nothing they bring', async () => {
    const pending = deferred();
    const signals: AbortSignal[] = [];
    const cache = createModelListCache(async (provider, signal) => {
      signals.push(signal);
      return provider === 'venice' ? [model('a')] : pending.promise;
    });
    cache.refresh('venice');
    cache.refresh('payperq');
    await settle();
    const doneBefore = cache.getSnapshot().venice.done;
    cache.clear();
    expect(signals[1].aborted).toBe(true);
    expect(cache.getSnapshot().venice.models).toBeNull();
    expect(cache.getSnapshot().payperq.models).toBeNull();
    // The count only grows, so an opening before the clear never takes a list as new.
    expect(cache.getSnapshot().venice.done).toBe(doneBefore);
    pending.resolve([model('late')]);
    await settle();
    expect(cache.getSnapshot().payperq).toMatchObject({ models: null, loading: false });
    // After a clear it can be asked again at once.
    cache.refresh('payperq');
    expect(cache.getSnapshot().payperq.loading).toBe(true);
  });

  it('stops telling a listener that unsubscribed', async () => {
    const cache = createModelListCache(async () => []);
    const listener = vi.fn();
    const stop = cache.subscribe(listener);
    stop();
    cache.refresh('venice');
    cache.clear();
    expect(listener).not.toHaveBeenCalled();
  });
});
