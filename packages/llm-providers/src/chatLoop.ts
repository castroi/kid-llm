import { ADAPTERS, AiError, type ChatMessage, type ChatResult, type AttestedEncryption, type FetchLike, type ToolCall } from './providers';
import type { PpqReceipt } from './ppqReceipt';
import type { AiProviderId } from './catalog';
import { cleanText, isToolsDomain, limitArguments, McpSession, type EnabledTool } from './tools';

/**
 * The chat loop: one answer from a provider, with its timeouts, and in the tools mode the rounds of
 * tool calls the phone makes itself, within a budget of calls. It holds no policy about who the call
 * is for: the instructions, memory notes and skills come in already written, as one system prompt
 * (src/ai/send.ts builds it for kid-llm). What the call is shaped as (search, files, tools, E2EE)
 * is worked out here, by `shapeCall`, from what was asked.
 */

/** Nothing from the provider for this long means the call hangs. A long answer is fine: everything it sends restarts the clock. */
export const CHAT_IDLE_TIMEOUT_MS = 60_000;
/**
 * No text of the answer for this long ends the call too, however busy the connection looks:
 * a model may think for a while before it writes, but a stream of empty lines must not keep
 * the call open for ever.
 */
export const CHAT_NO_TEXT_TIMEOUT_MS = 180_000;
/**
 * One whole answer, every pass and tool call included, however the provider keeps it busy: the
 * idle and no-text clocks restart with every piece, so a provider that drips text could keep a call
 * open until the answer's length limit. After this the answer ends as a timeout, keeping what came.
 */
export const CHAT_TOTAL_TIMEOUT_MS = 600_000;
/** One tool call, from asking the server to its whole answer. */
export const TOOL_TIMEOUT_MS = 20_000;
/** Rounds of tool calls in one answer; after them the model answers with what it has. */
export const MAX_TOOL_ROUNDS = 4;
/** Tool calls run in one round; the model gets the limit line for the rest. */
export const MAX_TOOL_CALLS_PER_ROUND = 4;
/**
 * The arguments of all the tool calls of one answer together, as JSON text. A route takes a few
 * hundred characters; without this, 16 calls could carry about 32,000 characters of her chat out.
 */
export const MAX_TOOL_ARGUMENTS_PER_ANSWER = 4_000;

/** What the model gets instead of a tool's answer. Fixed lines: nothing of a server's error reaches the model or her. */
export const TOOL_REFUSED = 'This tool call was not allowed. Answer without it.';
export const TOOL_FAILED = 'The tool failed and gave no answer. Answer without it.';
export const TOOL_EMPTY = 'The tool found nothing.';
export const TOOL_LIMIT = 'No more tool calls are allowed for this answer. Answer with what you have.';

/**
 * The most a loop may ask: model requests (each pass of the loop is one, however many requests the
 * provider's own checks make), tool calls, and characters in the arguments of those calls. Counted
 * before each one goes out.
 */
export interface CallBudget {
  modelRequests: number;
  toolCalls: number;
  toolArgumentChars: number;
}

/**
 * The most the loop itself ever asks: passes 0 to MAX_TOOL_ROUNDS + 1 (the last one gets the limit
 * line), and MAX_TOOL_CALLS_PER_ROUND tools in each of MAX_TOOL_ROUNDS rounds. Their arguments may
 * reach their limit before the calls do.
 */
export const DEFAULT_BUDGET: CallBudget = { modelRequests: MAX_TOOL_ROUNDS + 2, toolCalls: MAX_TOOL_ROUNDS * MAX_TOOL_CALLS_PER_ROUND, toolArgumentChars: MAX_TOOL_ARGUMENTS_PER_ANSWER };

export const defaultFetch: FetchLike = (url, init) => fetch(url, init);

/**
 * The key as it is sent: without the spaces or line breaks a paste can add (they would
 * also stop the key from being recognised and removed from an error message). No key: no call.
 */
export function usableKey(apiKey: string): string {
  const key = apiKey.trim();
  if (!key) throw new AiError('unauthorized', 'no key');
  return key;
}

