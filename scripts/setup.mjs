// Fetches and builds the native tools and models the app runs, at pinned versions.
// Every download is checked against a pinned SHA-256 before it is used.
// Usage: npm run setup [-- ffmpeg models whisper]   (no step names = all steps)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { copyFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';

const VENDOR = path.resolve(import.meta.dirname, '..', 'vendor');
/** Models live outside the repo, where the app reads them. */
export const MODELS_DIR = path.join(process.env.LOCALAPPDATA ?? os.homedir(), 'local-transcriber', 'models');
const TAR = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe'); // Windows bsdtar, reads .zip

// GitHub release asset digest: https://github.com/GyanD/codexffmpeg/releases/tag/9.1
export const FFMPEG = {
  version: '9.1',
  url: 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip',
  sha256: 'b9bbbb3acece000cbeec994f856649354e52c773807841e78908374b24d658fd',
};

export const WHISPER = {
  repo: 'https://github.com/ggml-org/whisper.cpp',
  tag: 'v1.9.6',
  commit: '96ec4d9823e9d0211944172da35f9f29134af990',
  // The README's general command: with no architecture flag, ggml compiles for the GPU it finds (sm_120a on the
  // RTX 5060). Phase 1 also built the README's RTX 5000 line (-DCMAKE_CUDA_ARCHITECTURES=86) and measured both on
  // a 116-minute file: native 352.7 s vs 360.6 s, no 30 s first-run JIT, 38 MB vs 57 MB ggml-cuda.dll, and GPU
  // text identical to the CPU's for both. Native was kept; the folder name matches the user's NVIDIA profile.
  variants: { native: [] },
  cudaDlls: ['cudart64_13.dll', 'cublas64_13.dll', 'cublasLt64_13.dll'],
};

// Hugging Face files pinned to a repo revision. SHA-256 is the LFS object id from the Hugging Face API.
const HF_WHISPER = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1';
const HF_VAD = 'https://huggingface.co/ggml-org/whisper-vad/resolve/9ffd54a1e1ee413ddf265af9913beaf518d1639b';
export const MODELS = [
  { file: 'ggml-silero-v6.2.0.bin', size: 885098, sha256: '2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987', url: `${HF_VAD}/ggml-silero-v6.2.0.bin` },
  { file: 'ggml-large-v3.bin', size: 3095033483, sha256: '64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2', url: `${HF_WHISPER}/ggml-large-v3.bin` },
  { file: 'ggml-large-v3-turbo.bin', size: 1624555275, sha256: '1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69', url: `${HF_WHISPER}/ggml-large-v3-turbo.bin` },
];

/**
 * Downloads `url` to `file`. A partial `.part` file is resumed with an HTTP Range request, and a connection
 * that sends no data for `stallMs` is dropped and retried. The file only appears once its SHA-256 matches.
 */
export async function download(url, file, sha256, { stallMs = 60_000, retries = 30, retryDelayMs = 5_000, log = () => {} } = {}) {
  const part = `${file}.part`;
  for (let attempt = 1; ; attempt++) {
    try {
      await fetchInto(url, part, stallMs, log);
      break;
    } catch (err) {
      if (attempt > retries) throw err;
      log(`  interrupted (${err.message}); resuming, attempt ${attempt + 1}`);
      await sleep(Math.min(retryDelayMs * attempt, 60_000));
    }
  }
  const actual = await sha256File(part);
  if (actual !== sha256) {
    await rm(part, { force: true });
    throw new Error(`SHA-256 mismatch for ${url}\n  expected ${sha256}\n  actual   ${actual}`);
  }
  await rename(part, file);
}

