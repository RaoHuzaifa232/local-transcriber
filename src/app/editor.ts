import { Component, computed, effect, ElementRef, input, linkedSignal, signal, untracked, viewChild } from '@angular/core';
import type { Api, Edits, ExportFormat, Project } from '../../shared/api';
import { LOW_CONFIDENCE, reviewFlags, type Flag, type FlagKind } from '../../shared/review';
import { findMatches, History, lowConfidenceWords, replaceAll, replaceMatch, segmentAt, setText, textOf, toggleDismissed } from './transcript';

const api = () => (window as unknown as { api: Api }).api;
const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');

const FLAG_LABEL: Record<FlagKind, string> = {
  repeated: 'Repeated line',
  hallucination: 'Possibly invented',
  'low-confidence': 'Low confidence',
  repetitive: 'Repeating phrase',
};

@Component({
  selector: 'app-editor',
  templateUrl: './editor.html',
  host: { class: 'flex min-h-0 flex-1 flex-col gap-3', '(document:keydown)': 'onKey($event)' },
})
export class Editor {
  readonly project = input.required<Project>();

  protected readonly threshold = LOW_CONFIDENCE;
  protected readonly formats: ExportFormat[] = ['txt', 'srt', 'vtt', 'docx'];
  protected readonly flagLabel = FLAG_LABEL;

  protected readonly edits = linkedSignal(() => this.project().edits);
  protected readonly canUndo = signal(false);
  protected readonly canRedo = signal(false);
  protected readonly editing = signal<number | null>(null);
  protected readonly draft = signal('');
  protected readonly selected = signal(-1);
  protected readonly active = signal(-1);
  protected readonly follow = signal(true);
  protected readonly audioFallback = signal(false);
  protected readonly status = signal('');
  protected readonly query = signal('');
  protected readonly replacement = signal('');
  protected readonly matchIndex = signal(-1);

  protected readonly segments = computed(() => this.project().segments);
  protected readonly matches = computed(() => findMatches(this.segments(), this.edits(), this.query()));
  protected readonly flags = computed(() => reviewFlags(this.segments(), this.edits()).filter((f) => !this.edits().dismissed.includes(f.segment)));
  protected readonly flagsBySegment = computed(() => {
    const map = new Map<number, Flag[]>();
    for (const f of this.flags()) map.set(f.segment, [...(map.get(f.segment) ?? []), f]);
    return map;
  });
  protected readonly lowLines = computed(() => [...new Set(lowConfidenceWords(this.segments(), this.edits(), LOW_CONFIDENCE).map((w) => w.segment))]);
  protected readonly mediaSrc = computed(() => `media://local/${this.project().id}/${this.project().hasVideo && !this.audioFallback() ? 'source' : 'audio'}`);

  private readonly player = viewChild<ElementRef<HTMLMediaElement>>('player');
  private history = new History<Edits>({ text: {}, dismissed: [] });
  private pending: { id: string; edits: Edits } | null = null;
  private saveLoop: Promise<void> | null = null;
  private draftTimer: ReturnType<typeof setTimeout> | undefined;

  constructor() {
    // Each opened project starts its own undo history.
    effect(() => {
      const project = this.project();
      untracked(() => {
        this.history = new History(project.edits);
        this.syncHistory();
        this.editing.set(null);
        this.selected.set(-1);
        this.audioFallback.set(false);
      });
    });
  }

  protected textOf(i: number): string {
    return textOf(this.segments(), this.edits(), i);
  }

  protected isEdited(i: number): boolean {
    return i in this.edits().text;
  }