/**
 * Runs `work` with a signal that aborts on the caller's stop, after `timeoutMs` without a
 * call to `alive`, or after `noProgressMs` without a call to `progress`, and reports whether
 * it was a stop or a timeout.
 */
export async function withDeadline<T>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  work: (signal: AbortSignal, alive: () => void, progress: () => void) => Promise<T>,
  noProgressMs?: number,
): Promise<T> {
  // Stopped before it started: don't call the provider at all.
  if (signal?.aborted) throw new AiError('cancelled');
  const controller = new AbortController();
  let timedOut = false;
  const expire = () => {
    timedOut = true;
    controller.abort();
  };
  let timer = setTimeout(expire, timeoutMs);
  const alive = () => {
    clearTimeout(timer);
    timer = setTimeout(expire, timeoutMs);
  };
  let progressTimer = noProgressMs === undefined ? undefined : setTimeout(expire, noProgressMs);
  const progress = () => {
    if (noProgressMs === undefined) return;
    clearTimeout(progressTimer);
    progressTimer = setTimeout(expire, noProgressMs);
  };
  const onStop = () => controller.abort();
  signal?.addEventListener('abort', onStop);
  try {
    return await work(controller.signal, alive, progress);
  } catch (err) {
    // An abort makes fetch (or reading the answer) fail with a plain AbortError; say which abort it was.
    if (controller.signal.aborted && !(err instanceof AiError)) {
      throw new AiError(timedOut ? 'timeout' : 'cancelled');
    }
    throw err;
  } finally {
    clearTimeout(timer);
    clearTimeout(progressTimer);
    signal?.removeEventListener('abort', onStop);
  }
}

/** What a call is asked for, before its shape is worked out. */
export interface CallAsk {
  provider: AiProviderId;
  /** The whole conversation so far, oldest first. */
  messages: ChatMessage[];
  /** Search: `auto` (Venice only) lets the model decide, and counts as a search in every way. */
  webSearch?: boolean | 'auto';
  /** The model was tagged for end-to-end encryption. */
  e2ee?: boolean;
  tools?: EnabledTool[];
}

/** What a call is: worked out once, by `shapeCall`, for both the instructions and the request. */
export interface CallShape {
  searching: boolean;
  webSearchAuto: boolean;
  withFile: boolean;
  withTools: boolean;
  e2ee: boolean;
  /** The messages as sent: a search drops files and tool turns; tool turns go only with tools offered. */
  messages: ChatMessage[];
  tools: EnabledTool[];
}

/**
 * The shape of a call. A search call never carries a file or a tool's answer: what goes into a
 * search also reaches a search engine. Only her messages carry files (an answer's are never sent).
 * Tools never go with a search or a file. Earlier tool turns go only with a call that offers tools,
 * and so with the lines about tool results: elsewhere a tool's text would reach the model without
 * them. A call with tools, a search or a file is never encrypted, since the phone reads and calls
 * tools itself, and Venice takes no search or file with E2EE.
 */
export function shapeCall(ask: CallAsk): CallShape {
  // Only Venice lets the model decide; anywhere else such a call is refused, never sent as something else.
  if (ask.webSearch === 'auto' && ask.provider !== 'venice') throw new AiError('bad-request', 'only Venice lets the model decide when to search');
  const searching = ask.webSearch === true || ask.webSearch === 'auto';
  const asGiven: ChatMessage[] = searching ? ask.messages.filter((m) => m.role !== 'tool').map(({ role, content }) => ({ role, content })) : ask.messages;
  const withFile = asGiven.some((message) => message.role === 'user' && (message.files ?? []).length > 0);
  const tools = searching || withFile ? [] : (ask.tools ?? []);
  const withTools = tools.length > 0;
  // Their text before the tool call is also in the answer that followed, so nothing she saw is lost.
  const messages = withTools ? asGiven : asGiven.filter((m) => m.role !== 'tool' && (m.toolCalls ?? []).length === 0);
  return { searching, webSearchAuto: ask.webSearch === 'auto', withFile, withTools, e2ee: ask.e2ee === true && !searching && !withFile && !withTools, messages, tools };
}

/** The flags of a shape: what the instructions were written for. */
export type ShapeFlags = Pick<CallShape, 'searching' | 'withFile' | 'withTools' | 'e2ee'>;

