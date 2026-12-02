import { createWriteStream, existsSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { PROMPT_TOKEN_LIMIT, type JobEvent, type ModelId, type TranscriptResult, type VadSettings, type VramReading } from '../shared/api';
import type { TranscriptionEngine } from './engine/engine';
import { extractAudio, probe } from './ffmpeg';
import { watchGpu } from './gpu';

export const MODEL_FILES: Record<ModelId, string> = {
  'large-v3': 'ggml-large-v3.bin',
  'large-v3-turbo': 'ggml-large-v3-turbo.bin',
};
export const VAD_MODEL_FILE = 'ggml-silero-v6.2.0.bin';
export const MEDIA_EXTENSIONS = [
  'mp4', 'mkv', 'mov', 'avi', 'wmv', 'webm', 'm4v', 'mpg', 'mpeg', 'flv', '3gp', 'ts',
  'mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aif', 'aiff', 'amr',
];

export interface Tools {
  ffmpeg: string;
  ffprobe: string;
  modelsDir: string;
  jobsDir: string;
  engine: TranscriptionEngine;
}

/** Checks untrusted input from the UI: an existing media file, by absolute path. */
export function validateMediaPath(value: unknown): string {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw new Error('Expected an absolute file path.');
  const ext = path.extname(value).slice(1).toLowerCase();
  if (!MEDIA_EXTENSIONS.includes(ext)) throw new Error(`Unsupported file type ".${ext}". Supported: ${MEDIA_EXTENSIONS.join(', ')}.`);
  if (!existsSync(value) || !statSync(value).isFile()) throw new Error(`File not found: ${value}`);
  return value;
}

export function validateModel(value: unknown): ModelId {
  if (value === 'large-v3' || value === 'large-v3-turbo') return value;
  throw new Error(`Unknown model: ${String(value)}`);
}

/** whisper-cli opens files through the Windows ANSI code page, so the paths it sees must be plain ASCII. */
export function isAsciiPath(p: string): boolean {
  return /^[\x20-\x7e]+$/.test(p);
}

/**
 * VRAM a job adds on the RTX 5060 (beam size 5, -mc 0), plus about 10% headroom. Largest measured: large-v3
 * 4,440 MiB and turbo 2,061 MiB on a 116-minute recording (short clips need less).
 */
export const VRAM_NEEDED_MIB: Record<ModelId, number> = { 'large-v3': 4800, 'large-v3-turbo': 2300 };

const gb = (mib: number) => (mib / 1024).toFixed(1);

/**
 * Windows does not fail a GPU allocation when several programs together need more VRAM than exists: it moves
 * memory to system RAM and the job slows down (measured: 3-5 s became 6-16 s). The NVIDIA "Sysmem Fallback"
 * setting did not change that, so the job checks free VRAM itself and refuses to start instead.
 */
export function vramShortfall(model: ModelId, vram: VramReading): string | null {
  if (!vram.totalMiB) return null; // no nvidia-smi reading; whisper.cpp's own GPU errors still apply
  const free = vram.totalMiB - vram.baselineMiB;
  const needed = VRAM_NEEDED_MIB[model];
  if (free >= needed) return null;
  return `Not enough free GPU memory: ${model} needs about ${gb(needed)} GB, but only ${gb(free)} of ${gb(vram.totalMiB)} GB is free `
    + `because other programs are using ${gb(vram.baselineMiB)} GB. Close GPU-heavy programs (browsers, games, video apps)`
    + `${model === 'large-v3' ? ' or choose Fast' : ''}, then retry.`;
}

/**
 * Memory in use before the job plus what whisper.cpp allocated, minus total VRAM: a lower bound on how much
 * GPU memory Windows had to move into system RAM during the job (it ignores CUDA's own context memory).
 */
export function estimateSpillMiB(vram: VramReading, engineBuffersMiB: number): number {
  if (!vram.totalMiB || !vram.baselineMiB) return 0;
  return Math.max(0, Math.round(vram.baselineMiB + engineBuffersMiB - vram.totalMiB));
}

/** What a job runs with, taken from the settings when it starts. */
export interface JobOptions {
  model: ModelId;
  vad: VadSettings;
  /** Vocabulary prompt and its exact whisper.cpp token count, or null for none. */
  prompt: { text: string; tokens: number } | null;
  noiseReduction: boolean;
}

/** Runs one file end to end: probe, extract 16 kHz audio, transcribe on the GPU. */
export async function transcribe(file: string, job: JobOptions, tools: Tools, emit: (event: JobEvent) => void,
  signal: AbortSignal): Promise<TranscriptResult> {
  const { model } = job;
  if (job.prompt && job.prompt.tokens > PROMPT_TOKEN_LIMIT) throw new Error(`The vocabulary is longer than ${PROMPT_TOKEN_LIMIT} tokens.`);
  const modelPath = path.join(tools.modelsDir, MODEL_FILES[model]);
  const vadPath = path.join(tools.modelsDir, VAD_MODEL_FILE);
  for (const f of [modelPath, vadPath]) {
    if (!existsSync(f)) throw new Error(`Model file missing: ${f}. Run "npm run setup -- models" in the project folder, or copy the model files into that folder.`);
  }
  const jobDir = path.join(tools.jobsDir, new Date().toISOString().replace(/[:.]/g, '-'));
  for (const p of [jobDir, modelPath]) {
    if (!isAsciiPath(p)) throw new Error(`whisper.cpp needs a plain-ASCII path, but got: ${p}`);
  }

  emit({ type: 'stage', stage: 'probing' });
  const media = await probe(tools.ffprobe, file, signal);
  if (media.audioStreams === 0) throw new Error('This file has no audio track.');
  await mkdir(jobDir, { recursive: true }); // only for files that can be transcribed: no empty folders for unreadable ones

  const vram: VramReading = { usedMiB: 0, totalMiB: 0, baselineMiB: 0, peakMiB: 0 };
  let engineRunning = false;
  const firstSample = Promise.withResolvers<void>();
  const stopGpu = watchGpu((s) => {
    vram.usedMiB = s.usedMiB;
    vram.totalMiB = s.totalMiB;
    if (engineRunning) vram.peakMiB = Math.max(vram.peakMiB, s.usedMiB);
    else vram.baselineMiB = s.usedMiB;
    firstSample.resolve();
    emit({ type: 'vram', vram: { ...vram } });
  });
  const log = createWriteStream(path.join(jobDir, 'whisper.log'));
  try {
    emit({ type: 'stage', stage: 'extracting' });
    const t0 = performance.now();
    const wav = path.join(jobDir, 'audio.wav');
    await extractAudio(tools.ffmpeg, file, wav, media.durationSec, job.noiseReduction,
      (percent) => emit({ type: 'progress', stage: 'extracting', percent }), signal);
    const extractSec = (performance.now() - t0) / 1000;

    emit({ type: 'stage', stage: 'loading' });
    // The "before" reading must exist before whisper.cpp allocates; nvidia-smi needs about a second to start.
    await Promise.race([firstSample.promise, new Promise((resolve) => setTimeout(resolve, 3000))]);
    // A job that just ended can take a few seconds to release its VRAM, so re-check before refusing.
    for (const until = Date.now() + 10_000; vramShortfall(model, vram) && Date.now() < until && !signal.aborted;) {
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    if (signal.aborted) throw new Error('Cancelled.');
    const shortfall = vramShortfall(model, vram);
    if (shortfall) throw new Error(shortfall);
    engineRunning = true;
    const t1 = performance.now();
    const r = await tools.engine.transcribe({
      audioWav: wav, model: modelPath, vadModel: vadPath, workDir: jobDir, language: 'en', vad: job.vad, prompt: job.prompt,
    }, {
      onProgress: (percent) => emit({ type: 'progress', stage: 'transcribing', percent }),
      onGpu: (gpu) => {
        emit({ type: 'gpu', gpu });
        emit({ type: 'stage', stage: 'transcribing' });
      },
      onSegment: (segment) => emit({ type: 'segment', ...segment }),
      onLog: (line) => log.write(`${line}\n`),
    }, signal);
    const transcribeSec = (performance.now() - t1) / 1000;

    const result: TranscriptResult = {
      file, model, durationSec: media.durationSec, segments: r.segments, gpu: r.gpu, vram: { ...vram },
      engineBuffersMiB: r.buffersMiB, vramSpillMiB: estimateSpillMiB(vram, r.buffersMiB), extractSec, transcribeSec,
      realTimeFactor: media.durationSec > 0 ? transcribeSec / media.durationSec : 0, jobId: path.basename(jobDir), jobDir,
    };
    // Segments live in whisper.json (the raw output, re-parsed on open), so result.json stays small for the history list.
    await writeFile(path.join(jobDir, 'result.json'), JSON.stringify({ ...result, segments: undefined, settings: job, timingsMs: r.timingsMs }, null, 2));
    return result;
  } catch (err) {
    // The extracted audio is large (about 223 MB for a 116-minute call) and can be made again; the log stays for diagnosis.
    await rm(path.join(jobDir, 'audio.wav'), { force: true }).catch(() => {});
    throw err;
  } finally {
    stopGpu();
    log.end();
  }
}
