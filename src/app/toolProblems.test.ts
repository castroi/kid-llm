import { afterEach, describe, expect, it } from 'vitest';
import { forgetToolProblems, MAX_TOOL_PROBLEMS, noteToolProblems, recentToolProblems } from './toolProblems';

describe('tool problems', () => {
  afterEach(forgetToolProblems);

  it('keeps the newest first, and only the newest few', () => {
    noteToolProblems(['a1', 'a2']);
    noteToolProblems(['b1']);
    expect(recentToolProblems()).toEqual(['b1', 'a2', 'a1']);
    noteToolProblems(Array.from({ length: MAX_TOOL_PROBLEMS + 3 }, (_, i) => `p${i}`));
    expect(recentToolProblems()).toHaveLength(MAX_TOOL_PROBLEMS);
    expect(recentToolProblems()[0]).toBe(`p${MAX_TOOL_PROBLEMS + 2}`);
  });

  it('gives a copy, so the list can only change through noteToolProblems', () => {
    noteToolProblems(['x']);
    recentToolProblems().push('y');
    expect(recentToolProblems()).toEqual(['x']);
  });
});
