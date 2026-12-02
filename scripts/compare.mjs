// Compares transcription settings on one stretch of a recording, scored against a transcript the user corrected.
//
//   node scripts/compare.mjs --job <job id> --range <range.json> [--settings a,b,c] [--vocabulary "<terms>"]
//        [--neutral "<sentence>"] [--model large-v3|large-v3-turbo] [--allow-uncorrected] [--reference <text file>]
//   node scripts/compare.mjs --self-test      (the JFK clip against its known text: proves the harness works)
//
// The reference is the job's whisper.json for lines first..last of the range file ({startSec,endSec,firstLine,lastLine}),
// with the user's edits.json applied. Every setting runs on the SAME clip, cut from the original recording, because the
// same audio cut differently changes about 7% of the words (VAD segments it differently).
// Needs `npm run build` (compiles dist-electron) and `npm run setup`. Output goes to tmp/compare (not committed).
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { MODELS_DIR } from './setup.mjs';
import { FILLERS, werCounts, words } from './wer.mjs';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(import.meta.dirname, '..');
const dist = (f) => require(path.join(ROOT, 'dist-electron', f));
const { WhisperCppEngine, parseTranscript } = dist('electron/engine/whisper-cpp.js');
const { DEFAULT_SETTINGS } = dist('shared/api.js');
const { reviewFlags } = dist('shared/review.js');
const { promptText } = dist('electron/settings.js');
const { countTokens, loadVocab } = dist('electron/tokenizer.js');
const { MODEL_FILES, VAD_MODEL_FILE } = dist('electron/transcribe.js');
const { extractArgs } = dist('electron/ffmpeg.js');

const { values: opt } = parseArgs({
  options: {
    job: { type: 'string' },
    reference: { type: 'string' },
    range: { type: 'string' },
    settings: { type: 'string', default: 'baseline,vocabulary,neutral,vad-whisper-default,vad-sensitive,denoise' },
    vocabulary: { type: 'string', default: '' },
    neutral: { type: 'string', default: 'Hello. This is a recording of a meeting, written with normal punctuation and capital letters.' },
    model: { type: 'string', default: 'large-v3' },
    'self-test': { type: 'boolean', default: false },
    'allow-uncorrected': { type: 'boolean', default: false },
  },
});

const vendor = path.join(ROOT, 'vendor');
const ffmpeg = path.join(vendor, 'ffmpeg', 'ffmpeg.exe');
const engine = new WhisperCppEngine(path.join(vendor, 'whisper', 'native', 'whisper-cli.exe'));
const modelFile = path.join(MODELS_DIR, MODEL_FILES[opt.model]);
const outDir = path.join(ROOT, 'tmp', 'compare');
mkdirSync(outDir, { recursive: true });

const running = spawnSync('tasklist', ['/FI', 'IMAGENAME eq whisper-cli.exe', '/NH'], { encoding: 'utf8' }).stdout;
if (/whisper-cli/i.test(running)) throw new Error('whisper-cli is already running (the app?). Wait for it: measurements and VRAM would be wrong.');

