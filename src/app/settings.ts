import { Component, effect, input, linkedSignal, output, signal } from '@angular/core';
import { DEFAULT_SETTINGS, PROMPT_TOKEN_LIMIT, type Api, type Settings, type VadSettings } from '../../shared/api';

const api = () => (window as unknown as { api: Api }).api;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

/** The settings form, shown in a dialog. Nothing changes until Save, and the main process validates again. */
@Component({
  selector: 'app-settings',
  templateUrl: './settings.html',
})
export class SettingsForm {
  readonly settings = input.required<Settings>();
  readonly saved = output<Settings>();
  readonly cancelled = output<void>();

  protected readonly limit = PROMPT_TOKEN_LIMIT;
  protected readonly defaults = DEFAULT_SETTINGS;
  protected readonly draft = linkedSignal(() => structuredClone(this.settings()));
  /** whisper.cpp's exact token count of the vocabulary, or the reason it could not be counted. */
  protected readonly tokens = signal<number | null>(null);
  protected readonly countError = signal<string | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly saving = signal(false);

  constructor() {
    // Counted by the main process with the model's own token table, 300 ms after typing stops.
    effect((onCleanup) => {
      const vocabulary = this.draft().vocabulary;
      const timer = setTimeout(() => {
        api().countPromptTokens(vocabulary).then(
          (n) => (this.tokens.set(n), this.countError.set(null)),
          (err: unknown) => (this.tokens.set(null), this.countError.set(message(err))),
        );
      }, 300);
      onCleanup(() => clearTimeout(timer));
    });
  }

  protected set<K extends keyof Settings>(key: K, value: Settings[K]): void {
    this.draft.update((d) => ({ ...d, [key]: value }));
  }

  protected setVad(key: keyof VadSettings, value: string): void {
    this.draft.update((d) => ({ ...d, vad: { ...d.vad, [key]: Number(value) } }));
  }

  protected async chooseFolder(): Promise<void> {
    const folder = await api().chooseFolder();
    if (folder) this.set('exportFolder', folder);
  }

  protected async save(): Promise<void> {
    this.error.set(null);
    this.saving.set(true);
    try {
      this.saved.emit(await api().saveSettings(this.draft()));
    } catch (err) {
      this.error.set(message(err));
    } finally {
      this.saving.set(false);
    }
  }
}
