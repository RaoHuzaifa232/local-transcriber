import type { GpuInfo, Segment, VadSettings } from '../../shared/api';

/** Engine-neutral contract, so the transcription backend can be replaced without touching the app. */
export interface EngineRequest {
  audioWav: string; // 16 kHz, mono, 16-bit PCM
  model: string; // model file
  vadModel: string; // voice activity detection model file
  workDir: string; // ASCII-only folder for engine files
  language: 'en';
  vad: VadSettings;
  /** Vocabulary prompt with its exact token count, or null for none. */
  prompt: { text: string; tokens: number } | null;
}

export interface EngineHooks {
  onProgress(percent: number): void;
  onGpu(gpu: GpuInfo): void;
  onSegment(segment: { start: number; end: number; text: string }): void;
  onLog(line: string): void;
}

export interface EngineResult {
  segments: Segment[];
  gpu: GpuInfo;
  buffersMiB: number;
  timingsMs: Record<string, number>;
}

export interface TranscriptionEngine {
  /** Rejects with a readable reason on any GPU problem; never falls back to the CPU. */
  transcribe(request: EngineRequest, hooks: EngineHooks, signal: AbortSignal): Promise<EngineResult>;
}
