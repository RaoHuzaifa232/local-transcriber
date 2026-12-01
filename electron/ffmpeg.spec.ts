import { describe, expect, it } from 'vitest';
import { extractArgs, parseProbe, parseProgressLine, probeArgs } from './ffmpeg';

describe('extractArgs', () => {
  const args = extractArgs('D:\\Vidéos\\my talk.mp4', 'C:\\jobs\\1\\audio.wav');
  const value = (flag: string) => args[args.indexOf(flag) + 1];

  it('converts the first audio track to 16 kHz, mono, 16-bit PCM', () => {
    expect(value('-map')).toBe('0:a:0');
    expect(value('-ac')).toBe('1');
    expect(value('-ar')).toBe('16000');
    expect(value('-c:a')).toBe('pcm_s16le');
  });

  it('adds the noise filter only when asked', () => {
    expect(args).not.toContain('-af');
    const denoised = extractArgs('D:\\a.mp4', 'C:\\jobs\\1\\audio.wav', true);
    expect(denoised[denoised.indexOf('-af') + 1]).toBe('afftdn=tn=1');
  });

  it('passes paths as plain files, never as other protocols', () => {
    expect(value('-i')).toBe('file:D:\\Vidéos\\my talk.mp4');
    expect(args.at(-1)).toBe('file:C:\\jobs\\1\\audio.wav');
    expect(probeArgs('D:\\a.mp4').at(-1)).toBe('file:D:\\a.mp4');
  });
});

describe('parseProbe', () => {
  it('reads the duration and counts audio tracks', () => {
    const json = JSON.stringify({ format: { duration: '125.40' }, streams: [{ codec_type: 'video' }, { codec_type: 'audio' }] });
    expect(parseProbe(json)).toEqual({ durationSec: 125.4, audioStreams: 1 });
  });

  it('reports files without audio', () => {
    expect(parseProbe(JSON.stringify({ format: {}, streams: [{ codec_type: 'video' }] }))).toEqual({ durationSec: 0, audioStreams: 0 });
  });
});

describe('parseProgressLine', () => {
  it('reads the position in seconds', () => {
    expect(parseProgressLine('out_time_us=1500000')).toBe(1.5);
    expect(parseProgressLine('progress=continue')).toBeNull();
  });
});
