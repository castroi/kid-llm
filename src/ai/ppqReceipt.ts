/**
 * PayPerQ's routing receipt: what PayPerQ says about where a chat call went.
 *
 * PayPerQ's enclave puts it in every streamed chat answer, as an SSE comment line before the
 * first data line, often followed by a second comment line with a signature over it:
 *   : ppq-routing-receipt {"v":3,"request_id":…,"requested_model":…,"upstream":…,…}
 *   : ppq-routing-receipt-sig {"alg":"ECDSA-SHA256","over":"receipt_json_utf8","sig":"…"}
 * Format: github.com/PayPerQ/ppq-enclave-proxy, README "Attested routing receipts", and
 * enclave/src/receipt.mjs (`buildReceipt`).
 *
 * The app does not check the signature. Every PayPerQ answer comes sealed by the enclave the
 * app checked before the call (EHBP), but the enclave also passes the provider's own comment
 * lines on inside the seal, so the seal alone doesn't say who wrote a receipt line. Each call
 * sends a fresh random `x-request-id`, which the enclave gives its own backend and no provider,
 * and writes back as `request_id` with `request_id_source` "client": kept here as
 * `sentRequestId`. A sealed receipt carrying it back is, by PayPerQ's code, the enclave's and
 * this call's (`receiptIsForCall`); the reader prefers it to any other. Only the fields named below are kept, each only in the shape PayPerQ's code
 * writes it, so text from the stream can't become anything else on the screen. Nothing of it is
 * ever sent anywhere.
 */

/** The first line PayPerQ writes, after the colon of an SSE comment. */
export const RECEIPT_LINE = 'ppq-routing-receipt ';
/** The signature line that may follow it. */
export const RECEIPT_SIG_LINE = 'ppq-routing-receipt-sig ';
/** Far longer than any receipt PayPerQ writes; a longer line is not read. */
export const MAX_RECEIPT_CHARS = 8 * 1024;
/** PayPerQ lists at most 8 skipped and 8 failed candidates. */
export const MAX_CANDIDATES = 8;

/** A request id as PayPerQ's enclave takes it from a caller (trace.mjs `clientRequestId`). */
const REQUEST_ID = /^[A-Za-z0-9._-]{1,64}$/;