async function fetchInto(url, part, stallMs, log) {
  const have = (await stat(part).catch(() => null))?.size ?? 0;
  const ctrl = new AbortController();
  let timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => ctrl.abort(new Error(`no data for ${stallMs / 1000} s`)), stallMs);
  };
  arm();
  try {
    const res = await fetch(url, { headers: have ? { Range: `bytes=${have}-` } : {}, signal: ctrl.signal });
    if (res.status === 416 && have > 0) return; // already complete; the hash check decides
    if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`);
    const resumed = have > 0 && res.status === 206;
    const total = Number(res.headers.get('content-length') ?? 0) + (resumed ? have : 0);
    let received = resumed ? have : 0;
    let nextReport = 0;
    const started = Date.now();
    await pipeline(
      Readable.fromWeb(res.body),
      async function* (chunks) {
        for await (const chunk of chunks) {
          arm();
          received += chunk.length;
          if (total && received / total >= nextReport) {
            const mbps = (received - (resumed ? have : 0)) / 2 ** 20 / Math.max(1, (Date.now() - started) / 1000);
            log(`  ${Math.floor((received / total) * 100)}% (${(received / 2 ** 20).toFixed(0)} of ${(total / 2 ** 20).toFixed(0)} MiB, ${mbps.toFixed(2)} MB/s)`);
            nextReport += 0.05;
          }
          yield chunk;
        }
      },
      createWriteStream(part, { flags: resumed ? 'a' : 'w' }),
    );
  } finally {
    clearTimeout(timer);
  }
}

async function sha256File(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function run(file, args, { env, inherit = false } = {}) {
  const r = spawnSync(file, args, { encoding: 'utf8', env, stdio: inherit ? 'inherit' : 'pipe', maxBuffer: 64 * 2 ** 20 });
  if (r.status !== 0) throw new Error(`${path.basename(file)} ${args.join(' ')} failed: ${r.error ?? r.stderr ?? `exit ${r.status}`}`);
  return r.stdout ?? '';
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
  await download(FFMPEG.url, zip, FFMPEG.sha256, { log: console.log });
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

async function setupModels() {
  await mkdir(MODELS_DIR, { recursive: true });
  for (const m of MODELS) {
    const file = path.join(MODELS_DIR, m.file);
    // Files are only renamed into place after their SHA-256 matched, so a correct size means a verified file.
    if ((await stat(file).catch(() => null))?.size === m.size) {
      console.log(`${m.file}: already downloaded`);
      continue;
    }
    console.log(`${m.file}: downloading ${(m.size / 2 ** 20).toFixed(0)} MiB from ${new URL(m.url).host}`);
    await download(m.url, file, m.sha256, { log: (line) => console.log(`${m.file}:${line}`) });
    console.log(`${m.file}: SHA-256 verified -> ${file}`);
  }
}

/** The MSVC build environment, as vcvars64.bat sets it up. */
function msvcEnv(vsPath) {
  const vcvars = path.join(vsPath, 'VC', 'Auxiliary', 'Build', 'vcvars64.bat');
  // cmd needs the quoted path kept verbatim; the only input is the Visual Studio path from vswhere.
  const r = spawnSync('cmd.exe', ['/d', '/s', '/c', `""${vcvars}" >nul && set"`], { encoding: 'utf8', windowsVerbatimArguments: true });
  if (r.status !== 0) throw new Error(`vcvars64.bat failed: ${r.stderr}`);
  return Object.fromEntries(r.stdout.split(/\r?\n/).filter((l) => l.indexOf('=') > 0).map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1)]));
}

async function setupWhisper() {
  const cudaPath = process.env.CUDA_PATH;
  if (!cudaPath) throw new Error('CUDA_PATH is not set. Install the CUDA Toolkit (see README) and open a new terminal.');
  const src = path.join(VENDOR, 'whisper.cpp');
  if (!existsSync(path.join(src, '.git'))) {
    console.log(`whisper.cpp ${WHISPER.tag}: cloning`);
    run('git', ['clone', '--quiet', '--depth', '1', '--branch', WHISPER.tag, WHISPER.repo, src]);
  }
  const head = run('git', ['-C', src, 'rev-parse', 'HEAD']).trim();
  if (head !== WHISPER.commit) throw new Error(`whisper.cpp is at ${head}, expected ${WHISPER.commit} (${WHISPER.tag})`);

  const vswhere = path.join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft Visual Studio', 'Installer', 'vswhere.exe');
  const vsPath = run(vswhere, ['-latest', '-products', '*', '-requires', 'Microsoft.VisualStudio.Component.VC.Tools.x86.x64', '-property', 'installationPath']).trim();
  if (!vsPath) throw new Error('Visual Studio C++ build tools not found (see README).');
  const cmakeDir = path.join(vsPath, 'Common7', 'IDE', 'CommonExtensions', 'Microsoft', 'CMake');
  const cmake = path.join(cmakeDir, 'CMake', 'bin', 'cmake.exe');
  const env = msvcEnv(vsPath);
  // ponytail: each nvcc job can take 1-3 GB of RAM on this 16 GB laptop, so the job count follows free memory.
  const jobs = Math.max(2, Math.min(8, Math.floor(os.freemem() / 2 ** 30 / 2)));

  for (const [name, flags] of Object.entries(WHISPER.variants)) {
    const out = path.join(VENDOR, 'whisper', name);
    const marker = JSON.stringify({ commit: WHISPER.commit, flags });
    if ((await readFile(path.join(out, '.build'), 'utf8').catch(() => '')) === marker) {
      console.log(`whisper.cpp ${name}: already built`);
      continue;
    }
    const build = path.join(VENDOR, 'whisper-build', name);
    const started = Date.now();
    console.log(`whisper.cpp ${name}: configuring (flags: -DGGML_CUDA=1 ${flags.join(' ')}), ${jobs} parallel jobs`);
    run(cmake, ['-S', src, '-B', build, '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release', `-DCMAKE_MAKE_PROGRAM=${path.join(cmakeDir, 'Ninja', 'ninja.exe')}`,
      `-DCMAKE_CUDA_COMPILER=${path.join(cudaPath, 'bin', 'nvcc.exe')}`, '-DGGML_CUDA=1', ...flags], { env, inherit: true });
    run(cmake, ['--build', build, '--target', 'whisper-cli', '-j', String(jobs)], { env, inherit: true });

    await rm(out, { recursive: true, force: true });
    await mkdir(out, { recursive: true });
    const bin = path.join(build, 'bin');
    for (const f of await readdir(bin)) if (/\.(exe|dll)$/i.test(f)) await copyFile(path.join(bin, f), path.join(out, f));
    for (const f of WHISPER.cudaDlls) await copyFile(path.join(cudaPath, 'bin', 'x64', f), path.join(out, f));
    const help = spawnSync(path.join(out, 'whisper-cli.exe'), ['--help'], { encoding: 'utf8' });
    await writeFile(path.join(out, 'help.txt'), `${help.stdout}${help.stderr}`);
    await writeFile(path.join(out, '.build'), marker);
    console.log(`whisper.cpp ${name}: built in ${((Date.now() - started) / 60000).toFixed(1)} min -> ${out}`);
  }
}

if (import.meta.main) {
  const steps = process.argv.slice(2);
  const want = (step) => steps.length === 0 || steps.includes(step);
  if (want('ffmpeg')) await setupFfmpeg();
  if (want('models')) await setupModels();
  if (want('whisper')) await setupWhisper();
}
