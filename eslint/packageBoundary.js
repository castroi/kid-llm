import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The boundary of the shared provider package (Venice and PayPerQ), packages/llm-providers.
 * - Its files may import only each other, the exact `@noble` files listed here, and `Identity`
 *   and `EhbpError` from `ehbp`, so kid-llm's own rules (the child baseline, memory, settings, its
 *   tools domain) can't slip into what another app runs, and no other part of `ehbp` (one that
 *   could send without the enclave check) can be reached. Only index.ts re-exports, by name.
 * - The package's tests and helpers import nothing outside the package.
 * - kid-llm's own code reaches the package only through its name (index.ts); only its tests may
 *   reach a package file by path.
 * Every file in packages/llm-providers/src and src/ai must be named in a list here
 * (packageBoundary.test.ts checks), so nothing joins the package without a decision.
 */

/** The package's folder, from the repository's root. */
export const PACKAGE_DIR = 'packages/llm-providers';
/** The package's name, as kid-llm imports it. */
export const PACKAGE_NAME = '@castroi/llm-providers';

/** packages/llm-providers/src/<name>.ts files, besides index.ts. */
export const PACKAGE_FILES = [
  'addresses',
  'awsRoot',
  'catalog',
  'cbor',
  'chatLoop',
  'e2ee',
  'files',
  'intelRoot',
  'models',
  'nitroAttestation',
  'ppqReceipt',
  'providers',
  'redact',
  'sources',
  'sse',
  'tdxQuote',
  'tools',
];

/** src/ai/<name>.ts files: kid-llm's own, outside the package. */
export const KID_AI_FILES = ['baseline', 'send', 'toolsDomain'];

/** Packages a package file may import, by exact name; `ehbp` only by these named imports. */
export const ALLOWED_PACKAGES = [
  '@noble/ciphers/aes.js',
  '@noble/curves/secp256k1.js',
  '@noble/hashes/hkdf.js',
  '@noble/hashes/sha2.js',
  '@noble/hashes/sha3.js',
  '@noble/hashes/utils.js',
  'ehbp',
];
export const EHBP_NAMES = ['Identity', 'EhbpError'];

// Every path below is relative to the repository's root (this file's parent folder, whatever folder
// ESLint runs from), so a checkout under a folder with "src" or "packages" in its name changes nothing.
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PACKAGE_FILE = new RegExp(`^${PACKAGE_DIR}/src/(${[...PACKAGE_FILES, 'index'].join('|')})\\.ts$`);
const KID_TEST = /^src\/(test\/.+|.+\.test)\.tsx?$/;
const KID_FILE = /^src\/.+\.tsx?$/;
/** The `vi` calls that load a module by its path, as an import does. */
const VI_LOADERS = ['mock', 'doMock', 'unmock', 'doUnmock', 'importActual', 'importMock'];

/** The file being linted, from the repository's root, with forward slashes. */
function fromRoot(context) {
  return path.relative(ROOT, path.resolve(context.cwd, context.filename)).split(path.sep).join('/');
}

/** Where a relative path written in `file` leads, from the repository's root. */
function leadsTo(file, source) {
  return path.posix.normalize(path.posix.join(path.posix.dirname(file), source));
}

function sourceProblem(source, index) {
  if (typeof source !== 'string') return 'only a written import path is allowed';
  if (source.startsWith('./')) {
    return PACKAGE_FILES.includes(source.slice(2)) ? null : `${source} is not a package file`;
  }
  if (index) return `${source} is not a package file`;
  return ALLOWED_PACKAGES.includes(source) ? null : `${source} is outside the package boundary`;
}

/** The path of an import as written, from a node that has one. */
function written(sourceNode) {
  return sourceNode && sourceNode.type === 'Literal' ? sourceNode.value : undefined;
}

