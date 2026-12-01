/** Versions shown in the UI footer. */
export interface AppInfo {
  version: string;
  electron: string;
  chrome: string;
  node: string;
}

/** "large-v3" is the accurate default; "large-v3-turbo" is the "Fast" option. */
export type ModelId = 'large-v3' | 'large-v3-turbo';

export interface Word {
  text: string;
  /** Lowest whisper.cpp token probability inside the word (0..1). */
  p: number;
}

export interface Segment {
  start: number; // seconds
  end: number; // seconds
  text: string;
  words: Word[];
}

export interface GpuInfo {
  backend: string; // e.g. "CUDA0"
  name: string; // e.g. "NVIDIA GeForce RTX 5060 Laptop GPU"
  computeCapability: string; // e.g. "12.0"
}

export interface VramReading {
  usedMiB: number; // whole GPU, from nvidia-smi
  totalMiB: number;
  baselineMiB: number; // before whisper.cpp started
  peakMiB: number; // highest while whisper.cpp ran
}

export interface TranscriptResult {
  file: string;
  model: ModelId;
  durationSec: number;
  segments: Segment[];
  gpu: GpuInfo;
  vram: VramReading;
  /** GPU memory whisper.cpp reported allocating (weights, KV cache, compute buffers). */
  engineBuffersMiB: number;
  /** At least this much GPU memory had to be moved into slower system memory by Windows during the job. */
  vramSpillMiB: number;
  extractSec: number;
  transcribeSec: number;
  /** transcribeSec / durationSec; below 1 means faster than real time. */
  realTimeFactor: number;
  /** Job folder name under %LOCALAPPDATA%\local-transcriber\jobs; also the project id. */
  jobId: string;
  jobDir: string;
}

/**
 * The user's changes, kept apart from the engine's raw output (which is never modified).
 * text[i] replaces segment i's text; an empty string removes the line from exports.
 */
export interface Edits {
  text: Record<number, string>;
  /** Segments whose review flags the user has checked and dismissed. */
  dismissed: number[];
}

/** A finished transcription opened for review: raw segments plus the user's edits. */
export interface Project {
  id: string;
  file: string;
  model: ModelId;
  durationSec: number;
  hasVideo: boolean;
  segments: Segment[];
  edits: Edits;
}

export type ExportFormat = 'txt' | 'srt' | 'vtt' | 'docx';

export type JobEvent =
  | { type: 'stage'; stage: 'probing' | 'extracting' | 'loading' | 'transcribing' }
  | { type: 'progress'; stage: 'extracting' | 'transcribing'; percent: number }
  | { type: 'gpu'; gpu: GpuInfo }
  | { type: 'vram'; vram: VramReading }
  | { type: 'segment'; start: number; end: number; text: string }
  | { type: 'done'; result: TranscriptResult }
  | { type: 'error'; reason: string };

/** The only bridge between the UI and the main process, exposed as `window.api` by electron/preload.ts. */
export interface Api {
  info(): Promise<AppInfo>;
  /** Absolute path of a file dropped on the window. */
  pathForFile(file: File): string;
  chooseFile(): Promise<string | null>;
  transcribe(file: string, model: ModelId): Promise<void>;
  cancel(): Promise<void>;
  /** Returns a function that removes the listener. */
  onJobEvent(listener: (event: JobEvent) => void): () => void;
  openProject(id: string): Promise<Project>;
  /** The project opened last, for reopening after a restart or crash. */
  lastProject(): Promise<string | null>;
  saveEdits(id: string, edits: Edits): Promise<void>;
  /** Asks where to save, then writes the transcript with the user's edits. Returns the path, or null if cancelled. */
  exportProject(id: string, format: ExportFormat): Promise<string | null>;
}
