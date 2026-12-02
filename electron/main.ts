import { app, BrowserWindow, clipboard, dialog, ipcMain, nativeTheme, net, protocol, session, shell, type IpcMainInvokeEvent } from 'electron';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DEFAULT_SETTINGS, type AppInfo, type ExportFormat, type JobEvent, type QueueItem, type Settings } from '../shared/api';
import { WhisperCppEngine } from './engine/whisper-cpp';
import { EXPORT_FORMATS, exportLines, renderExport } from './exports';
import { serveFile } from './media';
import { lastProject, listHistory, openProject, rememberProject, saveEdits, validateJobId } from './project';
import { Queue, writeQueueFile } from './queue';
import { APP_ORIGIN, isTrustedUrl, resolveAppFile } from './security';
import { loadSettings, promptText, saveSettings, validateSettings } from './settings';
import { countTokens, loadVocab } from './tokenizer';
import { MEDIA_EXTENSIONS, MODEL_FILES, transcribe, validateMediaPath, type JobOptions, type Tools } from './transcribe';

const RENDERER_ROOT = path.join(__dirname, '..', '..', 'dist', 'local-transcriber', 'browser');
// Binaries: the repo's vendor/ folder in development; the installer copies them to resources/ (see "build" in package.json).
const VENDOR = app.isPackaged ? process.resourcesPath : path.join(__dirname, '..', '..', 'vendor');
const WHISPER_CLI = app.isPackaged ? path.join(VENDOR, 'whisper', 'whisper-cli.exe') : path.join(VENDOR, 'whisper', 'native', 'whisper-cli.exe');
const DATA = path.join(process.env['LOCALAPPDATA'] ?? app.getPath('appData'), 'local-transcriber');
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const smokeOut = arg('smoke');
const smokeFile = arg('smoke-file');
// Jobs, settings, the queue, app.log and the last-project marker. Smoke tests use their own folder, emptied at the
// start of each run, so they never touch the user's data; --state-dir lets a test open a prepared copy of a project.
const STATE = arg('state-dir') ?? (smokeOut ? path.join(app.getPath('temp'), 'local-transcriber-smoke') : DATA);
if (smokeOut && !arg('state-dir')) rmSync(STATE, { recursive: true, force: true });
const tools: Tools = {
  ffmpeg: path.join(VENDOR, 'ffmpeg', 'ffmpeg.exe'),
  ffprobe: path.join(VENDOR, 'ffmpeg', 'ffprobe.exe'),
  modelsDir: path.join(DATA, 'models'),
  jobsDir: path.join(STATE, 'jobs'),
  engine: new WhisperCppEngine(WHISPER_CLI),
};
const SETTINGS_FILE = path.join(STATE, 'settings.json');
const QUEUE_FILE = path.join(STATE, 'queue.json');
const rendererReady = Promise.withResolvers<void>();
const jobFinished = Promise.withResolvers<void>();
let jobOutcome = 'not started';
let settings: Settings = structuredClone(DEFAULT_SETTINGS);
let vocab: Set<string> | null = null;
const send = (channel: string, payload: unknown) => BrowserWindow.getAllWindows()[0]?.webContents.send(channel, payload);
const queue = new Queue(runQueueItem, (state) => {
  try {
    writeQueueFile(QUEUE_FILE, state);
  } catch (err) {
    appLog(`queue not saved: ${(err as Error).message}`);
  }
  send('queue:changed', state);
});

// One app instance: two windows running jobs at once fight over VRAM (seen on 2026-12-01). A second launch
// focuses the open window instead. The lock belongs to the userData folder, so the installed app and a development
// run must share one folder, or they would run jobs at once. Smoke tests run beside the user's app and get their own.
// (--user-data=<folder> is for testing the lock itself.)
app.setPath('userData', arg('user-data') ?? (smokeOut
  ? path.join(app.getPath('temp'), `local-transcriber-smoke-${process.pid}`)
  : path.join(app.getPath('appData'), 'local-transcriber')));
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  const win = BrowserWindow.getAllWindows()[0];
  if (win?.isMinimized()) win.restore();
  win?.focus();
});
/** Local diagnostics only: job starts, rejections and outcomes, so failures shown in the UI can be traced later. */
const appLog = (line: string) => {
  void mkdir(STATE, { recursive: true })
    .then(() => appendFile(path.join(STATE, 'app.log'), `${new Date().toISOString()} ${line}\n`))
    .catch(() => {});
};

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  // media://local/<project id>/source|audio feeds the player; "stream" lets it seek with Range requests.
  { scheme: 'media', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);
