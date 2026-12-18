// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { MAX_CANDIDATES, MAX_RECEIPT_CHARS, MAX_RECEIPT_LINES, newRequestId, receiptFields, receiptIsForCall, receiptReader, sanitizeReceipt, type PpqReceipt } from './ppqReceipt';

/** The example in PayPerQ's README ("Attested routing receipts"), with a made-up request id. */
const EXAMPLE = {
  v: 3,
  request_id: '3f9c0a1b',
  request_id_source: 'client',
  issued_at: '2026-09-29T16:18:52.505Z',
  requested_model: 'anthropic/claude-sonnet-5',
  resolved_model: 'anthropic/claude-sonnet-5',
  upstream: 'api.anthropic.com',
  upstream_model: 'claude-sonnet-5',
  served_model: 'claude-sonnet-5-20260101',
  route: 'direct',
  provider: 'anthropic',
  upstream_status: 200,
  served_status: 200,
  skipped: [],
  failed: [],
  upstream_selects_provider: false,
};

/** What the stream reader hands over: the text after the comment's colon. */
const receiptLine = (receipt: unknown) => ` ppq-routing-receipt ${JSON.stringify(receipt)}`;
const SIG_LINE = ' ppq-routing-receipt-sig {"alg":"ECDSA-SHA256","over":"receipt_json_utf8","sig":"MEUCIQ"}';

function read(...comments: string[]): PpqReceipt[] {
  const seen: PpqReceipt[] = [];
  const reader = receiptReader((receipt) => seen.push(receipt));
  for (const comment of comments) reader(comment);
  return seen;
}

