import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Edits, HistoryEntry, Project } from '../shared/api';
import { parseTranscript } from './engine/whisper-cpp';
import { MEDIA_EXTENSIONS } from './transcribe';

const AUDIO_ONLY = new Set(['mp3', 'wav', 'm4a', 'aac', 'flac', 'ogg', 'oga', 'opus', 'wma', 'aif', 'aiff', 'amr']);
const segmentCounts = new Map<string, number>();

/** Project ids are job folder names the app created (an ISO time with ':' and '.' replaced) and nothing else. */
export function validateJobId(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-\d{3}Z$/.test(value)) {
    throw new Error('Invalid project id.');
  }
  return value;
}

/** Checks edits coming from the UI against the project's segment count. */
export function validateEdits(value: unknown, segmentCount: number): Edits {
  if (!value || typeof value !== 'object') throw new Error('Edits must be an object.');
  const { text, dismissed } = value as { text?: unknown; dismissed?: unknown };
  if (!text || typeof text !== 'object' || Array.isArray(text)) throw new Error('Edits must contain a text map.');
  const inRange = (i: number) => Number.isInteger(i) && i >= 0 && i < segmentCount;
  const clean: Record<number, string> = {};
  for (const [key, line] of Object.entries(text)) {
    if (!inRange(Number(key))) throw new Error(`Edit for an unknown segment: ${key}.`);
    if (typeof line !== 'string' || line.length > 20_000) throw new Error(`Edit for segment ${key} must be text under 20,000 characters.`);
    clean[Number(key)] = line;
  }
  if (!Array.isArray(dismissed) || !dismissed.every((i) => typeof i === 'number' && inRange(i))) {
    throw new Error('Dismissed flags must be segment numbers.');
  }
  return { text: clean, dismissed: [...new Set(dismissed as number[])].sort((a, b) => a - b) };
}

/** Opens a finished job. Segments are re-read from whisper.cpp's untouched output, so parser fixes reach old jobs. */
export async function openProject(jobsDir: string, id: string): Promise<Project> {
  const dir = path.join(jobsDir, validateJobId(id));
  const summary = await readFile(path.join(dir, 'result.json'), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') throw new Error('This transcript is no longer on disk. It may have been moved to the Recycle Bin.');
    throw err;
  });
  const result = JSON.parse(summary) as { file: string; model: Project['model']; durationSec: number };
  const segments = parseTranscript(JSON.parse(await readFile(path.join(dir, 'whisper.json'), 'utf8')));
  segmentCounts.set(id, segments.length);
  let edits: Edits = { text: {}, dismissed: [] };
  const saved = await readFile(path.join(dir, 'edits.json'), 'utf8').catch((err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') return null;
    throw err;
  });
  if (saved !== null) {
    try {
      edits = validateEdits(JSON.parse(saved), segments.length);
    } catch (err) {
      // Never drop the user's edits silently: leave the file for inspection and say so.
      throw new Error(`Your saved edits could not be read (${(err as Error).message}). They are still in ${path.join(dir, 'edits.json')}.`);
    }
  }
  const ext = path.extname(result.file).slice(1).toLowerCase();
  return {
    id, file: result.file, model: result.model, durationSec: result.durationSec,
    hasVideo: MEDIA_EXTENSIONS.includes(ext) && !AUDIO_ONLY.has(ext), segments, edits,
  };
}

/** Writes edits atomically: a crash mid-write leaves the previous file intact. */
export async function saveEdits(jobsDir: string, id: string, value: unknown): Promise<void> {
  const count = segmentCounts.get(validateJobId(id)) ?? (await openProject(jobsDir, id)).segments.length;
  const edits = validateEdits(value, count);
  const file = path.join(jobsDir, id, 'edits.json');
  await writeFile(`${file}.tmp`, JSON.stringify(edits), 'utf8');
  await rename(`${file}.tmp`, file);
}

/** Finished jobs (those with a result.json), newest first. Failed jobs keep their folder for the logs but are not listed. */
export async function listHistory(jobsDir: string): Promise<HistoryEntry[]> {
  const ids = (await readdir(jobsDir).catch(() => [] as string[])).filter((name) => {
    try {
      return validateJobId(name) === name;
    } catch {
      return false;
    }
  });
  const entries = await Promise.all(ids.map(async (id): Promise<HistoryEntry | null> => {
    try {
      const r = JSON.parse(await readFile(path.join(jobsDir, id, 'result.json'), 'utf8')) as HistoryEntry;
      // the id is the start time with ':' and '.' replaced: 2026-12-01T06-31-20-022Z
      const createdAt = id.replace(/T(\d\d)-(\d\d)-(\d\d)-(\d{3})Z$/, 'T$1:$2:$3.$4Z');
      return { id, file: r.file, model: r.model, durationSec: r.durationSec, createdAt };
    } catch {
      return null;
    }
  }));
  return entries.filter((e) => e !== null).sort((a, b) => b.id.localeCompare(a.id));
}

export async function lastProject(dataDir: string, jobsDir: string): Promise<string | null> {
  try {
    const id = validateJobId((await readFile(path.join(dataDir, 'last-project.txt'), 'utf8')).trim());
    await readFile(path.join(jobsDir, id, 'result.json'));
    return id;
  } catch {
    return null;
  }
}

export function rememberProject(dataDir: string, id: string): Promise<void> {
  return writeFile(path.join(dataDir, 'last-project.txt'), validateJobId(id), 'utf8');
}
