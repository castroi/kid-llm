import { AI_PROVIDERS, PPQ_PUBLISHED_PCR_URL } from './catalog';
import { isModelId } from './models';

/** What one query value may look like. */
type ValueCheck = (value: string) => boolean;

const hex = (length: number): ValueCheck => (value) => value.length === length && /^[0-9a-f]+$/.test(value);

/** An address the app calls, and the query it may carry: each key once, in this order, each value in its shape. */
interface Address {
  url: string;
  query: [key: string, check: ValueCheck][];
}

/**
 * Every address the app calls at a provider, with the query each one takes: the same list as the
 * CSP's `connect-src` (vercel.json), apart from 'self' and the tools domain, whose servers have
 * their own check (`toolServerUrl`, packages/llm-providers/src/tools.ts). The PCR0 file PayPerQ publishes is on it too.
 */
export const CALLED_ADDRESSES: readonly Address[] = [
  { url: AI_PROVIDERS.venice.endpoints.chat, query: [] },
  { url: AI_PROVIDERS.venice.endpoints.check, query: [] },
  { url: AI_PROVIDERS.venice.endpoints.image, query: [] },
  { url: AI_PROVIDERS.venice.endpoints.models, query: [['type', (value) => value === 'text' || value === 'image']] },
  // A model's call name and a 32-byte nonce (packages/llm-providers/src/e2ee.ts, `attestationNonce`).
  { url: AI_PROVIDERS.venice.endpoints.attestation, query: [['model', isModelId], ['nonce', hex(64)]] },
  { url: AI_PROVIDERS.payperq.endpoints.chat, query: [] },
  { url: AI_PROVIDERS.payperq.endpoints.models, query: [['type', (value) => value === 'chat']] },
  // A 16-byte nonce (`checkPpqEnclave`).
  { url: AI_PROVIDERS.payperq.endpoints.attestation, query: [['nonce', hex(32)]] },
  { url: PPQ_PUBLISHED_PCR_URL, query: [] },
];

/**
 * The address to fetch, or null for one that isn't on the list exactly as the app builds it:
 * https, no user or password, no port, no fragment, the same origin and path as an entry (never a
 * prefix), and the entry's query keys, each once, in its order, each value in its shape. The address
 * must also be written the one way the app writes it (`encodeURIComponent` values, nothing more),
 * so a server can't read it differently from this check.
 */
export function checkedAddress(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null;
  const entry = CALLED_ADDRESSES.find((address) => address.url === `${url.origin}${url.pathname}`);
  if (!entry || [...url.searchParams.keys()].length !== entry.query.length) return null;
  const values: string[] = [];
  for (const [key, check] of entry.query) {
    const found = url.searchParams.getAll(key);
    if (found.length !== 1 || !check(found[0])) return null;
    values.push(`${key}=${encodeURIComponent(found[0])}`);
  }
  const canonical = values.length > 0 ? `${entry.url}?${values.join('&')}` : entry.url;
  return raw === canonical ? canonical : null;
}