app.enableSandbox();

app.on('web-contents-created', (_event, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault();
  });
  contents.on('will-attach-webview', (event) => event.preventDefault());
});

app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => queue.quit()); // never leave whisper.cpp running on the GPU

void app.whenReady().then(async () => {
  mkdirSync(STATE, { recursive: true });
  const loaded = await loadSettings(SETTINGS_FILE, await tokenCounter().catch(() => () => 0));
  settings = loaded.settings;
  for (const problem of loaded.problems) appLog(`settings: ${problem} (default used)`);
  nativeTheme.themeSource = settings.theme;
  // The queue comes back after a restart or crash (smoke tests start empty unless given a --state-dir).
  if (existsSync(QUEUE_FILE)) {
    try {
      const dropped = queue.restore(JSON.parse(readFileSync(QUEUE_FILE, 'utf8')));
      if (dropped.length) appLog(`queue: dropped ${dropped.length} unreadable item(s): ${JSON.stringify(dropped)}`);
    } catch (err) {
      appLog(`queue: could not read ${QUEUE_FILE}: ${(err as Error).message}`);
    }
  }

  protocol.handle('app', (request) => {
    const file = resolveAppFile(RENDERER_ROOT, request.url);
    return file ? net.fetch(pathToFileURL(file).toString()) : new Response('Not found', { status: 404 });
  });

  // Only files that belong to a finished job: its original media, or the 16 kHz audio extracted from it.
  protocol.handle('media', async (request) => {
    try {
      const { host, pathname } = new URL(request.url);
      const [, id, kind] = pathname.split('/');
      if (host !== 'local' || (kind !== 'source' && kind !== 'audio')) throw new Error('unknown media URL');
      const dir = path.join(tools.jobsDir, validateJobId(id));
      const file = kind === 'audio'
        ? path.join(dir, 'audio.wav')
        : (JSON.parse(await readFile(path.join(dir, 'result.json'), 'utf8')) as { file: string }).file;
      return await serveFile(file, request.headers.get('range'));
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });

  // The UI never uses the network. Model downloads run in this process through Node, not through this session.
  session.defaultSession.webRequest.onBeforeRequest(
    { urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] },
    (_details, callback) => callback({ cancel: true }),
  );
  session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  session.defaultSession.setPermissionCheckHandler(() => false);

  ipcMain.handle('app:info', (event): AppInfo => {
    assertTrustedSender(event);
    rendererReady.resolve();
    return {
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    };
  });

  ipcMain.handle('files:choose', async (event) => {
    assertTrustedSender(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = { properties: ['openFile' as const, 'multiSelections' as const], filters: [{ name: 'Audio and video', extensions: MEDIA_EXTENSIONS }] };
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return picked.canceled ? [] : picked.filePaths;
  });

  ipcMain.handle('folder:choose', async (event) => {
    assertTrustedSender(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = { properties: ['openDirectory' as const, 'createDirectory' as const] };
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  });

  ipcMain.handle('settings:get', (event) => {
    assertTrustedSender(event);
    return settings;
  });

  ipcMain.handle('settings:save', async (event, value: unknown) => {
    assertTrustedSender(event);
    const count = await tokenCounter().catch((err: Error) => (): number => {
      throw err;
    });
    const next = validateSettings(value, count).settings;
    await saveSettings(SETTINGS_FILE, next);
    settings = next;
    nativeTheme.themeSource = settings.theme;
    appLog(`settings saved: ${JSON.stringify({ ...settings, vocabulary: `${settings.vocabulary.length} chars` })}`);
    return settings;
  });

  ipcMain.handle('settings:count', async (event, vocabulary: unknown) => {
    assertTrustedSender(event);
    if (typeof vocabulary !== 'string' || vocabulary.length > 5000) throw new Error('The vocabulary must be text under 5,000 characters.');
    const prompt = promptText(vocabulary);
    return prompt ? (await tokenCounter())(prompt) : 0;
  });

  ipcMain.handle('queue:add', (event, files: unknown) => {
    assertTrustedSender(event);
    if (!Array.isArray(files) || files.length > 1000) throw new Error('Expected a list of up to 1,000 files.');
    const accepted: string[] = [];
    const refused: string[] = [];
    for (const file of files) {
      try {
        accepted.push(validateMediaPath(file));
      } catch (err) {
        refused.push(`${typeof file === 'string' ? path.basename(file) : String(file)}: ${(err as Error).message}`);
      }
    }
    if (refused.length) appLog(`queue: refused ${JSON.stringify(refused)}`);
    if (accepted.length) queue.add(accepted, settings.model);
    return refused;
  });

  ipcMain.handle('queue:cancel', (event, id: unknown) => (assertTrustedSender(event), queue.cancel(id)));
  ipcMain.handle('queue:retry', (event, id: unknown) => (assertTrustedSender(event), queue.retry(id)));
  ipcMain.handle('queue:remove', (event, id: unknown) => (assertTrustedSender(event), queue.remove(id)));
  ipcMain.handle('queue:resume', (event) => (assertTrustedSender(event), queue.resume()));
  ipcMain.handle('queue:get', (event) => (assertTrustedSender(event), queue.state));

  ipcMain.handle('clipboard:copy', (event, text: unknown) => {
    assertTrustedSender(event);
    if (typeof text !== 'string' || text.length > 20_000_000) throw new Error('Expected text under 20 million characters.');
    clipboard.writeText(text);
  });

  ipcMain.handle('history:list', (event) => {
    assertTrustedSender(event);
    return listHistory(tools.jobsDir);
  });

  // To the Recycle Bin, not deleted: a transcript removed by mistake can be restored from there.
  ipcMain.handle('history:remove', async (event, id: unknown) => {
    assertTrustedSender(event);
    const dir = path.join(tools.jobsDir, validateJobId(id));
    await shell.trashItem(dir);
    appLog(`project moved to the Recycle Bin: ${dir}`);
  });

  ipcMain.handle('project:open', async (event, id: unknown) => {
    assertTrustedSender(event);
    const project = await openProject(tools.jobsDir, validateJobId(id));
    await rememberProject(STATE, project.id);
    return project;
  });

  ipcMain.handle('project:last', (event) => {
    assertTrustedSender(event);
    return lastProject(STATE, tools.jobsDir);
  });

  ipcMain.handle('project:save', (event, id: unknown, edits: unknown) => {
    assertTrustedSender(event);
    return saveEdits(tools.jobsDir, validateJobId(id), edits);
  });

  ipcMain.handle('project:export', async (event, id: unknown, format: unknown) => {
    assertTrustedSender(event);
    if (!EXPORT_FORMATS.includes(format as ExportFormat)) throw new Error(`Unknown export format: ${String(format)}`);
    const project = await openProject(tools.jobsDir, validateJobId(id));
    const base = path.basename(project.file, path.extname(project.file));
    const options = {
      defaultPath: path.join(settings.exportFolder ?? path.dirname(project.file), `${base}.${format as string}`),
      filters: [{ name: (format as string).toUpperCase(), extensions: [format as string] }],
    };
    const win = BrowserWindow.fromWebContents(event.sender);
    const target = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options);
    if (target.canceled || !target.filePath) return null;
    const subtitle = `Transcribed on this computer with whisper.cpp (${project.model}). Your edits are included.`;
    await writeFile(target.filePath, await renderExport(format as ExportFormat, path.basename(project.file), subtitle, exportLines(project.segments, project.edits)));
    appLog(`export ${format as string}: ${project.id} -> ${target.filePath}`);
    return target.filePath;
  });

  const win = createWindow();
  if (smokeOut) void runSmokeTest(win, smokeOut);
});

/** Runs one queue item with the settings as they are when it starts. */
async function runQueueItem(item: QueueItem, signal: AbortSignal): Promise<string> {
  appLog(`job started: ${item.file} (${item.model})`);
  const emit = (e: JobEvent) => send('job:event', e);
  try {
    const prompt = promptText(settings.vocabulary);
    const job: JobOptions = {
      model: item.model,
      vad: settings.vad,
      noiseReduction: settings.noiseReduction,
      prompt: prompt ? { text: prompt, tokens: (await tokenCounter())(prompt) } : null,
    };
    const result = await transcribe(validateMediaPath(item.file), job, tools, emit, signal);
    emit({ type: 'done', result });
    appLog(`job done: ${item.file} -> ${result.jobDir}`);
    jobOutcome = 'done';
    return result.jobId;
  } catch (err) {
    const reason = signal.aborted ? 'Cancelled.' : err instanceof Error ? err.message : String(err);
    if (!signal.aborted) emit({ type: 'error', reason });
    appLog(`job ${signal.aborted ? 'cancelled' : 'failed'}: ${item.file}: ${reason}`);
    jobOutcome = `failed: ${reason}`;
    throw err;
  } finally {
    jobFinished.resolve();
  }
}

/** Exact whisper.cpp token counts, from the token table of an installed model (large-v3 and turbo share it). */
async function tokenCounter(): Promise<(prompt: string) => number> {
  if (!vocab) {
    const file = Object.values(MODEL_FILES).map((f) => path.join(tools.modelsDir, f)).find((f) => existsSync(f));
    if (!file) throw new Error('No speech model is installed yet. Run "npm run setup -- models".');
    vocab = await loadVocab(file);
  }
  const table = vocab;
  return (prompt) => countTokens(prompt, table);
}

function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!isTrustedUrl(event.senderFrame?.url ?? '')) throw new Error('Rejected IPC call from an untrusted sender');
}

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 900,
    minHeight: 600,
    show: false,
    autoHideMenuBar: true,
    title: 'Local Transcriber',
    icon: app.isPackaged ? path.join(process.resourcesPath, 'icon.png') : path.join(__dirname, '..', '..', 'build', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  win.once('ready-to-show', () => win.show());
  win.loadURL(`${APP_ORIGIN}/index.html`).catch((err: unknown) => console.error('Failed to load the UI:', err));
  return win;
}

