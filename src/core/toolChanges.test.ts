import { describe, expect, it } from 'vitest';
import { sameTool, toolChanges } from './toolChanges';

const tool = (parameters: Record<string, unknown>, description = 'Find a place') => ({ name: 'geocode', description, parameters });

describe('what changed in a tool', () => {
  it('is nothing when only the order of the keys changed', () => {
    const a = tool({ type: 'object', properties: { q: { type: 'string' }, n: { type: 'number' } } });
    const b = tool({ properties: { n: { type: 'number' }, q: { type: 'string' } }, type: 'object' });
    expect(sameTool(a, b)).toBe(true);
    expect(toolChanges(a, b)).toEqual([]);
  });

  it('names each field, with what it was and what it is', () => {
    const a = tool({ type: 'object', properties: { q: { type: 'string', enum: ['he'] }, old: {} } });
    const b = tool({ type: 'object', properties: { q: { type: 'string', enum: ['he', 'en'] }, 'a › b': { type: 'string' } } }, 'Find it');
    expect(sameTool(a, b)).toBe(false);
    expect(toolChanges(a, b)).toEqual([
      { path: 'description', before: '"Find a place"', now: '"Find it"' },
      { path: 'parameters › properties › q › enum', before: '["he"]', now: '["he","en"]' },
      { path: 'parameters › properties › old', before: '{}' },
      { path: 'parameters › properties › "a › b" › type', now: '"string"' },
    ]);
  });

  it('sees a change of kind that reads the same, and a key named __proto__', () => {
    const text = tool({ type: 'object', default: '1' });
    const number = tool({ type: 'object', default: 1 });
    expect(sameTool(text, number)).toBe(false);
    expect(toolChanges(text, number)).toEqual([{ path: 'parameters › default', before: '"1"', now: '1' }]);
    const odd = tool(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}}}') as Record<string, unknown>);
    expect(sameTool(tool({ type: 'object', properties: {} }), odd)).toBe(false);
    expect(toolChanges(tool({ type: 'object', properties: {} }), odd)).toContainEqual({ path: 'parameters › properties › __proto__ › type', now: '"string"' });
  });
});
