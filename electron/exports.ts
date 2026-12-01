import { Document, HeadingLevel, Packer, Paragraph, TextRun } from 'docx';
import type { Edits, ExportFormat, Segment } from '../shared/api';

export interface Line {
  start: number;
  end: number;
  text: string;
}

export const EXPORT_FORMATS: readonly ExportFormat[] = ['txt', 'srt', 'vtt', 'docx'];

/** The transcript as the user left it: edited text where changed, emptied lines left out. */
export function exportLines(segments: Segment[], edits: Edits): Line[] {
  return segments
    .map((s, i) => ({ start: s.start, end: s.end, text: (edits.text[i] ?? s.text).trim() }))
    .filter((line) => line.text !== '');
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');

/** hh:mm:ss,mmm (SRT) or hh:mm:ss.mmm (WebVTT). */
export function timestamp(sec: number, separator: ',' | '.'): string {
  const ms = Math.max(0, Math.round(sec * 1000));
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}${separator}${pad(ms % 1000, 3)}`;
}

export const toTxt = (lines: Line[]) => `${lines.map((l) => l.text).join('\n')}\n`;

export const toSrt = (lines: Line[]) =>
  lines.map((l, i) => `${i + 1}\n${timestamp(l.start, ',')} --> ${timestamp(l.end, ',')}\n${l.text}\n`).join('\n');

// WebVTT cue text is HTML-like, so &, < and > must be escaped.
const cueText = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export const toVtt = (lines: Line[]) =>
  `WEBVTT\n\n${lines.map((l) => `${timestamp(l.start, '.')} --> ${timestamp(l.end, '.')}\n${cueText(l.text)}\n`).join('\n')}`;

export function toDocx(title: string, subtitle: string, lines: Line[]): Promise<Buffer> {
  const doc = new Document({
    title,
    creator: 'local-transcriber',
    sections: [{
      children: [
        new Paragraph({ text: title, heading: HeadingLevel.HEADING_1 }),
        new Paragraph({ children: [new TextRun({ text: subtitle, color: '666666' })] }),
        ...lines.map((l) => new Paragraph({
          children: [new TextRun({ text: `[${timestamp(l.start, '.').slice(0, 8)}] `, color: '888888' }), new TextRun(l.text)],
        })),
      ],
    }],
  });
  return Packer.toBuffer(doc);
}

export async function renderExport(format: ExportFormat, title: string, subtitle: string, lines: Line[]): Promise<string | Buffer> {
  switch (format) {
    case 'txt': return toTxt(lines);
    case 'srt': return toSrt(lines);
    case 'vtt': return toVtt(lines);
    case 'docx': return toDocx(title, subtitle, lines);
  }
}
