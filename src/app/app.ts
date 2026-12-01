import { Component, computed, ElementRef, signal, viewChild } from '@angular/core';
import type {
  Api, AppInfo, GpuInfo, HistoryEntry, JobEvent, ModelId, Project, QueueItem, QueueState, QueueStatus, Settings, TranscriptResult, VramReading,
} from '../../shared/api';
import { Editor } from './editor';
import { SettingsForm } from './settings';

const api = () => (window as unknown as { api: Api }).api;
// invoke() wraps main-process errors as "Error invoking remote method 'queue:add': Error: <reason>"
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

type Stage = 'probing' | 'extracting' | 'loading' | 'transcribing';
type Dialog = 'settings' | 'history' | 'shortcuts';

const STAGE_LABEL: Record<Stage, string> = {
  probing: 'Reading the file',
  extracting: 'Extracting audio (16 kHz mono)',
  loading: 'Loading the model onto the GPU',
  transcribing: 'Transcribing on the GPU',
};

const STATUS: Record<QueueStatus, { label: string; css: string }> = {
  waiting: { label: 'Waiting', css: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' },
  running: { label: 'Running', css: 'bg-sky-100 text-sky-900 dark:bg-sky-950 dark:text-sky-200' },
  done: { label: 'Done', css: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-950 dark:text-emerald-200' },
  failed: { label: 'Failed', css: 'bg-red-100 text-red-900 dark:bg-red-950 dark:text-red-200' },
  cancelled: { label: 'Cancelled', css: 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300' },
  interrupted: { label: 'Interrupted', css: 'bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200' },
};

/** Shown in the shortcuts dialog (F1). The editor's keys are handled in editor.ts, the rest here. */
const SHORTCUTS: [keys: string, action: string][] = [
  ['Ctrl+O', 'Add files to the queue'],
  ['Ctrl+,', 'Settings'],
  ['Ctrl+H', 'History of transcripts'],
  ['F1', 'This list'],
  ['Ctrl+F', 'Find in the transcript'],
  ['F8 / Shift+F8', 'Next / previous low-confidence line'],
  ['F9 / Shift+F9', 'Next / previous flagged line'],
  ['Ctrl+Z / Ctrl+Y', 'Undo / redo (outside text boxes)'],
  ['Enter / Shift+Enter', 'Save the line being edited / new line in it'],
  ['Escape', 'Discard the line being edited, or close a dialog'],
];

@Component({
  selector: 'app-root',
  imports: [Editor, SettingsForm],
  templateUrl: './app.html',
  host: {
    '(document:dragover)': '$event.preventDefault()',
    '(document:drop)': 'onDrop($event)',
    '(document:keydown)': 'onKey($event)',
  },
})
export class App {
  protected readonly models: { id: ModelId; label: string }[] = [
    { id: 'large-v3', label: 'Accurate' },
    { id: 'large-v3-turbo', label: 'Fast' },
  ];
  protected readonly status = STATUS;
  protected readonly shortcuts = SHORTCUTS;
  protected readonly info = signal<AppInfo | null>(null);
  protected readonly settings = signal<Settings | null>(null);
  protected readonly queue = signal<QueueState>({ items: [], paused: false });
  protected readonly stage = signal<Stage>('probing');
  protected readonly percent = signal(0);
  protected readonly gpu = signal<GpuInfo | null>(null);
  protected readonly vram = signal<VramReading | null>(null);
  protected readonly live = signal<{ start: number; end: number; text: string }[]>([]);
  protected readonly result = signal<TranscriptResult | null>(null);
  protected readonly project = signal<Project | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly dialog = signal<Dialog | null>(null);
  protected readonly history = signal<HistoryEntry[] | null>(null);

  protected readonly current = computed(() => this.queue().items.find((i) => i.status === 'running') ?? null);
  protected readonly running = computed(() => this.current() !== null);
  protected readonly waiting = computed(() => this.queue().items.filter((i) => i.status === 'waiting').length);
  protected readonly finished = computed(() => this.queue().items.filter((i) => i.status === 'done').length);
  protected readonly stageLabel = computed(() => STAGE_LABEL[this.stage()]);
  /** With a transcript open or a job running, the drop area shrinks to one row. */
  protected readonly compact = computed(() => this.project() !== null || this.running());

  private readonly dialogEl = viewChild.required<ElementRef<HTMLDialogElement>>('dialogEl');

  constructor() {
    void api().info().then((info) => this.info.set(info));
    void api().getSettings().then((s) => this.settings.set(s));
    void api().getQueue().then((q) => this.queue.set(q));
    api().onQueue((q) => this.queue.set(q));
    api().onJobEvent((event) => this.onEvent(event));
    // Reopen the last transcript, so a restart or crash comes back to where the user was.
    void api().lastProject().then((id) => {
      if (id) void this.open(id);
    });
  }

  protected async open(id: string | undefined): Promise<void> {
    if (!id) return;
    try {
      this.project.set(await api().openProject(id));
    } catch (err) {
      this.error.set(message(err));
    }
  }

  // --- adding files and running the queue ---

  private async add(files: string[]): Promise<void> {
    if (!files.length) return;
    try {
      const refused = await api().addToQueue(files);
      if (refused.length) this.error.set(`Not added to the queue:\n${refused.join('\n')}`);
    } catch (err) {
      this.error.set(message(err));
    }
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    void this.add([...(event.dataTransfer?.files ?? [])].map((f) => api().pathForFile(f)));
  }

  protected async choose(): Promise<void> {
    await this.add(await api().chooseFiles());
  }

  /** Each queue action reports its own failure; the queue list itself updates through onQueue. */
  protected act(action: 'cancelItem' | 'retryItem' | 'removeItem', item: QueueItem): void {
    api()[action](item.id).catch((err: unknown) => this.error.set(message(err)));
  }

  protected resume(): void {
    api().resumeQueue().catch((err: unknown) => this.error.set(message(err)));
  }

  protected clearFinished(): void {
    for (const item of this.queue().items.filter((i) => i.status === 'done')) this.act('removeItem', item);
  }

  private onEvent(event: JobEvent): void {
    switch (event.type) {
      case 'stage':
        if (event.stage === 'probing') this.live.set([]); // a new file started
        this.stage.set(event.stage);
        this.percent.set(0);
        break;
      case 'progress':
        this.percent.set(event.percent);
        break;
      case 'gpu':
        this.gpu.set(event.gpu);
        break;
      case 'vram':
        this.vram.set(event.vram);
        break;
      case 'segment':
        this.live.update((segments) => [...segments, { start: event.start, end: event.end, text: event.text }]);
        break;
      case 'done':
        this.result.set(event.result);
        // Never pull the user away from a transcript they are working on; the queue's Open button is there.
        if (!this.project()) void this.open(event.result.jobId);
        break;
      case 'error': {
        const file = this.current()?.file;
        this.error.set(file ? `${this.fileName(file)}: ${event.reason}` : event.reason);
        break;
      }
    }
  }

  // --- settings, history, shortcuts ---

  protected setModel(model: ModelId): void {
    const s = this.settings();
    if (s && s.model !== model) void this.saveSettings({ ...s, model });
  }

  protected async saveSettings(next: Settings): Promise<void> {
    try {
      this.settings.set(await api().saveSettings(next));
    } catch (err) {
      this.error.set(message(err));
    }
  }

  protected onSettingsSaved(saved: Settings): void {
    this.settings.set(saved);
    this.closeDialog();
  }

  protected openDialog(kind: Dialog): void {
    this.dialog.set(kind);
    const el = this.dialogEl().nativeElement;
    if (!el.open) el.showModal();
    if (kind === 'history') {
      this.history.set(null);
      api().history().then((h) => this.history.set(h), (err: unknown) => this.error.set(message(err)));
    }
  }

  protected closeDialog(): void {
    this.dialogEl().nativeElement.close(); // the dialog's close event clears `dialog`
  }

  protected async openFromHistory(id: string): Promise<void> {
    this.closeDialog();
    await this.open(id);
  }

  protected async removeFromHistory(entry: HistoryEntry): Promise<void> {
    if (!confirm(`Move the transcript of "${this.fileName(entry.file)}" to the Recycle Bin?\nYour original media file is not touched.`)) return;
    try {
      await api().removeProject(entry.id);
      if (this.project()?.id === entry.id) this.project.set(null);
      this.history.update((h) => h?.filter((e) => e.id !== entry.id) ?? null);
    } catch (err) {
      this.error.set(message(err));
    }
  }

  protected onKey(event: KeyboardEvent): void {
    const key = event.key.toLowerCase();
    const run = (fn: () => void) => {
      event.preventDefault();
      fn();
    };
    if (event.ctrlKey && key === 'o') run(() => void this.choose());
    else if (event.ctrlKey && key === ',') run(() => this.openDialog('settings'));
    else if (event.ctrlKey && key === 'h') run(() => this.openDialog('history'));
    else if (event.key === 'F1') run(() => this.openDialog('shortcuts'));
  }

  // --- formatting ---

  protected time(sec: number): string {
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
    return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
  }

  protected date(iso: string): string {
    return new Date(iso).toLocaleString();
  }

  protected gb(mib: number): string {
    return (mib / 1024).toFixed(2);
  }

  protected fileName(p: string): string {
    return p.split(/[\\/]/).pop() ?? p;
  }

  protected round(n: number): number {
    return Math.round(n);
  }
}
