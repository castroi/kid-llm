// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ESLint, Linter } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { ALLOWED_PACKAGES, KID_AI_FILES, PACKAGE_DIR, PACKAGE_FILES, PACKAGE_NAME, packageBoundary } from '../../eslint/packageBoundary.js';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const AI = `${ROOT}src/ai/`;
const PKG = `${ROOT}${PACKAGE_DIR}/`;
const RULES = ['package-boundary/imports', 'package-boundary/package-tests', 'package-boundary/kid-imports'];
const linter = new Linter({ configType: 'flat' });
const config = [
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: { parser: tseslint.parser },
    plugins: { 'package-boundary': packageBoundary },
    rules: Object.fromEntries(RULES.map((rule) => [rule, 'error' as const])),
  },
];

/** What the boundary rules say about `code` written in `file`; a parse error fails the test rather than count. */
function problems(code: string, file: string): string[] {
  const messages = linter.verify(code, config, file);
  expect(messages.filter((message) => !RULES.includes(message.ruleId ?? '')), code).toEqual([]);
  return messages.map((message) => message.message);
}

const pkgFile = (name: string) => `${PACKAGE_DIR}/src/${name}.ts`;
const read = (path: string) => readFileSync(path, 'utf8');

describe('the package boundary: what is where', () => {
  it('the package’s src holds the listed files, index.ts and their tests, and nothing else', () => {
    const entries = readdirSync(`${PKG}src`);
    expect(entries.filter((name) => !/^[A-Za-z0-9]+(\.[A-Za-z0-9]+)*\.test\.ts$|^[A-Za-z0-9]+\.ts$/.test(name))).toEqual([]);
    const files = entries.filter((name) => !name.endsWith('.test.ts')).map((name) => name.slice(0, -3));
    expect(files.sort()).toEqual([...PACKAGE_FILES, 'index'].sort());
  });

  it('the package’s folder holds its manifest, readme, two tsconfigs, src and test, and nothing else', () => {
    const entries = readdirSync(PKG).filter((name) => name !== 'node_modules');
    expect(entries.sort()).toEqual(['README.md', 'package.json', 'src', 'test', 'tsconfig.json', 'tsconfig.test.json']);
  });

  it('the package’s test folder holds only .ts helpers', () => {
    expect(readdirSync(`${PKG}test`).filter((name) => !/^[A-Za-z0-9]+\.ts$/.test(name))).toEqual([]);
  });

  it('src/ai/ holds kid-llm’s own files, their tests and the request snapshots, and nothing else', () => {
    const entries = readdirSync(AI);
    expect(entries.filter((name) => name !== '__snapshots__' && !/^[A-Za-z0-9]+(\.[A-Za-z0-9]+)*\.test\.tsx?$|^[A-Za-z0-9]+\.ts$/.test(name))).toEqual([]);
    const files = entries.filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts')).map((name) => name.slice(0, -3));
    expect(files.sort()).toEqual([...KID_AI_FILES].sort());
    for (const kid of ['baseline', 'send', 'toolsDomain']) expect(PACKAGE_FILES).not.toContain(kid);
  });

  it('runs every test of src/ai/ and of the package on Node, the runtime a server gives this code', () => {
    const tests = [
      ...readdirSync(AI, { recursive: true, encoding: 'utf8' }).map((name) => `${AI}${name}`),
      ...readdirSync(PKG, { recursive: true, encoding: 'utf8' }).map((name) => `${PKG}${name}`),
    ].filter((path) => /\.test\.tsx?$/.test(path) && !path.includes('/node_modules/'));
    expect(tests.length).toBeGreaterThan(25);
    for (const path of tests) expect(/^\/\/ @vitest-environment node\r?\n/.test(read(path)), path).toBe(true);
  });

  it('has no package file reach past the rules: no switched-off check, no reference, no build-time value, no worker', () => {
    // The lint rules see imports only; these reach code or values without one.
    const unseen = [
      /eslint-(disable|enable)(-next-line|-line)?(?![^\n]*\b(no-control-regex)\b)/,
      /package-boundary/,
      /\/\/\/\s*<reference/,
      /import\.meta/,
      /__APP_/,
      /\b(Shared)?Worker\s*\(/,
      /\b(globalThis|module|self|window)\s*\.\s*require\b/,
    ];
    for (const name of [...PACKAGE_FILES, 'index']) {
      const text = read(`${PKG}src/${name}.ts`);
      for (const pattern of unseen) expect(pattern.test(text), `${name}.ts: ${pattern}`).toBe(false);
    }
  });
});

describe('the package boundary: the lint rules', () => {
  it('are on, in the repository’s own config, for every real file they guard', async () => {
    const eslint = new ESLint({ cwd: ROOT });
    const guarded = [...PACKAGE_FILES, 'index'].map((name) => `${PKG}src/${name}.ts`);
    for (const path of [...guarded, `${AI}send.ts`, `${ROOT}src/app/App.tsx`, `${PKG}test/nitro.ts`, `${PKG}src/cbor.test.ts`]) {
      const rules = ((await eslint.calculateConfigForFile(path)) as { rules?: Record<string, unknown> } | undefined)?.rules ?? {};
      for (const rule of RULES) expect(rules[rule], `${rule} on ${path}`).toEqual([2]);
    }
    // And each package file is really one the imports rule acts on, by its path on disk.
    for (const path of guarded) expect(problems("import { memoryBlock } from '../core/memory';", path), path).not.toEqual([]);
  });

  it('let a package file import package files, the listed @noble files, and Identity and EhbpError from ehbp', () => {
    const allowed = ["import { AiError } from './providers';", "import type { PpqReceipt } from './ppqReceipt';", ...ALLOWED_PACKAGES.filter((name) => name !== 'ehbp').map((name) => `import { x } from '${name}';`), "import { EhbpError, Identity } from 'ehbp';"];
    expect(problems(allowed.join('\n'), pkgFile('chatLoop'))).toEqual([]);
  });

  it('refuse anything else from a package file', () => {
    const refused = [
      "import { systemPromptFor } from './baseline';",
      "import { TOOLS_DOMAIN } from './toolsDomain';",
      "import { sendChat } from './send';",
      "import { memoryBlock } from '../../../src/core/memory';",
      "import { memoryBlock } from '../core/memory';",
      "import type { Chat } from '../../../src/core/chat';",
      "import { x } from './index';",
      "import { x } from './providers.ts';",
      "import { x } from './sub/providers';",
      "import { x } from '../test/nitro';",
      `import { x } from '${PACKAGE_NAME}';`,
      "import { sha512 } from '@noble/hashes/sha512.js';",
      "import { sha256 } from '@noble/hashes';",
      "import { createEncryptedFetch } from 'ehbp';",
      "import ehbp from 'ehbp';",
      "import * as ehbp from 'ehbp';",
      "import { Identity as I, Transport } from 'ehbp';",
      "import 'ehbp';",
      "import 'react';",
      "export { Identity } from 'ehbp';",
      "export { isModelId } from './models';",
      "export * from './models';",
      "const m = await import('./models');",
      "import fs = require('node:fs');",
      "const fs = require('node:fs');",
      "type S = import('../../../src/storage/settings').Settings;",
      "const all = (import.meta as unknown as { glob: (p: string) => unknown }).glob('../../../src/storage/*.ts');",
      "const url = new URL('./awsRoot.ts', import.meta.url);",
    ];
    for (const code of refused) expect(problems(code, pkgFile('providers')), code).not.toEqual([]);
  });

  it('let index.ts re-export package files by name only', () => {
    expect(problems("export { isModelId, type ModelInfo } from './models';", pkgFile('index'))).toEqual([]);
    for (const code of ["export * from './models';", "export { Identity } from 'ehbp';", "export { x } from '@noble/hashes/sha2.js';", "export { x } from './index';", "export { x } from '../../../src/ai/send';"]) {
      expect(problems(code, pkgFile('index')), code).not.toEqual([]);
    }
  });

  it('keep the package’s tests and helpers inside the package', () => {
    const inside = ["import { AiError } from './providers';", "import { nitroDocument } from '../test/nitro';", "import { describe } from 'vitest';", "import { readFileSync } from 'node:fs';"];
    expect(problems(inside.join('\n'), `${PACKAGE_DIR}/src/cbor.test.ts`)).toEqual([]);
    expect(problems("import { cborHead } from '../src/cbor';\nimport { x } from './quote';", `${PACKAGE_DIR}/test/nitro.ts`)).toEqual([]);
    for (const [code, file] of [
      ["import { sendChat } from '../../../src/ai/send';", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["import { mcpServer } from '../../../src/test/mcp';", `${PACKAGE_DIR}/src/cbor.test.ts`],
      [`import { AiError } from '${PACKAGE_NAME}';`, `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["import { x } from '../../src/core/chat';", `${PACKAGE_DIR}/test/nitro.ts`],
      ["const m = await import('../../../src/ai/send');", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["vi.mock('../../../src/storage/settings');", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["vi.doMock('../../../src/storage/settings', () => ({}));", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["const a = await vi.importActual('../../../src/ai/send');", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["const a = await vi.importMock('../../src/ai/send');", `${PACKAGE_DIR}/test/nitro.ts`],
      ["vi.mock(name);", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["import { x } from '/abs/src/ai/send';", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["import { x } from '../../src/ai/send';", `${PACKAGE_DIR}/vitest.setup.ts`],
      ["import { vi as v } from 'vitest';\nv.mock('../../../src/storage/settings');", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["vi['importActual']('../../../src/ai/send');", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["const all = import.meta.glob('../../../src/ai/*.ts', { eager: true });", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["import { createRequire } from 'node:module';", `${PACKAGE_DIR}/src/cbor.test.ts`],
      ["import { createRequire } from 'module';", `${PACKAGE_DIR}/test/nitro.ts`],
    ]) {
      expect(problems(code, file), code).not.toEqual([]);
    }
  });

  it('let the package’s tests use vi only as vi.name(…), where the path is checked', () => {
    const file = `${PACKAGE_DIR}/src/cbor.test.ts`;
    const head = "import { vi } from 'vitest';\n";
    expect(problems(`${head}vi.mock('./awsRoot');\nconst f = vi.fn();\nconst o = { vi: 1 };\nconst p = o.vi;`, file)).toEqual([]);
    const cases: [string, RegExp][] = [
      ["import * as vt from 'vitest';\nawait vt.vi.importActual('../../../src/ai/send');", /never as a whole/],
      ["import { vi as v } from 'vitest';\nv.mock('../../../src/storage/settings');", /import vi as vi/],
      [`${head}const { importActual } = vi;`, /only as vi\.name/],
      [`${head}vi.importActual.call(vi, '../../../src/ai/send');`, /only as vi\.name/],
      [`${head}(0, vi.importActual)('../../../src/ai/send');`, /only as vi\.name/],
      [`${head}const v = vi;`, /only as vi\.name/],
      [`${head}vi['importActual']('../../../src/ai/send');`, /only as vi\.name/],
      ["export { vi as v } from 'vitest';", /no re-export from vitest/],
      ["export * from 'vitest';", /no re-export from vitest/],
      ["process.getBuiltinModule('node:module');", /getBuiltinModule/],
      ["process['getBuiltin' + 'Module']('node:module');", /name what is read from process/],
      ["const { vi: v } = await import('vitest');", /never by import\(\)/],
      ["const { importActual } = vi;\nimport { vi } from 'vitest';", /only as vi\.name/],
      [`${head}vi.importActual('../../../src/ai/send');`, /outside the package/],
    ];
    for (const [code, expected] of cases) expect(problems(code, file).join('\n'), code).toMatch(expected);
  });

  it('let kid-llm’s code reach the package only by its name, and its tests reach its files', () => {
    expect(problems(`import { AiError } from '${PACKAGE_NAME}';`, 'src/ai/send.ts')).toEqual([]);
    expect(problems(`import { AiError } from '${PACKAGE_NAME}';`, 'src/app/App.tsx')).toEqual([]);
    for (const code of ["import { attest } from '../../packages/llm-providers/src/providers';", `import { attest } from '${PACKAGE_NAME}/src/providers';`, "export { x } from '../../packages/llm-providers/src/models';"]) {
      expect(problems(code, 'src/ai/send.ts'), code).not.toEqual([]);
      expect(problems(code, 'src/app/useChat.ts'), code).not.toEqual([]);
    }
    for (const code of [
      "import { attest } from '../../node_modules/@castroi/llm-providers/src/providers';",
      "import { attest } from '../../packages/llm-providers';",
      "import { attest } from '../../packages/./llm-providers/src/providers';",
      "const m = await import(`../../packages/llm-providers/src/${name}`);",
      'const m = await import(name);',
      "const all = import.meta.glob('../../packages/llm-providers/src/*.ts');",
      "const url = new URL('../../packages/llm-providers/src/awsRoot.ts', import.meta.url);",
      "export { attest } from '../test/bridge';",
      "import { x } from '../ai/send.test';",
      "import { fakeParent } from '../test/fakeParent';",
    ]) {
      expect(problems(code, 'src/app/useChat.ts'), code).not.toEqual([]);
    }
    expect(problems("import { attest } from '../../packages/llm-providers/src/providers';", 'src/ai/e2eeChat.test.ts')).toEqual([]);
    expect(problems("import { AiError } from '../../packages/llm-providers/src/providers';", 'src/test/fakeParent.ts')).toEqual([]);
  });
});

describe('the package boundary: paths are read from the repository’s root', () => {
  it('whatever folder ESLint runs from (ESLint itself lints only files inside it)', () => {
    const say = (cwd: string, code: string, file: string) => new Linter({ configType: 'flat', cwd }).verify(code, config, `${ROOT}${file}`).map((message) => message.message);
    for (const cwd of [PKG, `${PKG}src`]) {
      expect(say(cwd, "import { memoryBlock } from '../core/memory';", pkgFile('providers')), cwd).not.toEqual([]);
      expect(say(cwd, "import { AiError } from './providers';", pkgFile('chatLoop')), cwd).toEqual([]);
    }
    expect(say(PKG, "import { sendChat } from '../../../src/ai/send';", `${PACKAGE_DIR}/src/cbor.test.ts`)).not.toEqual([]);
    expect(say(`${ROOT}src/app`, "import { attest } from '../../packages/llm-providers/src/providers';", 'src/app/App.tsx')).not.toEqual([]);
    expect(say(`${ROOT}src/app`, `import { AiError } from '${PACKAGE_NAME}';`, 'src/app/App.tsx')).toEqual([]);
  });
});

describe('the package boundary: the manifests and the lockfile', () => {
  const pkg = JSON.parse(read(`${PKG}package.json`)) as Record<string, unknown>;
  const root = JSON.parse(read(`${ROOT}package.json`)) as Record<string, Record<string, string> | string[] | string>;
  const lock = JSON.parse(read(`${ROOT}package-lock.json`)) as { packages: Record<string, { version?: string; link?: boolean; resolved?: string }> };
  const CRYPTO = ['@noble/ciphers', '@noble/curves', '@noble/hashes', '@panva/hpke-noble', 'ehbp', 'hpke'];

  it('the package’s manifest is private, has no scripts, and opens only its index', () => {
    expect(Object.keys(pkg).sort()).toEqual(['dependencies', 'description', 'exports', 'name', 'private', 'type', 'version']);
    expect(pkg.name).toBe(PACKAGE_NAME);
    expect(pkg.private).toBe(true);
    expect(pkg.type).toBe('module');
    expect(pkg.exports).toEqual({ '.': './src/index.ts' });
  });

  it('pins each crypto library exactly, the same in the package and in the app', () => {
    const deps = pkg.dependencies as Record<string, string>;
    const rootDeps = root.dependencies as Record<string, string>;
    expect(Object.keys(deps).sort()).toEqual(CRYPTO);
    for (const name of CRYPTO) {
      expect(deps[name], name).toMatch(/^\d+\.\d+\.\d+$/);
      expect(rootDeps[name], name).toBe(deps[name]);
    }
  });

  it('the lockfile holds one copy of each crypto library, at the pinned version', () => {
    const deps = pkg.dependencies as Record<string, string>;
    for (const name of CRYPTO) {
      const copies = Object.keys(lock.packages).filter((path) => path.endsWith(`node_modules/${name}`));
      expect(copies, name).toEqual([`node_modules/${name}`]);
      expect(lock.packages[`node_modules/${name}`]?.version, name).toBe(deps[name]);
    }
  });

  it('the app gets the package from its folder, never from the registry', () => {
    expect(root.workspaces).toEqual([PACKAGE_DIR]);
    expect(Object.keys((root.dependencies as Record<string, string>) ?? {})).not.toContain(PACKAGE_NAME);
    expect(Object.keys((root.devDependencies as Record<string, string>) ?? {})).not.toContain(PACKAGE_NAME);
    expect(lock.packages[`node_modules/${PACKAGE_NAME}`]).toEqual({ resolved: PACKAGE_DIR, link: true });
  });
});
