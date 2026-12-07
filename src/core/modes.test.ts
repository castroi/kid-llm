import { describe, expect, it } from 'vitest';
import { MODES, modesFor, PARENT_CHAT_MODES } from './modes';

describe('modesFor', () => {
  it('offers every mode for her, and only chat, drawing and tools in a parent\'s own chat', () => {
    expect(modesFor(false)).toBe(MODES);
    expect(modesFor(true).map((m) => m.id)).toEqual(['chat', 'draw', 'tools']);
    expect(PARENT_CHAT_MODES).not.toContain('search');
    expect(PARENT_CHAT_MODES).not.toContain('math');
  });
});
