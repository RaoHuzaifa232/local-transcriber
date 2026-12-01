import type { Edits, Segment } from '../../shared/api';
import { findMatches, History, lowConfidenceWords, replaceAll, replaceMatch, segmentAt, setText, textOf, toggleDismissed } from './transcript';

const seg = (start: number, end: number, text: string, p = 0.9): Segment => ({
  start, end, text, words: text.split(' ').map((w) => ({ text: w, p })),
});
const segments = [seg(0, 2, 'Hello Paul, good morning.'), seg(2, 5, 'The weather in Melbourne is bad.', 0.3), seg(6, 8, 'Paul said hello.')];
const none: Edits = { text: {}, dismissed: [] };

describe('setText and textOf', () => {
  it('stores an edit, and removes it when the original text is typed back', () => {
    const edited = setText(segments, none, 0, 'Hello, Paul.');
    expect(textOf(segments, edited, 0)).toBe('Hello, Paul.');
    expect(setText(segments, edited, 0, 'Hello Paul, good morning.').text).toEqual({});
  });

  it('keeps an emptied line as an edit, so exports can leave it out', () => {
    expect(setText(segments, none, 1, '').text).toEqual({ 1: '' });
  });
});

describe('toggleDismissed', () => {
  it('adds and removes a dismissed flag', () => {
    const once = toggleDismissed(none, 2);
    expect(once.dismissed).toEqual([2]);
    expect(toggleDismissed(once, 2).dismissed).toEqual([]);
  });
});

describe('search and replace', () => {
  it('finds matches case-insensitively in the current text', () => {
    expect(findMatches(segments, none, 'paul')).toEqual([{ segment: 0, start: 6, end: 10 }, { segment: 2, start: 0, end: 4 }]);
    expect(findMatches(segments, none, '')).toEqual([]);
  });

  it('replaces one match or all matches as one change', () => {
    const [first] = findMatches(segments, none, 'paul');
    expect(textOf(segments, replaceMatch(segments, none, first, 'Pauline'), 0)).toBe('Hello Pauline, good morning.');
    const all = replaceAll(segments, none, 'hello', 'Hi');
    expect(all.count).toBe(2);
    expect([textOf(segments, all.edits, 0), textOf(segments, all.edits, 2)]).toEqual(['Hi Paul, good morning.', 'Paul said Hi.']);
  });
});

describe('segmentAt', () => {
  it('finds the line playing at a time, and -1 in gaps', () => {
    expect([segmentAt(segments, 0), segmentAt(segments, 4.9), segmentAt(segments, 5.5), segmentAt(segments, 7), segmentAt(segments, 99)])
      .toEqual([0, 1, -1, 2, -1]);
  });
});

describe('lowConfidenceWords', () => {
  it('lists doubtful words in lines the user has not edited', () => {
    expect(lowConfidenceWords(segments, none, 0.5).map((w) => w.segment)).toEqual([1, 1, 1, 1, 1, 1]);
    expect(lowConfidenceWords(segments, { text: { 1: 'Fixed.' }, dismissed: [] }, 0.5)).toEqual([]);
  });
});

describe('History', () => {
  it('undoes and redoes, and a new change clears redo', () => {
    const h = new History('a');
    h.push('b');
    h.push('c');
    expect(h.undo()).toBe('b');
    expect(h.undo()).toBe('a');
    expect(h.undo()).toBeUndefined();
    expect(h.redo()).toBe('b');
    h.push('x');
    expect(h.canRedo).toBe(false);
    expect(h.current).toBe('x');
  });

  it('keeps a bounded number of steps', () => {
    const h = new History(0, 2);
    [1, 2, 3].forEach((n) => h.push(n));
    expect([h.undo(), h.undo(), h.undo()]).toEqual([2, 1, undefined]);
  });
});
