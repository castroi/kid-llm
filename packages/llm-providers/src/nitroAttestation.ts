import { bytesToHex } from '@noble/hashes/utils.js';
import { AWS_NITRO_ROOT_DER_BASE64 } from './awsRoot';
import { cborHead, decodeCbor, type Cbor } from './cbor';

/**
 * Checks, on the phone, an AWS Nitro Enclaves attestation document: the proof PayPerQ's enclave
 * gives of what it is. Per AWS ("Verifying the root of trust",
 * docs.aws.amazon.com/enclaves/latest/user/verify-root.html) and PayPerQ's own browser
 * verifier (github.com/PayPerQ/ppq-enclave-proxy, client/browser-verify.mjs):
 *
 * - document: a COSE_Sign1 (RFC 9052) signed with ES384, holding the attestation's fields
 * - chain: its CA bundle starts with exactly AWS's root, pinned in packages/llm-providers/src/awsRoot.ts; each
 *   certificate after it is signed by the one before, which may sign certificates; each is in
 *   date by the phone's clock; the document's own certificate is signed by the last of them
 * - signature: the document is signed by that certificate's key
 * - nonce: it holds this check's fresh nonce, so it was made now, for this check
 * - pcr0: its PCR0, the hash of the enclave's code, is one PayPerQ has published
 * - key: it holds a 32-byte HPKE key (X25519), the one requests can be sealed to
 *
 * Each step is recorded only once its check passed, so a report never says more than was
 * checked. The values are kept only from a document whose AWS signature passed.
 *
 * What it does NOT check: certificate revocation (AWS's guide says to leave it off), and
 * anything about the code beyond its hash being on PayPerQ's list: the list is PayPerQ's.
 * The four signatures are checked by the browser's own cryptography (WebCrypto), as in
 * packages/llm-providers/src/tdxQuote.ts.
 */

export const NITRO_STEPS = ['document', 'chain', 'signature', 'nonce', 'pcr0', 'key'] as const;
export type NitroStep = (typeof NITRO_STEPS)[number];

/** Values read from a document whose AWS signature passed. */
export interface NitroValues {
  moduleId: string;
  /** When the enclave made the document, by its clock (milliseconds). */
  timestamp: number;
  /** PCR0, PCR1 and PCR2 as hex, where the document has them. */
  pcr0: string;
  pcr1: string | null;
  pcr2: string | null;
  /** The HPKE key, as hex; null when it isn't 32 bytes. */
  hpkePublicKey: string | null;
  /** user_data as hex (PayPerQ: SHA-256 of its TLS certificate's key), or null. */
  userData: string | null;
}

export interface NitroReport {
  passed: NitroStep[];
  /** The check that failed and why; null when every check passed. Checks after it were not made. */
  failed: { step: NitroStep; why: string } | null;
  /** Only once the document's AWS signature passed: for showing, never for sealing. */
  values: NitroValues | null;
  /**
   * The HPKE key requests may be sealed to (hex): set only when every step passed, so never
   * from a replayed document, an unpublished image or a broken chain. Anything that seals uses
   * this, never `values.hpkePublicKey`.
   */
  sealTo: string | null;
}

class Refused extends Error {}
function refuse(why: string): never {
  throw new Refused(why);
}

const isBytes = (value: Cbor | undefined): value is Uint8Array => value instanceof Uint8Array;

