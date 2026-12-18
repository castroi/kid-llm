// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { AiError, checkEnclave, type FetchLike } from './providers';

const DETAIL = '400 your message "שלום, קוראים לי נועה" was refused';

describe("an AiError's detail is read only on purpose", () => {
  it('stays out of JSON, a spread, its fields, its message and its stack', () => {
    const err = new AiError('bad-request', DETAIL);
    expect(JSON.stringify(err)).toBe('{"name":"AiError","reason":"bad-request"}');
    expect(JSON.stringify({ error: err })).not.toContain('נועה');
    expect(JSON.stringify({ ...err })).not.toContain('נועה');
    expect(Object.keys(err)).not.toContain('detail');
    expect(Reflect.ownKeys(err)).not.toContain('detail');
    expect(Object.values(err)).not.toContain(DETAIL);
    expect(err.message).toBe('bad-request');
    expect(String(err)).toBe('AiError: bad-request');
    expect(err.stack ?? '').not.toContain('נועה');
    expect(err.revealDetail()).toBe(DETAIL);
  });

  it('has an empty detail when none was given', () => {
    expect(new AiError('network').revealDetail()).toBe('');
  });

  it("stays out of a Venice enclave report written as JSON, and the panel can still read it", async () => {
    const fetch: FetchLike = () => Promise.resolve(new Response(JSON.stringify({ error: 'attestation refused for this account' }), { status: 403 }));
    const report = await checkEnclave({ model: 'e2ee-model', apiKey: 'sk-test', signal: new AbortController().signal, fetch });
    expect(report.failed?.reason).toBe('unauthorized');
    expect(report.failed?.error.revealDetail()).toContain('attestation refused for this account');
    expect(JSON.stringify(report)).not.toContain('attestation refused');
  });
});
