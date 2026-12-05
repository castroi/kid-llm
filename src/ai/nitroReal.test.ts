// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { AWS_NITRO_DOCUMENT_BASE64, AWS_NITRO_DOCUMENT_PCR0, AWS_NITRO_DOCUMENT_TIME } from '../test/awsNitroDocument';
import { checkNitroDocument } from './nitroAttestation';

// Against AWS's real root, not the test root the other verifier tests put in its place.
describe('a real AWS Nitro document', () => {
  it("is read, chained to AWS's pinned root and its signature checked, and then fails on the nonce it doesn't carry", async () => {
    const report = await checkNitroDocument(AWS_NITRO_DOCUMENT_BASE64, 'ab'.repeat(16), [AWS_NITRO_DOCUMENT_PCR0], AWS_NITRO_DOCUMENT_TIME);
    expect(report.passed).toEqual(['document', 'chain', 'signature']);
    expect(report.failed).toEqual({ step: 'nonce', why: 'the document is not for this nonce' });
    expect(report.values?.pcr0).toBe(AWS_NITRO_DOCUMENT_PCR0);
    expect(report.sealTo).toBeNull();
  });

  it('fails the chain once its certificates are out of date', async () => {
    const report = await checkNitroDocument(AWS_NITRO_DOCUMENT_BASE64, 'ab'.repeat(16), [AWS_NITRO_DOCUMENT_PCR0], AWS_NITRO_DOCUMENT_TIME + 365 * 24 * 3600 * 1000);
    expect(report.passed).toEqual(['document']);
    expect(report.failed?.step).toBe('chain');
  });

  it('fails its signature once one byte of what it says is changed', async () => {
    const bytes = Uint8Array.from(atob(AWS_NITRO_DOCUMENT_BASE64), (c) => c.charCodeAt(0));
    // A byte inside PCR0's value, in the signed payload.
    const at = bytes.findIndex((_, i) => bytes[i] === 0xf6 && bytes[i + 1] === 0x70 && bytes[i + 2] === 0x76);
    expect(at).toBeGreaterThan(0);
    bytes[at] ^= 1;
    const report = await checkNitroDocument(btoa(String.fromCharCode(...bytes)), 'ab'.repeat(16), [AWS_NITRO_DOCUMENT_PCR0], AWS_NITRO_DOCUMENT_TIME);
    expect(report.passed).toEqual(['document', 'chain']);
    expect(report.failed?.step).toBe('signature');
  });
});
