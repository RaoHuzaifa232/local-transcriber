import { TestBed } from '@angular/core/testing';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    (window as unknown as { api: unknown }).api = {
      info: async () => ({ version: '0.1.0', electron: '45.5.0', chrome: '156.0', node: '24.22.3' }),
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
});
