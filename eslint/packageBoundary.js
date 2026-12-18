/**
 * The boundary of the code that will become the shared provider package (Venice and PayPerQ).
 * Those files may import only each other, the exact `@noble` files listed here, and `Identity` and
 * `EhbpError` from `ehbp`, so kid-llm's own rules (the child baseline, memory, settings, its tools
 * domain) can't slip into what another app runs, and no other part of `ehbp` (one that could send
 * without the enclave check) can be reached. A file added to src/ai/ must be named in one of the
 * two lists (packageBoundary.test.ts checks), so nothing joins the package without a decision.
 */

/** src/ai/<name>.ts files that go into the package. */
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

/** src/ai/<name>.ts files that are kid-llm's own and stay out of the package. */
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

const PACKAGE_FILE = new RegExp(`(^|/)src/ai/(${PACKAGE_FILES.join('|')})\\.ts$`);

function sourceProblem(source) {
  if (typeof source !== 'string') return 'only a written import path is allowed';
  if (source.startsWith('./')) {
    return PACKAGE_FILES.includes(source.slice(2)) ? null : `${source} is not a package file`;
  }
  return ALLOWED_PACKAGES.includes(source) ? null : `${source} is outside the package boundary`;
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
    const report = (node, message) => context.report({ node, message: `Package boundary: ${message}.` });
    const check = (node, sourceNode) => {
      const source = sourceNode && sourceNode.type === 'Literal' ? sourceNode.value : undefined;
      const problem = sourceProblem(source);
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
        if (node.source) {
          check(node, node.source);
          report(node, 'a package file does not re-export from another module');
        }
      },
      ExportAllDeclaration(node) {
        check(node, node.source);
        report(node, 'a package file does not re-export from another module');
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

export const packageBoundary = { rules: { imports: importsRule } };
