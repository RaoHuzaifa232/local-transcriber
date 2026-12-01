import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS, PROMPT_TOKEN_LIMIT } from '../shared/api';
import { loadSettings, promptText, saveSettings, validateSettings } from './settings';

// One token per word is enough to test the limit; the real count is tested against whisper.cpp (bench --check-tokens).
const count = (prompt: string) => prompt.trim().split(' ').length;

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'settings-test-'));
});
afterAll(() => rm(dir, { recursive: true, force: true }));

describe('promptText', () => {
  it('collapses line breaks and spaces, and starts with one space like OpenAI Whisper', () => {
    expect(promptText('  Siobhan,\n Kubernetes\r\n\tPostgreSQL  ')).toBe(' Siobhan, Kubernetes PostgreSQL');
    expect(promptText(' \n ')).toBe('');
  });
});

describe('validateSettings', () => {
  it('accepts the defaults and a full set of changes', () => {
    expect(validateSettings(DEFAULT_SETTINGS, count).settings).toEqual(DEFAULT_SETTINGS);
    const custom = {
      model: 'large-v3-turbo', vocabulary: 'Siobhan, Kubernetes', noiseReduction: true, exportFolder: dir, theme: 'dark',
      vad: { threshold: 0.25, minSpeechMs: 50, minSilenceMs: 800, speechPadMs: 300 },
    };
    expect(validateSettings(custom, count).settings).toEqual(custom);
  });

  it('refuses a vocabulary over the token limit instead of letting whisper.cpp drop its start', () => {
    const words = (n: number) => Array.from({ length: n }, (_, i) => `w${i}`).join(' ');
    expect(validateSettings({ ...DEFAULT_SETTINGS, vocabulary: words(PROMPT_TOKEN_LIMIT) }, count).settings.vocabulary).toBeTruthy();
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, vocabulary: words(PROMPT_TOKEN_LIMIT + 1) }, count))
      .toThrow(`The vocabulary is ${PROMPT_TOKEN_LIMIT + 1} tokens long, but whisper.cpp keeps only the last ${PROMPT_TOKEN_LIMIT}`);
  });

  it.each([
    [{ model: 'tiny' }, /Unknown model/],
    [{ vocabulary: 'a\u0000b' }, /control characters/],
    [{ vad: { ...DEFAULT_SETTINGS.vad, threshold: 1.5 } }, /VAD threshold must be a number from 0.05 to 0.95/],
    [{ vad: { ...DEFAULT_SETTINGS.vad, speechPadMs: '200' } }, /VAD speechPadMs/],
    [{ noiseReduction: 'yes' }, /on or off/],
    [{ exportFolder: 'relative\\folder' }, /export folder does not exist/],
    [{ exportFolder: 'C:\\does\\not\\exist' }, /export folder does not exist/],
    [{ theme: 'blue' }, /Unknown theme/],
  ])('refuses %j', (patch, error) => {
    expect(() => validateSettings({ ...DEFAULT_SETTINGS, ...patch }, count)).toThrow(error);
  });

  it('when reading from disk, resets only the broken fields and reports them', () => {
    const { settings, problems } = validateSettings({ ...DEFAULT_SETTINGS, vocabulary: 'Siobhan', exportFolder: 'C:\\gone', theme: 'dark' }, count, true);
    expect(settings).toEqual({ ...DEFAULT_SETTINGS, vocabulary: 'Siobhan', theme: 'dark' });
    expect(problems).toEqual([expect.stringMatching(/^exportFolder: /)]);
  });
});

describe('loadSettings and saveSettings', () => {
  it('round-trips through the file, and starts from the defaults without one', async () => {
    const file = path.join(dir, 'settings.json');
    expect(await loadSettings(file, count)).toEqual({ settings: DEFAULT_SETTINGS, problems: [] });
    await saveSettings(file, { ...DEFAULT_SETTINGS, vocabulary: 'Müller, José' });
    expect((await loadSettings(file, count)).settings.vocabulary).toBe('Müller, José');
  });

  it('falls back to the defaults on a damaged file and says so', async () => {
    const file = path.join(dir, 'damaged.json');
    await writeFile(file, '{"model": "large-v3", ');
    const loaded = await loadSettings(file, count);
    expect(loaded.settings).toEqual(DEFAULT_SETTINGS);
    expect(loaded.problems[0]).toMatch(/could not read/);
    expect(await readFile(file, 'utf8')).toBe('{"model": "large-v3", '); // left for inspection
  });
});
