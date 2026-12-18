// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { KID_AI_FILES, PACKAGE_FILES, packageBoundary } from '../../eslint/packageBoundary.js';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const linter = new Linter({ configType: 'flat' });
const config = [{ files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, plugins: { 'package-boundary': packageBoundary }, rules: { 'package-boundary/imports': 'error' as const } }];
function problems(code: string, file = 'src/ai/providers.ts'): string[] {
  const messages = linter.verify(code, config, file);
  // A parse error would also be a message: only the rule's own count.
  expect(messages.filter((message) => message.ruleId !== 'package-boundary/imports'), code).toEqual([]);
  return messages.map((message) => message.message);
}

describe('the package boundary', () => {
  it('names every file in src/ai/ once, in the package or out of it, and holds nothing else', () => {
    const entries = readdirSync(HERE);
    // Only tests, their snapshots and listed .ts files: no folder, .tsx, .js or .mts slips past the lists.
    expect(entries.filter((name) => name !== '__snapshots__' && !/^[A-Za-z0-9]+(\.[A-Za-z0-9]+)*\.test\.tsx?$|^[A-Za-z0-9]+\.ts$/.test(name))).toEqual([]);
    expect(entries.filter((name) => name.endsWith('.tsx') && !name.endsWith('.test.tsx'))).toEqual([]);
    const files = entries
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => name.slice(0, -3))
      .sort();
    expect([...PACKAGE_FILES, ...KID_AI_FILES].sort()).toEqual(files);
    expect(PACKAGE_FILES.filter((name) => KID_AI_FILES.includes(name))).toEqual([]);
  });

  it('has no package file reach past the rule: no switched-off check, no reference, no build-time value, no worker', () => {
    // The lint rule sees imports only; these reach code or values without one.
    const unseen = [
      /eslint-(disable|enable)(-next-line|-line)?(?![^\n]*\b(no-control-regex)\b)/,
      /package-boundary/,
      /\/\/\/\s*<reference/,
      /import\.meta/,
      /__APP_/,
      /\b(Shared)?Worker\s*\(/,
      /\b(globalThis|module|self|window)\s*\.\s*require\b/,
    ];
    for (const name of PACKAGE_FILES) {
      const text = readFileSync(`${HERE}${name}.ts`, 'utf8');
      for (const pattern of unseen) expect(pattern.test(text), `${name}.ts: ${pattern}`).toBe(false);
    }
  });

  it('runs every test of src/ai/ on Node, the runtime another app (a server) gives this code', () => {
    const tests = readdirSync(HERE, { recursive: true, encoding: 'utf8' }).filter((name) => /\.test\.tsx?$/.test(name));
    expect(tests.length).toBeGreaterThan(20);
    for (const name of tests) expect(/^\/\/ @vitest-environment node\r?\n/.test(readFileSync(`${HERE}${name}`, 'utf8')), name).toBe(true);
  });

  it('keeps kid-llm’s own files out of the package', () => {
    for (const kid of ['baseline', 'send', 'toolsDomain']) expect(PACKAGE_FILES).not.toContain(kid);
  });

  it('lets a package file import package files, the listed @noble files, and Identity and EhbpError from ehbp', () => {
    expect(problems("import { AiError } from './providers';\nimport type { PpqReceipt } from './ppqReceipt';\nimport { sha256 } from '@noble/hashes/sha2.js';\nimport { EhbpError, Identity } from 'ehbp';", 'src/ai/chatLoop.ts')).toEqual([]);
  });

  it('refuses anything else from a package file', () => {
    const refused = [
      "import { systemPromptFor } from './baseline';",
      "import { TOOLS_DOMAIN } from './toolsDomain';",
      "import { sendChat } from './send';",
      "import { memoryBlock } from '../core/memory';",
      "import { loadSettings } from '../storage/settings';",
      "import type { Chat } from '../core/chat';",
      "import { x } from './providers.ts';",
      "import { x } from './sub/providers';",
      "import { sha512 } from '@noble/hashes/sha512.js';",
      "import { sha256 } from '@noble/hashes';",
      "import { createEncryptedFetch } from 'ehbp';",
      "import ehbp from 'ehbp';",
      "import * as ehbp from 'ehbp';",
      "import { Identity as I, Transport } from 'ehbp';",
      "import 'ehbp';",
      "import 'react';",
      "export { Identity } from 'ehbp';",
      "export * from './models';",
      "const m = await import('./models');",
      "import fs = require('node:fs');",
      "const fs = require('node:fs');",
      "type S = import('../storage/settings').Settings;",
    ];
    for (const code of refused) expect(problems(code), code).not.toEqual([]);
  });

  it('applies to package files only: kid-llm’s files and the tests may import what they need', () => {
    const code = "import { memoryBlock } from '../core/memory';";
    expect(problems(code, 'src/ai/send.ts')).toEqual([]);
    expect(problems(code, 'src/ai/providers.test.ts')).toEqual([]);
    for (const name of PACKAGE_FILES) expect(problems(code, `src/ai/${name}.ts`), name).not.toEqual([]);
  });
});
