import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseRange, serveFile } from './media';

describe('parseRange', () => {
  it.each([
    [null, null],
    ['bytes=0-99', { start: 0, end: 99 }],
    ['bytes=100-', { start: 100, end: 999 }],
    ['bytes=-10', { start: 990, end: 999 }],
    ['bytes=900-5000', { start: 900, end: 999 }],
    ['bytes=1000-', 'invalid'],
    ['bytes=5-2', 'invalid'],
    ['bytes=-', 'invalid'],
    ['items=0-1', 'invalid'],
  ])('%s on a 1000-byte file', (header, expected) => {
    expect(parseRange(header, 1000)).toEqual(expected);
  });
});

describe('serveFile', () => {
  let dir: string;
  let file: string;
  const content = Buffer.from('0123456789abcdefghij');
  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'media-test-'));
    file = path.join(dir, 'clip.mp4');
    await writeFile(file, content);
  });
  afterAll(() => rm(dir, { recursive: true, force: true }));

  it('serves the whole file with its type', async () => {
    const res = await serveFile(file, null);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('video/mp4');
    expect(res.headers.get('accept-ranges')).toBe('bytes');
    expect(Buffer.from(await res.arrayBuffer())).toEqual(content);
  });

  it('serves a byte range for seeking', async () => {
    const res = await serveFile(file, 'bytes=10-14');
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 10-14/20');
    expect(Buffer.from(await res.arrayBuffer()).toString()).toBe('abcde');
  });

  it('answers 416 to a range past the end', async () => {
    expect((await serveFile(file, 'bytes=50-')).status).toBe(416);
  });
});
