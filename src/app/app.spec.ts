import { TestBed } from '@angular/core/testing';
import type { JobEvent, Project } from '../../shared/api';
import { App } from './app';

const project: Project = {
  id: '2026-11-30T22-48-27-294Z', file: 'D:\\call.mp4', model: 'large-v3', durationSec: 4, hasVideo: false,
  segments: [{ start: 0, end: 2, text: 'Hello from the last session.', words: [{ text: 'Hello', p: 0.9 }] }],
  edits: { text: {}, dismissed: [] },
};

describe('App', () => {
  let emit: (event: JobEvent) => void;
  let last: string | null;

  beforeEach(async () => {
    last = null;
    (window as unknown as { api: unknown }).api = {
      info: async () => ({ version: '0.1.0', electron: '45.5.0', chrome: '156.0', node: '24.22.3' }),
      onJobEvent: (listener: (event: JobEvent) => void) => {
        emit = listener;
        return () => {};
      },
      lastProject: async () => last,
      openProject: async () => project,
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
});