function same(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

const fromBase64 = (text: string) => Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
const AWS_ROOT = fromBase64(AWS_NITRO_ROOT_DER_BASE64);

// ── Certificates (RFC 5280), read only as far as these checks need ─────────────

interface Der {
  tag: number;
  content: Uint8Array;
  whole: Uint8Array;
}

/** The DER values that fill `bytes` exactly. Lengths up to 65535, as a certificate needs. */
function derList(bytes: Uint8Array): Der[] {
  const list: Der[] = [];
  let at = 0;
  while (at < bytes.length) {
    const tag = bytes[at];
    const first = bytes[at + 1];
    if ((tag & 0x1f) === 0x1f || first === undefined || first === 0x80 || first > 0x82) refuse('a certificate that could not be read');
    let length = first;
    let header = 2;
    if (first === 0x81) {
      length = bytes[at + 2];
      header = 3;
    } else if (first === 0x82) {
      length = (bytes[at + 2] << 8) | bytes[at + 3];
      header = 4;
    }
    const end = at + header + length;
    if (!(end <= bytes.length)) refuse('a certificate that could not be read');
    list.push({ tag, content: bytes.subarray(at + header, end), whole: bytes.subarray(at, end) });
    at = end;
  }
  return list;
}

const hex = (text: string) => Uint8Array.from(text.match(/../g) ?? [], (pair) => parseInt(pair, 16));
const SEQUENCE = 0x30;
const INTEGER = 0x02;
const BIT_STRING = 0x03;
const OCTET_STRING = 0x04;
const OID = 0x06;
const BOOLEAN = 0x01;
const UTC_TIME = 0x17;
const GENERALIZED_TIME = 0x18;
/** AlgorithmIdentifier: ecdsa-with-SHA384 (1.2.840.10045.4.3.3). */
const ECDSA_WITH_SHA384 = hex('300a06082a8648ce3d040303');
/** AlgorithmIdentifier: an EC public key (1.2.840.10045.2.1) on P-384 (1.3.132.0.34). */
const EC_KEY_ON_P384 = hex('301006072a8648ce3d020106052b81040022');
/** basicConstraints (2.5.29.19). */
const BASIC_CONSTRAINTS = hex('551d13');
/** SubjectPublicKeyInfo for a P-384 key, up to the key itself. */
const P384_KEY_INFO = hex('3076301006072a8648ce3d020106052b81040022036200');
const P384_POINT_BYTES = 97;
const P384_SIGNATURE_BYTES = 96;

function derTime(node: Der | undefined): number {
  const text = node ? String.fromCharCode(...node.content) : '';
  const match = node?.tag === UTC_TIME ? /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(text) : node?.tag === GENERALIZED_TIME ? /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)Z$/.exec(text) : null;
  if (!match) refuse('a certificate date that could not be read');
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const fullYear = node?.tag === UTC_TIME ? year + (year >= 50 ? 1900 : 2000) : year;
  return Date.UTC(fullYear, month - 1, day, hour, minute, second);
}

interface Certificate {
  signed: Uint8Array;
  /** The issuer's signature as r || s (96 bytes). */
  signature: Uint8Array;
  issuer: Uint8Array;
  subject: Uint8Array;
  notBefore: number;
  notAfter: number;
  /** An uncompressed P-384 point. */
  key: Uint8Array;
  authority: boolean;
}

/** A DER ECDSA signature as the r || s that WebCrypto takes, each half 48 bytes. */
function rawSignature(der: Uint8Array): Uint8Array {
  const outer = derList(der);
  const numbers = outer.length === 1 && outer[0].tag === SEQUENCE ? derList(outer[0].content) : [];
  if (numbers.length !== 2) refuse('a certificate signature that could not be read');
  const raw = new Uint8Array(P384_SIGNATURE_BYTES);
  numbers.forEach((value, i) => {
    let digits = value.content;
    while (digits.length > 48 && digits[0] === 0) digits = digits.subarray(1);
    if (value.tag !== INTEGER || digits.length === 0 || digits.length > 48) refuse('a certificate signature that could not be read');
    raw.set(digits, (i + 1) * 48 - digits.length);
  });
  return raw;
}

/** Reads an X.509 certificate signed with ECDSA and SHA-384 that holds a P-384 key; anything else fails. */
function certificate(der: Uint8Array): Certificate {
  const outer = derList(der);
  if (outer.length !== 1 || outer[0].tag !== SEQUENCE) refuse('a certificate that could not be read');
  const parts = derList(outer[0].content);
  const [signed, algorithm, signature] = parts;
  if (parts.length !== 3 || signed.tag !== SEQUENCE || !same(algorithm.whole, ECDSA_WITH_SHA384) || signature.tag !== BIT_STRING || signature.content[0] !== 0) {
    refuse('a certificate that is not signed with ECDSA and SHA-384');
  }
  const fields = derList(signed.content);
  const from = fields[0]?.tag === 0xa0 ? 1 : 0;
  const [serial, innerAlgorithm, issuer, validity, subject, keyInfo] = fields.slice(from, from + 6);
  if (!keyInfo || serial.tag !== INTEGER || !same(innerAlgorithm.whole, ECDSA_WITH_SHA384) || issuer.tag !== SEQUENCE || validity.tag !== SEQUENCE || subject.tag !== SEQUENCE || keyInfo.tag !== SEQUENCE) {
    refuse('a certificate that could not be read');
  }
  const times = derList(validity.content);
  const [keyAlgorithm, keyBits] = derList(keyInfo.content);
  if (!keyBits || !same(keyAlgorithm.whole, EC_KEY_ON_P384) || keyBits.tag !== BIT_STRING || keyBits.content.length !== P384_POINT_BYTES + 1 || keyBits.content[0] !== 0 || keyBits.content[1] !== 4) {
    refuse('a certificate whose key is not on P-384');
  }
  let authority = false;
  let constraints = 0;
  const extensions = fields.slice(from + 6).find((field) => field.tag === 0xa3);
  for (const extension of extensions ? derList(derList(extensions.content)[0]?.content ?? new Uint8Array()) : []) {
    const inside = derList(extension.content);
    const value = inside[inside.length - 1];
    if (inside[0]?.tag !== OID || !same(inside[0].content, BASIC_CONSTRAINTS) || value.tag !== OCTET_STRING) continue;
    // Said twice, it could say two things: refused.
    if (++constraints > 1) refuse('a certificate that says twice whether it may sign others');
    const flag = derList(derList(value.content)[0]?.content ?? new Uint8Array())[0];
    authority = flag?.tag === BOOLEAN && flag.content.length === 1 && flag.content[0] === 0xff;
  }
  return {
    signed: signed.whole,
    signature: rawSignature(signature.content.subarray(1)),
    issuer: issuer.whole,
    subject: subject.whole,
    notBefore: derTime(times[0]),
    notAfter: derTime(times[1]),
    key: keyBits.content.subarray(1),
    authority,
  };
}

