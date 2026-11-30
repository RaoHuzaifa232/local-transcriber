import { describe, expect, it } from 'vitest';
import { wer, words } from './wer.mjs';

describe('words', () => {
  it('ignores case and punctuation but keeps apostrophes', () => {
    expect(words("Hello, World! Don't stop.")).toEqual(['hello', 'world', "don't", 'stop']);
  });
});

describe('wer', () => {
  it('is 0 for identical text, whatever the punctuation', () => {
    expect(wer('The cat sat.', 'the cat sat')).toBe(0);
  });

  it('counts substitutions, deletions and insertions against the reference length', () => {
    expect(wer('the cat sat on the mat', 'the cat sit on mat')).toBeCloseTo(2 / 6); // sat->sit, "the" deleted
    expect(wer('a b', 'a x b')).toBe(0.5); // one insertion
  });

  it('handles empty input', () => {
    expect(wer('', '')).toBe(0);
    expect(wer('', 'extra')).toBe(1);
  });
});
