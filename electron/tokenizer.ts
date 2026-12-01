import { open } from 'node:fs/promises';

/**
 * whisper.cpp's word split (the GPT-2 pattern) as std::regex applies it under the C locale: only ASCII letters
 * and digits count as such, and \s is ASCII whitespace, so "José" splits into "Jos" and "é" just like in whisper.cpp.
 */
const WS = ' \\t\\n\\v\\f\\r';
const SPLIT = new RegExp(`'s|'t|'re|'ve|'m|'ll|'d| ?[A-Za-z]+| ?[0-9]+| ?[^${WS}A-Za-z0-9]+|[${WS}]+(?![^${WS}])|[${WS}]+`, 'g');

/** Token count of `text` as whisper.cpp's tokenize() produces it: split, then greedy longest match on the bytes. */
export function countTokens(text: string, vocab: Set<string>): number {
  let count = 0;
  for (const word of text.match(SPLIT) ?? []) {
    const bytes = Buffer.from(word, 'utf8').toString('latin1'); // one character per byte, like the vocab keys
    for (let i = 0; i < bytes.length;) {
      let j = bytes.length;
      while (j > i && !vocab.has(bytes.slice(i, j))) j--;
      if (j > i) count++; // whisper.cpp skips a byte it cannot match without emitting a token
      i = Math.max(j, i + 1);
    }
  }
  return count;
}

/** Reads the token table from a whisper.cpp (ggml) model file: it sits before the weights, so this is fast. */
export async function loadVocab(modelFile: string): Promise<Set<string>> {
  const file = await open(modelFile, 'r');
  try {
    // magic, 11 int32 hyper-parameters, then the mel filter table (n_mel x n_fft floats)
    const head = Buffer.alloc(56);
    await file.read(head, 0, head.length, 0);
    if (head.readUInt32LE(0) !== 0x67676d6c) throw new Error(`Not a whisper.cpp model file: ${modelFile}`);
    let pos = 56 + head.readInt32LE(48) * head.readInt32LE(52) * 4;
    const count = Buffer.alloc(4);
    await file.read(count, 0, 4, pos);
    const nVocab = count.readInt32LE(0);
    const table = Buffer.alloc(4 * 1024 * 1024); // 51,866 tokens take about 0.5 MB
    const { bytesRead } = await file.read(table, 0, table.length, pos + 4);
    const vocab = new Set<string>();
    pos = 0;
    for (let i = 0; i < nVocab; i++) {
      const len = table.readUInt32LE(pos);
      if (pos + 4 + len > bytesRead) throw new Error('Model token table is truncated.');
      vocab.add(table.toString('latin1', pos + 4, pos + 4 + len));
      pos += 4 + len;
    }
    return vocab;
  } finally {
    await file.close();
  }
}
