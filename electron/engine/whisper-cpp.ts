import { spawn } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createInterface } from 'node:readline';
import type { GpuInfo, Segment, Word } from '../../shared/api';
import type { EngineHooks, EngineRequest, EngineResult, TranscriptionEngine } from './engine';

/** Decoding settings. Every flag below is listed in whisper-cli v1.9.6 --help (vendor/whisper/native/help.txt). */
export const SETTINGS = {
  beamSize: 5,
  bestOf: 5,
  temperature: 0,
  temperatureInc: 0.2, // temperature fallback stays on: never pass -nf
  // No previous-text context (-mc 0), approved by the user on 2026-12-01. With context, each 30 s window is
  // conditioned on the text before it, and on a 116-minute call one sentence repeated for 16+ minutes:
  // whisper.cpp's loop check (entropy of the last 32 tokens < 2.4) misses sentence-length loops. Without it,
  // the same 116 minutes had no loop-like minute and decoded faster.
  maxContext: 0,
  vadSamplesOverlap: 0.1,
};

export function buildArgs(req: EngineRequest, outBase: string): string[] {
  const v = req.vad;
  // A vocabulary prompt is carried unchanged into every window (--carry-initial-prompt). whisper.cpp fills the
  // rest of the -mc budget with the previous window's text, so -mc = prompt tokens + 1 (its <|startofprev|> marker)
  // leaves room for the prompt and nothing else (whisper.cpp v1.9.6, whisper_full_with_state).
  const prompt = req.prompt ? ['--prompt', req.prompt.text, '--carry-initial-prompt'] : [];
  return [
    '-m', req.model,
    '-f', req.audioWav,
    '-l', req.language,
    '-bs', String(SETTINGS.beamSize),
    '-bo', String(SETTINGS.bestOf),
    '-tp', String(SETTINGS.temperature),
    '-tpi', String(SETTINGS.temperatureInc),
    '-mc', String(req.prompt ? req.prompt.tokens + 1 : SETTINGS.maxContext),
    ...prompt,
    '--vad',
    '-vm', req.vadModel,
    '-vt', String(v.threshold),
    '-vspd', String(v.minSpeechMs),
    '-vsd', String(v.minSilenceMs),
    '-vp', String(v.speechPadMs),
    '-vo', String(SETTINGS.vadSamplesOverlap),
    '-dev', '0',
    '-pp',
    '-ojf',
    '-of', outBase,
  ];
}

/**
 * whisper-cli reads `@file` arguments one per line. Windows passes argv in the ANSI code page,
 * but this file is UTF-8, so non-English text arrives intact.
 */
export function responseFile(args: string[]): string {
  for (const a of args) {
    if (a === '' || /[\r\n]/.test(a)) throw new Error(`Argument cannot be passed to whisper-cli: ${JSON.stringify(a)}`);
  }
  return args.join('\n') + '\n';
}

export type LogInfo =
  | { kind: 'progress'; percent: number }
  | { kind: 'device'; name: string; computeCapability: string }
  | { kind: 'backend'; backend: string }
  | { kind: 'no-gpu-found' }
  | { kind: 'gpu-failure'; reason: string }
  | { kind: 'out-of-memory'; reason: string }
  | { kind: 'cuda-error'; reason: string }
  | { kind: 'buffer'; mb: number }
  | { kind: 'timing'; name: string; ms: number }
  | { kind: 'other' };

/** Classifies one whisper.cpp stderr line. Formats come from the v1.9.6 sources and a real run on the RTX 5060. */
export function parseLogLine(line: string): LogInfo {
  let m: RegExpExecArray | null;
  if ((m = /progress =\s*(\d+)%/.exec(line))) return { kind: 'progress', percent: Number(m[1]) };
  if ((m = /Device \d+: (.+?), compute capability (\d+\.\d+)/.exec(line))) return { kind: 'device', name: m[1], computeCapability: m[2] };
  if ((m = /whisper_backend_init_gpu: using (CUDA\d+) backend/.exec(line))) return { kind: 'backend', backend: m[1] };
  if (/whisper_backend_init_gpu: no GPU found/.test(line)) return { kind: 'no-gpu-found' };
  // Model weights placed in CPU memory mean the GPU is not being used for this run.
  if (/failed to initialize \S+ backend|failed to initialize CUDA|whisper_model_load:\s+CPU total size/.test(line)) {
    return { kind: 'gpu-failure', reason: line.trim() };
  }
  if (/out of memory|failed to allocate/i.test(line)) return { kind: 'out-of-memory', reason: line.trim() };
  if (/CUDA error|illegal memory access/i.test(line)) return { kind: 'cuda-error', reason: line.trim() };
  // GPU buffers of the speech model only; the Silero VAD context reports its own (CPU) buffers.
  if ((m = /(?:whisper_model_load:\s+CUDA\d+ total size|whisper_init_state: (?:kv (?:self|cross|pad)\s+size|compute buffer \(\w+\)))\s*=\s*([\d.]+) MB/.exec(line))) {
    return { kind: 'buffer', mb: Number(m[1]) };
  }
  if ((m = /whisper_print_timings:\s+(\w+) time =\s*([\d.]+) ms/.exec(line))) return { kind: 'timing', name: m[1], ms: Number(m[2]) };
  return { kind: 'other' };
}

/** The no-CPU-fallback rule, applied to whisper.cpp's log line by line. */
export class GpuPolicy {
  private device: Omit<GpuInfo, 'backend'> | undefined;
  gpu: GpuInfo | undefined;

