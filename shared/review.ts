import type { Edits, Segment } from './api';

/** Words below this probability are highlighted for review. ponytail: fixed for now; Phase 3 settings can expose it. */
export const LOW_CONFIDENCE = 0.5;

export type FlagKind = 'repeated' | 'hallucination' | 'low-confidence' | 'repetitive';

export interface Flag {
  segment: number;
  kind: FlagKind;
  reason: string;
}

// Phrases Whisper is known to invent during silence or music (they come from captions in its training data).
const HALLUCINATIONS = [
  /\bthank(s| you) for watching\b/i,
  /\bplease subscribe\b/i,
  /\b(subtitles?|captions?) (by|from|provided|created)\b/i,
  /\bamara\.org\b/i,
  /\[(blank_audio|music|silence)\]/i,
  /\(\s*(music|silence|applause)\s*\)/i,
  /♪/,
];

const normalise = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}' ]/gu, ' ').replace(/\s+/g, ' ').trim();

/** Marks lines a person should check. It never changes text: flags only point at segments. */
export function reviewFlags(segments: Segment[], edits: Edits): Flag[] {
  const flags: Flag[] = [];
  let previous = '';
  let run = 1;
  segments.forEach((segment, i) => {
    const edited = i in edits.text;
    const text = edited ? edits.text[i] : segment.text;
    const norm = normalise(text);
    const words = norm ? norm.split(' ') : [];

    run = norm && norm === previous ? run + 1 : 1;
    previous = norm;
    // "Yeah." twice is normal conversation; a longer line twice, or anything three times, is suspicious.
    if (run > 1 && (words.length >= 3 || run >= 3)) {
      flags.push({ segment: i, kind: 'repeated', reason: `Same text as the line before (${run} in a row).` });
    }

    const invented = HALLUCINATIONS.find((pattern) => pattern.test(text));
    if (invented) flags.push({ segment: i, kind: 'hallucination', reason: 'Wording Whisper often invents during silence or music.' });

    if (!edited && segment.words.length >= 3) {
      const low = segment.words.filter((w) => w.p < LOW_CONFIDENCE).length;
      if (low * 2 >= segment.words.length) {
        flags.push({ segment: i, kind: 'low-confidence', reason: `${low} of ${segment.words.length} words below ${LOW_CONFIDENCE * 100}% confidence.` });
      }
    }

    if (words.length >= 12) {
      const trigrams = words.slice(2).map((w, j) => `${words[j]} ${words[j + 1]} ${w}`);
      if (new Set(trigrams).size * 2 < trigrams.length) {
        flags.push({ segment: i, kind: 'repetitive', reason: 'A phrase repeats inside this line.' });
      }
    }
  });
  return flags;
}
