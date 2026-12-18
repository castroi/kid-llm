import { p384 } from '@noble/curves/nist.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { der, NOW, VALID_FROM, VALID_TO } from './quote';

/**
 * A stand-in for AWS's Nitro attestation PKI and an enclave: makes signed attestation documents
 * that lead back to a test root instead of AWS's. Written from the formats (AWS "Verifying the
 * root of trust", RFC 9052 COSE_Sign1, RFC 8949 CBOR, RFC 5280), not from
 * packages/llm-providers/src/nitroAttestation.ts. Every part can be made wrong, one at a time.
 */

export { NOW };
const secret = (fill: number) => new Uint8Array(48).fill(fill);
const publicOf = (key: Uint8Array) => p384.getPublicKey(key, false);
export const ROOT_SECRET = secret(0x61);
const REGIONAL_SECRET = secret(0x62);
const LEAF_SECRET = secret(0x63);
/** Nobody's key in the chain: what a forger would have. */
export const STRANGER_SECRET = secret(0x64);

const concat = (parts: (Uint8Array | number[])[]) => new Uint8Array(parts.flatMap((part) => [...part]));
const sequence = (...parts: Uint8Array[]) => der(0x30, ...parts);
const oid = (hex: string) => der(0x06, Uint8Array.from(hex.match(/../g) ?? [], (pair) => parseInt(pair, 16)));
const name = (cn: string) => sequence(der(0x31, sequence(oid('550403'), der(0x0c, new TextEncoder().encode(cn)))));
const two = (value: number) => String(value).padStart(2, '0');
const utc = (ms: number) => {
  const d = new Date(ms);
  return der(0x17, new TextEncoder().encode(`${two(d.getUTCFullYear() % 100)}${two(d.getUTCMonth() + 1)}${two(d.getUTCDate())}${two(d.getUTCHours())}${two(d.getUTCMinutes())}${two(d.getUTCSeconds())}Z`));
};
const ECDSA_SHA384 = sequence(oid('2a8648ce3d040303'));
const ECDSA_SHA256 = sequence(oid('2a8648ce3d040302'));
const KEY_ON_P384 = sequence(oid('2a8648ce3d0201'), oid('2b81040022'));

interface Cert {
  subject: string;
  issuer: string;
  secret: Uint8Array;
  signer: Uint8Array;
  authority?: boolean;
  notBefore?: number;
  notAfter?: number;
  algorithm?: Uint8Array;
  /** 'none' leaves out the extensions; 'twice' says basicConstraints twice (first "may sign", then not). */
  extensions?: 'none' | 'twice';
  /** Bytes after the certificate's own DER value. */
  trailing?: boolean;
  /** The signature BIT STRING's unused-bits byte (0 in DER for a signature). */
  unusedBits?: number;
}

/** An X.509 certificate in DER, signed with ECDSA P-384 and SHA-384. */
export function cert(options: Cert): Uint8Array {
  const algorithm = options.algorithm ?? ECDSA_SHA384;
  const constraintsFor = (authority: boolean | undefined) => sequence(oid('551d13'), der(0x01, [0xff]), der(0x04, sequence(...(authority ? [der(0x01, [0xff])] : []))));
  const constraints = constraintsFor(options.authority);
  const extensions = options.extensions === 'none' ? [] : [der(0xa3, sequence(constraints, ...(options.extensions === 'twice' ? [constraintsFor(false)] : [])))];
  const signed = sequence(
    der(0xa0, der(0x02, [2])),
    der(0x02, [0x01, 0x23]),
    algorithm,
    name(options.issuer),
    sequence(utc(options.notBefore ?? VALID_FROM), utc(options.notAfter ?? VALID_TO)),
    name(options.subject),
    sequence(KEY_ON_P384, der(0x03, [0], publicOf(options.secret))),
    ...extensions,
  );
  const signature = p384.sign(signed, options.signer, { format: 'der', lowS: false });
  const whole = sequence(signed, algorithm, der(0x03, [options.unusedBits ?? 0], signature));
  return options.trailing ? concat([whole, [0x00]]) : whole;
}

/** The test root, self-signed: tests put its bytes where AWS's root is (vi.mock of packages/llm-providers/src/awsRoot.ts). */
export const TEST_ROOT = cert({ subject: 'aws.nitro-enclaves', issuer: 'aws.nitro-enclaves', secret: ROOT_SECRET, signer: ROOT_SECRET, authority: true });
export const TEST_ROOT_BASE64 = btoa(String.fromCharCode(...TEST_ROOT));

