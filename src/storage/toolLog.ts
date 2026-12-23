import type { SentToolCall, ToolCallEnd } from '@castroi/llm-providers';

/**
 * Every tool call that left the phone, for the parent area: what was sent, to which server, and
 * what came back. Written the moment a call goes out, so one that was stopped, failed or was cut by
 * iOS leaves a trace too, also when its answer was dropped or replaced by "try again". Kept on the
 * phone apart from the chats and the settings, never sent anywhere and never in a backup, and
 * removed by "delete all" and by forgetting the setup. An incognito chat's calls are not written
 * (src/app/useChat.ts).
 */
export const TOOL_LOG_KEY = 'kid-llm.toolLog.v1';

/** Calls kept: the newest ones. */
export const MAX_LOGGED_CALLS = 100;
/** What is kept of one result; the model got up to `MAX_TOOL_RESULT_CHARS`. */
export const MAX_LOGGED_RESULT_CHARS = 4_000;

export interface LoggedToolCall {
  id: string;
  at: number;
  server: string;
  name: string;
  /** The arguments as they were sent, as JSON. */
  sent: string;
  /** Made while the app was in a parent's own use. */
  parentUse: boolean;
  /** `sent`: nothing came back yet, or the app was closed before it did. */
  outcome: 'sent' | ToolCallEnd['outcome'];
  /** What came back, cut to `MAX_LOGGED_RESULT_CHARS`, and how long it was before that. */
  result?: string;
  resultChars?: number;
}

type KeyValue = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const OUTCOMES: readonly unknown[] = ['sent', 'answered', 'failed', 'stopped'];

function isLogged(raw: unknown): raw is LoggedToolCall {
  if (!raw || typeof raw !== 'object') return false;
  const { id, at, server, name, sent, parentUse, outcome, result, resultChars } = raw as Record<string, unknown>;
  return (
    [id, server, name, sent].every((text) => typeof text === 'string') &&
    typeof at === 'number' &&
    Number.isFinite(at) &&
    typeof parentUse === 'boolean' &&
    OUTCOMES.includes(outcome) &&
    (result === undefined || typeof result === 'string') &&
    (resultChars === undefined || typeof resultChars === 'number')
  );
}

/** The calls on the phone, newest first; none when there are none or they can't be read. */
export function loadToolLog(storage: KeyValue = localStorage): LoggedToolCall[] {
  try {
    const saved: unknown = JSON.parse(storage.getItem(TOOL_LOG_KEY) ?? '[]');
    return Array.isArray(saved) ? saved.filter(isLogged).slice(0, MAX_LOGGED_CALLS) : [];
  } catch {
    return [];
  }
}

/** Saves the calls, newest first. When they don't fit on the phone: `smaller`, if given, and then only the newer half, so the newest isn't the one lost. */
function save(calls: readonly LoggedToolCall[], storage: KeyValue, smaller: readonly LoggedToolCall[] = calls): boolean {
  for (const kept of [calls, smaller, smaller.slice(0, Math.ceil(smaller.length / 2))]) {
    try {
      storage.setItem(TOOL_LOG_KEY, JSON.stringify(kept));
      return true;
    } catch {
      // Tried again with fewer.
    }
  }
  return false;
}

/** Writes down a call that is going out now. False when the phone refused. */
export function logToolCall(call: SentToolCall & { id: string; at: number; parentUse: boolean }, storage: KeyValue = localStorage): boolean {
  const { id, at, server, name, args, parentUse } = call;
  const logged: LoggedToolCall = { id, at, server, name, sent: JSON.stringify(args), parentUse, outcome: 'sent' };
  return save([logged, ...loadToolLog(storage)].slice(0, MAX_LOGGED_CALLS), storage);
}

/** Adds how a call ended, without its result when that doesn't fit. A call no longer in the record (removed meanwhile) is not brought back. False when the phone refused. */
export function logToolCallEnd(id: string, end: ToolCallEnd, storage: KeyValue = localStorage): boolean {
  const calls = loadToolLog(storage);
  if (!calls.some((call) => call.id === id)) return true;
  const came = end.outcome === 'answered' ? { result: end.result.slice(0, MAX_LOGGED_RESULT_CHARS), resultChars: end.result.length } : {};
  const ended = (more: Partial<LoggedToolCall>) => calls.map((call) => (call.id === id ? { ...call, outcome: end.outcome, ...more } : call));
  return save(ended(came), storage, ended({}));
}

/** Removes the record. False when the phone refused. */
export function clearToolLog(storage: KeyValue = localStorage): boolean {
  try {
    storage.removeItem(TOOL_LOG_KEY);
    return true;
  } catch {
    return false;
  }
}
