/**
 * A small, strict CBOR reader (RFC 8949): only what an AWS Nitro attestation document holds.
 * Unsigned and negative integers, byte strings, text strings, arrays, maps, tags, and the
 * simple values false, true and null. Anything else, an indefinite length, a value past the
 * end, nesting deeper than a document needs, or bytes left over, fails: a document that can't
 * be read counts as a failed check.
 */

export type Cbor = number | Uint8Array | string | Cbor[] | Map<Cbor, Cbor> | { tag: number; value: Cbor } | boolean | null;

export class CborError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'CborError';
  }
}

/** An attestation document is a few kilobytes and a few levels deep. */
export const MAX_CBOR_DEPTH = 8;
export const MAX_CBOR_ITEMS = 4096;

/** Reads `bytes` as exactly one CBOR value. */
export function decodeCbor(bytes: Uint8Array): Cbor {
  let at = 0;
  let items = 0;
  const need = (n: number) => {
    if (at + n > bytes.length) throw new CborError('cut short');
  };
  const argument = (info: number): number => {
    if (info < 24) return info;
    const size = info === 24 ? 1 : info === 25 ? 2 : info === 26 ? 4 : info === 27 ? 8 : 0;
    if (size === 0) throw new CborError('an indefinite or reserved length');
    need(size);
    let value = 0;
    for (let i = 0; i < size; i++) value = value * 256 + bytes[at + i];
    at += size;
    if (!Number.isSafeInteger(value)) throw new CborError('a number too large');
    return value;
  };
  const read = (depth: number): Cbor => {
    if (depth > MAX_CBOR_DEPTH) throw new CborError('nested too deep');
    if (++items > MAX_CBOR_ITEMS) throw new CborError('too many items');
    need(1);
    const first = bytes[at++];
    const major = first >> 5;
    const info = first & 0x1f;
    if (major === 7) {
      if (info === 20) return false;
      if (info === 21) return true;
      if (info === 22) return null;
      throw new CborError('a value this reader does not take');
    }
    const n = argument(info);
    switch (major) {
      case 0:
        return n;
      case 1:
        return -1 - n;
      case 2: {
        need(n);
        at += n;
        return bytes.slice(at - n, at);
      }
      case 3: {
        need(n);
        at += n;
        try {
          return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(at - n, at));
        } catch {
          throw new CborError('text that is not UTF-8');
        }
      }
      case 4: {
        if (n > bytes.length - at) throw new CborError('cut short');
        const list: Cbor[] = [];
        for (let i = 0; i < n; i++) list.push(read(depth + 1));
        return list;
      }
      case 5: {
        if (n > bytes.length - at) throw new CborError('cut short');
        const map = new Map<Cbor, Cbor>();
        for (let i = 0; i < n; i++) {
          const key = read(depth + 1);
          if (typeof key !== 'string' && typeof key !== 'number') throw new CborError('a map key that is not text or a number');
          if (map.has(key)) throw new CborError('a map key twice');
          map.set(key, read(depth + 1));
        }
        return map;
      }
      default:
        return { tag: n, value: read(depth + 1) };
    }
  };
  const value = read(0);
  if (at !== bytes.length) throw new CborError('bytes left over');
  return value;
}

/** The CBOR head of a byte string or text of this length, as COSE's Sig_structure is written. */
export function cborHead(major: 2 | 3 | 4, length: number): Uint8Array {
  const m = major << 5;
  if (length < 24) return Uint8Array.of(m | length);
  if (length < 0x100) return Uint8Array.of(m | 24, length);
  if (length < 0x10000) return Uint8Array.of(m | 25, length >> 8, length & 0xff);
  return Uint8Array.of(m | 26, (length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
}
