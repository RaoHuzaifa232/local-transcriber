import type { Edits, Segment } from '../../shared/api';

/** The line as the user sees it: their edit if any, otherwise the engine's text. */
export const textOf = (segments: Segment[], edits: Edits, i: number): string => (i in edits.text ? edits.text[i] : segments[i].text);

/** Sets a line's text. Typing the original text back removes the edit, so "edited" stays meaningful. */
export function setText(segments: Segment[], edits: Edits, i: number, text: string): Edits {
  const next = { ...edits.text };
  if (text === segments[i].text) delete next[i];
  else next[i] = text;
  return { ...edits, text: next };
}

export function toggleDismissed(edits: Edits, i: number): Edits {
  const dismissed = edits.dismissed.includes(i) ? edits.dismissed.filter((d) => d !== i) : [...edits.dismissed, i].sort((a, b) => a - b);
  return { ...edits, dismissed };
}

export interface Match {
  segment: number;
  start: number;
  end: number;
}

/** Case-insensitive, plain-text matches in the current text of every line. */
export function findMatches(segments: Segment[], edits: Edits, query: string): Match[] {
  if (!query) return [];
  const q = query.toLowerCase();
  const matches: Match[] = [];
  segments.forEach((_, i) => {
    const text = textOf(segments, edits, i).toLowerCase();
    for (let at = text.indexOf(q); at !== -1; at = text.indexOf(q, at + q.length)) matches.push({ segment: i, start: at, end: at + q.length });
  });
  return matches;
}

function replaceIn(text: string, ranges: Match[], replacement: string): string {
  let out = text;
  for (const r of [...ranges].sort((a, b) => b.start - a.start)) out = out.slice(0, r.start) + replacement + out.slice(r.end);
  return out;
}

/** Replaces one match. */
export function replaceMatch(segments: Segment[], edits: Edits, match: Match, replacement: string): Edits {
  return setText(segments, edits, match.segment, replaceIn(textOf(segments, edits, match.segment), [match], replacement));
}

/** Replaces every match as a single change (one undo step). */
export function replaceAll(segments: Segment[], edits: Edits, query: string, replacement: string): { edits: Edits; count: number } {
  const matches = findMatches(segments, edits, query);
  let next = edits;
  for (const i of new Set(matches.map((m) => m.segment))) {
    next = setText(segments, next, i, replaceIn(textOf(segments, edits, i), matches.filter((m) => m.segment === i), replacement));
  }
  return { edits: next, count: matches.length };
}

/** The line playing at time t (segments are in time order), or -1 between lines. */
export function segmentAt(segments: Segment[], t: number): number {
  let lo = 0;
  let hi = segments.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (t < segments[mid].start) hi = mid - 1;
    else if (t >= segments[mid].end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Words to review: below the threshold, in lines the user has not edited (an edit means they checked it). */
export function lowConfidenceWords(segments: Segment[], edits: Edits, threshold: number): { segment: number; word: number }[] {
  const out: { segment: number; word: number }[] = [];
  segments.forEach((s, i) => {
    if (i in edits.text) return;
    s.words.forEach((w, j) => {
      if (w.p < threshold) out.push({ segment: i, word: j });
    });
  });
  return out;
}

/** Undo and redo over immutable states. */
export class History<T> {
  private past: T[] = [];
  private future: T[] = [];

  constructor(public current: T, private readonly limit = 200) {}

  push(next: T): void {
    this.past.push(this.current);
    if (this.past.length > this.limit) this.past.shift();
    this.current = next;
    this.future = [];
  }

  undo(): T | undefined {
    const previous = this.past.pop();
    if (previous === undefined) return undefined;
    this.future.push(this.current);
    this.current = previous;
    return previous;
  }

  redo(): T | undefined {
    const next = this.future.pop();
    if (next === undefined) return undefined;
    this.past.push(this.current);
    this.current = next;
    return next;
  }

  get canUndo(): boolean {
    return this.past.length > 0;
  }

  get canRedo(): boolean {
    return this.future.length > 0;
  }
}