/** A tool call as it leaves the phone: the server, the tool, and the arguments after they were checked and cleaned. */
export interface SentToolCall {
  server: string;
  name: string;
  args: Record<string, unknown>;
}

/** How a sent tool call ended: `result` is what the server answered, as the model gets it. */
export type ToolCallEnd = { outcome: 'answered'; result: string } | { outcome: 'failed' | 'stopped' };

export interface LoopRequest extends CallAsk {
  model: string;
  apiKey: string;
  /** The whole system message, already written for this call's shape; empty sends none. */
  systemPrompt: string;
  /**
   * The shape the system prompt was written for. The loop works the shape out again from the same
   * ask and refuses a call whose shape differs, so the instructions can't drift from the request.
   */
  writtenFor: ShapeFlags;
  /** The most this answer may ask for. */
  budget: CallBudget;
  /**
   * The domain every tool server must be on (`toolServerUrl`, packages/llm-providers/src/tools.ts). No default: a
   * call that offers tools with a domain `isToolsDomain` refuses sends nothing.
   */
  toolsDomain: string;
  /** PayPerQ only: ask for zero data retention. */
  zdr?: boolean;
  toolTimeoutMs?: number;
  /** Asked before every request and every tool call: once it says no, the answer ends as cancelled. */
  stillSameHands?: () => boolean;
  /** The tools that may still be called, as they are now. Absent = the tools the answer started with. */
  toolsNow?: () => readonly EnabledTool[];
  /** Called right before a tool call goes out, never for a refused one; what it returns is called once, with how the call ended. */
  onToolCall?: (call: SentToolCall) => (end: ToolCallEnd) => void;
  onDelta: (text: string) => void;
  /** Called on every piece of the answer and after every request a model answered. */
  onModelAnswered?: () => void;
  onAttestedEncryption?: (kind: AttestedEncryption) => void;
  onReceipt?: (receipt: PpqReceipt) => void;
  /** The caller's stop. Required: a caller that never stops still gets `totalTimeoutMs`. */
  signal: AbortSignal;
  fetch?: FetchLike;
  /** The most one whole answer may take (`CHAT_TOTAL_TIMEOUT_MS` when absent). */
  totalTimeoutMs?: number;
  idleTimeoutMs?: number;
  noTextTimeoutMs?: number;
}

/** What `runChat` (and `sendChat`) returns: the answer, and in the tools mode what was asked of tools on the way. */
export interface ChatAnswer extends ChatResult {
  /**
   * The tools mode: every reply that asked for tools and every tool's answer, in order (roles
   * `assistant` with `toolCalls`, and `tool`). Kept with the answer so a follow-up has them.
   * Absent when no tool was asked for.
   */
  toolTurns?: ChatMessage[];
  /** Why a tool call was refused or failed, for the parent area only: never stored or logged. */
  toolProblems?: string[];
}

/**
 * Asks the provider and streams the answer back. In the tools mode, when the model asks for tools
 * the phone calls them (packages/llm-providers/src/tools.ts), adds their answers and asks again: at most
 * `MAX_TOOL_ROUNDS` rounds, and never more than the budget. Throws AiError with a reason the UI
 * can explain; after a stop, a timeout or a dropped connection the pieces already delivered are a
 * partial answer the caller may keep.
 */