  /** Returns why the run must stop, or null to let it continue. */
  check(info: LogInfo): string | null {
    switch (info.kind) {
      case 'device':
        this.device ??= { name: info.name, computeCapability: info.computeCapability };
        return null;
      case 'backend':
        this.gpu = { backend: info.backend, name: this.device?.name ?? 'unknown', computeCapability: this.device?.computeCapability ?? '?' };
        return null;
      case 'no-gpu-found':
        // whisper.cpp's Silero VAD context runs on the CPU by design and prints this too, after the model got
        // its GPU. Before that point it means the speech model itself found no GPU.
        return this.gpu ? null : 'The NVIDIA GPU could not be used, so the job was stopped instead of falling back to the CPU. whisper.cpp found no GPU.';
      case 'gpu-failure':
        return `The NVIDIA GPU could not be used, so the job was stopped instead of falling back to the CPU. whisper.cpp said: ${info.reason}`;
      case 'out-of-memory':
        return `The GPU ran out of memory. Close other GPU-heavy apps or choose the Fast model, then retry. whisper.cpp said: ${info.reason}`;
      case 'cuda-error':
        return `CUDA error on the GPU. whisper.cpp said: ${info.reason}`;
      default:
        return null;
    }
  }
}

/** stdout prints each segment as it is decoded: "[00:00:01.000 --> 00:00:04.500]  text". */
export function parseSegmentLine(line: string): { start: number; end: number; text: string } | null {
  const m = /^\[(\d+):(\d\d):(\d\d\.\d+) --> (\d+):(\d\d):(\d\d\.\d+)\]\s*(.*)$/.exec(line);
  if (!m) return null;
  const sec = (h: string, mm: string, s: string) => Number(h) * 3600 + Number(mm) * 60 + Number(s);
  return { start: sec(m[1], m[2], m[3]), end: sec(m[4], m[5], m[6]), text: m[7].trim() };
}

interface JsonToken {
  text: string;
  p: number;
}
interface JsonSegment {
  offsets: { from: number; to: number }; // milliseconds
  text: string;
  tokens?: JsonToken[];
}

/**
 * Reads `-ojf` output. Words are tokens joined at leading spaces. A word's p is its weakest token that holds a
 * letter or digit: punctuation tokens are often uncertain (measured: "you," scored 0.35 because of the comma)
 * without the word being in doubt.
 */
export function parseTranscript(json: { transcription: JsonSegment[] }): Segment[] {
  return json.transcription.map((s) => ({
    start: s.offsets.from / 1000,
    end: s.offsets.to / 1000,
    text: s.text.trim(),
    words: toWords(s.tokens ?? []),
  }));
}

function toWords(tokens: JsonToken[]): Word[] {
  const words: Word[] = [];
  for (const t of tokens) {
    if (/^\[_[A-Z]+_?\d*\]$/.test(t.text)) continue; // special tokens: [_BEG_], [_TT_150], ...
    const p = /[\p{L}\p{N}]/u.test(t.text) ? t.p : 1;
    const last = words.at(-1);
    if (!last || /^\s/.test(t.text)) words.push({ text: t.text.trim(), p });
    else {
      last.text += t.text;
      last.p = Math.min(last.p, p);
    }
  }
  return words.filter((w) => w.text !== '');
}

export class WhisperCppEngine implements TranscriptionEngine {
  constructor(private readonly exe: string) {}

  async transcribe(req: EngineRequest, hooks: EngineHooks, signal: AbortSignal): Promise<EngineResult> {
    const outBase = path.join(req.workDir, 'whisper');
    const argsFile = path.join(req.workDir, 'whisper-args.txt');
    await writeFile(argsFile, responseFile(buildArgs(req, outBase)), 'utf8');

    const child = spawn(this.exe, [`@${argsFile}`], { cwd: path.dirname(this.exe), windowsHide: true });
    const policy = new GpuPolicy();
    let failure: string | undefined;
    let buffersMb = 0;
    const timingsMs: Record<string, number> = {};
    const lastLines: string[] = [];
    const stop = (reason: string) => {
      failure ??= reason;
      child.kill();
    };
    const onAbort = () => stop('Cancelled.');
    signal.addEventListener('abort', onAbort, { once: true });

    createInterface({ input: child.stderr }).on('line', (line) => {
      hooks.onLog(line);
      lastLines.push(line);
      if (lastLines.length > 15) lastLines.shift();
      const info = parseLogLine(line);
      const reason = policy.check(info);
      if (reason) return stop(reason);
      if (info.kind === 'progress') hooks.onProgress(info.percent);
      else if (info.kind === 'backend' && policy.gpu) hooks.onGpu(policy.gpu);
      else if (info.kind === 'buffer') buffersMb += info.mb;
      else if (info.kind === 'timing') timingsMs[info.name] = info.ms;
    });
    createInterface({ input: child.stdout }).on('line', (line) => {
      const segment = parseSegmentLine(line);
      if (segment) hooks.onSegment(segment);
    });

    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', reject);
      child.once('close', resolve);
    }).finally(() => signal.removeEventListener('abort', onAbort));

    if (failure) throw new Error(failure);
    if (code !== 0) throw new Error(`whisper.cpp stopped with exit code ${code}. Last log lines:\n${lastLines.join('\n')}`);
    if (!policy.gpu) throw new Error('whisper.cpp finished without reporting the CUDA GPU, so the result was rejected (no CPU fallback).');
    const json = JSON.parse(await readFile(`${outBase}.json`, 'utf8')) as { transcription: JsonSegment[] };
    return { segments: parseTranscript(json), gpu: policy.gpu, buffersMiB: (buffersMb * 1e6) / 2 ** 20, timingsMs };
  }
}
