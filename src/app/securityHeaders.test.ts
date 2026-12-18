// @vitest-environment node
import { describe, expect, it } from 'vitest';
import indexHtml from '../../index.html?raw';
import vercel from '../../vercel.json';
import { CALLED_ADDRESSES } from '../../packages/llm-providers/src/addresses';
import { AI_PROVIDERS, allEndpoints, PPQ_PUBLISHED_PCR_URL } from '../../packages/llm-providers/src/catalog';
import { toolServerUrl } from '../../packages/llm-providers/src/tools';
import { TOOLS_CSP_SOURCE, TOOLS_DOMAIN } from '../ai/toolsDomain';

const siteHeaders = vercel.headers.find((rule) => rule.source === '/(.*)')?.headers ?? [];
const header = (key: string) => siteHeaders.find((h) => h.key === key)?.value;
const csp = header('Content-Security-Policy') ?? '';
const directive = (name: string) =>
  csp
    .split(';')
    .map((d) => d.trim())
    .find((d) => d.startsWith(`${name} `))
    ?.split(/\s+/)
    .slice(1) ?? [];

describe('security headers (vercel.json)', () => {
  it('locks the page down to its own origin, directive by directive', () => {
    // Exact lists: widening any of them must be a deliberate change to this test.
    const expected: Record<string, string[]> = {
      'default-src': ["'self'"],
      'script-src': ["'self'"],
      'style-src': ["'self'"],
      'img-src': ["'self'", 'blob:'],
      'font-src': ["'self'"],
      'worker-src': ["'self'"],
      'manifest-src': ["'self'"],
      'object-src': ["'none'"],
      'base-uri': ["'none'"],
      'form-action': ["'none'"],
      'frame-ancestors': ["'none'"],
    };
    for (const [name, sources] of Object.entries(expected)) {
      expect(directive(name), name).toEqual(sources);
    }
    const names = csp.split(';').map((d) => d.trim().split(/\s+/)[0]);
    expect([...names].sort()).toEqual([...Object.keys(expected), 'connect-src'].sort());
    expect(csp).not.toContain('unsafe-inline');
    expect(csp).not.toContain('unsafe-eval');
  });

  it('has no inline script or style in the page, because the CSP would block it', () => {
    expect(indexHtml).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/);
    expect(indexHtml).not.toMatch(/<style[\s>]/);
    expect(indexHtml).not.toMatch(/\sstyle=/);
  });

  it("lets the page call only its own origin, the AI providers' exact endpoints and the owner's tools domain", () => {
    // Her chats may leave the phone only to these URLs; anything else stays blocked,
    // including other paths on the providers' own sites.
    expect([...directive('connect-src')].sort()).toEqual(["'self'", ...allEndpoints(), PPQ_PUBLISHED_PCR_URL, TOOLS_CSP_SOURCE].sort());
    // The list every provider call is checked against (packages/llm-providers/src/addresses.ts) is exactly the CSP's, apart from 'self' and the tools domain.
    expect(CALLED_ADDRESSES.map((address) => address.url).sort()).toEqual([...directive('connect-src')].filter((source) => source !== "'self'" && source !== TOOLS_CSP_SOURCE).sort());
    // The one address that is not a provider's: PayPerQ's published PCR0 file, by its full path
    // to one .json file in PayPerQ's own repository, never a folder (it carries nothing of hers).
    expect(PPQ_PUBLISHED_PCR_URL).toBe('https://raw.githubusercontent.com/PayPerQ/ppq-enclave-proxy/main/attestation/published-pcr.json');
    // One wildcard only, for tool servers, on the owner's own domain: never a shared host.
    expect(TOOLS_CSP_SOURCE).toBe(`https://*.${TOOLS_DOMAIN}`);
    expect(TOOLS_DOMAIN).toMatch(/^[a-z0-9-]+\.[a-z]+$/);
    expect(directive('connect-src').filter((source) => source.includes('*'))).toEqual([TOOLS_CSP_SOURCE]);
    for (const provider of Object.values(AI_PROVIDERS)) {
      for (const url of Object.values(provider.endpoints)) {
        // A full path, not a folder: CSP treats a trailing "/" as "everything below".
        expect(url.startsWith(`${provider.origin}/`)).toBe(true);
        expect(url).toMatch(/^https:\/\/[a-z0-9.-]+(\/[a-z0-9_-]+)+$/);
      }
    }
  });

  it('sends the other protective headers on every page', () => {
    expect(header('X-Content-Type-Options')).toBe('nosniff');
    expect(header('Referrer-Policy')).toBe('no-referrer');
    expect(header('X-Frame-Options')).toBe('DENY');
    expect(header('Permissions-Policy')).toContain('geolocation=()');
    expect(header('Strict-Transport-Security')).toBe('max-age=63072000; includeSubDomains');
  });
});

describe('tool servers and the CSP', () => {
  it('accepts as a tool server only an address the CSP lets the page call', () => {
    expect(toolServerUrl(`https://transit.${TOOLS_DOMAIN}/mcp`, TOOLS_DOMAIN)).toBe(`https://transit.${TOOLS_DOMAIN}/mcp`);
    for (const outside of [`https://${TOOLS_DOMAIN}/mcp`, `http://transit.${TOOLS_DOMAIN}/mcp`, `https://transit.${TOOLS_DOMAIN}.evil.com/mcp`, 'https://transit.onrender.com/mcp', `https://evil${TOOLS_DOMAIN}/mcp`]) {
      expect(toolServerUrl(outside, TOOLS_DOMAIN), outside).toBeNull();
    }
  });
});

describe('caching (vercel.json)', () => {
  const cacheControl = (source: string) => vercel.headers.find((rule) => rule.source === source)?.headers.find((h) => h.key === 'Cache-Control')?.value;

  it('never keeps the version file, so an open app learns of a new version as soon as it is deployed', () => {
    expect(cacheControl('/version.json')).toBe('no-store');
  });

  it('checks the page with the site before every use, so "לעדכן" loads the new version and not a kept copy', () => {
    expect(cacheControl('/')).toBe('no-cache');
  });

  it('keeps the built files for good: their names change with every build', () => {
    expect(cacheControl('/assets/(.*)')).toBe('public, max-age=31536000, immutable');
  });
});
