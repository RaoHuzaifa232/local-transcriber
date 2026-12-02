// Edge cases run through the app's real job code (transcribe()) on the GPU. Needs `npm run build` and `npm run setup`.
//   node scripts/edge-cases.mjs [--only <name>,<name>]
// Inputs are generated into tmp/edge, jobs go to tmp/edge-jobs. Each case prints PASS or FAIL with what happened.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MODELS_DIR } from './setup.mjs';
import { wer } from './wer.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const dist = (f) => require(path.join(ROOT, 'dist-electron', f));
const { transcribe } = dist('electron/transcribe.js');
const { WhisperCppEngine } = dist('electron/engine/whisper-cpp.js');
const { DEFAULT_SETTINGS } = dist('shared/api.js');
const { openProject } = dist('electron/project.js');
const { EXPORT_FORMATS, exportLines, renderExport } = dist('electron/exports.js');
const { reviewFlags } = dist('shared/review.js');

const { values: opt } = parseArgs({ options: { only: { type: 'string', default: '' } } });
const vendor = path.join(ROOT, 'vendor');
const ffmpeg = path.join(vendor, 'ffmpeg', 'ffmpeg.exe');
const jfk = path.join(vendor, 'whisper.cpp', 'samples', 'jfk.wav');
const JFK_TEXT = 'and so my fellow americans ask not what your country can do for you ask what you can do for your country';
const dir = path.join(ROOT, 'tmp', 'edge');
const jobsDir = path.join(ROOT, 'tmp', 'edge-jobs');
rmSync(jobsDir, { recursive: true, force: true });
mkdirSync(dir, { recursive: true });
mkdirSync(jobsDir, { recursive: true });

const tools = {
  ffmpeg, ffprobe: path.join(vendor, 'ffmpeg', 'ffprobe.exe'), modelsDir: MODELS_DIR, jobsDir,
  engine: new WhisperCppEngine(path.join(vendor, 'whisper', 'native', 'whisper-cli.exe')),
};
const job = { model: 'large-v3', vad: DEFAULT_SETTINGS.vad, prompt: null, noiseReduction: false };

