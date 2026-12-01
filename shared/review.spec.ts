import { describe, expect, it } from 'vitest';
import type { Edits, Segment } from './api';
import { reviewFlags } from './review';

const seg = (text: string, p = 0.9): Segment => ({
  start: 0, end: 1, text, words: text.split(' ').filter(Boolean).map((w) => ({ text: w, p })),
});
const none: Edits = { text: {}, dismissed: [] };
const kinds = (segments: Segment[], edits = none) => reviewFlags(segments, edits).map((f) => `${f.segment}:${f.kind}`);

describe('reviewFlags', () => {
  it('passes ordinary speech without flags', () => {
    expect(kinds([seg('Good morning to you.'), seg('How is the weather in Melbourne?'), seg('Yeah.'), seg('Yeah.')])).toEqual([]);
  });

  it('flags a longer line that repeats, and short lines from the third in a row', () => {
    const loop = "we're going to do with it and i think that's going to be really interesting";
    expect(kinds([seg(loop), seg(loop), seg(loop)])).toEqual(['1:repeated', '2:repeated']);
    expect(kinds([seg('Yeah.'), seg('Yeah.'), seg('yeah')])).toEqual(['2:repeated']);
  });

  it('flags wording Whisper invents during silence', () => {
    expect(kinds([seg('Thank you for watching!'), seg('[BLANK_AUDIO]'), seg('♪ ♪')])).toEqual(['0:hallucination', '1:hallucination', '2:hallucination']);
  });

  it('flags lines where at least half the words are low confidence, unless the user edited them', () => {
    const doubtful = seg('the slippers icon folder', 0.3);
    expect(kinds([doubtful])).toEqual(['0:low-confidence']);
    expect(kinds([doubtful], { text: { 0: 'the slippers icon folder' }, dismissed: [] })).toEqual([]);
  });

  it('flags a phrase that loops inside one line', () => {
    expect(kinds([seg('and i think that is good and i think that is good and i think that is good')])).toEqual(['0:repetitive']);
  });

  it('checks the edited text, not the original', () => {
    expect(kinds([seg('Hello there friend'), seg('Something else entirely')], { text: { 1: 'Hello there friend' }, dismissed: [] }))
      .toEqual(['1:repeated']);
  });
});