export async function runChat(req: LoopRequest): Promise<ChatAnswer> {
  const apiKey = usableKey(req.apiKey);
  const { searching, webSearchAuto, withFile, withTools, e2ee, messages, tools } = shapeCall(req);
  // This guard compares the call's shape only, never what the system prompt says: whatever calls
  // runChat must itself keep notes out of a search call (sendChat does; its test proves it).
  const told = req.writtenFor;
  if (told.searching !== searching || told.withFile !== withFile || told.withTools !== withTools || told.e2ee !== e2ee) {
    throw new AiError('bad-request', 'the instructions were written for another kind of call');
  }
  if (withTools && !isToolsDomain(req.toolsDomain)) throw new AiError('bad-request', 'no tools domain was named');
  if (req.signal.aborted) throw new AiError('cancelled');
  // One clock for the whole answer: it stops every pass and tool call through their own signal.
  const whole = new AbortController();
  let overTime = false;
  const timer = setTimeout(() => {
    // Her stop wins: a stop already on its way is never turned into a timeout.
    if (req.signal.aborted) return;
    overTime = true;
    whole.abort();
  }, req.totalTimeoutMs ?? CHAT_TOTAL_TIMEOUT_MS);
  const onStop = () => whole.abort();
  req.signal.addEventListener('abort', onStop);
  try {
    return await answer({ ...req, signal: whole.signal }, { searching, webSearchAuto, withFile, withTools, e2ee, messages, tools }, apiKey);
  } catch (err) {
    if (overTime && !req.signal.aborted) throw new AiError('timeout', 'the whole answer took too long');
    throw err;
  } finally {
    clearTimeout(timer);
    req.signal.removeEventListener('abort', onStop);
  }
}

/** The loop itself, under the whole answer's clock (`req.signal` is that clock's). */
async function answer(req: LoopRequest, shape: Pick<CallShape, 'searching' | 'webSearchAuto' | 'withFile' | 'withTools' | 'e2ee' | 'messages' | 'tools'>, apiKey: string): Promise<ChatAnswer> {
  const { searching, webSearchAuto, withTools, e2ee, messages, tools } = shape;
  const fetchFn = req.fetch ?? defaultFetch;
  let modelRequests = 0;
  let toolCallsRun = 0;
  let argumentChars = 0;
  /** Counts a call's arguments, unless they are over what is left for this answer. */
  const spend = (chars: number): boolean => {
    if (argumentChars + chars > req.budget.toolArgumentChars) return false;
    argumentChars += chars;
    return true;
  };
  const ask = (conversation: ChatMessage[]) => {
    if (modelRequests >= req.budget.modelRequests) throw new AiError('bad-request', 'the budget of model requests is used up');
    modelRequests++;
    const work = (signal: AbortSignal, alive: () => void, progress: () => void) =>
      ADAPTERS[req.provider].streamChat({
        model: req.model,
        systemPrompt: req.systemPrompt,
        messages: conversation,
        apiKey,
        webSearch: searching,
        ...(webSearchAuto ? { webSearchAuto: true } : {}),
        e2ee,
        ...(req.zdr === true ? { zdr: true } : {}),
        ...(withTools ? { tools: tools.map((tool) => tool.spec) } : {}),
        signal,
        fetch: fetchFn,
        onDelta: (text) => {
          progress();
          req.onModelAnswered?.();
          req.onDelta(text);
        },
        ...(req.onAttestedEncryption ? { onAttestedEncryption: req.onAttestedEncryption } : {}),
        ...(req.onReceipt ? { onReceipt: req.onReceipt } : {}),
        onAlive: alive,
      });
    return withDeadline(req.signal, req.idleTimeoutMs ?? CHAT_IDLE_TIMEOUT_MS, work, req.noTextTimeoutMs ?? CHAT_NO_TEXT_TIMEOUT_MS);
  };

  const conversation = [...messages];
  const turns: ChatMessage[] = [];
  const problems: string[] = [];
  const sessions = new Map<string, McpSession>();
  let text = '';
  // Each pass asks the model once; with tools, at most MAX_TOOL_ROUNDS rounds run, and one more
  // pass gets the limit line. The tools stay offered on every pass, so the request stays valid.
  for (let pass = 0; ; pass++) {
    sameHands(req);
    const result = await ask(conversation);
    req.onModelAnswered?.();
    if (result.finishReason === 'content_filter') throw new AiError('refused');
    text += result.text;
    const calls = withTools ? (result.toolCalls ?? []) : [];
    if (calls.length === 0 || pass > MAX_TOOL_ROUNDS) {
      if (text === '') throw new AiError('bad-response', calls.length > 0 ? 'still asking for tools after the limit' : 'no answer text');
      const { toolCalls: _asked, ...answer } = result;
      void _asked;
      return { ...answer, text, ...(turns.length > 0 ? { toolTurns: turns } : {}), ...(problems.length > 0 ? { toolProblems: problems } : {}) };
    }
    const runs = pass < MAX_TOOL_ROUNDS;
    const answers = await Promise.all(
      calls.map(async (call, index): Promise<ChatMessage> => {
        // Counted before any call goes out (this part runs for every call before the first await).
        const allowed = runs && index < MAX_TOOL_CALLS_PER_ROUND && toolCallsRun < req.budget.toolCalls;
        if (allowed) toolCallsRun++;
        return { role: 'tool', toolCallId: call.id, content: allowed ? await runTool(call, tools, sessions, fetchFn, req, problems, spend) : TOOL_LIMIT };
      }),
    );
    const asked: ChatMessage = { role: 'assistant', content: result.text, toolCalls: calls };
    conversation.push(asked, ...answers);
    turns.push(asked, ...answers);
  }
}