/** ECDSA over P-384 with SHA-384, by WebCrypto. A key or signature that can't be read counts as wrong. */
async function signedBy(key: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  try {
    const imported = await crypto.subtle.importKey('spki', new Uint8Array([...P384_KEY_INFO, ...key]), { name: 'ECDSA', namedCurve: 'P-384' }, false, ['verify']);
    return (await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-384' }, imported, new Uint8Array(signature), new Uint8Array(message))) === true;
  } catch {
    return false;
  }
}

// ── The document ──────────────────────────────────────────────────────────────

/** COSE Sig_structure: [ "Signature1", protected, external_aad = h'', payload ], the bytes ES384 signs. */
function sigStructure(protectedBytes: Uint8Array, payload: Uint8Array): Uint8Array {
  const context = new TextEncoder().encode('Signature1');
  const parts = [Uint8Array.of(0x84), cborHead(3, context.length), context, cborHead(2, protectedBytes.length), protectedBytes, Uint8Array.of(0x40), cborHead(2, payload.length), payload];
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Far larger than any attestation document (a few kilobytes). */
export const MAX_DOCUMENT_BYTES = 16 * 1024;
/** COSE's number for ES384 (ECDSA with SHA-384). */
const ES384 = -35;
const COSE_SIGN1_TAG = 18;

interface Document {
  protectedBytes: Uint8Array;
  payloadBytes: Uint8Array;
  signature: Uint8Array;
  payload: Map<Cbor, Cbor>;
  certificate: Uint8Array;
  cabundle: Uint8Array[];
}

function readDocument(base64: string): Document {
  let bytes: Uint8Array;
  try {
    bytes = fromBase64(base64);
  } catch {
    refuse('the document is not base64');
  }
  if (bytes.length > MAX_DOCUMENT_BYTES) refuse('the document is too long');
  let cose: Cbor;
  try {
    cose = decodeCbor(bytes);
    if (cose && typeof cose === 'object' && 'tag' in cose && !(cose instanceof Uint8Array) && !Array.isArray(cose) && !(cose instanceof Map)) {
      if (cose.tag !== COSE_SIGN1_TAG) refuse('not a COSE_Sign1');
      cose = cose.value;
    }
  } catch (err) {
    if (err instanceof Refused) throw err;
    refuse('the document could not be read');
  }
  if (!Array.isArray(cose) || cose.length !== 4) refuse('not a COSE_Sign1');
  const [protectedBytes, , payloadBytes, signature] = cose;
  if (!isBytes(protectedBytes) || !isBytes(payloadBytes) || !isBytes(signature) || signature.length !== P384_SIGNATURE_BYTES) refuse('not a COSE_Sign1');
  let header: Cbor;
  let payload: Cbor;
  try {
    header = decodeCbor(protectedBytes);
    payload = decodeCbor(payloadBytes);
  } catch {
    refuse('the document could not be read');
  }
  if (!(header instanceof Map) || header.get(1) !== ES384) refuse('not signed with ES384');
  if (!(payload instanceof Map)) refuse('the document could not be read');
  const certificate = payload.get('certificate');
  const cabundle = payload.get('cabundle');
  if (typeof payload.get('module_id') !== 'string' || payload.get('digest') !== 'SHA384' || typeof payload.get('timestamp') !== 'number' || !(payload.get('pcrs') instanceof Map)) {
    refuse('the document is missing a field');
  }
  if (!isBytes(certificate) || !Array.isArray(cabundle) || cabundle.length === 0 || !cabundle.every(isBytes)) refuse('the document has no certificate chain');
  return { protectedBytes, payloadBytes, signature, payload, certificate, cabundle };
}

const pcrHex = (pcrs: Map<Cbor, Cbor>, index: number): string | null => {
  const value = pcrs.get(index);
  return isBytes(value) && value.length === 48 ? bytesToHex(value) : null;
};

/**
 * Checks an attestation document, as base64. `nonceHex` is the nonce this check sent;
 * `acceptedPcr0` the PCR0 values PayPerQ publishes (lowercase hex), or null when that list
 * couldn't be read, which fails the PCR0 step. `now` is the phone's clock.
 */
export async function checkNitroDocument(base64: string, nonceHex: string, acceptedPcr0: readonly string[] | null, now: number): Promise<NitroReport> {
  const passed: NitroStep[] = [];
  let values: NitroValues | null = null;
  // A nonce of 16 to 64 bytes, as hex: an empty one would match a document that has none.
  if (!/^(?:[0-9a-fA-F]{2}){16,64}$/.test(nonceHex)) return { passed, failed: { step: 'document', why: 'no usable nonce to check with' }, values, sealTo: null };
  const step = (name: NitroStep) => passed.push(name);
  try {
    if (typeof globalThis.crypto?.subtle?.verify !== 'function') refuse('this browser can not check signatures');
    const doc = readDocument(base64);
    step('document');

    // The CA bundle is [root, intermediate…]; the chain is that, then the document's own certificate.
    if (!same(doc.cabundle[0], AWS_ROOT)) refuse("the chain does not start with AWS's root");
    const chain = [...doc.cabundle, doc.certificate].map(certificate);
    for (let i = 0; i < chain.length; i++) {
      const cert = chain[i];
      if (!(now >= cert.notBefore && now <= cert.notAfter)) refuse('a certificate that is out of date');
      if (i === 0) continue;
      const issuer = chain[i - 1];
      if (!issuer.authority) refuse('a certificate that may not sign others was used to sign one');
      if (!same(cert.issuer, issuer.subject) || !(await signedBy(issuer.key, cert.signed, cert.signature))) refuse('the chain is broken');
    }
    step('chain');

    const leaf = chain[chain.length - 1];
    if (!(await signedBy(leaf.key, sigStructure(doc.protectedBytes, doc.payloadBytes), doc.signature))) refuse('the document was not signed by its certificate');
    step('signature');
    // Only now are the document's fields AWS-signed, so only now are they kept.
    const pcrs = doc.payload.get('pcrs') as Map<Cbor, Cbor>;
    const key = doc.payload.get('public_key');
    const userData = doc.payload.get('user_data');
    const pcr0 = pcrHex(pcrs, 0);
    values = {
      moduleId: doc.payload.get('module_id') as string,
      timestamp: doc.payload.get('timestamp') as number,
      pcr0: pcr0 ?? '',
      pcr1: pcrHex(pcrs, 1),
      pcr2: pcrHex(pcrs, 2),
      hpkePublicKey: isBytes(key) && key.length === 32 ? bytesToHex(key) : null,
      userData: isBytes(userData) ? bytesToHex(userData) : null,
    };

    const nonce = doc.payload.get('nonce');
    if (!isBytes(nonce) || bytesToHex(nonce) !== nonceHex.toLowerCase()) refuse('the document is not for this nonce');
    step('nonce');

    // All zeros is what an enclave in debug mode reports, whatever a list says.
    if (!pcr0 || pcr0 === ZERO_PCR0) refuse('the enclave is in debug mode');
    if (acceptedPcr0 === null) refuse("PayPerQ's published list could not be read");
    if (!acceptedPcr0.includes(pcr0)) refuse('PCR0 is not on the published list');
    step('pcr0');

    if (values.hpkePublicKey === null) refuse('no 32-byte HPKE key in the document');
    step('key');
    return { passed, failed: null, values, sealTo: values.hpkePublicKey };
  } catch (err) {
    const why = err instanceof Refused ? err.message : 'the document could not be read';
    return { passed, failed: { step: NITRO_STEPS[passed.length], why }, values, sealTo: null };
  }
}

/** PCR0 values as PayPerQ publishes them: 96 hex characters. */
const PCR0 = /^[0-9a-f]{96}$/;
/** The PCR0 of a Nitro enclave in debug mode: refused from a document and from a list. */
const ZERO_PCR0 = '0'.repeat(96);
/** PayPerQ lists one, two during a rollover; more than this is not a list it writes. */
export const MAX_ACCEPTED_PCR0 = 4;

/**
 * The PCR0 values from PayPerQ's published-pcr.json (`accepted_pcr0`), lowercase; null for
 * anything that isn't such a list.
 */
export function acceptedPcr0From(raw: unknown): string[] | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const list = (raw as Record<string, unknown>).accepted_pcr0;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_ACCEPTED_PCR0) return null;
  const values = list.map((item) => (typeof item === 'string' ? item.toLowerCase() : ''));
  return values.every((value) => PCR0.test(value) && value !== ZERO_PCR0) ? values : null;
}
