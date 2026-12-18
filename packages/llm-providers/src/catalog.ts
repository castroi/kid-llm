/**
 * The AI providers the parent can pick, and the exact URLs the app calls. The CSP's
 * connect-src in vercel.json lists exactly these (securityHeaders.test.ts checks it),
 * so her chats can't be sent anywhere else.
 */
export type AiProviderId = 'venice' | 'payperq';

export interface AiProvider {
  /** Shown to the parent. */
  name: string;
  origin: string;
  /**
   * Whether the app draws pictures with this provider. Only a provider that says, in headers
   * the phone can read, that a picture passed its safety check may draw for her; with any
   * other, the drawing mode counts as not set up (`modelFor`, src/storage/settings.ts).
   */
  drawing: boolean;
  /** Whether its list of models takes the key. Without, the list is loaded with no key at all, also before one is saved. */
  modelsNeedKey: boolean;
  /** Every URL the app calls at this provider; only these are in the CSP. */
  endpoints: {
    /** Chat completions (OpenAI-compatible), streamed. */
    chat: string;
    /** A cheap authenticated call for "בדיקת חיבור". Absent: the provider has none, and the key is checked by the first message. */
    check?: string;
    /** Makes one picture from a text. Only with `drawing`. */
    image?: string;
    /** The provider's list of models, for the parent area's model picker. Carries the key only, nothing of hers. */
    models: string;
    /** The enclave's attestation and public key. Venice: asked for before each end-to-end encrypted chat call, with the key, the model name and a random nonce. PayPerQ: with a random nonce only. */
    attestation?: string;
  };
}

export const AI_PROVIDERS = {
  venice: {
    name: 'Venice AI',
    origin: 'https://api.venice.ai',
    drawing: true,
    modelsNeedKey: true,
    endpoints: {
      chat: 'https://api.venice.ai/api/v1/chat/completions',
      check: 'https://api.venice.ai/api/v1/api_keys/rate_limits',
      image: 'https://api.venice.ai/api/v1/image/generate',
      models: 'https://api.venice.ai/api/v1/models',
      attestation: 'https://api.venice.ai/api/v1/tee/attestation',
    },
  },
  /**
   * PayPerQ (ppq.ai): OpenAI-compatible, many providers' models behind one key.
   * Docs: https://ppq.ai/api-docs and https://ppq.ai/llms.txt
   * No drawing: its pictures come back as a link to another site, with no safety verdict
   * the phone can read. No key check: it has no endpoint for one that takes the API key.
   */
  payperq: {
    name: 'PayPerQ',
    origin: 'https://api.ppq.ai',
    drawing: false,
    modelsNeedKey: false,
    endpoints: {
      chat: 'https://api.ppq.ai/v1/chat/completions',
      models: 'https://api.ppq.ai/v1/models',
      // The enclave's AWS attestation; it takes no key (packages/llm-providers/src/nitroAttestation.ts).
      attestation: 'https://api.ppq.ai/attestation',
    },
  },
} as const satisfies Record<AiProviderId, AiProvider>;

/**
 * The PCR0 values PayPerQ publishes for its enclave's code: one file in its public repository,
 * read at check time (packages/llm-providers/src/providers.ts, `checkPpqEnclave`), since PayPerQ publishes new ones
 * several times a day and a list built into the app would be out of date. Not a provider
 * endpoint: a plain GET of a public file, never carrying a key or anything of hers. It is in
 * the CSP by this exact address, apart from the providers' endpoints.
 */
export const PPQ_PUBLISHED_PCR_URL = 'https://raw.githubusercontent.com/PayPerQ/ppq-enclave-proxy/main/attestation/published-pcr.json';

export function allEndpoints(): string[] {
  return Object.values(AI_PROVIDERS).flatMap((p) => Object.values(p.endpoints));
}

/** The provider draws pictures in a way the app can check (`AiProvider.drawing`). */
export function canDraw(provider: AiProviderId): boolean {
  return (AI_PROVIDERS[provider] as AiProvider).drawing;
}

/** Its list of models takes the key (`AiProvider.modelsNeedKey`). */
export function modelsNeedKey(provider: AiProviderId): boolean {
  return (AI_PROVIDERS[provider] as AiProvider).modelsNeedKey;
}

/** It has a call that checks the key itself (`endpoints.check`); otherwise "בדיקת חיבור" only shows it can be reached. */
export function canCheckKey(provider: AiProviderId): boolean {
  return (AI_PROVIDERS[provider] as AiProvider).endpoints.check !== undefined;
}
