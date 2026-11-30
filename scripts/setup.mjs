// Fetches the native tools the app runs, at pinned versions, into vendor/ (gitignored).
// Every download is checked against a pinned SHA-256 before it is used.
// Usage: npm run setup
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const VENDOR = path.resolve(import.meta.dirname, '..', 'vendor');
const TAR = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'); // Windows bsdtar, reads .zip

// GitHub release asset digest: https://github.com/GyanD/codexffmpeg/releases/tag/9.1
export const FFMPEG = {
  version: '9.1',
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip',
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
};

/** Streams `url` to `file`, hashing on the way. The file only appears if its SHA-256 matches. */
export async function download(url, file, sha256) {
  const res = await fetch(url);
  if (!res.ok || !res.body) throw new Error(`HTTP ${res.status} for ${url}`);
  const hash = createHash('sha256');
  const part = `${file}.part`;
  await pipeline(
    Readable.fromWeb(res.body),
    async function* (chunks) {
      for await (const chunk of chunks) {
        hash.update(chunk);
        yield chunk;
      }
    },
    createWriteStream(part),
  );
  const actual = hash.digest('hex');
  if (actual !== sha256) {
    await rm(part, { force: true });
    throw new Error(`SHA-256 mismatch for ${url}\n  expected ${sha256}\n  actual   ${actual}`);
  }
  await rename(part, file);
}

function run(file, args) {
  const r = spawnSync(file, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${path.basename(file)} ${args.join(' ')} failed: ${r.error ?? r.stderr}`);
  return r.stdout;
}

async function setupFfmpeg() {
  const dir = path.join(VENDOR, 'ffmpeg');
  const marker = path.join(dir, '.sha256');
  if ((await readFile(marker, 'utf8').catch(() => '')) === FFMPEG.sha256) {
    console.log(`FFmpeg ${FFMPEG.version}: already installed`);
    return;
  }
  const work = path.join(VENDOR, '.download-ffmpeg');
  await rm(work, { recursive: true, force: true });
  await rm(dir, { recursive: true, force: true });
  await mkdir(work, { recursive: true });
  const zip = path.join(work, 'ffmpeg.zip');
  console.log(`FFmpeg ${FFMPEG.version}: downloading ${FFMPEG.url}`);
  await download(FFMPEG.url, zip, FFMPEG.sha256);
  run(TAR, ['-xf', zip, '-C', work]);
  const extracted = path.join(work, `ffmpeg-${FFMPEG.version}-essentials_build`);
  await mkdir(dir, { recursive: true });
  for (const f of ['bin/ffmpeg.exe', 'bin/ffprobe.exe', 'LICENSE']) {
    await copyFile(path.join(extracted, f), path.join(dir, path.basename(f)));
  }
  await rm(work, { recursive: true, force: true });
  await writeFile(marker, FFMPEG.sha256);
  const version = run(path.join(dir, 'ffmpeg.exe'), ['-hide_banner', '-version']).split('\n')[0];
  console.log(`FFmpeg ${FFMPEG.version}: installed, SHA-256 verified -> ${version}`);
}

if (import.meta.main) {
  await setupFfmpeg();
}
