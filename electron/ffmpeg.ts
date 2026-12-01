import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export interface MediaInfo {
  durationSec: number;
  audioStreams: number;
}

// "file:" makes FFmpeg treat the path as a plain file, never as another protocol (http:, concat:, ...).
export function probeArgs(input: string): string[] {
  return ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', '-i', `file:${input}`];
}

/**
 * First audio track -> 16 kHz, mono, 16-bit PCM WAV, with machine-readable progress on stdout. `denoise` adds
 * FFmpeg's FFT denoiser with an adaptive noise floor (afftdn, tn=1; options from the pinned build's -h filter=afftdn).
 */
export function extractArgs(input: string, outWav: string, denoise = false): string[] {
  return [
    '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
    '-i', `file:${input}`,
    '-map', '0:a:0', '-vn', ...(denoise ? ['-af', 'afftdn=tn=1'] : []), '-ac', '1', '-ar', '16000', '-c:a', 'pcm_s16le',
    '-progress', 'pipe:1', '-nostats',
    `file:${outWav}`,
  ];
}

export function parseProbe(json: string): MediaInfo {
  const p = JSON.parse(json) as { format?: { duration?: string }; streams?: { codec_type?: string }[] };
  return {
    durationSec: Number(p.format?.duration) || 0,
    audioStreams: (p.streams ?? []).filter((s) => s.codec_type === 'audio').length,
  };
}

/** `-progress` reports the position as out_time_us (microseconds). */
export function parseProgressLine(line: string): number | null {
  const m = /^out_time_us=(\d+)$/.exec(line.trim());
  return m ? Number(m[1]) / 1e6 : null;
}

function run(exe: string, args: string[], signal: AbortSignal, onLine?: (line: string) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, { windowsHide: true });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    if (onLine) createInterface({ input: child.stdout }).on('line', onLine);
    else child.stdout.on('data', (d: string) => (stdout += d));
    child.stderr.on('data', (d: string) => (stderr += d));
    const onAbort = () => child.kill();
    signal.addEventListener('abort', onAbort, { once: true });
    child.once('error', reject);
    child.once('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      if (signal.aborted) reject(new Error('Cancelled.'));
      else if (code !== 0) reject(new Error(stderr.trim() || `exit code ${code}`));
      else resolve(stdout);
    });
  });
}

export async function probe(ffprobe: string, file: string, signal: AbortSignal): Promise<MediaInfo> {
  try {
    return parseProbe(await run(ffprobe, probeArgs(file), signal));
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Error(`FFmpeg could not read this file: ${(err as Error).message}`);
  }
}

export async function extractAudio(ffmpeg: string, input: string, outWav: string, durationSec: number, denoise: boolean,
  onProgress: (percent: number) => void, signal: AbortSignal): Promise<void> {
  try {
    await run(ffmpeg, extractArgs(input, outWav, denoise), signal, (line) => {
      const t = parseProgressLine(line);
      if (t !== null && durationSec > 0) onProgress(Math.min(100, (t / durationSec) * 100));
    });
  } catch (err) {
    if (signal.aborted) throw err;
    throw new Error(`FFmpeg could not extract the audio: ${(err as Error).message}`);
  }
}
