import { Component, computed, signal } from '@angular/core';
import type { Api, AppInfo, GpuInfo, JobEvent, ModelId, Project, TranscriptResult, VramReading } from '../../shared/api';
import { Editor } from './editor';

const api = () => (window as unknown as { api: Api }).api;
// invoke() wraps main-process errors as "Error invoking remote method 'job:start': Error: <reason>"
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

type Stage = 'idle' | 'probing' | 'extracting' | 'loading' | 'transcribing' | 'done' | 'error';

const STAGE_LABEL: Record<Stage, string> = {
  idle: '',
  probing: 'Reading the file',
  extracting: 'Extracting audio (16 kHz mono)',
  loading: 'Loading the model onto the GPU',
  transcribing: 'Transcribing on the GPU',
  done: 'Done',
  error: 'Failed',
};

@Component({
  selector: 'app-root',
  imports: [Editor],
  templateUrl: './app.html',
  host: { '(document:dragover)': '$event.preventDefault()', '(document:drop)': 'onDrop($event)' },
})
export class App {
  protected readonly models: { id: ModelId; label: string }[] = [
    { id: 'large-v3', label: 'Accurate' },
    { id: 'large-v3-turbo', label: 'Fast' },
  ];
  protected readonly info = signal<AppInfo | null>(null);
  protected readonly file = signal<string | null>(null);
  protected readonly model = signal<ModelId>('large-v3');
  protected readonly stage = signal<Stage>('idle');
  protected readonly percent = signal(0);
  protected readonly gpu = signal<GpuInfo | null>(null);
  protected readonly vram = signal<VramReading | null>(null);
  protected readonly live = signal<{ start: number; end: number; text: string }[]>([]);
  protected readonly result = signal<TranscriptResult | null>(null);
  protected readonly project = signal<Project | null>(null);
  protected readonly error = signal<string | null>(null);
  protected readonly running = computed(() => !['idle', 'done', 'error'].includes(this.stage()));
  protected readonly stageLabel = computed(() => STAGE_LABEL[this.stage()]);
  /** With a transcript open, the file picker shrinks to one row above the editor. */
  protected readonly compact = computed(() => this.project() !== null && !this.running());

  constructor() {
    void api().info().then((info) => this.info.set(info));
    api().onJobEvent((event) => this.onEvent(event));
    // Reopen the last transcript, so a restart or crash comes back to where the user was.
    void api().lastProject().then((id) => {
      if (id) void this.open(id);
    });
  }

  private async open(id: string): Promise<void> {
    try {
      this.project.set(await api().openProject(id));
    } catch (err) {
      this.error.set(message(err));
    }
  }

  protected onDrop(event: DragEvent): void {
    event.preventDefault();
    const dropped = event.dataTransfer?.files[0];
    if (dropped && !this.running()) this.file.set(api().pathForFile(dropped));
  }

  protected async choose(): Promise<void> {
    const picked = await api().chooseFile();
    if (picked) this.file.set(picked);
  }

  protected async start(): Promise<void> {
    const file = this.file();
    if (!file) return;
    this.error.set(null);
    this.result.set(null);
    this.live.set([]);
    this.gpu.set(null);
    this.percent.set(0);
    this.stage.set('probing');
    try {
      await api().transcribe(file, this.model());
    } catch (err) {
      this.error.set(message(err));
      this.stage.set('error');
    }
  }

  protected cancel(): void {
    void api().cancel();
  }

  private onEvent(event: JobEvent): void {
    switch (event.type) {
      case 'stage':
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
        this.stage.set('done');
        void this.open(event.result.jobId);
        break;
      case 'error':
        this.error.set(event.reason);
        this.stage.set('error');
        break;
    }
  }

  protected time(sec: number): string {
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    const mm = String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0');
    return `${h ? `${h}:` : ''}${mm}:${String(s % 60).padStart(2, '0')}`;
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