  protected time(sec: number): string {
    const s = Math.floor(sec);
    const h = Math.floor(s / 3600);
    return `${h ? `${h}:` : ''}${String(Math.floor((s % 3600) / 60)).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  protected pct(p: number): string {
    return `${Math.round(p * 100)}%`;
  }

  /** The line split into plain and matched parts, for highlighting search results. */
  protected parts(i: number): { text: string; mark: boolean }[] {
    const text = this.textOf(i);
    const out: { text: string; mark: boolean }[] = [];
    let at = 0;
    for (const m of this.matches().filter((x) => x.segment === i)) {
      out.push({ text: text.slice(at, m.start), mark: false }, { text: text.slice(m.start, m.end), mark: true });
      at = m.end;
    }
    out.push({ text: text.slice(at), mark: false });
    return out;
  }

  protected hasMatch(i: number): boolean {
    return this.matches().some((m) => m.segment === i);
  }

  // --- changes, undo, saving ---

  /** One user change: becomes one undo step and is saved at once. */
  private change(next: Edits): void {
    this.history.push(next);
    this.edits.set(next);
    this.syncHistory();
    void this.save(next);
  }

  private syncHistory(): void {
    this.canUndo.set(this.history.canUndo);
    this.canRedo.set(this.history.canRedo);
  }

  protected undo(): void {
    this.commitEdit();
    const state = this.history.undo();
    if (!state) return;
    this.edits.set(state);
    this.syncHistory();
    void this.save(state);
  }

  protected redo(): void {
    const state = this.history.redo();
    if (!state) return;
    this.edits.set(state);
    this.syncHistory();
    void this.save(state);
  }

  /** Saves in order; whatever changed during a save is written right after it. */
  private save(edits: Edits): Promise<void> {
    this.pending = { id: this.project().id, edits };
    this.saveLoop ??= (async () => {
      try {
        while (this.pending) {
          const { id, edits: next } = this.pending;
          this.pending = null;
          this.status.set('Saving…');
          await api().saveEdits(id, next);
        }
        this.status.set('All changes saved');
      } catch (err) {
        this.status.set(`Could not save your changes: ${message(err)}`);
      } finally {
        this.saveLoop = null;
      }
    })();
    return this.saveLoop;
  }

  // --- editing a line ---

  protected startEdit(i: number): void {
    this.commitEdit();
    this.selected.set(i);
    this.draft.set(this.textOf(i));
    this.editing.set(i);
    setTimeout(() => document.getElementById(`edit-${i}`)?.focus());
  }

  protected onDraft(value: string): void {
    this.draft.set(value);
    const i = this.editing();
    clearTimeout(this.draftTimer);
    // Typing is saved within a second even before the line is committed, so a crash loses almost nothing.
    this.draftTimer = setTimeout(() => {
      if (i !== null && this.editing() === i) void this.save(setText(this.segments(), this.edits(), i, this.draft()));
    }, 1000);
  }

  protected commitEdit(): void {
    const i = this.editing();
    if (i === null) return;
    clearTimeout(this.draftTimer);
    this.editing.set(null);
    const next = setText(this.segments(), this.edits(), i, this.draft());
    if (next.text[i] !== this.edits().text[i] || i in next.text !== i in this.edits().text) this.change(next);
  }

  protected cancelEdit(): void {
    clearTimeout(this.draftTimer);
    this.editing.set(null);
    void this.save(this.edits()); // drops a draft that was already autosaved
  }

  protected onEditKey(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      this.commitEdit();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      this.cancelEdit();
    }
  }

  protected dismiss(i: number): void {
    this.change(toggleDismissed(this.edits(), i));
  }

  // --- player ---

  protected play(i: number): void {
    const media = this.player()?.nativeElement;
    if (!media) return;
    this.selected.set(i);
    media.currentTime = this.segments()[i].start;
    void media.play();
  }

  protected onTime(): void {
    const media = this.player()?.nativeElement;
    if (!media) return;
    const i = segmentAt(this.segments(), media.currentTime);
    if (i === this.active()) return;
    this.active.set(i);
    if (i >= 0 && this.follow() && !media.paused && this.editing() === null) this.scrollTo(i);
  }

  protected onMediaError(): void {
    if (this.project().hasVideo && !this.audioFallback()) {
      this.audioFallback.set(true);
      this.status.set('This video format cannot play here, so the extracted audio is played instead.');
    }
  }

  private scrollTo(i: number): void {
    document.getElementById(`seg-${i}`)?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }

  // --- navigation, search and replace ---

  /** Moves to the next (or previous) line in `lines` after the selected one, wrapping around. */
  private jump(lines: number[], dir: 1 | -1): void {
    if (!lines.length) return;
    const from = this.selected();
    const target = dir === 1 ? (lines.find((s) => s > from) ?? lines[0]) : ([...lines].reverse().find((s) => s < from) ?? lines.at(-1)!);
    this.selected.set(target);
    this.scrollTo(target);
  }

  protected nextLow(dir: 1 | -1): void {
    this.jump(this.lowLines(), dir);
  }

  protected nextFlag(dir: 1 | -1): void {
    this.jump([...new Set(this.flags().map((f) => f.segment))], dir);
  }

  protected setQuery(value: string): void {
    this.query.set(value);
    this.matchIndex.set(-1);
  }

  protected nextMatch(dir: 1 | -1): void {
    const matches = this.matches();
    if (!matches.length) return;
    const n = (this.matchIndex() + dir + matches.length) % matches.length;
    this.matchIndex.set(n);
    this.selected.set(matches[n].segment);
    this.scrollTo(matches[n].segment);
  }

  protected replaceOne(): void {
    const match = this.matches()[Math.max(0, this.matchIndex())];
    if (!match) return;
    this.change(replaceMatch(this.segments(), this.edits(), match, this.replacement()));
    this.matchIndex.set(Math.max(-1, this.matchIndex() - 1));
  }

  protected replaceEvery(): void {
    const { edits, count } = replaceAll(this.segments(), this.edits(), this.query(), this.replacement());
    if (!count) return;
    this.change(edits);
    this.status.set(`Replaced ${count} match${count === 1 ? '' : 'es'}. Undo restores them.`);
  }

  // --- copy and export ---

  /** The transcript as plain text, one line per row and without the lines the user emptied. */
  protected async copyAll(): Promise<void> {
    this.commitEdit();
    const lines = this.segments().map((_, i) => this.textOf(i).trim()).filter(Boolean);
    try {
      await api().copyText(lines.join('\n'));
      this.status.set(`Copied ${lines.length} line${lines.length === 1 ? '' : 's'} to the clipboard.`);
    } catch (err) {
      this.status.set(`Could not copy: ${message(err)}`);
    }
  }

  protected async exportAs(format: ExportFormat): Promise<void> {
    this.commitEdit();
    await this.saveLoop; // exports read the saved edits
    this.status.set(`Exporting ${format.toUpperCase()}…`);
    try {
      const path = await api().exportProject(this.project().id, format);
      this.status.set(path ? `Exported to ${path}` : 'Export cancelled.');
    } catch (err) {
      this.status.set(`Export failed: ${message(err)}`);
    }
  }

  // --- keyboard ---

  protected onKey(event: KeyboardEvent): void {
    const typing = (event.target as HTMLElement | null)?.closest?.('input, textarea');
    const key = event.key.toLowerCase();
    if (event.ctrlKey && key === 'f') {
      event.preventDefault();
      document.getElementById('find')?.focus();
    } else if (event.key === 'F8') {
      event.preventDefault();
      this.nextLow(event.shiftKey ? -1 : 1);
    } else if (event.key === 'F9') {
      event.preventDefault();
      this.nextFlag(event.shiftKey ? -1 : 1);
    } else if (!typing && event.ctrlKey && key === 'z' && !event.shiftKey) {
      event.preventDefault();
      this.undo();
    } else if (!typing && event.ctrlKey && (key === 'y' || (key === 'z' && event.shiftKey))) {
      event.preventDefault();
      this.redo();
    }
  }
}
