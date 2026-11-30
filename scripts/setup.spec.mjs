import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { download } from './setup.mjs';

const sha256 = (text) => createHash('sha256').update(text).digest('hex');
let dir;
beforeEach(async () => (dir = await mkdtemp(path.join(tmpdir(), 'setup-test-'))));
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('download', () => {
  it('keeps the file when the SHA-256 matches', async () => {
    const file = path.join(dir, 'ok.txt');
    await download('data:,hello', file, sha256('hello'));
    expect(await readFile(file, 'utf8')).toBe('hello');
  });

  it('rejects a tampered download and leaves nothing behind', async () => {
    const file = path.join(dir, 'bad.txt');
    await expect(download('data:,tampered', file, sha256('hello'))).rejects.toThrow(/SHA-256 mismatch/);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(`${file}.part`)).toBe(false);
  });
});