const importsRule = {
  meta: {
    type: 'problem',
    docs: { description: 'Package files import only package files, the listed packages, and Identity and EhbpError from ehbp.' },
    schema: [],
  },
  create(context) {
    const filename = fromRoot(context);
    if (!PACKAGE_FILE.test(filename)) return {};
    const index = filename === `${PACKAGE_DIR}/src/index.ts`;
    const report = (node, message) => context.report({ node, message: `Package boundary: ${message}.` });
    const check = (node, sourceNode) => {
      const source = written(sourceNode);
      const problem = sourceProblem(source, index);
      if (problem) report(node, problem);
      return problem ? null : source;
    };
    return {
      ImportDeclaration(node) {
        if (check(node, node.source) !== 'ehbp') return;
        for (const spec of node.specifiers) {
          if (spec.type !== 'ImportSpecifier' || spec.imported.type !== 'Identifier' || !EHBP_NAMES.includes(spec.imported.name)) {
            report(spec, `from ehbp only ${EHBP_NAMES.join(' and ')} may be imported`);
          }
        }
        if (node.specifiers.length === 0) report(node, 'ehbp may not be imported for its side effects');
      },
      ExportNamedDeclaration(node) {
        if (!node.source) return;
        check(node, node.source);
        if (!index) report(node, 'only index.ts re-exports');
      },
      ExportAllDeclaration(node) {
        report(node, 'no export *: index.ts names what it re-exports');
      },
      ImportExpression(node) {
        report(node, 'no dynamic import');
      },
      TSImportEqualsDeclaration(node) {
        report(node, 'no import = require()');
      },
      TSImportType(node) {
        // typescript-eslint 8 names the path `source`; older versions had it as `argument`.
        const given = 'source' in node ? node.source : node.argument;
        check(node, given && given.type === 'TSLiteralType' ? given.literal : given);
      },
      CallExpression(node) {
        if (node.callee.type === 'Identifier' && node.callee.name === 'require') report(node, 'no require()');
      },
      // import.meta.glob and new URL(…, import.meta.url) load files by a path no import shows.
      MetaProperty(node) {
        if (node.meta.name === 'import') report(node, 'no import.meta');
      },
    };
  },
};

/** Every way a module names another: the nodes that carry a path, `vi`'s loaders included. */
function eachSource(report) {
  // `vi` under whatever name the file gave it, and any name for vitest's whole module.
  const vitestNames = new Set(['vi']);
  return {
    ImportDeclaration: (node) => {
      if (node.source.value === 'vitest') {
        for (const spec of node.specifiers) {
          if (spec.type !== 'ImportSpecifier' || (spec.imported.type === 'Identifier' && spec.imported.name === 'vi')) vitestNames.add(spec.local.name);
        }
      }
      report(node, written(node.source));
    },
    ExportNamedDeclaration: (node) => node.source && report(node, written(node.source)),
    ExportAllDeclaration: (node) => report(node, written(node.source)),
    ImportExpression: (node) => report(node, written(node.source)),
    TSImportType: (node) => {
      const given = 'source' in node ? node.source : node.argument;
      report(node, written(given && given.type === 'TSLiteralType' ? given.literal : given));
    },
    TSImportEqualsDeclaration: (node) => report(node, node.moduleReference.type === 'TSExternalModuleReference' ? written(node.moduleReference.expression) : undefined),
    CallExpression: (node) => {
      const callee = node.callee;
      if (callee.type === 'Identifier' && callee.name === 'require') return report(node, written(node.arguments[0]));
      if (callee.type !== 'MemberExpression' || callee.object.type !== 'Identifier' || !vitestNames.has(callee.object.name)) return;
      if (callee.computed || callee.property.type !== 'Identifier') return report(node, undefined, 'computed vi');
      const first = node.arguments[0];
      // vi.mock(import('./x')) is checked as the import it holds.
      if (VI_LOADERS.includes(callee.property.name) && first && first.type !== 'ImportExpression') report(node, written(first));
    },
    // import.meta.glob and new URL(…, import.meta.url) load files by a path no import shows.
    MetaProperty: (node) => node.meta.name === 'import' && report(node, undefined, 'import.meta'),
  };
}

