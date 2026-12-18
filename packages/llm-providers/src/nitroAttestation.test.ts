// @vitest-environment node
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import { describe, expect, it, vi } from 'vitest';
import { AWS_NITRO_ROOT_DER_BASE64, AWS_NITRO_ROOT_SHA256 } from './awsRoot';
import { acceptedPcr0From, checkNitroDocument, NITRO_STEPS, type NitroStep } from './nitroAttestation';
import { ECDSA_SHA256, HPKE_KEY, LEAF_SECRET, NONCE_HEX, NOW, nitroCert, nitroDocument, PCR0_HEX, REGIONAL, REGIONAL_SECRET, ROOT_SECRET, STRANGER_SECRET, TEST_ROOT, VALID_TO, type DocOptions } from '../test/nitro';

// AWS's root is replaced by a test root for this file, so the fake documents can be signed "by AWS".
// The real root's bytes are checked against AWS's published fingerprint below.
vi.mock('./awsRoot', async (original) => ({ ...(await original<typeof import('./awsRoot')>()), AWS_NITRO_ROOT_DER_BASE64: (await import('../test/nitro')).TEST_ROOT_BASE64 }));

const PUBLISHED = [PCR0_HEX];
const check = (options: DocOptions = {}, published: string[] | null = PUBLISHED, now = NOW) => checkNitroDocument(nitroDocument(options), NONCE_HEX, published, now);
const before = (step: NitroStep) => NITRO_STEPS.slice(0, NITRO_STEPS.indexOf(step));

describe("AWS's root, as pinned", () => {
  it('is the certificate whose SHA-256 AWS publishes', async () => {
    const actual = await vi.importActual<typeof import('./awsRoot')>('./awsRoot');
    const bytes = Uint8Array.from(atob(actual.AWS_NITRO_ROOT_DER_BASE64), (c) => c.charCodeAt(0));
    expect(bytesToHex(sha256(bytes))).toBe(AWS_NITRO_ROOT_SHA256);
    expect(AWS_NITRO_ROOT_SHA256).toBe('641a0321a3e244efe456463195d606317ed7cdcc3c1756e09893f3c68f79bb5b');
    // In this file the module is the test root's.
    expect(AWS_NITRO_ROOT_DER_BASE64).not.toBe(actual.AWS_NITRO_ROOT_DER_BASE64);
  });
});

