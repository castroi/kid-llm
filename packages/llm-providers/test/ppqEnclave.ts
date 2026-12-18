import { AEAD_AES_256_GCM, KDF_HKDF_SHA256, KEM_DHKEM_X25519_HKDF_SHA256 } from '@panva/hpke-noble';
import { deriveResponseKeys, encryptChunk, EXPORT_LABEL, EXPORT_LENGTH, HPKE_REQUEST_INFO } from 'ehbp';
import { CipherSuite } from 'hpke';
import { bytesToHex, hexToBytes } from '@noble/hashes/utils.js';
import { AI_PROVIDERS, PPQ_PUBLISHED_PCR_URL } from '../src/catalog';
import type { FetchLike } from '../src/providers';
import { nitroDocument, PCR0_HEX } from './nitro';

/**
 * A stand-in for PayPerQ's enclave, as far as a chat call goes: it serves an AWS-signed
 * attestation (from src/test/nitro.ts, which tests put where AWS's root is) holding its own HPKE
 * key, PayPerQ's published PCR0 list, and a chat endpoint that opens the sealed request and seals
 * its answer in EHBP frames. Written from EHBP's format (ehbp 0.2: request `[u32 BE len][HPKE
 * seal]` with `Ehbp-Encapsulated-Key`; response frames `[u32 BE len][AES-GCM chunk]` with
 * `Ehbp-Response-Nonce`), on the same HPKE suite: X25519, HKDF-SHA256, AES-256-GCM.
 */

const ATTESTATION = AI_PROVIDERS.payperq.endpoints.attestation;
const CHAT = AI_PROVIDERS.payperq.endpoints.chat;
const encoder = new TextEncoder();

export interface PpqChatCall {
  headers: Record<string, string>;
  /** What went on the wire. */
  sent: Uint8Array;
  /** The request as the enclave opened it. */
  body: Record<string, unknown>;
}

export interface FakePpqOptions {
  /** The SSE text the model answers with, before sealing. */
  answer?: string;
  /** A refusal: this status, with this body, unsealed (as PayPerQ sends errors). */
  status?: number;
  errorBody?: string;
  /** The answer sent without sealing, though the request was sealed. */
  plainAnswer?: boolean;
  /** One byte of the second frame changed after sealing. */
  tamper?: boolean;
  /** The sealed answer cut short: the second frame left out, or cut in its middle. */
  cut?: 'between frames' | 'inside a frame';
  /** A response nonce of the wrong length. */
  shortNonce?: boolean;
  /** A first frame that claims to be this long. */
  frameLength?: number;
  /** The sealed body sent a few bytes at a time, so length prefixes and frames are split across pieces. */
  drip?: number;
  /** The attestation: a status, or a document made with these changes. */
  attestation?: number | Parameters<typeof nitroDocument>[0];
  /** The published list's body. */
  published?: string;
}

const suite = new CipherSuite(KEM_DHKEM_X25519_HKDF_SHA256, KDF_HKDF_SHA256, AEAD_AES_256_GCM);

export async function fakePpq(options: FakePpqOptions = {}) {
  const { publicKey, privateKey } = await suite.GenerateKeyPair(true);
  const enclaveKey = new Uint8Array(await suite.SerializePublicKey(publicKey));
  const chats: PpqChatCall[] = [];
  const urls: string[] = [];

  const fetch: FetchLike = async (url, init) => {
    urls.push(url);
    if (url.startsWith(`${ATTESTATION}?`)) {
      if (typeof options.attestation === 'number') return new Response('no', { status: options.attestation });
      const nonce = hexToBytes(new URL(url).searchParams.get('nonce') ?? '');
      return new Response(JSON.stringify({ attestation_document_b64: nitroDocument({ nonce, publicKey: enclaveKey, ...options.attestation }), hpke_public_key: bytesToHex(enclaveKey) }));
    }
    if (url === PPQ_PUBLISHED_PCR_URL) return new Response(options.published ?? JSON.stringify({ accepted_pcr0: [PCR0_HEX] }));
    if (url !== CHAT) return new Response('not here', { status: 404 });

    const headers = Object.fromEntries(new Headers(init.headers).entries());
    const sent = new Uint8Array(init.body as ArrayBuffer | Uint8Array);
    const length = new DataView(sent.buffer, sent.byteOffset).getUint32(0, false);
    const encapsulated = hexToBytes(headers['ehbp-encapsulated-key'] ?? '');
    const recipient = await suite.SetupRecipient(privateKey, encapsulated, { info: encoder.encode(HPKE_REQUEST_INFO) });
    const opened = new Uint8Array(await recipient.Open(sent.subarray(4, 4 + length)));
    chats.push({ headers, sent, body: JSON.parse(new TextDecoder().decode(opened)) as Record<string, unknown> });

    if (options.status) return new Response(options.errorBody ?? '{}', { status: options.status });
    const answer = options.answer ?? 'data: {"choices":[{"delta":{"content":"שלום"}}]}\n\ndata: [DONE]\n\n';
    if (options.plainAnswer) return new Response(answer, { status: 200 });

    const responseNonce = crypto.getRandomValues(new Uint8Array(32));
    const keys = await deriveResponseKeys(new Uint8Array(await recipient.Export(encoder.encode(EXPORT_LABEL), EXPORT_LENGTH)), encapsulated, responseNonce);
    // In two pieces, so the client reads more than one frame.
    const bytes = encoder.encode(answer);
    const pieces = [bytes.subarray(0, Math.ceil(bytes.length / 2)), bytes.subarray(Math.ceil(bytes.length / 2))];
    const frames: Uint8Array[] = [];
    for (const [seq, piece] of pieces.entries()) {
      const sealed = new Uint8Array(await encryptChunk(keys, seq, piece));
      if (options.tamper && seq === 1) sealed[sealed.length - 1] ^= 1;
      const frame = new Uint8Array(4 + sealed.length);
      new DataView(frame.buffer).setUint32(0, seq === 0 && options.frameLength !== undefined ? options.frameLength : sealed.length, false);
      frame.set(sealed, 4);
      frames.push(frame);
    }
    if (options.cut === 'between frames') frames.pop();
    if (options.cut === 'inside a frame') frames[1] = frames[1].subarray(0, frames[1].length - 5);
    const nonceHex = options.shortNonce ? bytesToHex(responseNonce.subarray(0, 16)) : bytesToHex(responseNonce);
    const all = new Uint8Array(await new Blob(frames as BlobPart[]).arrayBuffer());
    const step = options.drip;
    const body = step
      ? new ReadableStream<Uint8Array>({
          start(controller) {
            for (let at = 0; at < all.length; at += step) controller.enqueue(all.slice(at, at + step));
            controller.close();
          },
        })
      : all;
    return new Response(body, { status: 200, headers: { 'Ehbp-Response-Nonce': nonceHex } });
  };
  return { fetch, chats, urls, enclaveKey };
}
