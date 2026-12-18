/**
 * kid-llm's own tools domain (working name): tool servers may only be on its subdomains. The CSP
 * allows `https://*.` + this, and nothing else for tools (vercel.json). It is kid-llm's setting,
 * not the shared code's: `toolServerUrl` and `McpSession` (packages/llm-providers/src/tools.ts) are handed it.
 */
export const TOOLS_DOMAIN = 'foondy.uk';
/** The CSP source for tool servers, as vercel.json lists it (securityHeaders.test.ts checks it). */
export const TOOLS_CSP_SOURCE = `https://*.${TOOLS_DOMAIN}`;
