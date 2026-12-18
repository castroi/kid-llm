# @castroi/llm-providers

Chat calls to Venice and PayPerQ, with the enclave checks they rest on, shared by kid-llm and,
later, other apps (an eval MCP server). Private; not published. kid-llm links it from this folder
(an npm workspace) and imports it only by its name; `src/index.ts` names everything it exposes.

## What it does
- **Venice:** chat with end-to-end encryption to a model whose Intel TDX attestation is checked
  first (`attest`, `e2ee.ts`, `tdxQuote.ts`), pictures, models, the key check.
- **PayPerQ:** every chat call sealed (EHBP, `ehbp` 0.2.0) to PayPerQ's AWS Nitro enclave after its
  document is checked (`checkPpqEnclave`, `nitroAttestation.ts`), and its routing receipt
  (`ppqReceipt.ts`).
- **The chat loop** (`runChat`, `chatLoop.ts`): timeouts, tool rounds through MCP servers
  (`tools.ts`), a budget of calls.
- Every address it calls is on a fixed list (`addresses.ts`), and the key is kept out of errors
  (`redact.ts`).

## What a caller must do
- **Pass a stop signal** to `runChat`. One answer ends after `CHAT_TOTAL_TIMEOUT_MS` (10 minutes)
  whatever the provider does, or sooner with `totalTimeoutMs`. Wrap the other calls in
  `withDeadline`, since they don't time out by themselves.
- **Name the tools domain** (`toolsDomain`, `isToolsDomain`): one you control, never a shared host.
  Nothing else limits where tool calls go; kid-llm's own limit is its CSP.
- **Write the system prompt for the call's shape** (`shapeCall`): `runChat` refuses a call whose
  shape differs from the one it was written for, but it can't read what the prompt says.
- **Never show or log `AiError` details to anyone but the account's owner** (`revealDetail()`),
  since a provider may quote the user's message in one.
- **Say "encrypted" only as far as it goes.** `e2ee-to-attested-model` means encrypted to the key
  of an enclave Intel's signature vouched for, not which software runs there.
  `sealed-to-attested-ppq-proxy` stops at PayPerQ's enclave, which forwards the text in the clear
  to the model's provider.
- **Go through `runChat`, not around it.** `ADAPTERS` and `McpSession` are exported for tests and
  for kid-llm's own checks, but they skip `runChat`'s guards: `McpSession.callTool` sends whatever
  arguments it is given (no `limitArguments`, no list of tools that are on, no round limits), and an
  adapter called alone has no timeout, no redaction of the key and no check of the call's shape.

## Not yet
- **Its own tests don't reach its coverage bar alone.** CI prints that figure; much of
  `providers.ts`, `chatLoop.ts` and `tools.ts` is tested only through kid-llm's `sendChat`. That
  must be fixed before the package leaves this repository.
- **Proven on Node 22 only** (kid-llm's `nodeRuntime.test.ts`), besides the phone's WebKit.
  Another runtime needs its own run.
- **Its PayPerQ check reads the PCR0 list from PayPerQ's `main` branch**, as kid-llm does.

## Before it leaves this repository
Decided on 18 December 2026, after a security review of how it is shared. It is not published to
npm, and no tarball or GitHub Packages is used. Another repository takes it as a git dependency
pinned to a full 40-character commit (`github:castroi/llm-providers#<commit>`). Each condition below
must hold first:

- **kid-llm keeps its own copy**, in this folder, brought up to date by a pull request from a
  pinned commit and reviewed as a diff. kid-llm never takes it as a git dependency, because Vercel
  would then need a GitHub token. Every pull request's preview build could read it, and kid-llm
  keeps no secret.
- **No scripts, checked.** `package.json` keeps no `scripts`, and the package's CI fails if it gets
  any. A consumer's CI reads `package.json` at the pinned commit before it installs anything, and
  stops if it has any, since it is not certain that npm skips a git dependency's `prepare` script
  under `--ignore-scripts` (a check after the install would come too late). Every `npm ci` keeps
  `--ignore-scripts`.
- **One read-only key, for one step.** A consumer reads the repository with an SSH deploy key, or a
  fine-grained token that can only read its contents. The key is an Actions secret given only to
  the install step, never put in `.npmrc`, in the address or in a saved `.git/config`. The same
  holds wherever the consumer deploys: a platform that installs it needs that key, so prefer one
  that installs from a build CI made. npm
  records the commit as `git+ssh://…#<commit>`, with no file hash, so the commit is what fixes
  the content. The libraries the package brings in keep their hashes in the consumer's lockfile.
- **No commit can vanish.** The new repository's `main` forbids force-push and deletion, and each
  commit a consumer uses is tagged, with a ruleset that forbids deleting or moving tags. A pinned commit can't change; a deleted one would only make
  installs fail.
- **Never by name from a registry.** The `castroi` name on npm must be reserved first, so
  `@castroi` can't be served by anyone else should the dependency ever be written as a version.
- **TypeScript stays source**, so what is reviewed is what runs; `erasableSyntaxOnly` is to be
  turned on in its tsconfig first (it is not yet). A
  consumer compiles it with `tsx` or a bundler: Node's own type stripping refuses files under
  `node_modules`.
- **Its own tests reach 90% and 80%** (above, "Not yet").
- **A consumer runs `npm audit`** on the libraries the package brings in.

Still to check then: whether npm really skips a git dependency's scripts with `--ignore-scripts`
on the npm version in use, and whether the `castroi` name on npm is free.
