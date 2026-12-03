/**
 * Why tool calls were refused or failed lately, for the parent area only. Kept in memory,
 * never on the phone's storage, in a backup or in a log, like an AiError's detail: a tool
 * server's message could hold words from her question. Gone when the app is closed.
 */

/** Problems kept: the newest ones. */
export const MAX_TOOL_PROBLEMS = 10;

let recent: string[] = [];

/** Adds the problems of one answer, newest first. */
export function noteToolProblems(problems: readonly string[]): void {
  recent = [...[...problems].reverse(), ...recent].slice(0, MAX_TOOL_PROBLEMS);
}

/** The newest problems first. */
export function recentToolProblems(): string[] {
  return [...recent];
}

/** For tests: forgets every problem. */
export function forgetToolProblems(): void {
  recent = [];
}
