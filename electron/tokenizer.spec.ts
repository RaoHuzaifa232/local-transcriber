import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countTokens, loadVocab } from './tokenizer';

/** A tiny model file with whisper.cpp's layout: magic, 11 hparams, 1x1 mel filter, then the token table. */
function fakeModel(tokens: string[]): Buffer {
  const parts = [Buffer.alloc(4 + 44 + 8 + 4)];
  parts[0].writeUInt32LE(0x67676d6c, 0);
  parts[0].writeInt32LE(1, 48); // n_mel
  parts[0].writeInt32LE(1, 52); // n_fft (one float follows)
  const n = Buffer.alloc(4);
  n.writeInt32LE(tokens.length, 0);
  parts.push(n);
  for (const t of tokens) {
    const bytes = Buffer.from(t, 'latin1');
    const len = Buffer.alloc(4);
    len.writeUInt32LE(bytes.length, 0);
    parts.push(len, bytes);
  }
  return Buffer.concat(parts);
}

// every single byte is a token (as in Whisper's byte-level vocabulary), plus a few merges
const singles = Array.from({ length: 256 }, (_, b) => String.fromCharCode(b));
const merges = [' Paul', ' Mel', 'bourne', "'s", ' hello', 'Jos', ' 20', '26'];

let dir: string;
let vocab: Set<string>;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'tokenizer-test-'));
  await writeFile(path.join(dir, 'model.bin'), fakeModel([...singles, ...merges]));
  vocab = await loadVocab(path.join(dir, 'model.bin'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('loadVocab', () => {
  it('reads the token table after the header and mel filters', () => {
    expect(vocab.size).toBe(256 + merges.length);
    expect(vocab.has(' Paul')).toBe(true);
  });

  it('rejects files that are not whisper.cpp models', async () => {
    await writeFile(path.join(dir, 'other.bin'), Buffer.from('not a model at all, just text....................................'));
    await expect(loadVocab(path.join(dir, 'other.bin'))).rejects.toThrow(/Not a whisper.cpp model/);
  });
});

describe('countTokens', () => {
  it('takes the longest known piece of each word', () => {
    expect(countTokens(' Paul', vocab)).toBe(1);
    expect(countTokens(' Melbourne', vocab)).toBe(2); // " Mel" + "bourne"
    expect(countTokens(' hello', vocab)).toBe(1);
  });

  it('splits like whisper.cpp: contractions, digits and spaces are their own words', () => {
    // "Paul" + "'s": the merge is " Paul" (with its space), so "Paul" falls back to four single bytes
    expect(countTokens("Paul's", vocab)).toBe(4 + 1);
  });

  it('keeps the last space of a run with the next word, like whisper.cpp', () => {
    expect(countTokens(' Paul   hello', vocab)).toBe(1 + 2 + 1); // " Paul", "  " -> 2 single spaces, " hello"
  });

  it('counts non-ASCII text by its UTF-8 bytes, split off from ASCII letters', () => {
    // "José" -> "Jos" (merge) + "é" (2 bytes, no merge)
    expect(countTokens('José', vocab)).toBe(3);
  });

  it('counts digits in their own words', () => {
    expect(countTokens(' 2026', vocab)).toBe(2); // " 20" + "26"
  });
});
