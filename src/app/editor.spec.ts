import { type ComponentFixture, TestBed } from '@angular/core/testing';
import type { Edits, Project } from '../../shared/api';
import { Editor } from './editor';

const project = (): Project => ({
  id: '2026-11-30T22-48-27-294Z', file: 'D:\\call.mp4', model: 'large-v3', durationSec: 4, hasVideo: false,
  segments: [
    { start: 0, end: 2, text: 'Hello Paul.', words: [{ text: 'Hello', p: 0.9 }, { text: 'Paul.', p: 0.3 }] },
    {
      start: 2, end: 4, text: 'Thank you for watching!',
      words: ['Thank', 'you', 'for', 'watching!'].map((text) => ({ text, p: 0.9 })),
    },
  ],
  edits: { text: {}, dismissed: [] },
});

describe('Editor', () => {
  let saved: Edits[];
  let exported: string[];
  let copied: string[];

  beforeEach(async () => {
    saved = [];
    exported = [];
    copied = [];
    (window as unknown as { api: unknown }).api = {
      copyText: async (text: string) => void copied.push(text),
      saveEdits: async (_id: string, edits: Edits) => {
        saved.push(edits);
      },
      exportProject: async (_id: string, format: string) => {
        exported.push(`${format}:${saved.length}`);
        return 'D:\\call.srt';
      },
    };
    await TestBed.configureTestingModule({ imports: [Editor] }).compileComponents();
  });

  async function render(): Promise<{ fixture: ComponentFixture<Editor>; el: HTMLElement }> {
    const fixture = TestBed.createComponent(Editor);
    fixture.componentRef.setInput('project', project());
    await settle(fixture);
    return { fixture, el: fixture.nativeElement as HTMLElement };
  }
  const settle = async (fixture: ComponentFixture<Editor>) => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };
  const button = (el: HTMLElement, label: string) => [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!;
  const type = (input: HTMLInputElement | HTMLTextAreaElement, value: string) => {
    input.value = value;
    input.dispatchEvent(new Event('input'));
  };

  it('highlights low-confidence words and flags invented wording', async () => {
    const { el } = await render();
    expect([...el.querySelectorAll('.low-conf')].map((s) => s.textContent)).toEqual(['Paul.']);
    expect(el.querySelector('#seg-1')?.textContent).toContain('Possibly invented');
    expect(el.textContent).toContain('1 low-confidence');
    expect(el.textContent).toContain('1 flags');
  });

  it('copies the whole transcript as plain text', async () => {
    const { fixture, el } = await render();
    button(el, 'Copy text').click();
    await settle(fixture);
    expect(copied).toEqual(['Hello Paul.\nThank you for watching!']);
    expect(el.textContent).toContain('Copied 2 lines');
  });

  it('says so when the file had no speech, instead of showing an empty box', async () => {
    const fixture = TestBed.createComponent(Editor);
    fixture.componentRef.setInput('project', { ...project(), segments: [] });
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[aria-label=Transcript]')?.textContent).toContain('No speech was found in this file');
    expect(el.textContent).toContain('0 flags');
  });

  it('edits a line, saves it, and undo restores the original', async () => {
    const { fixture, el } = await render();
    el.querySelector<HTMLElement>('#seg-0 p')!.dispatchEvent(new MouseEvent('dblclick'));
    await settle(fixture);
    const box = el.querySelector<HTMLTextAreaElement>('#edit-0')!;
    type(box, 'Hello, Paul.');
    box.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter' }));
    await settle(fixture);
    expect(saved.at(-1)).toEqual({ text: { 0: 'Hello, Paul.' }, dismissed: [] });
    expect(el.querySelector('#seg-0')?.textContent).toContain('edited');

    el.querySelector<HTMLButtonElement>('button[title^="Undo"]')!.click();
    await settle(fixture);
    expect(saved.at(-1)).toEqual({ text: {}, dismissed: [] });
    expect(el.querySelector('#seg-0')?.textContent).not.toContain('edited');
  });

  it('replaces all matches as one change, and exports only after saving', async () => {
    const { fixture, el } = await render();
    type(el.querySelector<HTMLInputElement>('#find')!, 'paul');
    type(el.querySelector<HTMLInputElement>('input[aria-label="Replace with"]')!, 'Pauline');
    await settle(fixture);
    expect(el.querySelectorAll('mark')).toHaveLength(1);
    button(el, 'Replace all').click();
    await settle(fixture);
    expect(saved.at(-1)?.text).toEqual({ 0: 'Hello Pauline.' });

    button(el, 'SRT').click();
    await settle(fixture);
    expect(exported).toEqual(['srt:1']);
    expect(el.textContent).toContain('Exported to D:\\call.srt');
  });

  it('autosaves text that is still being typed, so a crash loses almost nothing', async () => {
    const { fixture, el } = await render();
    el.querySelector<HTMLElement>('#seg-0 p')!.dispatchEvent(new MouseEvent('dblclick'));
    await settle(fixture);
    type(el.querySelector<HTMLTextAreaElement>('#edit-0')!, 'Hello Paul, still typ');
    expect(saved).toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    expect(saved.at(-1)).toEqual({ text: { 0: 'Hello Paul, still typ' }, dismissed: [] });
  });

  it('dismisses a flag and remembers it', async () => {
    const { fixture, el } = await render();
    button(el, 'Dismiss').click();
    await settle(fixture);
    expect(saved.at(-1)?.dismissed).toEqual([1]);
    expect(el.textContent).toContain('0 flags');
  });
});
