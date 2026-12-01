import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lastProject, listHistory, openProject, rememberProject, saveEdits, validateEdits, validateJobId } from './project';

const ID = '2026-11-30T22-48-27-294Z';
let data: string;
let jobs: string;

beforeEach(async () => {
  data = await mkdtemp(path.join(tmpdir(), 'project-test-'));
  jobs = path.join(data, 'jobs');
  await mkdir(path.join(jobs, ID), { recursive: true });
  await writeFile(path.join(jobs, ID, 'result.json'), JSON.stringify({ file: 'D:\\Vidéos\\call 1.mp4', model: 'large-v3', durationSec: 12 }));
  await writeFile(path.join(jobs, ID, 'whisper.json'), JSON.stringify({
    transcription: [
      { offsets: { from: 0, to: 2000 }, text: ' Hello there.', tokens: [{ text: ' Hello', p: 0.9 }, { text: ' there', p: 0.4 }, { text: '.', p: 0.2 }] },
      { offsets: { from: 2000, to: 5000 }, text: ' Second line.', tokens: [{ text: ' Second', p: 0.8 }, { text: ' line', p: 0.9 }] },
    ],
  }));
});
afterEach(() => rm(data, { recursive: true, force: true }));

describe('validateJobId', () => {
  it('accepts only job folder names the app creates', () => {
    expect(validateJobId(ID)).toBe(ID);
    for (const bad of ['..\\secret', `${ID}\\..\\..`, '', 42, 'C:\\Windows']) expect(() => validateJobId(bad)).toThrow();
  });
});

describe('validateEdits', () => {
  it('keeps valid edits and tidies the dismissed list', () => {
    expect(validateEdits({ text: { 1: 'Fixed.' }, dismissed: [1, 0, 1] }, 2)).toEqual({ text: { 1: 'Fixed.' }, dismissed: [0, 1] });
  });

  it.each([
    [{ text: { 2: 'x' }, dismissed: [] }],
    [{ text: { 0: 5 }, dismissed: [] }],
    [{ text: { 0: 'x'.repeat(20_001) }, dismissed: [] }],
    [{ text: {}, dismissed: [7] }],
    [{ text: [], dismissed: [] }],
    [null],
  ])('rejects %j', (value) => {
    expect(() => validateEdits(value, 2)).toThrow();
  });
});

describe('openProject and saveEdits', () => {
  it('opens a job, saves edits atomically and reads them back', async () => {
    const project = await openProject(jobs, ID);
    expect(project.hasVideo).toBe(true);
    expect(project.segments.map((s) => s.text)).toEqual(['Hello there.', 'Second line.']);
    expect(project.segments[0].words).toEqual([{ text: 'Hello', p: 0.9 }, { text: 'there.', p: 0.4 }]);
    expect(project.edits).toEqual({ text: {}, dismissed: [] });

    await saveEdits(jobs, ID, { text: { 0: 'Hello, Paul.' }, dismissed: [1] });
    expect(existsSync(path.join(jobs, ID, 'edits.json.tmp'))).toBe(false);
    expect((await openProject(jobs, ID)).edits).toEqual({ text: { 0: 'Hello, Paul.' }, dismissed: [1] });
  });

  it('refuses invalid edits without touching the saved file', async () => {
    await saveEdits(jobs, ID, { text: { 0: 'Kept.' }, dismissed: [] });
    await expect(saveEdits(jobs, ID, { text: { 9: 'Nope.' }, dismissed: [] })).rejects.toThrow();
    expect(JSON.parse(await readFile(path.join(jobs, ID, 'edits.json'), 'utf8')).text).toEqual({ 0: 'Kept.' });
  });

  it('reports damaged edits instead of silently starting over', async () => {
    await writeFile(path.join(jobs, ID, 'edits.json'), '{ not json');
    await expect(openProject(jobs, ID)).rejects.toThrow(/could not be read.*edits\.json/);
    expect(existsSync(path.join(jobs, ID, 'edits.json'))).toBe(true);
  });
});

describe('lastProject', () => {
  it('remembers the last project and forgets it when the job is gone', async () => {
    expect(await lastProject(data, jobs)).toBeNull();
    await rememberProject(data, ID);
    expect(await lastProject(data, jobs)).toBe(ID);
    await rm(path.join(jobs, ID), { recursive: true });
    expect(await lastProject(data, jobs)).toBeNull();
  });
});

describe('listHistory', () => {
  it('lists finished jobs newest first, and skips failed jobs and other folders', async () => {
    const newer = '2026-12-01T06-31-20-022Z';
    await mkdir(path.join(jobs, newer));
    await writeFile(path.join(jobs, newer, 'result.json'), JSON.stringify({ file: 'D:\\b.mp3', model: 'large-v3-turbo', durationSec: 60, segments: [] }));
    await mkdir(path.join(jobs, '2026-12-01T07-00-00-000Z')); // failed: no result.json
    await mkdir(path.join(jobs, 'not-a-job'));
    expect(await listHistory(jobs)).toEqual([
      { id: newer, file: 'D:\\b.mp3', model: 'large-v3-turbo', durationSec: 60, createdAt: '2026-12-01T06:31:20.022Z' },
      { id: ID, file: 'D:\\Vidéos\\call 1.mp4', model: 'large-v3', durationSec: 12, createdAt: '2026-11-30T22:48:27.294Z' },
    ]);
  });

  it('says so when a project was removed', async () => {
    await rm(path.join(jobs, ID), { recursive: true });
    await expect(openProject(jobs, ID)).rejects.toThrow(/no longer on disk/);
    expect(await listHistory(path.join(data, 'missing'))).toEqual([]);
  });
});
