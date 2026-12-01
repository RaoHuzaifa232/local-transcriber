import { TestBed } from '@angular/core/testing';
import { DEFAULT_SETTINGS, type JobEvent, type Project, type QueueState } from '../../shared/api';
import { App } from './app';

const project: Project = {
  id: '2026-11-30T22-48-27-294Z', file: 'D:\\call.mp4', model: 'large-v3', durationSec: 4, hasVideo: false,
  segments: [{ start: 0, end: 2, text: 'Hello from the last session.', words: [{ text: 'Hello', p: 0.9 }] }],
  edits: { text: {}, dismissed: [] },
};

describe('App', () => {
  let emit: (event: JobEvent) => void;
  let pushQueue: (state: QueueState) => void;
  let last: string | null;
  let queue: QueueState;
  let calls: string[];

  beforeEach(async () => {
    last = null;
    queue = { items: [], paused: false };
    calls = [];
    (window as unknown as { api: unknown }).api = {
      info: async () => ({ version: '0.1.0', electron: '45.5.0', chrome: '156.0', node: '24.22.3' }),
      getSettings: async () => DEFAULT_SETTINGS,
      getQueue: async () => queue,
      onQueue: (listener: (state: QueueState) => void) => {
        pushQueue = listener;
        return () => {};
      },
      onJobEvent: (listener: (event: JobEvent) => void) => {
        emit = listener;
        return () => {};
      },
      lastProject: async () => last,
      openProject: async () => project,
      addToQueue: async (files: string[]) => {
        calls.push(`add ${files.join(',')}`);
        return ['notes.txt: Unsupported file type ".txt".'];
      },
      retryItem: async (id: string) => void calls.push(`retry ${id}`),
      resumeQueue: async () => void calls.push('resume'),
    };
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
  });

  const settle = async (fixture: { whenStable: () => Promise<unknown> }) => {
    await new Promise((resolve) => setTimeout(resolve));
    await fixture.whenStable();
  };

  it('shows the title and the versions reported by the main process', async () => {
    const fixture = TestBed.createComponent(App);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Local Transcriber');
    expect(el.querySelector('footer')?.textContent).toContain('Electron 45.5.0');
  });

  it('shows the GPU and the reason when a job fails', async () => {
    const fixture = TestBed.createComponent(App);
    await settle(fixture);
    emit({ type: 'gpu', gpu: { backend: 'CUDA0', name: 'NVIDIA GeForce RTX 5060 Laptop GPU', computeCapability: '12.0' } });
    emit({ type: 'error', reason: 'The GPU ran out of memory.' });
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('NVIDIA GeForce RTX 5060 Laptop GPU');
    expect(el.querySelector('[role=alert]')?.textContent).toContain('The GPU ran out of memory.');
  });

  it('reopens the last transcript after a restart', async () => {
    last = project.id;
    const fixture = TestBed.createComponent(App);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('app-editor')?.textContent).toContain('Hello');
  });

  it('shows each queued file with its state, progress and the action that fits it', async () => {
    const fixture = TestBed.createComponent(App);
    await settle(fixture);
    pushQueue({
      paused: false,
      items: [
        { id: '1', file: 'D:\\a.mp4', model: 'large-v3', status: 'running' },
        { id: '2', file: 'D:\\b.mp4', model: 'large-v3-turbo', status: 'failed', error: 'The GPU ran out of memory.' },
        { id: '3', file: 'D:\\c.mp4', model: 'large-v3', status: 'waiting' },
      ],
    });
    emit({ type: 'stage', stage: 'transcribing' });
    emit({ type: 'progress', stage: 'transcribing', percent: 42 });
    await settle(fixture);
    const rows = [...(fixture.nativeElement as HTMLElement).querySelectorAll('[aria-label=Queue] li')];
    expect(rows.map((r) => r.getAttribute('data-status'))).toEqual(['running', 'failed', 'waiting']);
    expect(rows[0].textContent).toContain('Transcribing on the GPU');
    expect(rows[0].textContent).toContain('42%');
    expect(rows[1].textContent).toContain('The GPU ran out of memory.');
    const retry = [...rows[1].querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry');
    retry!.click();
    await settle(fixture);
    expect(calls).toEqual(['retry 2']);
  });

  it('offers to restart files left waiting when the app closed', async () => {
    queue = { paused: true, items: [{ id: '1', file: 'D:\\a.mp4', model: 'large-v3', status: 'waiting' }] };
    const fixture = TestBed.createComponent(App);
    await settle(fixture);
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('1 file was waiting when the app closed.');
    [...el.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Start')!.click();
    await settle(fixture);
    expect(calls).toEqual(['resume']);
  });

  it('adds dropped files and says which ones were refused', async () => {
    const fixture = TestBed.createComponent(App);
    await settle(fixture);
    (window as unknown as { api: { pathForFile: (f: File) => string } }).api.pathForFile = (f) => `D:\\${f.name}`;
    const drop = new Event('drop') as DragEvent;
    Object.defineProperty(drop, 'dataTransfer', { value: { files: [new File([], 'a.mp4'), new File([], 'notes.txt')] } });
    document.dispatchEvent(drop);
    await settle(fixture);
    expect(calls).toEqual(['add D:\\a.mp4,D:\\notes.txt']);
    expect((fixture.nativeElement as HTMLElement).querySelector('[role=alert]')?.textContent).toContain('notes.txt: Unsupported file type');
  });
});
