// Runs a transcription outside the UI with the app's own engine code and prints what it measured.
// Needs `npm run build` (compiles dist-electron) and `npm run setup`.
//
//   node scripts/bench.mjs <media file> [--model large-v3|large-v3-turbo] [--hide-gpu] [--vocabulary "<terms>"] [--denoise]
//   node scripts/bench.mjs --cpu-check <job folder> [--seconds 60] [--model large-v3|large-v3-turbo]
//   node scripts/bench.mjs --check-tokens [--model large-v3|large-v3-turbo]
//
// --hide-gpu starts whisper.cpp with CUDA_VISIBLE_DEVICES=-1; the job must fail instead of using the CPU.
// --vocabulary and --denoise run the job as the app would with that vocabulary prompt or noise reduction; the
//   review flags printed at the end show whether the prompt caused repetition loops.
// --cpu-check transcribes the first N seconds of a finished job's audio on the GPU and on the CPU (-ng) with
//   identical settings and reports the word error rate between the two (a check on GPU numerics).
// --check-tokens compares the app's prompt token count with whisper.cpp's own count for sample texts.
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MODELS_DIR } from './setup.mjs';
import { wer, words } from './wer.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const { transcribe, MODEL_FILES, VAD_MODEL_FILE } = require(path.join(ROOT, 'dist-electron/electron/transcribe.js'));
const { WhisperCppEngine, buildArgs, responseFile, parseTranscript } = require(path.join(ROOT, 'dist-electron/electron/engine/whisper-cpp.js'));
const { DEFAULT_SETTINGS } = require(path.join(ROOT, 'dist-electron/shared/api.js'));
const { reviewFlags } = require(path.join(ROOT, 'dist-electron/shared/review.js'));
const { promptText } = require(path.join(ROOT, 'dist-electron/electron/settings.js'));
const { countTokens, loadVocab } = require(path.join(ROOT, 'dist-electron/electron/tokenizer.js'));

const { values: opt, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    model: { type: 'string', default: 'large-v3' },
    'hide-gpu': { type: 'boolean', default: false },
    'cpu-check': { type: 'string' },
    seconds: { type: 'string', default: '60' },
    'check-tokens': { type: 'boolean', default: false },
    vocabulary: { type: 'string', default: '' },
    denoise: { type: 'boolean', default: false },
  },
});
const vendor = path.join(ROOT, 'vendor');
const whisperCli = path.join(vendor, 'whisper', 'native', 'whisper-cli.exe');
const ffmpeg = path.join(vendor, 'ffmpeg', 'ffmpeg.exe');