const make = (name, args) => {
  const out = path.join(dir, name);
  const r = spawnSync(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', ...args, out], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg could not make ${name}: ${r.stderr}`);
  return out;
};
const procs = () => ['ffmpeg.exe', 'ffprobe.exe', 'whisper-cli.exe'].filter((n) => new RegExp(n, 'i').test(spawnSync('tasklist', ['/FI', `IMAGENAME eq ${n}`, '/NH'], { encoding: 'utf8' }).stdout));
const leftovers = async () => {
  for (let i = 0; i < 12 && procs().length; i++) await new Promise((r) => setTimeout(r, 500));
  return procs();
};
const jobFolders = () => readdirSync(jobsDir);
const filesIn = (id) => readdirSync(path.join(jobsDir, id));

/** Runs a job; `abortOn(event)` may return true to cancel it at that moment. */
async function run(file, { abortOn = () => false, options = {} } = {}) {
  const abort = new AbortController();
  const events = [];
  const emit = (e) => {
    events.push(e);
    if (abortOn(e)) abort.abort();
  };
  try {
    const result = await transcribe(file, { ...job, ...options }, tools, emit, abort.signal);
    return { result, events };
  } catch (error) {
    return { error: error.message, events };
  }
}
const textOf = (result) => result.segments.map((s) => s.text).join(' ');

const cases = {
  async silence() {
    const f = make('silence.wav', ['-f', 'lavfi', '-i', 'anullsrc=r=16000:cl=mono', '-t', '30']);
    const { result, error } = await run(f);
    if (error) return `job failed: ${error}`;
    return result.segments.length === 0 ? true : `invented text in silence: ${JSON.stringify(textOf(result).slice(0, 200))} (flags: ${reviewFlags(result.segments, { text: {}, dismissed: [] }).map((x) => x.kind)})`;
  },

  async 'noise-only'() {
    const f = make('noise.wav', ['-f', 'lavfi', '-i', 'anoisesrc=d=30:c=pink:r=16000:a=0.2', '-ac', '1']);
    const { result, error } = await run(f);
    if (error) return `job failed: ${error}`;
    const flagged = reviewFlags(result.segments, { text: {}, dismissed: [] }).length;
    return result.segments.length === 0 ? true : `${result.segments.length} line(s) from noise: ${JSON.stringify(textOf(result).slice(0, 200))} (${flagged} flagged)`;
  },

  async 'speech-in-noise'() {
    const f = make('jfk-noise.wav', ['-i', jfk, '-f', 'lavfi', '-i', 'anoisesrc=d=11:c=pink:r=16000:a=0.05', '-filter_complex', 'amix=inputs=2:duration=first:normalize=0', '-ac', '1']);
    const { result, error } = await run(f);
    if (error) return `job failed: ${error}`;
    const e = wer(JFK_TEXT, textOf(result));
    return e <= 0.1 ? true : `WER ${(e * 100).toFixed(1)}%: ${textOf(result)}`;
  },

  async 'empty-result-opens-and-exports'() {
    const f = path.join(dir, 'silence.wav');
    if (!existsSync(f)) await cases.silence();
    const { result, error } = await run(f);
    if (error) return `job failed: ${error}`;
    if (result.segments.length) return 'skipped: silence produced text (see the silence case)';
    const project = await openProject(jobsDir, result.jobId);
    for (const format of EXPORT_FORMATS) {
      const bytes = await renderExport(format, 'silence.wav', 'test', exportLines(project.segments, project.edits));
      // with no lines an SRT has no cues, so it is legitimately empty; the other formats keep their header or structure
      if (!bytes.length && format !== 'srt') return `${format} export is empty`;
      if (format === 'vtt' && !bytes.toString().startsWith('WEBVTT')) return 'vtt has no WEBVTT header';
      if (format === 'docx' && bytes.subarray(0, 2).toString() !== 'PK') return 'docx is not a zip file';
    }
    return true;
  },

  async 'unicode-path'() {
    const folder = path.join(dir, 'Vidéos 東京');
    mkdirSync(folder, { recursive: true });
    const f = path.join(folder, 'réunion – 1.wav');
    copyFileSync(jfk, f);
    const { result, error } = await run(f);
    if (error) return `job failed: ${error}`;
    const project = await openProject(jobsDir, result.jobId);
    const e = wer(JFK_TEXT, textOf(result));
    return e === 0 && project.file === f ? true : `WER ${(e * 100).toFixed(1)}%, project file ${project.file}`;
  },

  async 'video-without-audio'() {
    const f = make('no-audio.mp4', ['-f', 'lavfi', '-i', 'testsrc=d=2:s=320x240:r=10', '-pix_fmt', 'yuv420p']);
    const before = jobFolders().length;
    const { error } = await run(f);
    if (error !== 'This file has no audio track.') return `expected the no-audio message, got: ${error}`;
    return jobFolders().length === before ? true : 'left a job folder behind';
  },

  async 'zero-byte-and-corrupt'() {
    const empty = path.join(dir, 'empty.mp4');
    const junk = path.join(dir, 'junk.mp3');
    writeFileSync(empty, '');
    writeFileSync(junk, Buffer.from(Array.from({ length: 5000 }, (_, i) => (i * 7919) % 251)));
    const before = jobFolders().length;
    const messages = [];
    for (const f of [empty, junk, path.join(dir, 'does-not-exist.wav')]) {
      const { error } = await run(f);
      if (!error || !/FFmpeg could not read this file/.test(error)) return `${path.basename(f)}: expected a clear read error, got: ${error ?? 'success'}`;
      messages.push(error.slice(0, 90));
    }
    return jobFolders().length === before ? true : 'left job folders behind';
  },

  async 'cancel-at-each-stage'() {
    const problems = [];
    for (const stage of ['probing', 'extracting', 'loading', 'transcribing']) {
      const f = stage === 'transcribing' ? path.join(ROOT, 'tmp', 'clip-5min.wav') : jfk;
      if (!existsSync(f)) {
        problems.push(`${stage}: ${f} is missing`);
        continue;
      }
      const before = new Set(jobFolders());
      const { result, error } = await run(f, { abortOn: (e) => (stage === 'transcribing' ? e.type === 'progress' && e.stage === 'transcribing' : e.type === 'stage' && e.stage === stage) });
      if (result) {
        problems.push(`${stage}: finished instead of cancelling`);
        continue;
      }
      const left = await leftovers();
      const created = jobFolders().filter((n) => !before.has(n));
      const big = created.filter((id) => filesIn(id).includes('audio.wav'));
      if (!/Cancelled/.test(error)) problems.push(`${stage}: message was "${error}"`);
      if (left.length) problems.push(`${stage}: still running: ${left}`);
      if (big.length) problems.push(`${stage}: audio.wav left on disk`);
      if (created.some((id) => filesIn(id).includes('result.json'))) problems.push(`${stage}: a result was saved`);
    }
    return problems.length ? problems.join('; ') : true;
  },

  async 'gpu-hidden'() {
    process.env.CUDA_VISIBLE_DEVICES = '-1';
    try {
      const { result, error } = await run(jfk);
      if (result) return 'transcribed without the GPU (CPU fallback!)';
      return /NVIDIA GPU could not be used|no GPU/.test(error) && !(await leftovers()).length ? true : `unexpected message: ${error}`;
    } finally {
      delete process.env.CUDA_VISIBLE_DEVICES;
    }
  },

  async 'long-silence-then-speech'() {
    // 10 minutes of silence followed by JFK: VAD must skip the silence and find the speech with correct timing.
    const f = make('late-speech.wav', ['-f', 'lavfi', '-t', '600', '-i', 'anullsrc=r=16000:cl=mono', '-i', jfk, '-filter_complex', '[0][1]concat=n=2:v=0:a=1', '-ac', '1']);
    const { result, error } = await run(f);
    if (error) return `job failed: ${error}`;
    const first = result.segments[0];
    const e = wer(JFK_TEXT, textOf(result));
    return e <= 0.05 && first && first.start >= 598 && first.start <= 604 ? true : `WER ${(e * 100).toFixed(1)}%, first line at ${first?.start}s: ${textOf(result).slice(0, 100)}`;
  },
};

const wanted = opt.only ? opt.only.split(',') : Object.keys(cases);
if (procs().includes('whisper-cli.exe')) throw new Error('whisper-cli is already running (the app?). Wait for it to finish.');
let failed = 0;
for (const name of wanted) {
  if (!cases[name]) throw new Error(`Unknown case "${name}". Choose from: ${Object.keys(cases).join(', ')}`);
  const t0 = performance.now();
  let outcome;
  try {
    outcome = await cases[name]();
  } catch (err) {
    outcome = `threw: ${err.stack ?? err}`;
  }
  const ok = outcome === true;
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}  (${((performance.now() - t0) / 1000).toFixed(1)} s)${ok ? '' : `\n      ${outcome}`}`);
}
console.log(`\n${wanted.length - failed} of ${wanted.length} passed.`);
process.exitCode = failed ? 1 : 0;
