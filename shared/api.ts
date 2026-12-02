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

/** Silero VAD settings passed to whisper.cpp (-vt, -vspd, -vsd, -vp). */
export interface VadSettings {
  /** Speech probability above which audio counts as speech; lower keeps quieter speech. */
  threshold: number;
  minSpeechMs: number;
  minSilenceMs: number;
  speechPadMs: number;
}

export type Theme = 'system' | 'light' | 'dark';

export interface Settings {
  /** Model for newly added files. */
  model: ModelId;
  /** Names and terms given to whisper.cpp as its initial prompt, so it spells them right. */
  vocabulary: string;
  vad: VadSettings;
  /** FFmpeg's afftdn denoiser before transcription. */
  noiseReduction: boolean;
  /** Where exports are saved by default; null means next to the source file. */
  exportFolder: string | null;
  theme: Theme;
}

export const DEFAULT_SETTINGS: Settings = {
  model: 'large-v3',
  vocabulary: '',
  // Gentler than whisper.cpp's defaults (0.5 / 250 / 100 / 30) so quiet speech is kept.
  // ponytail: first guess; the Phase 4 WER comparison decides the final values.
  vad: { threshold: 0.35, minSpeechMs: 100, minSilenceMs: 500, speechPadMs: 200 },
  noiseReduction: false,
  exportFolder: null,
  theme: 'system',
};

/**
 * whisper.cpp keeps at most n_text_ctx/2 - 1 tokens of a carried prompt (223 for large-v3 and turbo) and silently
 * drops the start of a longer one, so the app refuses longer vocabularies.
 */
export const PROMPT_TOKEN_LIMIT = 223;

export type QueueStatus = 'waiting' | 'running' | 'done' | 'failed' | 'cancelled' | 'interrupted';

export interface QueueItem {
  id: string;
  file: string;
  model: ModelId;
  status: QueueStatus;
  /** Why it failed or stopped. */
  error?: string;
  /** The finished project. */
  jobId?: string;
}

export interface QueueState {
  items: QueueItem[];
  /** Files left waiting when the app closed wait for the user to start them again. */
  paused: boolean;
}

/** A finished transcript in the history list. */
export interface HistoryEntry {
  id: string;
  file: string;
  model: ModelId;
  durationSec: number;
  /** When the job started (ISO time). */
  createdAt: string;
}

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
  chooseFiles(): Promise<string[]>;
  chooseFolder(): Promise<string | null>;
  getSettings(): Promise<Settings>;
  /** Validates and stores the settings; rejects with the reason (for example, a vocabulary over the token limit). */
  saveSettings(settings: Settings): Promise<Settings>;
  /** whisper.cpp's exact token count of the prompt made from this vocabulary. */
  countPromptTokens(vocabulary: string): Promise<number>;
  /** Queues files with the default model and starts the queue. Returns a reason for each file that was refused. */
  addToQueue(files: string[]): Promise<string[]>;
  cancelItem(id: string): Promise<void>;
  retryItem(id: string): Promise<void>;
  removeItem(id: string): Promise<void>;
  resumeQueue(): Promise<void>;
  getQueue(): Promise<QueueState>;
  /** Each returns a function that removes the listener. */
  onQueue(listener: (state: QueueState) => void): () => void;
  /** Progress of the running queue item. */
  onJobEvent(listener: (event: JobEvent) => void): () => void;
  openProject(id: string): Promise<Project>;
  /** The project opened last, for reopening after a restart or crash. */
  lastProject(): Promise<string | null>;
  saveEdits(id: string, edits: Edits): Promise<void>;
  /** Asks where to save, then writes the transcript with the user's edits. Returns the path, or null if cancelled. */
  exportProject(id: string, format: ExportFormat): Promise<string | null>;
  /** Puts text on the clipboard (the renderer has no clipboard permission of its own). */
  copyText(text: string): Promise<void>;
  /** Finished transcripts, newest first. */
  history(): Promise<HistoryEntry[]>;
  /** Moves a transcript's folder to the Recycle Bin. */
  removeProject(id: string): Promise<void>;
}