if (opt['check-tokens']) {
  // With -mc 2 a carried prompt may keep only 1 token, so whisper.cpp logs "initial prompt is too long (N tokens)"
  // with its own count N for any longer prompt. The process is stopped as soon as that line appears.
  const model = path.join(MODELS_DIR, MODEL_FILES[opt.model]);
  const vocab = await loadVocab(model);
  const dir = path.join(ROOT, 'tmp', 'check-tokens');
  mkdirSync(dir, { recursive: true });
  const whisperCount = (text) => new Promise((resolve, reject) => {
    const argsFile = path.join(dir, 'args.txt');
    writeFileSync(argsFile, responseFile(['-m', model, '-f', path.join(vendor, 'whisper.cpp', 'samples', 'jfk.wav'), '-l', 'en',
      '--prompt', text, '--carry-initial-prompt', '-mc', '2']), 'utf8');
    const child = spawn(whisperCli, [`@${argsFile}`], { cwd: path.dirname(whisperCli), windowsHide: true });
    let count = null;
    createInterface({ input: child.stderr }).on('line', (line) => {
      const m = /initial prompt is too long \((\d+) tokens\)/.exec(line);
      if (m) { count = Number(m[1]); child.kill(); }
    });
    child.stdout.resume();
    child.once('error', reject);
    child.once('close', () => resolve(count));
  });
  const samples = [
    'Kubernetes, PostgreSQL, Siobhan, Melbourne, Azure DevOps, OAuth, gRPC, TypeScript',
    ' Hello world, this one starts with a space.',
    "We're sure it's fine; they'll say I'd've known. Don't! CAN'T won't",
    'Version 2026.12, build 4815162342, room 101, $3.50, 12:30pm, 1st 2nd 3rd, 3.14159',
    'José Müller, naïve café façade, Zürich, São Paulo, Kraków, Ångström, Øresund, smörgåsbord',
    'Москва, Ελληνικά, 東京, 서울, नमस्ते, 😀👍🏽 — “quotes” ‘single’ … ½ ©',
    'tabs\tand  double  spaces   and trailing   ',
    'e.g. (C++), C#, .NET; foo/bar!? \'quoted\' "double" [_SOT_] <|endoftext|> @user #tag 100% a--b',
    'non breaking space, thin space, Ņ and   separators \u0085 next-line',
    'Glossary: Kubernetes, PostgreSQL, Siobhan. '.repeat(12),
  ];
  let diffs = 0;
  for (const text of samples) {
    const theirs = await whisperCount(text);
    const ours = countTokens(text, vocab);
    if (theirs !== ours) diffs++;
    console.log(`${theirs === ours ? 'same' : 'DIFF'}  whisper.cpp ${theirs ?? '-'}  app ${ours}  ${JSON.stringify(text.slice(0, 70))}`);
  }
  console.log(`${opt.model}: ${vocab.size} tokens in the model's table; ${diffs} of ${samples.length} samples differ.`);
  process.exitCode = diffs ? 1 : 0;
} else if (opt['cpu-check']) {
  const jobDir = path.resolve(opt['cpu-check']);
  const clip = path.join(jobDir, `clip-${opt.seconds}s.wav`);
  const run = (file, args) => {
    const t = performance.now();
    const r = spawnSync(file, args, { encoding: 'utf8', maxBuffer: 256 * 2 ** 20 });
    if (r.status !== 0) throw new Error(`${path.basename(file)} failed:\n${r.stderr?.split('\n').slice(-8).join('\n')}`);
    return { sec: (performance.now() - t) / 1000, stderr: r.stderr };
  };
  run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-y', '-i', `file:${path.join(jobDir, 'audio.wav')}`, '-t', opt.seconds, `file:${clip}`]);
  const req = {
    audioWav: clip, model: path.join(MODELS_DIR, MODEL_FILES[opt.model]), vadModel: path.join(MODELS_DIR, VAD_MODEL_FILE), workDir: jobDir,
    language: 'en', vad: DEFAULT_SETTINGS.vad, prompt: null,
  };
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
    jobsDir: path.join(ROOT, 'tmp', 'bench-jobs'), // not the app's history
    engine: new WhisperCppEngine(whisperCli),
  };
  let stage = '';
  const emit = (e) => {
    if (e.type === 'stage' && e.stage !== stage) console.log(`[${new Date().toLocaleTimeString()}] ${(stage = e.stage)}`);
  };
  try {
    const text = promptText(opt.vocabulary);
    const prompt = text ? { text, tokens: countTokens(text, await loadVocab(path.join(MODELS_DIR, MODEL_FILES[opt.model]))) } : null;
    if (prompt) console.log(`Vocabulary prompt: ${prompt.tokens} tokens: ${JSON.stringify(text)}`);
    const job = { model: opt.model, vad: DEFAULT_SETTINGS.vad, prompt, noiseReduction: opt.denoise };
    const r = await transcribe(file, job, tools, emit, new AbortController().signal);
    const flags = {};
    for (const f of reviewFlags(r.segments, { text: {}, dismissed: [] })) flags[f.kind] = (flags[f.kind] ?? 0) + 1;
    const all = r.segments.flatMap((s) => s.words);
    console.log(JSON.stringify({
      file, model: opt.model, gpu: r.gpu,
      audioSec: +r.durationSec.toFixed(1), extractSec: +r.extractSec.toFixed(1), transcribeSec: +r.transcribeSec.toFixed(1),
      speedX: +(1 / r.realTimeFactor).toFixed(2),
      vramMiB: { baseline: r.vram.baselineMiB, peak: r.vram.peakMiB, added: r.vram.peakMiB - r.vram.baselineMiB, total: r.vram.totalMiB },
      engineBuffersMiB: Math.round(r.engineBuffersMiB), vramSpillMiB: r.vramSpillMiB,
      segments: r.segments.length, words: all.length, wordsBelow50pct: all.filter((w) => w.p < 0.5).length, reviewFlags: flags,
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
