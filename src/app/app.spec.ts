import { TestBed } from '@angular/core/testing';
import type { JobEvent } from '../../shared/api';
import { App } from './app';

describe('App', () => {
  let emit: (event: JobEvent) => void;

  beforeEach(async () => {
    (window as unknown as { api: unknown }).api = {
      info: async () => ({ version: '0.1.0', electron: '45.5.0', chrome: '156.0', node: '24.22.3' }),
      onJobEvent: (listener: (event: JobEvent) => void) => {
        emit = listener;
        return () => {};
      },
    };
    await TestBed.configureTestingModule({ imports: [App] }).compileComponents();
  });

  it('shows the title and the versions reported by the main process', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain('Local Transcriber');
    expect(el.querySelector('footer')?.textContent).toContain('Electron 45.5.0');
  });

  it('shows the GPU and the reason when a job fails', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    emit({ type: 'gpu', gpu: { backend: 'CUDA0', name: 'NVIDIA GeForce RTX 5060 Laptop GPU', computeCapability: '12.0' } });
    emit({ type: 'error', reason: 'The GPU ran out of memory.' });
    await fixture.whenStable();
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('NVIDIA GeForce RTX 5060 Laptop GPU');
    expect(el.querySelector('[role=alert]')?.textContent).toContain('The GPU ran out of memory.');
  });
});
