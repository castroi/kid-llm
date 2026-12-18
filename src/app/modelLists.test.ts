import { describe, expect, it, vi } from 'vitest';
import type { ModelInfo } from '../../packages/llm-providers/src/models';
import { createModelListCache } from './modelLists';

function model(id: string): ModelInfo {
  return { id, name: id, kind: 'text', privacy: null, uncensored: false, tee: false, e2ee: false, webSearch: false, vision: false, functionCalling: false, maxImages: 1, price: null };
}

/** A request the test answers when it wants. */
function deferred() {
  let resolve: (models: ModelInfo[]) => void = () => undefined;
  const promise = new Promise<ModelInfo[]>((yes) => {
    resolve = yes;
  });
  return { promise, resolve };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

describe('the model list cache', () => {
  it('starts empty, keeps a list that came, and tells its listeners', async () => {
    const cache = createModelListCache(async () => [model('a')]);
    const listener = vi.fn();
    cache.subscribe(listener);
    expect(cache.getSnapshot()).toEqual({ venice: { models: null, loading: false, failed: false, from: 0 }, payperq: { models: null, loading: false, failed: false, from: 0 }, cleared: 0 });
    expect(cache.asked()).toBe(0);
    cache.refresh('venice');
    expect(cache.asked()).toBe(1);
    expect(cache.getSnapshot().venice.loading).toBe(true);
    await settle();
    expect(cache.getSnapshot().venice).toEqual({ models: [model('a')], loading: false, failed: false, from: 1 });
    expect(cache.getSnapshot().payperq.models).toBeNull();
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it('gives the same snapshot until something changes, as useSyncExternalStore needs', () => {
    const cache = createModelListCache(async () => [model('a')]);
    const first = cache.getSnapshot();
    expect(cache.getSnapshot()).toBe(first);
    cache.refresh('payperq');
    expect(cache.getSnapshot()).not.toBe(first);
  });

  it('stops a request still on its way when asked again, and keeps nothing it brings', async () => {
    const older = deferred();
    const newer = deferred();
    const signals: AbortSignal[] = [];
    const answers = [older.promise, newer.promise];
    const cache = createModelListCache((_, signal) => {
      signals.push(signal);
      return answers[signals.length - 1];
    });
    cache.refresh('venice');
    cache.refresh('venice');
    expect(signals[0].aborted).toBe(true);
    expect(signals[1].aborted).toBe(false);
    older.resolve([model('old')]);
    await settle();
    expect(cache.getSnapshot().venice).toMatchObject({ models: null, loading: true });
    newer.resolve([model('new')]);
    await settle();
    expect(cache.getSnapshot().venice).toEqual({ models: [model('new')], loading: false, failed: false, from: 2 });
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
    expect(cache.getSnapshot().venice).toEqual({ models: [model('a')], loading: false, failed: true, from: 2 });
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
    cache.clear();
    expect(signals[1].aborted).toBe(true);
    expect(cache.getSnapshot()).toMatchObject({ venice: { models: null }, payperq: { models: null }, cleared: 1 });
    // Request numbers go on counting, so a picker opened before the clear never takes an older list as its own.
    expect(cache.asked()).toBe(2);
    pending.resolve([model('late')]);
    await settle();
    expect(cache.getSnapshot().payperq).toMatchObject({ models: null, loading: false });
    cache.refresh('payperq');
    expect(cache.asked()).toBe(3);
    expect(cache.getSnapshot().payperq.loading).toBe(true);
  });

  it("asks for nothing, and keeps nothing that comes, while it isn't allowed (the phone is hers)", async () => {
    let allowed = false;
    const pending = deferred();
    const listModels = vi.fn(() => pending.promise);
    const cache = createModelListCache(listModels, () => allowed);
    cache.refresh('venice');
    expect(listModels).not.toHaveBeenCalled();
    expect(cache.getSnapshot().venice.loading).toBe(false);
    allowed = true;
    cache.refresh('venice');
    expect(listModels).toHaveBeenCalledTimes(1);
    // The phone changed hands while the request was on its way.
    allowed = false;
    pending.resolve([model('a')]);
    await settle();
    expect(cache.getSnapshot().venice).toEqual({ models: null, loading: false, failed: false, from: 0 });
  });

  it('stops telling a listener that unsubscribed', () => {
    const cache = createModelListCache(async () => []);
    const listener = vi.fn();
    const stop = cache.subscribe(listener);
    stop();
    cache.refresh('venice');
    cache.clear();
    expect(listener).not.toHaveBeenCalled();
  });
});