/** The tool is still offered as the settings say now (`toolsNow`): the same name on the same server. */
function stillOffered(req: LoopRequest, tool: EnabledTool): boolean {
  return !req.toolsNow || req.toolsNow().some((now) => now.server === tool.server && now.spec.name === tool.spec.name);
}

/** Ends the answer as cancelled once the app changed hands (`stillSameHands`). */
function sameHands(req: LoopRequest): void {
  if (req.stillSameHands && !req.stillSameHands()) throw new AiError('cancelled', 'the app changed hands');
}

/**
 * Calls one tool the model asked for, and returns what the model gets back: the tool's answer,
 * or a fixed line when the call is refused (a tool that is not on, arguments that are not
 * what the tool takes: `limitArguments`, or more than this answer may still send: `spend`) or fails. Only her "עצירה", or the app changing hands, ends the whole answer.
 */
async function runTool(call: ToolCall, tools: readonly EnabledTool[], sessions: Map<string, McpSession>, fetchFn: FetchLike, req: LoopRequest, problems: string[], spend: (chars: number) => boolean): Promise<string> {
  // Before anything else: a tool is never called for whoever holds the app now.
  sameHands(req);
  // The model wrote this name: cleaned before the parent area shows it.
  const name = cleanText(call.name, 64);
  const tool = tools.find((t) => t.spec.name === call.name);
  if (!tool || !stillOffered(req, tool)) {
    problems.push(`asked for a tool that is not on: ${name}`);
    return TOOL_REFUSED;
  }
  let parsed: unknown;
  try {
    parsed = call.arguments.trim() === '' ? {} : JSON.parse(call.arguments);
  } catch {
    parsed = null;
  }
  const args = limitArguments(parsed, tool.spec.parameters);
  if (!args) {
    problems.push(`${name}: arguments are not what the tool takes`);
    return TOOL_REFUSED;
  }
  if (!spend(JSON.stringify(args).length)) {
    problems.push(`${name}: more text than one answer may send to tools`);
    return TOOL_LIMIT;
  }
  let ended: ((end: ToolCallEnd) => void) | undefined;
  try {
    let session = sessions.get(tool.server);
    if (!session) {
      session = new McpSession(tool.server, req.toolsDomain, tool.token, fetchFn);
      sessions.set(tool.server, session);
    }
    const running = session;
    // Checked again once the session is open, right before the call goes out: opening it takes a round trip.
    const beforeCall = () => {
      sameHands(req);
      if (!stillOffered(req, tool)) throw new AiError('bad-request', 'tool was turned off during the answer');
      ended = req.onToolCall?.({ server: tool.server, name: tool.spec.name, args });
    };
    const answer = await withDeadline(req.signal, req.toolTimeoutMs ?? TOOL_TIMEOUT_MS, (signal) => running.callTool(tool.spec.name, args, signal, beforeCall));
    ended?.({ outcome: 'answered', result: answer });
    return answer.trim() === '' ? TOOL_EMPTY : answer;
  } catch (err) {
    const stopped = err instanceof AiError && err.reason === 'cancelled';
    ended?.({ outcome: stopped ? 'stopped' : 'failed' });
    if (stopped) throw err;
    problems.push(`${name}: ${err instanceof AiError ? `${err.reason} ${err.revealDetail()}`.trim() : 'failed'}`);
    return TOOL_FAILED;
  }
}

