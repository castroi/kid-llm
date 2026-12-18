// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { cbor, type CborValue } from '../test/nitro';
import { cborHead, CborError, decodeCbor, MAX_CBOR_DEPTH } from './cbor';

const bytes = (...values: number[]) => Uint8Array.from(values);

describe('the CBOR reader', () => {
  it('reads what an attestation document holds', () => {
    const map = decodeCbor(cbor(new Map<string | number, CborValue>([['a', 1], [1, -35], ['b', new Uint8Array([1, 2])], ['t', 1_790_000_000_000], ['n', null], ['l', ['x', 2]]]))) as Map<unknown, unknown>;
    expect(map.get('a')).toBe(1);
    expect(map.get(1)).toBe(-35);
    expect(map.get('b')).toEqual(new Uint8Array([1, 2]));
    expect(map.get('t')).toBe(1_790_000_000_000);
    expect(map.get('n')).toBeNull();
    expect(map.get('l')).toEqual(['x', 2]);
    expect(decodeCbor(bytes(0xd2, 0x80))).toEqual({ tag: 18, value: [] });
    expect(decodeCbor(bytes(0xf4))).toBe(false);
    expect(decodeCbor(bytes(0xf5))).toBe(true);
  });

  it('reads indefinite arrays and maps, as AWS writes the payload', () => {
    const map = decodeCbor(bytes(0xbf, 0x61, 0x61, 0x9f, 0x01, 0x02, 0xff, 0x61, 0x62, 0x80, 0xff)) as Map<unknown, unknown>;
    expect(map.get('a')).toEqual([1, 2]);
    expect(map.get('b')).toEqual([]);
    expect(decodeCbor(bytes(0xbf, 0xff))).toEqual(new Map());
  });

  it('refuses what it does not take, rather than guess', () => {
    const bad = [
      bytes(), // nothing
      bytes(0x5f), // an indefinite byte string
      bytes(0x7f, 0xff), // an indefinite text
      bytes(0x9f, 0x01), // an indefinite array with no break
      bytes(0xbf, 0x01, 0xff), // a break where a map's value should be
      bytes(0xff), // a break with nothing to end
      bytes(0x81, 0xff), // a break inside a list of known length
      bytes(0x42, 1), // cut short
      bytes(0x01, 0x02), // bytes left over
      bytes(0xf9, 0, 0), // a half-precision float
      bytes(0x1b, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff), // a number past 2^53
      bytes(0xa2, 0x01, 0x01, 0x01, 0x02), // a map key twice
      bytes(0xa1, 0x40, 0x01), // a map key that is bytes
      bytes(0x62, 0xff, 0xfe), // text that is not UTF-8

      bytes(0x9b, 0, 0, 0, 0, 0, 1, 0, 0), // a list longer than the bytes
      new Uint8Array(MAX_CBOR_DEPTH + 2).fill(0x81), // nested too deep
    ];
    for (const value of bad) expect(() => decodeCbor(value)).toThrow(CborError);
  });

  it('keeps a hidden byte-order mark: "\\uFEFFnonce" is not "nonce"', () => {
    const map = decodeCbor(bytes(0xa2, 0x65, 0x6e, 0x6f, 0x6e, 0x63, 0x65, 0x01, 0x68, 0xef, 0xbb, 0xbf, 0x6e, 0x6f, 0x6e, 0x63, 0x65, 0x02)) as Map<unknown, unknown>;
    expect(map.get('nonce')).toBe(1);
    expect(map.get('\uFEFFnonce')).toBe(2);
  });

  it('writes the heads COSE signs, by length', () => {
    expect(cborHead(2, 5)).toEqual(bytes(0x45));
    expect(cborHead(3, 10)).toEqual(bytes(0x6a));
    expect(cborHead(2, 200)).toEqual(bytes(0x58, 200));
    expect(cborHead(2, 1000)).toEqual(bytes(0x59, 0x03, 0xe8));
    expect(cborHead(2, 70000)).toEqual(bytes(0x5a, 0, 1, 0x11, 0x70));
  });
});
