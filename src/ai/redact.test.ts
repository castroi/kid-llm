// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { HIDDEN, MASK, redactSecret } from './redact';

const KEY = 'sk-ab12cd34ef56gh78';

describe('taking a secret out of a message', () => {
  it('takes out every exact copy', () => {
    expect(redactSecret(`bad key ${KEY}, again ${KEY}`, KEY)).toBe(`bad key ${MASK}, again ${MASK}`);
  });

  it('takes out a piece of it, of six characters or more', () => {
    expect(redactSecret('key ending cd34ef56gh78 is disabled', KEY)).toBe(`key ending ${MASK} is disabled`);
    expect(redactSecret('key sk-ab12 is disabled', KEY)).toBe(`key ${MASK} is disabled`);
  });

  it('takes out a short form that keeps its first and last four', () => {
    expect(redactSecret('key sk-a...gh78 was revoked', KEY)).toBe(`key ${MASK} was revoked`);
    expect(redactSecret('key sk-a****gh78 was revoked', KEY)).toBe(`key ${MASK} was revoked`);
    expect(redactSecret('key sk-a…gh78 was revoked', KEY)).toBe(`key ${MASK} was revoked`);
  });

  it('can not be split by a character that does not show', () => {
    expect(redactSecret('key sk-ab12\u200bcd34ef56gh78 here', KEY)).toBe(`key ${MASK} here`);
    expect(redactSecret('key sk-ab\u202e12cd34ef56gh78 here', KEY)).toBe(`key ${MASK} here`);
    const more = [0x180b, 0x180f, 0x206a, 0x206f, 0xfff0, 0xfff8, 0x1bca0, 0x1d173, 0x1d17a, 0xe0080, 0xe0100, 0xe0fff].map((c) => String.fromCodePoint(c));
    for (const hidden of ['\u00ad', '\u034f', '\ufe0f', '\u3164', '\uffa0', '\u115f', '\u17b4', ...more]) {
      expect(redactSecret(`key sk-ab${hidden}12cd3${hidden}4ef56${hidden}gh78 here`, KEY)).toBe(`key ${MASK} here`);
    }
  });

  it('keeps tab, new line and carriage return, and what shows', () => {
    expect('a\tb\nc\rd אבג ❤'.replace(HIDDEN, '')).toBe('a\tb\nc\rd אבג ❤');
  });

  it('leaves the rest as it was, also five characters of it', () => {
    expect(redactSecret('model not found: openai/gpt-test', KEY)).toBe('model not found: openai/gpt-test');
    expect(redactSecret('code ab12c here', KEY)).toBe('code ab12c here');
  });

  it('does nothing without a secret, and only exact copies of a very short one', () => {
    expect(redactSecret('anything', '')).toBe('anything');
    expect(redactSecret('a abc b ab', 'abc')).toBe(`a ${MASK} b ab`);
  });

  it('takes a secret with characters a pattern would read specially', () => {
    expect(redactSecret('k a+b*c(d)e[f]g? k', 'a+b*c(d)e[f]g?')).toBe(`k ${MASK} k`);
    expect(redactSecret('k a+b*...f]g? k', 'a+b*c(d)e[f]g?')).toBe(`k ${MASK} k`);
  });
});