// ── CBOR, written for the test (RFC 8949) ──────────────────────────────────────
export type CborValue = number | string | Uint8Array | CborValue[] | Map<string | number, CborValue> | null;
type Value = CborValue;
function head(major: number, n: number): number[] {
  const m = major << 5;
  if (n < 24) return [m | n];
  if (n < 0x100) return [m | 24, n];
  if (n < 0x10000) return [m | 25, n >> 8, n & 0xff];
  if (n < 0x100000000) return [m | 26, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
  const high = Math.floor(n / 0x100000000);
  return [m | 27, 0, 0, (high >>> 8) & 0xff, high & 0xff, (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
}
export function cbor(value: Value): Uint8Array {
  if (value === null) return Uint8Array.of(0xf6);
  if (typeof value === 'number') return Uint8Array.from(value >= 0 ? head(0, value) : head(1, -1 - value));
  if (typeof value === 'string') {
    const bytes = new TextEncoder().encode(value);
    return concat([head(3, bytes.length), bytes]);
  }
  if (value instanceof Uint8Array) return concat([head(2, value.length), value]);
  if (Array.isArray(value)) return concat([head(4, value.length), ...value.map(cbor)]);
  return concat([head(5, value.size), ...[...value].flatMap(([k, v]) => [cbor(k), cbor(v)])]);
}

export interface DocOptions {
  nonce?: Uint8Array | null;
  pcr0?: Uint8Array;
  publicKey?: Uint8Array | null;
  userData?: Uint8Array | null;
  /** The CA bundle, root first; the default is [test root, regional]. */
  cabundle?: Uint8Array[];
  /** The document's own certificate; the default is signed by the regional key. */
  leaf?: Uint8Array;
  /** Who signs the document; the default is the leaf's key. */
  signer?: Uint8Array;
  /** COSE's algorithm number; -35 is ES384. */
  alg?: number;
  /** Changes the payload map before it is signed. */
  payload?: (fields: Map<string | number, Value>) => void;
  /** Wraps the COSE_Sign1 in tag 18. */
  tagged?: boolean;
  /** Changes the payload's bytes after they were signed. */
  afterSigning?: (payload: Uint8Array) => void;
}

export const REGIONAL = cert({ subject: 'regional', issuer: 'aws.nitro-enclaves', secret: REGIONAL_SECRET, signer: ROOT_SECRET, authority: true });
export const LEAF = cert({ subject: 'leaf', issuer: 'regional', secret: LEAF_SECRET, signer: REGIONAL_SECRET });
export const PCR0 = new Uint8Array(48).fill(0xa0);
export const PCR0_HEX = bytesToHex(PCR0);
export const HPKE_KEY = new Uint8Array(32).fill(0x7e);
export { cert as nitroCert, REGIONAL_SECRET, LEAF_SECRET, ECDSA_SHA256 };

/** A signed attestation document, as base64 (what PayPerQ's /attestation gives in attestation_document_b64). */
export function nitroDocument(options: DocOptions = {}): string {
  const fields = new Map<string | number, Value>([
    ['module_id', 'i-0test-enc0123'],
    ['digest', 'SHA384'],
    ['timestamp', NOW],
    ['pcrs', new Map<string | number, Value>([[0, options.pcr0 ?? PCR0], [1, new Uint8Array(48).fill(0xa1)], [2, new Uint8Array(48).fill(0xa2)]])],
    ['certificate', options.leaf ?? LEAF],
    ['cabundle', options.cabundle ?? [TEST_ROOT, REGIONAL]],
    ['public_key', options.publicKey === undefined ? HPKE_KEY : options.publicKey],
    ['user_data', options.userData === undefined ? new Uint8Array(32).fill(0x0d) : options.userData],
    ['nonce', options.nonce === undefined ? new Uint8Array(16).fill(0x5a) : options.nonce],
  ]);
  options.payload?.(fields);
  const payload = cbor(fields);
  const protectedHeader = cbor(new Map([[1, options.alg ?? -35]]));
  const toSign = cbor(['Signature1', protectedHeader, new Uint8Array(0), payload]);
  const signature = p384.sign(toSign, options.signer ?? LEAF_SECRET, { format: 'compact', lowS: false });
  options.afterSigning?.(payload);
  const sign1 = cbor([protectedHeader, new Map(), payload, signature]);
  const bytes = options.tagged ? concat([[0xd2], sign1]) : sign1;
  return btoa(String.fromCharCode(...bytes));
}
export const NONCE_HEX = '5a'.repeat(16);
export { VALID_TO };