const run = (args) => {
  const r = spawnSync(ffmpeg, args, { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr}`);
};

const SETTINGS = {
  baseline: {},
  vocabulary: { text: opt.vocabulary },
  neutral: { text: opt.neutral },
  // whisper.cpp's own defaults, to see what the gentler VAD of the app is worth
  'vad-whisper-default': { vad: { threshold: 0.5, minSpeechMs: 250, minSilenceMs: 100, speechPadMs: 30 } },
  'vad-sensitive': { vad: { threshold: 0.25, minSpeechMs: 100, minSilenceMs: 500, speechPadMs: 300 } },
  denoise: { denoise: true },
};

/** Share of words in lines of 6+ words that have no capital letter and no punctuation (Whisper's "no punctuation" style). */
function unpunctuatedShare(segments) {
  const total = segments.reduce((n, s) => n + words(s.text).length, 0);
  const plain = segments.filter((s) => s.text.split(/\s+/).length >= 6 && !/[A-Z]/.test(s.text) && !/[.,?!]/.test(s.text));
  return total ? plain.reduce((n, s) => n + words(s.text).length, 0) / total : 0;
}

async function runSetting(name, media, startSec, durSec, reference) {
  const cfg = SETTINGS[name];
  if (!cfg) throw new Error(`Unknown setting "${name}". Choose from: ${Object.keys(SETTINGS).join(', ')}`);
  // an empty prompt would silently make this row identical to the baseline
  if (cfg.text !== undefined && !promptText(cfg.text)) throw new Error(`The "${name}" setting needs text: pass --${name === 'neutral' ? 'neutral' : 'vocabulary'} "<text>".`);
  const dir = path.join(outDir, name);
  mkdirSync(dir, { recursive: true });
  const wav = path.join(dir, 'clip.wav');
  // the same FFmpeg arguments as the app, cut from the original recording (-ss before -i is exact for decoded audio)
  const args = extractArgs(media, wav, cfg.denoise ?? false);
  args.splice(args.indexOf('-i'), 0, '-ss', String(startSec), '-t', String(durSec));
  run(args);
  const text = cfg.text !== undefined ? promptText(cfg.text) : '';
  const prompt = text ? { text, tokens: countTokens(text, await loadVocab(modelFile)) } : null;
  const t0 = performance.now();
  const r = await engine.transcribe(
    { audioWav: wav, model: modelFile, vadModel: path.join(MODELS_DIR, VAD_MODEL_FILE), workDir: dir, language: 'en', vad: cfg.vad ?? DEFAULT_SETTINGS.vad, prompt },
    { onProgress() {}, onGpu() {}, onSegment() {}, onLog() {} },
    new AbortController().signal,
  );
  const seconds = (performance.now() - t0) / 1000;
  const hyp = r.segments.map((s) => s.text).join(' ');
  writeFileSync(path.join(dir, 'text.txt'), hyp);
  const c = werCounts(reference, hyp, { dropFillers: true });
  const flags = reviewFlags(r.segments, { text: {}, dismissed: [] });
  return {
    name, promptTokens: prompt?.tokens ?? 0, seconds: +seconds.toFixed(1), lines: r.segments.length, words: words(hyp).length,
    fillers: words(hyp).filter((w) => FILLERS.has(w)).length,
    wer: +(c.wer * 100).toFixed(2), substitutions: c.substitutions, deletions: c.deletions, insertions: c.insertions,
    unpunctuatedPct: +(unpunctuatedShare(r.segments) * 100).toFixed(1),
    repeatedFlags: flags.filter((f) => f.kind === 'repeated' || f.kind === 'repetitive').length,
  };
}

function table(rows, refWords) {
  const cols = ['name', 'wer', 'substitutions', 'deletions', 'insertions', 'unpunctuatedPct', 'fillers', 'repeatedFlags', 'seconds', 'lines'];
  const head = ['setting', 'WER %', 'subst.', 'deleted', 'inserted', 'unpunct. %', 'fillers', 'repeat flags', 'time s', 'lines'];
  console.log(`Reference: ${refWords} words (fillers dropped on both sides; lower case; punctuation and hyphens ignored; numbers as written)\n`);
  console.log(`| ${head.join(' | ')} |\n|${head.map(() => '---').join('|')}|`);
  for (const r of rows) console.log(`| ${cols.map((c) => r[c]).join(' | ')} |`);
}

if (opt['self-test']) {
  const jfk = path.join(vendor, 'whisper.cpp', 'samples', 'jfk.wav');
  const known = 'And so, my fellow Americans, ask not what your country can do for you, ask what you can do for your country.';
  const row = await runSetting('baseline', jfk, 0, 11, known);
  table([row], words(known).length);
  console.log(row.wer === 0 ? '\nSelf-test passed: the JFK clip matches its known text.' : '\nSelf-test FAILED: expected 0% on the JFK clip.');
  process.exitCode = row.wer === 0 ? 0 : 1;
} else {
  if (!opt.job || !opt.range) throw new Error('Usage: --job <job id> --range <range.json>   (or --self-test)');
  const jobDir = path.join(process.env.LOCALAPPDATA, 'local-transcriber', 'jobs', opt.job);
  const range = JSON.parse(readFileSync(path.resolve(opt.range), 'utf8'));
  const segments = parseTranscript(JSON.parse(readFileSync(path.join(jobDir, 'whisper.json'), 'utf8')));
  if (range.segmentCount !== undefined && range.segmentCount !== segments.length) {
    throw new Error(`This job has ${segments.length} lines, but the range was cut from a job with ${range.segmentCount}. Use the job the range was made for.`);
  }
  const editsFile = path.join(jobDir, 'edits.json');
  const edits = existsSync(editsFile) ? JSON.parse(readFileSync(editsFile, 'utf8')) : { text: {}, dismissed: [] };
  const lines = [];
  let edited = 0;
  for (let i = range.firstLine; i <= range.lastLine; i++) {
    if (i in edits.text) edited++;
    lines.push(i in edits.text ? edits.text[i] : segments[i].text); // an emptied line is removed from the reference
  }
  if (opt.reference) {
    // A text file the user wrote or corrected, covering exactly startSec..endSec of the range file
    lines.length = 0;
    lines.push(readFileSync(path.resolve(opt.reference), 'utf8'));
    edited = 1;
    console.log(`Reference: ${opt.reference} (${words(lines[0]).length} words)`);
  } else console.log(`Reference lines ${range.firstLine}-${range.lastLine}: ${edited} of ${lines.length} lines were edited by the user.`);
  if (!edited && !opt['allow-uncorrected']) {
    throw new Error('None of these lines were edited, so the reference would be the no-prompt output itself, which favours the baseline. Correct the range in the editor first (or pass --allow-uncorrected).');
  }
  const reference = lines.join(' ');
  const media = JSON.parse(readFileSync(path.join(jobDir, 'result.json'), 'utf8')).file;
  const rows = [];
  for (const name of opt.settings.split(',')) {
    console.log(`running ${name} ...`);
    rows.push(await runSetting(name, media, range.startSec, range.endSec - range.startSec, reference));
  }
  writeFileSync(path.join(outDir, 'results.json'), JSON.stringify(rows, null, 2));
  table(rows, words(reference).filter((w) => !FILLERS.has(w)).length);
}