describe("PayPerQ's routing receipt", () => {
  it('reads the receipt as PayPerQ writes it, every field by its own name, and then its signature line', () => {
    const seen = read(' PPQ.AI PROCESSING', receiptLine(EXAMPLE), SIG_LINE);
    expect(seen).toEqual([
      { fields: EXAMPLE, signatureSent: false },
      { fields: EXAMPLE, signatureSent: true },
    ]);
  });

  it('a receipt with no signature line stays unsigned', () => {
    expect(read(receiptLine(EXAMPLE))).toEqual([{ fields: EXAMPLE, signatureSent: false }]);
  });

  it('without the call’s own id keeps the first receipt, and a signature line only straight after it', () => {
    expect(read(SIG_LINE)).toEqual([]);
    const seen = read(receiptLine(EXAMPLE), SIG_LINE, receiptLine({ ...EXAMPLE, upstream: 'evil.example' }), SIG_LINE);
    expect(seen.map((r) => [r.fields.upstream, r.signatureSent])).toEqual([
      ['api.anthropic.com', false],
      ['api.anthropic.com', true],
    ]);
    // A signature line after another receipt line is not this receipt's.
    expect(read(receiptLine(EXAMPLE), receiptLine({ ...EXAMPLE, upstream: 'evil.example' }), SIG_LINE).map((r) => r.signatureSent)).toEqual([false]);
  });

  it("prefers the receipt that carries back the call's own id over one the provider's lines put first", () => {
    const id = 'feedfacefeedfacefeedfacefeedface';
    const seen: PpqReceipt[] = [];
    const reader = receiptReader((receipt) => seen.push(receipt), id);
    const fake = receiptLine({ ...EXAMPLE, upstream: 'evil.example', request_id: 'made-up', request_id_source: 'client' });
    const real = receiptLine({ ...EXAMPLE, request_id: id, request_id_source: 'client' });
    for (const line of [fake, SIG_LINE, real, SIG_LINE, receiptLine({ ...EXAMPLE, upstream: 'late.example', request_id: id, request_id_source: 'client' }), SIG_LINE]) reader(line);
    expect(seen.map((r) => [r.fields.upstream, r.signatureSent, receiptIsForCall(r)])).toEqual([
      ['evil.example', false, false],
      ['evil.example', true, false],
      ['api.anthropic.com', false, true],
      ['api.anthropic.com', true, true],
    ]);
  });

  it('reads at most MAX_RECEIPT_LINES receipt lines in a call, besides one holding the call’s id', () => {
    const id = 'feedfacefeedfacefeedfacefeedface';
    const seen: PpqReceipt[] = [];
    const reader = receiptReader((receipt) => seen.push(receipt), id);
    for (let i = 0; i < MAX_RECEIPT_LINES; i++) reader(' ppq-routing-receipt {not json');
    reader(receiptLine({ ...EXAMPLE, upstream: 'late.example' }));
    expect(seen).toEqual([]);
    // The provider's lines can't use up the count: one holding the call's id is still read.
    reader(receiptLine({ ...EXAMPLE, request_id: id, request_id_source: 'client' }));
    expect(seen.map((r) => [r.fields.upstream, receiptIsForCall(r)])).toEqual([['api.anthropic.com', true]]);
  });

  it('ignores other comments, lines that are not JSON, a JSON that is not a receipt, and a line far too long', () => {
    expect(read(' PPQ.AI PROCESSING', ' ppq-routing-receipt {not json', ' ppq-routing-receipt [1,2]')).toEqual([]);
    expect(read(receiptLine({ ...EXAMPLE, v: 'three' }))).toEqual([]);
    expect(read(receiptLine({ ...EXAMPLE, padding: 'x'.repeat(MAX_RECEIPT_CHARS) }))).toEqual([]);
    // A line that can't be read blocks nothing: the next readable one is taken.
    expect(read(' ppq-routing-receipt {not json', receiptLine(EXAMPLE))).toEqual([{ fields: EXAMPLE, signatureSent: false }]);
  });

  it('keeps only the fields it knows, each only in its shape; anything else is null, never shown as given', () => {
    const fields = receiptFields({
      ...EXAMPLE,
      extra: 'dropped',
      request_id: 'x'.repeat(129),
      request_id_source: 'someone',
      issued_at: 'yesterday',
      upstream: '<img src=x onerror=alert(1)>‮',
      served_model: 'שם',
      route: 7,
      upstream_status: 99,
      served_status: 200.5,
      upstream_selects_provider: 'false',
    })!;
    expect(fields).not.toHaveProperty('extra');
    expect(fields).toMatchObject({ request_id: null, request_id_source: null, issued_at: null, upstream: null, served_model: null, route: null, upstream_status: null, served_status: null, upstream_selects_provider: null });
    expect(fields.requested_model).toBe('anthropic/claude-sonnet-5');
  });

  it('keeps at most 8 skipped and 8 failed candidates, each with only its own fields', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({ provider: `p${i}`, reason: 'upstream_not_bound_to_family', field: 'model', status: 503, extra: 'x' }));
    const fields = receiptFields({ ...EXAMPLE, skipped: many, failed: [{ provider: 'openrouter', status: 429 }, 'not an object', { provider: 5, status: 'x' }] })!;
    expect(fields.skipped).toHaveLength(MAX_CANDIDATES);
    expect(fields.skipped[0]).toEqual({ provider: 'p0', reason: 'upstream_not_bound_to_family', field: 'model', status: 503 });
    expect(fields.failed).toEqual([{ provider: 'openrouter', status: 429 }, { provider: null }]);
  });

  it('a kept receipt is checked again when it is read back, like anything stored', () => {
    const kept: PpqReceipt = { fields: receiptFields(EXAMPLE)!, signatureSent: true };
    expect(sanitizeReceipt(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
    expect(sanitizeReceipt({ fields: { ...EXAMPLE, upstream: '<b>' }, signatureSent: 'yes' })).toEqual({ fields: { ...kept.fields, upstream: null }, signatureSent: false });
    for (const bad of [null, 'receipt', [], { fields: null }, { fields: { v: 0 } }]) expect(sanitizeReceipt(bad)).toBeNull();
  });

  it('keeps the id the call was sent with, and tells whether the enclave wrote it back as the app’s', () => {
    const id = newRequestId();
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    expect(newRequestId()).not.toBe(id);
    const seen: PpqReceipt[] = [];
    receiptReader((receipt) => seen.push(receipt), id)(receiptLine({ ...EXAMPLE, request_id: id, request_id_source: 'client' }));
    expect(seen[0].sentRequestId).toBe(id);
    expect(receiptIsForCall(seen[0])).toBe(true);
    expect(receiptIsForCall({ ...seen[0], fields: { ...seen[0].fields, request_id_source: 'enclave' } })).toBe(false);
    expect(receiptIsForCall({ ...seen[0], fields: { ...seen[0].fields, request_id: 'other' } })).toBe(false);
    expect(receiptIsForCall({ fields: seen[0].fields, signatureSent: false })).toBe(false);
  });

  it('reads back a kept id only in the shape PayPerQ takes', () => {
    const fields = receiptFields(EXAMPLE)!;
    expect(sanitizeReceipt({ fields, signatureSent: false, sentRequestId: 'abc-1.2_3' })).toEqual({ fields, signatureSent: false, sentRequestId: 'abc-1.2_3' });
    for (const bad of ['', 'a b', '<b>', 'x'.repeat(65), 7]) expect(sanitizeReceipt({ fields, signatureSent: false, sentRequestId: bad })).toEqual({ fields, signatureSent: false });
  });

  it('calls back only when it has something', () => {
    const onReceipt = vi.fn();
    const reader = receiptReader(onReceipt);
    reader(' PPQ.AI PROCESSING');
    reader('');
    expect(onReceipt).not.toHaveBeenCalled();
  });
});