/** A fresh, random id for one call (`x-request-id`): 16 random bytes as hex, nothing about her. */
export function newRequestId(): string {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** A candidate PayPerQ says it skipped before trying it, or tried and that failed. */
export interface ReceiptCandidate {
  provider: string | null;
  reason?: string;
  field?: string;
  status?: number;
}

/** The receipt's fields, by PayPerQ's own names, as PayPerQ wrote them; null where a field was missing or not in its shape. */
export interface ReceiptFields {
  v: number;
  request_id: string | null;
  request_id_source: 'client' | 'enclave' | null;
  issued_at: string | null;
  requested_model: string | null;
  resolved_model: string | null;
  upstream: string | null;
  upstream_model: string | null;
  served_model: string | null;
  route: string | null;
  provider: string | null;
  upstream_status: number | null;
  served_status: number | null;
  skipped: ReceiptCandidate[];
  failed: ReceiptCandidate[];
  upstream_selects_provider: boolean | null;
}

/** A receipt as kept with an answer. */
export interface PpqReceipt {
  fields: ReceiptFields;
  /** A signature line came after the receipt. The app does not check it. */
  signatureSent: boolean;
  /** The `x-request-id` the app sent with the call the receipt came with; missing on receipts kept before there was one. */
  sentRequestId?: string;
}

/** The receipt was written for the call the app sent it with: the enclave wrote back the app's own random id. */
export function receiptIsForCall(receipt: PpqReceipt): boolean {
  return receipt.sentRequestId !== undefined && receipt.fields.request_id_source === 'client' && receipt.fields.request_id === receipt.sentRequestId;
}

/**
 * Ids, model names, host names and reasons: the characters PayPerQ's own model-id rule allows
 * (`SERVED_MODEL_RE` in receipt.mjs, plus "+"), no spaces, at most 128. Anything else is null.
 */
const TEXT = /^[A-Za-z0-9._:/@~+-]{1,128}$/;
/** What `issued_at` is in PayPerQ's code: `Date.toISOString()`. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

const text = (value: unknown): string | null => (typeof value === 'string' && TEXT.test(value) ? value : null);
const status = (value: unknown): number | null => (typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599 ? value : null);
const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function candidates(value: unknown): ReceiptCandidate[] {
  if (!Array.isArray(value)) return [];
  return value
    .slice(0, MAX_CANDIDATES)
    .filter(isObject)
    .map((item) => {
      const reason = text(item.reason);
      const field = text(item.field);
      const code = status(item.status);
      return { provider: text(item.provider), ...(reason ? { reason } : {}), ...(field ? { field } : {}), ...(code !== null ? { status: code } : {}) };
    });
}

/**
 * The receipt's fields, kept only in their shape; null for anything that isn't a receipt
 * (not an object, or no version number).
 */
export function receiptFields(raw: unknown): ReceiptFields | null {
  if (!isObject(raw) || typeof raw.v !== 'number' || !Number.isInteger(raw.v) || raw.v < 1 || raw.v > 99) return null;
  const source = raw.request_id_source;
  return {
    v: raw.v,
    request_id: text(raw.request_id),
    request_id_source: source === 'client' || source === 'enclave' ? source : null,
    issued_at: typeof raw.issued_at === 'string' && ISO_TIME.test(raw.issued_at) ? raw.issued_at : null,
    requested_model: text(raw.requested_model),
    resolved_model: text(raw.resolved_model),
    upstream: text(raw.upstream),
    upstream_model: text(raw.upstream_model),
    served_model: text(raw.served_model),
    route: text(raw.route),
    provider: text(raw.provider),
    upstream_status: status(raw.upstream_status),
    served_status: status(raw.served_status),
    skipped: candidates(raw.skipped),
    failed: candidates(raw.failed),
    upstream_selects_provider: typeof raw.upstream_selects_provider === 'boolean' ? raw.upstream_selects_provider : null,
  };
}

/** A receipt as kept with an answer, checked again when it is read back (sanitizeChat); null when it isn't one. */
export function sanitizeReceipt(raw: unknown): PpqReceipt | null {
  if (!isObject(raw)) return null;
  const fields = receiptFields(raw.fields);
  if (!fields) return null;
  const sentRequestId = typeof raw.sentRequestId === 'string' && REQUEST_ID.test(raw.sentRequestId) ? raw.sentRequestId : undefined;
  return { fields, signatureSent: raw.signatureSent === true, ...(sentRequestId ? { sentRequestId } : {}) };
}

/** Receipt lines read in one call at most, besides those holding the call's own id; any after are passed over. */
export const MAX_RECEIPT_LINES = 8;

/**
 * Reads the receipt out of one call's SSE comment lines: give it each comment's text (after
 * the colon). The enclave passes the provider's own comment lines on, inside the seal, before
 * writing its receipt (ReceiptGate in receipt.mjs), so a line that looks like a receipt may be
 * the provider's. So the receipt that carries back this call's own id (`sentRequestId`, from the
 * app) wins over any other; until one does, the first readable receipt is kept. A line that
 * can't be read is passed over and blocks nothing. A signature line counts only straight after
 * the receipt kept. Calls `onReceipt` each time what is kept changes.
 */
export function receiptReader(onReceipt: (receipt: PpqReceipt) => void, sentRequestId?: string): (comment: string) => void {
  let receipt: PpqReceipt | null = null;
  let lines = 0;
  // The comment just before was the receipt kept, so a signature line now is its signature.
  let justKept = false;
  return (comment) => {
    const line = comment.startsWith(' ') ? comment.slice(1) : comment;
    const after = justKept;
    justKept = false;
    if (line.startsWith(RECEIPT_SIG_LINE)) {
      if (after && receipt && !receipt.signatureSent) {
        receipt = { ...receipt, signatureSent: true };
        onReceipt(receipt);
      }
      return;
    }
    if (!line.startsWith(RECEIPT_LINE)) return;
    // Once the receipt with this call's own id is kept, nothing replaces it.
    if (receipt && receiptIsForCall(receipt)) return;
    // A line holding this call's id is always read, so the provider's lines can't use up the
    // count to push the real receipt out: PayPerQ's code sends the id to no model provider, and
    // the provider is the only other party writing inside the seal.
    const holdsId = sentRequestId !== undefined && line.includes(sentRequestId);
    if (!holdsId && ++lines > MAX_RECEIPT_LINES) return;
    const json = line.slice(RECEIPT_LINE.length).trim();
    if (json.length > MAX_RECEIPT_CHARS) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      return;
    }
    const fields = receiptFields(parsed);
    if (!fields) return;
    const read: PpqReceipt = { fields, signatureSent: false, ...(sentRequestId ? { sentRequestId } : {}) };
    // The first readable one, or a later one that carries back this call's id.
    if (receipt && !receiptIsForCall(read)) return;
    receipt = read;
    justKept = true;
    onReceipt(receipt);
  };
}
