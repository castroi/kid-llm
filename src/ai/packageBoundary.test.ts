// @vitest-environment node
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { KID_AI_FILES, PACKAGE_FILES, packageBoundary } from '../../eslint/packageBoundary.js';

const linter = new Linter({ configType: 'flat' });
const config = [{ files: ['**/*.ts'], languageOptions: { parser: tseslint.parser }, plugins: { 'package-boundary': packageBoundary }, rules: { 'package-boundary/imports': 'error' as const } }];
function problems(code: string, file = 'src/ai/providers.ts'): string[] {
  const messages = linter.verify(code, config, file);
  // A parse error would also be a message: only the rule's own count.
  expect(messages.filter((message) => message.ruleId !== 'package-boundary/imports'), code).toEqual([]);
  return messages.map((message) => message.message);
}

describe('the package boundary', () => {
  it('names every file in src/ai/ once, in the package or out of it', () => {
    const here = fileURLToPath(new URL('.', import.meta.url));
    const files = readdirSync(here)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .map((name) => name.slice(0, -3))
      .sort();
    expect([...PACKAGE_FILES, ...KID_AI_FILES].sort()).toEqual(files);
    expect(PACKAGE_FILES.filter((name) => KID_AI_FILES.includes(name))).toEqual([]);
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
