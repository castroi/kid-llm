/**
 * Why her messages failed lately, for the parent area only: the reason and the provider's or the
 * app's own detail (for PayPerQ, which step of the enclave check or the seal failed). Kept in
 * memory, never on the phone's storage, in a backup or in a log, like an AiError's detail: a
 * provider's message could quote part of what she wrote. Gone when the app is closed. She sees
 * only "משהו לא עובד".
 */

/** Problems kept: the newest ones. */
export const MAX_SEND_PROBLEMS = 10;

let recent: string[] = [];

/** Adds one failed message's problem, newest first. */
export function noteSendProblem(problem: string): void {
  recent = [problem, ...recent].slice(0, MAX_SEND_PROBLEMS);
}

/** The newest problems first. */
export function recentSendProblems(): string[] {
  return [...recent];
}

/** For tests: forgets every problem. */
export function forgetSendProblems(): void {
  recent = [];
}
