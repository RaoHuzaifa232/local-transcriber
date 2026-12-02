import { describe, expect, it } from 'vitest';
import { wer, werCounts, words } from './wer.mjs';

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

describe('werCounts', () => {
  it('separates substitutions, deletions and insertions', () => {
    expect(werCounts('the cat sat on the mat', 'the cat sit on mat')).toMatchObject({ substitutions: 1, deletions: 1, insertions: 0, refWords: 6 });
    expect(werCounts('a b', 'a x b')).toMatchObject({ substitutions: 0, deletions: 0, insertions: 1 });
    expect(werCounts('a b c d', 'a d')).toMatchObject({ substitutions: 0, deletions: 2, insertions: 0 });
  });

  it('can drop fillers on both sides, and treats curly apostrophes and hyphens like plain ones', () => {
    expect(wer('so um the back-end uh works', 'so the back end works', { dropFillers: true })).toBe(0);
    expect(wer('so um the back-end works', 'so the back end works')).toBeGreaterThan(0);
    expect(wer("don’t stop", "don't stop")).toBe(0);
  });
});
