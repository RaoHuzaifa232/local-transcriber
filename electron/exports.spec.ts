import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import type { Segment } from '../shared/api';
import { exportLines, timestamp, toDocx, toSrt, toTxt, toVtt } from './exports';

const seg = (start: number, end: number, text: string): Segment => ({ start, end, text, words: [] });
const segments = [seg(0, 2.5, 'Hello there.'), seg(2.5, 5, 'Say <b> & more'), seg(3723.4567, 3725, 'Last line.')];

/** Reads one file out of a zip (the DOCX container) through its central directory. */
function unzip(zip: Buffer, name: string): string {
  const eocd = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let p = zip.readUInt32LE(eocd + 16);
  for (let n = zip.readUInt16LE(eocd + 10); n > 0; n--) {
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const local = zip.readUInt32LE(p + 42);
    if (zip.toString('utf8', p + 46, p + 46 + nameLen) === name) {
      const data = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const raw = zip.subarray(data, data + size);
      return (method === 8 ? inflateRawSync(raw) : raw).toString('utf8');
    }
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  throw new Error(`${name} not found in zip`);
}

describe('timestamp', () => {
  it('formats SRT and WebVTT times, rounding to milliseconds', () => {
    expect(timestamp(0, ',')).toBe('00:00:00,000');
    expect(timestamp(3723.4567, '.')).toBe('01:02:03.457');
    expect(timestamp(59.9996, ',')).toBe('00:01:00,000');
  });
});

describe('exportLines', () => {
  it('applies edits and leaves out lines the user emptied', () => {
    expect(exportLines(segments, { text: { 0: '  Hello, Paul.  ', 1: '' }, dismissed: [] }).map((l) => l.text))
      .toEqual(['Hello, Paul.', 'Last line.']);
  });
});

describe('text formats', () => {
  const lines = exportLines(segments, { text: {}, dismissed: [] });

  it('TXT is one line per segment', () => {
    expect(toTxt(lines)).toBe('Hello there.\nSay <b> & more\nLast line.\n');
  });

  it('SRT numbers cues and uses comma milliseconds', () => {
    expect(toSrt(lines.slice(0, 2))).toBe('1\n00:00:00,000 --> 00:00:02,500\nHello there.\n\n2\n00:00:02,500 --> 00:00:05,000\nSay <b> & more\n');
  });

  it('WebVTT has its header, dot milliseconds and escaped cue text', () => {
    expect(toVtt(lines.slice(1, 2))).toBe('WEBVTT\n\n00:00:02.500 --> 00:00:05.000\nSay &lt;b&gt; &amp; more\n');
  });
});

describe('toDocx', () => {
  it('writes a Word document with the title, timestamps and text', async () => {
    const docx = await toDocx('call 1.mp4', 'Transcribed with large-v3', exportLines(segments, { text: { 0: 'Hello, Paul.' }, dismissed: [] }));
    expect(docx.subarray(0, 2).toString()).toBe('PK');
    const xml = unzip(docx, 'word/document.xml');
    for (const text of ['call 1.mp4', 'Transcribed with large-v3', '[00:00:00] ', 'Hello, Paul.', '[01:02:03] ', 'Last line.']) {
      expect(xml).toContain(text);
    }
    expect(xml).toContain('Say &lt;b&gt; &amp; more');
  });
});
