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
