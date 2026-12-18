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

const PACKAGE_FILE = new RegExp(`(^|/)${PACKAGE_DIR}/src/(${[...PACKAGE_FILES, 'index'].join('|')})\\.ts$`);
const PACKAGE_TEST = new RegExp(`(^|/)${PACKAGE_DIR}/(src/[A-Za-z0-9.]+\\.test\\.ts|test/.+\\.ts)$`);
const KID_TEST = /(^|\/)src\/(test\/.+|.+\.test)\.tsx?$/;
const KID_FILE = /(^|\/)src\/.+\.tsx?$/;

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
    const filename = context.filename.replaceAll('\\', '/');
    if (!PACKAGE_FILE.test(filename)) return {};
    const index = filename.endsWith('/src/index.ts');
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
    };
  },
};

/** Every way a module names another: the nodes that carry a path. */
function eachSource(report) {
  return {
    ImportDeclaration: (node) => report(node, written(node.source)),
    ExportNamedDeclaration: (node) => node.source && report(node, written(node.source)),
    ExportAllDeclaration: (node) => report(node, written(node.source)),
    ImportExpression: (node) => report(node, written(node.source)),
    TSImportType: (node) => {
      const given = 'source' in node ? node.source : node.argument;
      report(node, written(given && given.type === 'TSLiteralType' ? given.literal : given));
    },
  };
}

const packageTestsRule = {
  meta: { type: 'problem', docs: { description: "The package's tests and helpers import nothing outside the package." }, schema: [] },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    const match = PACKAGE_TEST.exec(filename);
    if (!match) return {};
    // Depth below the package's folder: src/x.test.ts is 1, test/a/b.ts is 2.
    const depth = match[2].split('/').length - 1;
    return eachSource((node, source) => {
      if (typeof source !== 'string') return context.report({ node, message: 'Package boundary: only a written import path is allowed.' });
      if (source === PACKAGE_NAME || source.startsWith(`${PACKAGE_NAME}/`) || source.startsWith('/')) {
        return context.report({ node, message: `Package boundary: ${source} is outside the package.` });
      }
      if (!source.startsWith('.')) return;
      const ups = source.split('/').filter((part) => part === '..').length;
      if (ups > depth) context.report({ node, message: `Package boundary: ${source} is outside the package.` });
    });
  },
};

const kidImportsRule = {
  meta: { type: 'problem', docs: { description: "kid-llm's code reaches the package only through its name; only tests reach its files." }, schema: [] },
  create(context) {
    const filename = context.filename.replaceAll('\\', '/');
    if (filename.includes(`/${PACKAGE_DIR}/`) || filename.startsWith(`${PACKAGE_DIR}/`) || !KID_FILE.test(filename) || KID_TEST.test(filename)) return {};
    return eachSource((node, source) => {
      if (typeof source !== 'string') return;
      if (source.startsWith(`${PACKAGE_NAME}/`) || /(^|\/)packages\//.test(source)) {
        context.report({ node, message: `Package boundary: kid-llm's code imports the package as ${PACKAGE_NAME}, never one of its files.` });
      }
    });
  },
};

export const packageBoundary = { rules: { imports: importsRule, 'package-tests': packageTestsRule, 'kid-imports': kidImportsRule } };
