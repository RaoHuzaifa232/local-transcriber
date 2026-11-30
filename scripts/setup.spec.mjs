import { createHash, randomBytes } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { download } from './setup.mjs';

const sha256 = (data) => createHash('sha256').update(data).digest('hex');
let dir;
let server;
beforeEach(async () => (dir = await mkdtemp(path.join(tmpdir(), 'setup-test-'))));
afterEach(async () => {
  server?.closeAllConnections();
  server?.close();
  server = undefined;
  await rm(dir, { recursive: true, force: true });
});

/** Serves `body` with Range support; `firstResponse` controls how the first request misbehaves. */
async function serve(body, firstResponse) {
  const requests = [];
  server = http.createServer((req, res) => {
    const range = /bytes=(\d+)-/.exec(req.headers.range ?? '');
    const start = range ? Number(range[1]) : 0;
    requests.push(start);
    res.writeHead(range ? 206 : 200, {
      'Content-Length': body.length - start,
      ...(range && { 'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}` }),
    });
    if (requests.length === 1) firstResponse(res);
    else res.end(body.subarray(start));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { url: `http://127.0.0.1:${server.address().port}/model.bin`, requests };
}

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

  it('resumes with a Range request after the connection drops', async () => {
    const body = randomBytes(300_000);
    const { url, requests } = await serve(body, (res) => {
      res.write(body.subarray(0, 100_000));
      setTimeout(() => res.socket.destroy(), 200); // drop mid-stream, after the first bytes reached the client
    });
    const file = path.join(dir, 'dropped.bin');
    await download(url, file, sha256(body), { retryDelayMs: 10 });
    expect((await readFile(file)).equals(body)).toBe(true);
    expect(requests.length).toBe(2);
    expect(requests[1]).toBeGreaterThan(0); // second request asked only for the missing bytes
  });

  it('drops a stalled connection and resumes', async () => {
    const body = randomBytes(300_000);
    const { url, requests } = await serve(body, (res) => res.write(body.subarray(0, 100_000))); // then goes silent
    const file = path.join(dir, 'stalled.bin');
    await download(url, file, sha256(body), { stallMs: 300, retryDelayMs: 10 });
    expect((await readFile(file)).equals(body)).toBe(true);
    expect(requests).toEqual([0, 100_000]);
  });
});
