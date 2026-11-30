import { spawn } from 'node:child_process';
import path from 'node:path';
import { createInterface } from 'node:readline';

export interface GpuSample {
  usedMiB: number;
  totalMiB: number;
}

export function parseSmiLine(line: string): GpuSample | null {
  const m = /^\s*(\d+),\s*(\d+)\s*$/.exec(line);
  return m ? { usedMiB: Number(m[1]), totalMiB: Number(m[2]) } : null;
}

/**
 * Samples whole-GPU memory every 500 ms until the returned function is called.
 * On Windows (WDDM) nvidia-smi cannot report per-process memory, so callers compare against a baseline.
 */
export function watchGpu(onSample: (sample: GpuSample) => void): () => void {
  const smi = path.join(process.env['SystemRoot'] ?? 'C:\\Windows', 'System32', 'nvidia-smi.exe');
  const child = spawn(smi, ['--query-gpu=memory.used,memory.total', '--format=csv,noheader,nounits', '-lms', '500'], { windowsHide: true });
  child.on('error', () => {}); // without nvidia-smi there are simply no readings
  createInterface({ input: child.stdout }).on('line', (line) => {
    const sample = parseSmiLine(line);
    if (sample) onSample(sample);
  });
  return () => child.kill();
}
