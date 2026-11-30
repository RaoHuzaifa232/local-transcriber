import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { estimateSpillMiB, isAsciiPath, validateMediaPath, validateModel } from './transcribe';

let dir: string;
let media: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'média test '));
  media = path.join(dir, 'réunion 1.mp4');
  await writeFile(media, '');
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('validateMediaPath', () => {
  it('accepts an existing media file whose path has spaces and non-English characters', () => {
    expect(validateMediaPath(media)).toBe(media);
  });

  it.each([
    [42],
    ['relative\\talk.mp4'],
    ['C:\\does-not-exist\\talk.mp4'],
    ['C:\\Windows\\notepad.exe'],
  ])('rejects %s', (value) => {
    expect(() => validateMediaPath(value)).toThrow();
  });
});

describe('validateModel', () => {
  it('accepts only the two supported models', () => {
    expect(validateModel('large-v3')).toBe('large-v3');
    expect(validateModel('large-v3-turbo')).toBe('large-v3-turbo');
    expect(() => validateModel('tiny')).toThrow();
  });
});

describe('estimateSpillMiB', () => {
  const vram = (baselineMiB: number) => ({ usedMiB: 0, totalMiB: 8151, baselineMiB, peakMiB: 0 });

  it('is 0 when whisper.cpp fits next to what was already in use (measured: 1445 + 3471 of 8151)', () => {
    expect(estimateSpillMiB(vram(1445), 3471)).toBe(0);
  });

  it('reports the overflow when other apps hold VRAM (measured: 6143 + 3471 of 8151)', () => {
    expect(estimateSpillMiB(vram(6143), 3471)).toBe(1463);
  });

  it('reports nothing without a baseline reading', () => {
    expect(estimateSpillMiB(vram(0), 3471)).toBe(0);
  });
});

describe('isAsciiPath', () => {
  it('flags paths whisper-cli could not open', () => {
    expect(isAsciiPath('D:\\data\\local-transcriber\\jobs\\x')).toBe(true);
    expect(isAsciiPath('D:\\Données\\jobs')).toBe(false);
  });
});