const packageTestsRule = {
  meta: { type: 'problem', docs: { description: "Everything in the package but its own code (its tests and helpers) imports nothing outside the package." }, schema: [] },
  create(context) {
    const filename = fromRoot(context);
    if (!filename.startsWith(`${PACKAGE_DIR}/`) || PACKAGE_FILE.test(filename)) return {};
    const outside = (node, what) => context.report({ node, message: `Package boundary: ${what} is outside the package.` });
    const sources = eachSource((node, source, kind) => {
      if (kind === 'import.meta') return context.report({ node, message: 'Package boundary: no import.meta in the package’s tests; read files with a path inside the package.' });
      if (kind === 'computed vi') return context.report({ node, message: 'Package boundary: call vi’s loaders by name.' });
      if (typeof source !== 'string') return context.report({ node, message: 'Package boundary: only a written import path is allowed.' });
      if (source === PACKAGE_NAME || source.includes(`${PACKAGE_NAME}/`) || source.startsWith('/')) return outside(node, source);
      // createRequire loads by a path no import shows.
      if (source === 'module' || source === 'node:module') return outside(node, source);
      if (source.startsWith('.') && !leadsTo(filename, source).startsWith(`${PACKAGE_DIR}/`)) outside(node, source);
    });
    // vitest's loaders take a path too, so `vi` may be used only as `vi.name(…)`, where the path is
    // checked: never renamed, destructured, passed on, called through .call, or reached as a namespace.
    // `vi` is checked wherever it appears, also above its import line.
    const vitestNames = new Set(['vi']);
    const strict = (node, message) => context.report({ node, message: `Package boundary: ${message}.` });
    return {
      ...sources,
      ImportDeclaration(node) {
        if (node.source.value === 'vitest') {
          for (const spec of node.specifiers) {
            if (spec.type !== 'ImportSpecifier') strict(spec, 'import vitest by name, never as a whole');
            else if (spec.imported.type === 'Identifier' && spec.imported.name === 'vi') {
              if (spec.local.name !== 'vi') strict(spec, 'import vi as vi');
              vitestNames.add(spec.local.name);
            }
          }
        }
        sources.ImportDeclaration(node);
      },
      ExportNamedDeclaration(node) {
        if (node.source && node.source.value === 'vitest') strict(node, 'no re-export from vitest');
        sources.ExportNamedDeclaration(node);
      },
      ExportAllDeclaration(node) {
        if (node.source.value === 'vitest') strict(node, 'no re-export from vitest');
        sources.ExportAllDeclaration(node);
      },
      ImportExpression(node) {
        if (node.source.type === 'Literal' && node.source.value === 'vitest') strict(node, 'import vitest by name, never by import()');
        sources.ImportExpression(node);
      },
      MemberExpression(node) {
        if (node.computed && node.object.type === 'Identifier' && node.object.name === 'process') strict(node, 'name what is read from process');
      },
      Identifier(node) {
        if (node.name === 'getBuiltinModule') return strict(node, 'no getBuiltinModule (createRequire loads by a path no import shows)');
        if (!vitestNames.has(node.name)) return;
        const parent = node.parent;
        if (parent.type === 'ImportSpecifier') return;
        // A property named vi (`x.vi`, `{ vi: 1 }`) is not vitest's.
        if ((parent.type === 'MemberExpression' && parent.property === node && !parent.computed) || (parent.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand)) return;
        const called = parent.type === 'MemberExpression' && parent.object === node && !parent.computed && parent.parent.type === 'CallExpression' && parent.parent.callee === parent;
        if (!called) strict(node, 'use vi only as vi.name(…)');
      },
    };
  },
};

const kidImportsRule = {
  meta: { type: 'problem', docs: { description: "kid-llm's code reaches the package only through its name; only tests reach its files." }, schema: [] },
  create(context) {
    const filename = fromRoot(context);
    if (!KID_FILE.test(filename) || KID_TEST.test(filename)) return {};
    const refuse = (node, why) => context.report({ node, message: `Package boundary: ${why}; kid-llm's code imports the package as ${PACKAGE_NAME}, never one of its files.` });
    return eachSource((node, source, kind) => {
      if (kind === 'import.meta') return refuse(node, 'no import.meta in kid-llm’s code');
      if (kind === 'computed vi') return;
      if (typeof source !== 'string') return refuse(node, 'only a written import path is allowed');
      const reaches = source.includes(`${PACKAGE_NAME}/`) || /(^|\/)(packages|node_modules)\//.test(source) || (source.startsWith('.') && leadsTo(filename, source).startsWith(`${PACKAGE_DIR}/`));
      if (reaches) return refuse(node, `${source} reaches into the package`);
      // A test file may reach the package's files, so code that ships must not import one.
      if (source.startsWith('.') && /(^|\/)test(\/|$)|\.test(\.|$)/.test(leadsTo(filename, source))) refuse(node, `${source} is a test file`);
    });
  },
};

export const packageBoundary = { rules: { imports: importsRule, 'package-tests': packageTestsRule, 'kid-imports': kidImportsRule } };
