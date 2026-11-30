// Runs a transcription outside the UI with the app's own engine code and prints what it measured.
// Needs `npm run build` (compiles dist-electron) and `npm run setup`.
//
//   node scripts/bench.mjs <media file> [--model large-v3|large-v3-turbo] [--variant native|sm86] [--hide-gpu]
//   node scripts/bench.mjs --cpu-check <job folder> [--seconds 60] [--variant native|sm86]
//
// --hide-gpu starts whisper.cpp with CUDA_VISIBLE_DEVICES=-1; the job must fail instead of using the CPU.
// --cpu-check transcribes the first N seconds of a finished job's audio on the GPU and on the CPU (-ng) with
//   identical settings and reports the word error rate between the two (a check on GPU numerics).
import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MODELS_DIR } from './setup.mjs';
import { wer, words } from './wer.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const { transcribe, MODEL_FILES, VAD_MODEL_FILE } = require(path.join(ROOT, 'dist-electron/electron/transcribe.js'));
const { WhisperCppEngine, buildArgs, responseFile, parseTranscript } = require(path.join(ROOT, 'dist-electron/electron/engine/whisper-cpp.js'));

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string', default: 'large-v3' },
    variant: { type: 'string', default: 'native' },
    'hide-gpu': { type: 'boolean', default: false },
    'cpu-check': { type: 'string' },
    seconds: { type: 'string', default: '60' },
  },
});
const vendor = path.join(ROOT, 'vendor');
const whisperCli = path.join(vendor, 'whisper', opt.variant, 'whisper-cli.exe');
const ffmpeg = path.join(vendor, 'ffmpeg', 'ffmpeg.exe');

if (opt['cpu-check']) {
  const jobDir = path.resolve(opt['cpu-check']);
  const clip = path.join(jobDir, `clip-${opt.seconds}s.wav`);
  const run = (file, args) => {
    const t = performance.now();
    const r = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 256 * 2 ** 20 });
    if (r.status !== 0) throw new Error(`${path.basename(file)} failed:\n${r.stderr?.split('\n').slice(-8).join('\n')}`);
    return { sec: (performance.now() - t) / 1000, stderr: r.stderr };
  };
  run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', `file:${path.join(jobDir, 'audio.wav')}`, '-t', opt.seconds, `file:${clip}`]);
  const req = { audioWav: clip, model: path.join(MODELS_DIR, MODEL_FILES[opt.model]), vadModel: path.join(MODELS_DIR, VAD_MODEL_FILE), workDir: jobDir, language: 'en' };
  const text = {};
  for (const device of ['gpu', 'cpu']) {
    const outBase = path.join(jobDir, `check-${device}`);
    const argsFile = `${outBase}-args.txt`;
    writeFileSync(argsFile, responseFile([...buildArgs(req, outBase), ...(device === 'cpu' ? ['-ng'] : [])]), 'utf8');
    const { sec, stderr } = run(whisperCli, [`@${argsFile}`]);
    const usedCuda = /using CUDA\d+ backend/.test(stderr);
    text[device] = parseTranscript(JSON.parse(readFileSync(`${outBase}.json`, 'utf8'))).map((s) => s.text).join(' ');
    console.log(`${device.toUpperCase()}: ${sec.toFixed(1)} s, CUDA used: ${usedCuda}, ${words(text[device]).length} words`);
  }
  console.log(`Word error rate of the GPU text against the CPU text: ${(wer(text.cpu, text.gpu) * 100).toFixed(2)}%`);
  console.log(`--- GPU ---\n${text.gpu}\n--- CPU ---\n${text.cpu}`);
} else {
  const file = path.resolve(positionals[0] ?? '');
  if (opt['hide-gpu']) process.env.CUDA_VISIBLE_DEVICES = '-1';
  const tools = {
    ffmpeg,
    ffprobe: path.join(vendor, 'ffmpeg', 'ffprobe.exe'),
    modelsDir: MODELS_DIR,
    jobsDir: path.join(path.dirname(MODELS_DIR), 'jobs'),
    engine: new WhisperCppEngine(whisperCli),
  };
  let stage = '';
  const emit = (e) => {
    if (e.type === 'stage' && e.stage !== stage) console.log(`[${new Date().toLocaleTimeString()}] ${(stage = e.stage)}`);
  };
  try {
    const r = await transcribe(file, opt.model, tools, emit, new AbortController().signal);
    const all = r.segments.flatMap((s) => s.words);
    console.log(JSON.stringify({
      file, model: opt.model, variant: opt.variant, gpu: r.gpu,
      audioSec: +r.durationSec.toFixed(1), extractSec: +r.extractSec.toFixed(1), transcribeSec: +r.transcribeSec.toFixed(1),
      speedX: +(1 / r.realTimeFactor).toFixed(2),
      vramMiB: { baseline: r.vram.baselineMiB, peak: r.vram.peakMiB, added: r.vram.peakMiB - r.vram.baselineMiB, total: r.vram.totalMiB },
      engineBuffersMiB: Math.round(r.engineBuffersMiB), vramSpillMiB: r.vramSpillMiB,
      segments: r.segments.length, words: all.length, wordsBelow50pct: all.filter((w) => w.p < 0.5).length,
      jobDir: r.jobDir,
    }, null, 2));
    const proof = readFileSync(path.join(r.jobDir, 'whisper.log'), 'utf8').split(/\r?\n/)
      .filter((l) => /ggml_cuda_init|Device \d+:|use gpu|flash attn|using CUDA\d+ backend|whisper_model_load:.*total size|total time/.test(l));
    console.log(`From whisper.log:\n${proof.join('\n')}`);
  } catch (err) {
    console.error(`FAILED: ${err.message}`);
    process.exitCode = 1;
  }
}
