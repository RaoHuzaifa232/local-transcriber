/**
 * Normalisation used for every accuracy comparison: lower case, punctuation and hyphens become spaces, curly
 * apostrophes become plain ones ("don't" stays one word). Numbers are compared as written ("10" is not "ten").
 */
export function words(text) {
  return text.toLowerCase().replace(/[‘’]/g, "'").replace(/[^\p{L}\p{N}'\s]/gu, ' ').split(/\s+/).filter(Boolean);
}

/** Spoken fillers. The comparison drops them from both sides, because whether they are written down is a style choice. */
export const FILLERS = new Set(['um', 'uh', 'er', 'ah', 'hmm', 'mm', 'erm', 'uhm', 'mhm']);

/** Substitutions, deletions and insertions of `hyp` against `ref`, with the word error rate they give. */
export function werCounts(ref, hyp, { dropFillers = false } = {}) {
  const keep = (w) => !(dropFillers && FILLERS.has(w));
  const r = words(ref).filter(keep);
  const h = words(hyp).filter(keep);
  // cost[i][j]: edits to turn the first i reference words into the first j hypothesis words
  const cost = Array.from({ length: r.length + 1 }, (_, i) => {
    const row = new Uint32Array(h.length + 1);
    row[0] = i;
    return row;
  });
  for (let j = 1; j <= h.length; j++) cost[0][j] = j;
  for (let i = 1; i <= r.length; i++) {
    for (let j = 1; j <= h.length; j++) {
      cost[i][j] = Math.min(cost[i - 1][j] + 1, cost[i][j - 1] + 1, cost[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1));
    }
  }
  let substitutions = 0, deletions = 0, insertions = 0;
  for (let i = r.length, j = h.length; i > 0 || j > 0;) {
    if (i > 0 && j > 0 && cost[i][j] === cost[i - 1][j - 1] + (r[i - 1] === h[j - 1] ? 0 : 1)) {
      if (r[i - 1] !== h[j - 1]) substitutions++;
      i--;
      j--;
    } else if (i > 0 && cost[i][j] === cost[i - 1][j] + 1) {
      deletions++;
      i--;
    } else {
      insertions++;
      j--;
    }
  }
  const errors = substitutions + deletions + insertions;
  return { refWords: r.length, substitutions, deletions, insertions, errors, wer: r.length ? errors / r.length : h.length ? 1 : 0 };
}

/** Word error rate of `hyp` against `ref`: (substitutions + deletions + insertions) / words in `ref`. */
export function wer(ref, hyp, options) {
  return werCounts(ref, hyp, options).wer;
}