describe('an AWS Nitro attestation document', () => {
  it('passes every step, and gives the values from the signed document', async () => {
    const report = await check();
    expect(report.failed).toBeNull();
    expect(report.passed).toEqual([...NITRO_STEPS]);
    expect(report.values).toEqual({
      moduleId: 'i-0test-enc0123',
      timestamp: NOW,
      pcr0: PCR0_HEX,
      pcr1: 'a1'.repeat(48),
      pcr2: 'a2'.repeat(48),
      hpkePublicKey: bytesToHex(HPKE_KEY),
      userData: '0d'.repeat(32),
    });
  });

  it('passes in a COSE tag too, and with the nonce given in upper case', async () => {
    expect((await check({ tagged: true })).failed).toBeNull();
    expect((await checkNitroDocument(nitroDocument(), NONCE_HEX.toUpperCase(), PUBLISHED, NOW)).failed).toBeNull();
  });

  interface Case {
    name: string;
    step: NitroStep;
    options: DocOptions;
    published?: string[] | null;
    now?: number;
  }
  const failsAt: Case[] = [
    { name: 'not base64', step: 'document', options: {} },
    { name: 'signed with another algorithm', step: 'document', options: { alg: -7 } },
    { name: 'a field missing', step: 'document', options: { payload: (f) => f.delete('digest') } },
    { name: 'another digest', step: 'document', options: { payload: (f) => f.set('digest', 'SHA256') } },
    { name: 'no CA bundle', step: 'document', options: { cabundle: [] } },
    { name: 'a chain that does not start with the root', step: 'chain', options: { cabundle: [REGIONAL] } },
    { name: 'a root of its own, made to look like it', step: 'chain', options: { cabundle: [nitroCert({ subject: 'aws.nitro-enclaves', issuer: 'aws.nitro-enclaves', secret: STRANGER_SECRET, signer: STRANGER_SECRET, authority: true }), REGIONAL] } },
    { name: 'an intermediate signed by a stranger', step: 'chain', options: { cabundle: [TEST_ROOT, nitroCert({ subject: 'regional', issuer: 'aws.nitro-enclaves', secret: REGIONAL_SECRET, signer: STRANGER_SECRET, authority: true })] } },
    { name: 'an intermediate that may not sign certificates', step: 'chain', options: { cabundle: [TEST_ROOT, nitroCert({ subject: 'regional', issuer: 'aws.nitro-enclaves', secret: REGIONAL_SECRET, signer: ROOT_SECRET })] } },
    { name: 'a leaf signed by a stranger', step: 'chain', options: { leaf: nitroCert({ subject: 'leaf', issuer: 'regional', secret: LEAF_SECRET, signer: STRANGER_SECRET }) } },
    { name: 'a leaf that names another issuer', step: 'chain', options: { leaf: nitroCert({ subject: 'leaf', issuer: 'someone else', secret: LEAF_SECRET, signer: REGIONAL_SECRET }) } },
    { name: 'a certificate signed with SHA-256', step: 'chain', options: { leaf: nitroCert({ subject: 'leaf', issuer: 'regional', secret: LEAF_SECRET, signer: REGIONAL_SECRET, algorithm: ECDSA_SHA256 }) } },
    { name: 'every certificate expired', step: 'chain', options: {}, now: VALID_TO + 1000 },
    { name: 'only the intermediate expired', step: 'chain', options: { cabundle: [TEST_ROOT, nitroCert({ subject: 'regional', issuer: 'aws.nitro-enclaves', secret: REGIONAL_SECRET, signer: ROOT_SECRET, authority: true, notAfter: NOW - 1000 })] } },
    { name: 'a leaf not valid yet', step: 'chain', options: { leaf: nitroCert({ subject: 'leaf', issuer: 'regional', secret: LEAF_SECRET, signer: REGIONAL_SECRET, notBefore: NOW + 60_000 }) } },
    { name: 'an intermediate with no extensions, so not allowed to sign', step: 'chain', options: { cabundle: [TEST_ROOT, nitroCert({ subject: 'regional', issuer: 'aws.nitro-enclaves', secret: REGIONAL_SECRET, signer: ROOT_SECRET, authority: true, extensions: 'none' })] } },
    { name: 'an intermediate that says twice whether it may sign', step: 'chain', options: { cabundle: [TEST_ROOT, nitroCert({ subject: 'regional', issuer: 'aws.nitro-enclaves', secret: REGIONAL_SECRET, signer: ROOT_SECRET, authority: true, extensions: 'twice' })] } },
    { name: 'a certificate with bytes after it', step: 'chain', options: { leaf: nitroCert({ subject: 'leaf', issuer: 'regional', secret: LEAF_SECRET, signer: REGIONAL_SECRET, trailing: true }) } },
    { name: 'a signature with unused bits', step: 'chain', options: { leaf: nitroCert({ subject: 'leaf', issuer: 'regional', secret: LEAF_SECRET, signer: REGIONAL_SECRET, unusedBits: 1 }) } },
    { name: 'a document signed by a stranger', step: 'signature', options: { signer: STRANGER_SECRET } },
    { name: 'a document changed after it was signed', step: 'signature', options: { afterSigning: (payload) => (payload[payload.length - 1] ^= 1) } },
    { name: 'another nonce', step: 'nonce', options: { nonce: new Uint8Array(16).fill(0x01) } },
    { name: 'no nonce', step: 'nonce', options: { nonce: null } },
    { name: 'a PCR0 PayPerQ has not published', step: 'pcr0', options: { pcr0: new Uint8Array(48).fill(0xbb) } },
    { name: 'the all-zero PCR0 of a debug enclave, even on the list', step: 'pcr0', options: { pcr0: new Uint8Array(48) }, published: [PCR0_HEX, '0'.repeat(96)] },
    { name: "PayPerQ's list could not be read", step: 'pcr0', options: {}, published: null },
    { name: 'no HPKE key', step: 'key', options: { publicKey: null } },
    { name: 'an HPKE key of the wrong size', step: 'key', options: { publicKey: new Uint8Array(65).fill(4) } },
  ];

  it.each(failsAt)('fails at the right step: $name', async ({ name, step, options, published = PUBLISHED, now = NOW }) => {
    const report = name === 'not base64' ? await checkNitroDocument('%%%', NONCE_HEX, PUBLISHED, NOW) : await check(options, published, now);
    expect(report.failed?.step).toBe(step);
    expect(report.passed).toEqual(before(step));
    // Values only from a document whose AWS signature passed.
    if (NITRO_STEPS.indexOf(step) <= NITRO_STEPS.indexOf('signature')) expect(report.values).toBeNull();
    else expect(report.values).not.toBeNull();
  });

  it('only a report where every step passed gives a key to seal to', async () => {
    expect((await check()).sealTo).toBe(bytesToHex(HPKE_KEY));
    for (const report of [await check({ nonce: new Uint8Array(16).fill(1) }), await check({ pcr0: new Uint8Array(48).fill(0xbb) }), await check({}, null), await check({ signer: STRANGER_SECRET })]) {
      expect(report.failed).not.toBeNull();
      expect(report.sealTo).toBeNull();
    }
  });

  it('refuses a nonce to check with that is empty, too short or not hex', async () => {
    for (const nonce of ['', 'ab', 'zz'.repeat(16), '5a'.repeat(65)]) {
      const report = await checkNitroDocument(nitroDocument({ nonce: new Uint8Array(0) }), nonce, PUBLISHED, NOW);
      expect(report.failed).toEqual({ step: 'document', why: 'no usable nonce to check with' });
      expect(report.passed).toEqual([]);
    }
  });

  it('says why, for the parent', async () => {
    expect((await check({ cabundle: [REGIONAL] })).failed?.why).toBe("the chain does not start with AWS's root");
    expect((await check({}, null)).failed?.why).toBe("PayPerQ's published list could not be read");
    expect((await check({ pcr0: new Uint8Array(48).fill(0xbb) })).failed?.why).toBe('PCR0 is not on the published list');
  });

  it('a document far too long, or not CBOR at all, fails without throwing', async () => {
    expect((await checkNitroDocument(btoa('x'.repeat(20000)), NONCE_HEX, PUBLISHED, NOW)).failed?.step).toBe('document');
    expect((await checkNitroDocument(btoa('ÿÿ'), NONCE_HEX, PUBLISHED, NOW)).failed?.step).toBe('document');
  });
});

describe("PayPerQ's published PCR0 list", () => {
  const pcr = (fill: string) => fill.repeat(96);
  it('takes accepted_pcr0, in lower case', () => {
    expect(acceptedPcr0From({ accepted_pcr0: [pcr('A')], current: {} })).toEqual([pcr('a')]);
    expect(acceptedPcr0From({ accepted_pcr0: [pcr('a'), pcr('b')] })).toEqual([pcr('a'), pcr('b')]);
  });

  it('refuses anything that is not such a list', () => {
    for (const bad of [null, [], 'x', {}, { accepted_pcr0: [] }, { accepted_pcr0: 'a' }, { accepted_pcr0: [pcr('a').slice(1)] }, { accepted_pcr0: [pcr('g')] }, { accepted_pcr0: [pcr('a'), 5] }, { accepted_pcr0: Array(5).fill(pcr('a')) }, { accepted_pcr0: [pcr('0')] }]) {
      expect(acceptedPcr0From(bad)).toBeNull();
    }
  });
});
