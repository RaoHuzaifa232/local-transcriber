import { TestBed } from '@angular/core/testing';
import { DEFAULT_SETTINGS, type Settings } from '../../shared/api';
import { SettingsForm } from './settings';

describe('SettingsForm', () => {
  let saved: Settings[];

  beforeEach(async () => {
    saved = [];
    (window as unknown as { api: unknown }).api = {
      // stand-in for whisper.cpp's count: one token per word
      countPromptTokens: async (text: string) => (text.trim() ? text.trim().split(/\s+/).length : 0),
      saveSettings: async (s: Settings) => (saved.push(s), s),
    };
    await TestBed.configureTestingModule({ imports: [SettingsForm] }).compileComponents();
  });

  async function render() {
    const fixture = TestBed.createComponent(SettingsForm);
    fixture.componentRef.setInput('settings', DEFAULT_SETTINGS);
    const settle = async () => {
      await new Promise((resolve) => setTimeout(resolve, 350)); // the token count waits 300 ms after typing
      await fixture.whenStable();
    };
    await settle();
    return { el: fixture.nativeElement as HTMLElement, settle };
  }

  const type = (el: HTMLElement, selector: string, value: string, event = 'input') => {
    const input = el.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;
    input.value = value;
    input.dispatchEvent(new Event(event));
  };

  it('shows the exact token count and blocks saving a vocabulary over the limit', async () => {
    const { el, settle } = await render();
    type(el, '#vocabulary', 'Siobhan Kubernetes PostgreSQL');
    await settle();
    expect(el.textContent).toContain('3 / 223 tokens');
    type(el, '#vocabulary', Array.from({ length: 224 }, (_, i) => `w${i}`).join('\n'));
    await settle();
    expect(el.textContent).toContain('224 / 223 tokens');
    expect(el.textContent).toContain('too long');
    expect(el.querySelector<HTMLButtonElement>('button[type=submit]')!.disabled).toBe(true);
  });

  it('saves the changed values, and VAD numbers as numbers', async () => {
    const { el, settle } = await render();
    type(el, '#vocabulary', 'Siobhan');
    type(el, 'input[step="0.05"]', '0.25', 'change');
    el.querySelector<HTMLInputElement>('input[type=checkbox]')!.click();
    await settle();
    el.querySelector<HTMLButtonElement>('button[type=submit]')!.click();
    await settle();
    expect(saved).toEqual([{ ...DEFAULT_SETTINGS, vocabulary: 'Siobhan', noiseReduction: true, vad: { ...DEFAULT_SETTINGS.vad, threshold: 0.25 } }]);
  });
});