/**
 * `electron . --smoke=out.png [--smoke-file=<media>]`: waits for the UI to call window.api, checks isolation,
 * optionally starts a transcription from inside the page (UI -> preload -> IPC -> job), then saves a screenshot.
 */
async function runSmokeTest(win: BrowserWindow, out: string): Promise<void> {
  const failAfter = (ms: number, what: string) => setTimeout(() => {
    console.error(`smoke: FAILED, ${what}`);
    app.exit(1);
  }, ms);
  let timeout = failAfter(20_000, 'the UI did not call window.api within 20 s');
  await rendererReady.promise;
  await new Promise((resolve) => setTimeout(resolve, 1500)); // let Angular render, including a reopened project
  const isolation: string = await win.webContents.executeJavaScript(
    'JSON.stringify({ require: typeof require, process: typeof process, api: Object.keys(window.api) })',
  );
  if (smokeFile) {
    clearTimeout(timeout);
    timeout = failAfter(60 * 60_000, 'the transcription did not finish within 60 min');
    const refused: string[] = await win.webContents.executeJavaScript(`window.api.addToQueue([${JSON.stringify(smokeFile)}])`);
    if (refused.length) {
      jobOutcome = `rejected: ${refused.join('; ')}`;
      jobFinished.resolve();
    }
    await jobFinished.promise;
    await new Promise((resolve) => setTimeout(resolve, 1000)); // let the result render
    console.log(`smoke: job ${jobOutcome}`);
  }
  // --smoke-seek=<line>: click that line's timestamp (player muted) to prove click-to-play seeks in the media.
  const seekLine = Number(arg('smoke-seek'));
  if (Number.isInteger(seekLine)) {
    await win.webContents.executeJavaScript(`(() => {
      const media = document.querySelector('video, audio');
      if (media) media.muted = true;
      document.querySelector('#seg-${seekLine} button')?.click();
    })()`);
    await new Promise((resolve) => setTimeout(resolve, 2500));
  }
  // --smoke-copy: click "Copy text" in the editor and report what is on the system clipboard afterwards.
  if (process.argv.includes('--smoke-copy')) {
    clipboard.writeText('(clipboard before the test)');
    await win.webContents.executeJavaScript(`[...document.querySelectorAll('app-editor button')].find((b) => b.textContent.trim() === 'Copy text')?.click()`);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const copied = await clipboard.readText();
    console.log(`smoke: clipboard ${JSON.stringify({ chars: copied.length, start: copied.slice(0, 60) })}`);
  }
  // --smoke-ui: drive the dialogs from the keyboard: shortcuts (F1), settings (Ctrl+,) with a live token count from
  // the real tokenizer and a switch to the dark theme, then history (Ctrl+H). With --smoke-file, it also removes
  // that run's transcript from the history, which moves the temp job folder to the Recycle Bin.
  if (process.argv.includes('--smoke-ui')) {
    const ui: string = await win.webContents.executeJavaScript(`(async () => {
      const wait = (ms) => new Promise((r) => setTimeout(r, ms));
      const key = (key, ctrlKey = false) => document.dispatchEvent(new KeyboardEvent('keydown', { key, ctrlKey, bubbles: true }));
      const open = () => document.querySelector('dialog[open]');
      const out = {};
      key('F1'); await wait(300);
      out.shortcutRows = open()?.querySelectorAll('tr').length ?? 0;
      open()?.close(); await wait(200);
      key(',', true); await wait(500);
      const vocabulary = open()?.querySelector('#vocabulary');
      // 2 s: Chromium throttles timers of a window behind others to about 1 s, and the count waits 300 ms after typing
      vocabulary.value = 'Siobhan, Kubernetes, PostgreSQL'; vocabulary.dispatchEvent(new Event('input')); await wait(2000);
      out.tokenCount = open()?.textContent.match(/\\d+ \\/ 223 tokens/)?.[0] ?? null;
      [...open().querySelectorAll('label')].find((l) => l.textContent.trim() === 'dark')?.querySelector('input')?.click();
      open().querySelector('button[type=submit]').click(); await wait(800);
      out.dialogClosedAfterSave = !open();
      out.darkTheme = matchMedia('(prefers-color-scheme: dark)').matches;
      out.background = getComputedStyle(document.querySelector('app-root > div')).backgroundColor;
      key('h', true); await wait(800);
      out.historyRows = open()?.querySelectorAll('li').length ?? -1;
      if (out.historyRows > 0) {
        // the smoke job (this run's own temp folder) goes to the Recycle Bin; confirm() is answered yes
        window.confirm = () => true;
        [...open().querySelectorAll('button')].find((b) => b.textContent.trim() === 'Remove…').click(); await wait(1500);
        out.historyRowsAfterRemove = open()?.querySelectorAll('li').length ?? -1;
        out.editorAfterRemove = !!document.querySelector('app-editor');
      }
      open()?.close();
      return JSON.stringify(out);
    })()`);
    console.log(`smoke: ui ${ui}`);
  }
  // What the page actually shows: a screenshot of a covered or locked-screen window can be a stale frame.
  const page: string = await win.webContents.executeJavaScript(`JSON.stringify({
    editor: !!document.querySelector('app-editor'),
    lines: document.querySelectorAll('li[id^="seg-"]').length,
    progress: document.querySelector('[aria-live="polite"] .font-medium')?.textContent?.trim() ?? null,
    alert: document.querySelector('[role="alert"]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? null,
    counts: [...document.querySelectorAll('[role="toolbar"] span.tabular-nums')].map((s) => s.textContent.trim()).filter(Boolean),
    media: (() => { const m = document.querySelector('video, audio'); return m && { tag: m.tagName, readyState: m.readyState, duration: Math.round(m.duration || 0), error: m.error?.code ?? null, at: Math.round(m.currentTime * 10) / 10, playing: !m.paused }; })(),
    activeLine: document.querySelector('.seg-active')?.id ?? null,
    queue: [...document.querySelectorAll('[aria-label="Queue"] li')].map((li) => li.dataset.status),
  })`);
  console.log(`smoke: page ${page}`);
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, (await win.webContents.capturePage()).toPNG());
  clearTimeout(timeout);
  const ok = !smokeFile || jobOutcome === 'done';
  console.log(`smoke: ${ok ? 'ok' : 'FAILED'} ${isolation} -> ${out}`);
  app.exit(ok ? 0 : 1);
}
