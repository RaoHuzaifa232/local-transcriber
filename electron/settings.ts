import { existsSync, statSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DEFAULT_SETTINGS, PROMPT_TOKEN_LIMIT, type Settings, type VadSettings } from '../shared/api';
import { validateModel } from './transcribe';

/**
 * The prompt whisper.cpp receives: whitespace (line breaks included) collapsed to single spaces, with one leading
 * space as in OpenAI's reference implementation (" " + prompt), so the first word gets its usual mid-text token.
 */
export function promptText(vocabulary: string): string {
  const text = vocabulary.trim().replace(/\s+/g, ' ');
  return text ? ` ${text}` : '';
}

const VAD_LIMITS: Record<keyof VadSettings, [min: number, max: number]> = {
  threshold: [0.05, 0.95],
  minSpeechMs: [0, 5000],
  minSilenceMs: [0, 5000],
  speechPadMs: [0, 2000],
};

type Check<K extends keyof Settings> = (value: unknown, countTokens: (prompt: string) => number) => Settings[K];

const CHECKS: { [K in keyof Settings]: Check<K> } = {
  model: (v) => validateModel(v),
  vocabulary: (v, countTokens) => {
    if (typeof v !== 'string' || v.length > 5000) throw new Error('The vocabulary must be text under 5,000 characters.');
    if (/[\u0000-\u0008\u000e-\u001f\u007f]/.test(v)) throw new Error('The vocabulary contains control characters.');
    const prompt = promptText(v);
    const tokens = prompt ? countTokens(prompt) : 0;
    if (tokens > PROMPT_TOKEN_LIMIT) {
      throw new Error(`The vocabulary is ${tokens} tokens long, but whisper.cpp keeps only the last ${PROMPT_TOKEN_LIMIT}. Shorten it.`);
    }
    return v;
  },
  vad: (v) => {
    if (!v || typeof v !== 'object') throw new Error('VAD settings are missing.');
    const vad = {} as VadSettings;
    for (const [key, [min, max]] of Object.entries(VAD_LIMITS) as [keyof VadSettings, [number, number]][]) {
      const n = (v as Record<string, unknown>)[key];
      if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`VAD ${key} must be a number from ${min} to ${max}.`);
      vad[key] = n;
    }
    return vad;
  },
  noiseReduction: (v) => {
    if (typeof v !== 'boolean') throw new Error('Noise reduction must be on or off.');
    return v;
  },
  exportFolder: (v) => {
    if (v === null) return null;
    if (typeof v !== 'string' || !path.isAbsolute(v) || !existsSync(v) || !statSync(v).isDirectory()) {
      throw new Error(`The export folder does not exist: ${String(v)}`);
    }
    return v;
  },
  theme: (v) => {
    if (v === 'system' || v === 'light' || v === 'dark') return v;
    throw new Error(`Unknown theme: ${String(v)}`);
  },
};

/**
 * Checks settings from the UI (strict: the first problem is thrown) or from disk (lenient: a bad field falls back
 * to its default, and the problems are returned for the log, so one bad field does not reset everything).
 */
export function validateSettings(value: unknown, countTokens: (prompt: string) => number, lenient = false): { settings: Settings; problems: string[] } {
  if (!value || typeof value !== 'object') {
    if (!lenient) throw new Error('Settings must be an object.');
    return { settings: structuredClone(DEFAULT_SETTINGS), problems: ['settings were not an object'] };
  }
  const settings = structuredClone(DEFAULT_SETTINGS) as Record<keyof Settings, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(CHECKS) as (keyof Settings)[]) {
    try {
      settings[key] = (CHECKS[key] as Check<keyof Settings>)((value as Record<string, unknown>)[key], countTokens);
    } catch (err) {
      if (!lenient) throw err;
      problems.push(`${key}: ${(err as Error).message}`);
    }
  }
  return { settings: settings as Settings, problems };
}

export async function loadSettings(file: string, countTokens: (prompt: string) => number): Promise<{ settings: Settings; problems: string[] }> {
  let saved: unknown;
  try {
    saved = JSON.parse(await readFile(file, 'utf8'));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return { settings: structuredClone(DEFAULT_SETTINGS), problems: [] };
    return { settings: structuredClone(DEFAULT_SETTINGS), problems: [`could not read ${file}: ${(err as Error).message}`] };
  }
  return validateSettings(saved, countTokens, true);
}

/** Written atomically, like edits: a crash mid-write leaves the previous file intact. */
export async function saveSettings(file: string, settings: Settings): Promise<void> {
  await writeFile(`${file}.tmp`, JSON.stringify(settings, null, 2), 'utf8');
  await rename(`${file}.tmp`, file);
}
