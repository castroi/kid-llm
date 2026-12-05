import { afterEach, describe, expect, it } from 'vitest';
import { forgetSendProblems, MAX_SEND_PROBLEMS, noteSendProblem, recentSendProblems } from './sendProblems';

describe('send problems', () => {
  afterEach(forgetSendProblems);

  it('keeps the newest first, and only the newest few', () => {
    noteSendProblem('a');
    noteSendProblem('b');
    expect(recentSendProblems()).toEqual(['b', 'a']);
    for (let i = 0; i < MAX_SEND_PROBLEMS + 3; i++) noteSendProblem(`p${i}`);
    expect(recentSendProblems()).toHaveLength(MAX_SEND_PROBLEMS);
    expect(recentSendProblems()[0]).toBe(`p${MAX_SEND_PROBLEMS + 2}`);
  });

  it('gives a copy, so the list can only change through noteSendProblem', () => {
    noteSendProblem('x');
    recentSendProblems().push('y');
    expect(recentSendProblems()).toEqual(['x']);
  });
});
