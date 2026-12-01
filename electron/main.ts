import { app, BrowserWindow, dialog, ipcMain, net, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppInfo, ExportFormat, JobEvent } from '../shared/api';
import { WhisperCppEngine } from './engine/whisper-cpp';
import { EXPORT_FORMATS, exportLines, renderExport } from './exports';
import { serveFile } from './media';
import { lastProject, openProject, rememberProject, saveEdits, validateJobId } from './project';
import { APP_ORIGIN, isTrustedUrl, resolveAppFile } from './security';
import { MEDIA_EXTENSIONS, transcribe, validateMediaPath, validateModel, type Tools } from './transcribe';

const RENDERER_ROOT = path.join(__dirname, '..', '..', 'dist', 'local-transcriber', 'browser');
// ponytail: development layout (repo vendor/ folder); the Phase 4 installer moves these into resources/.
const VENDOR = path.join(__dirname, '..', '..', 'vendor');
const DATA = path.join(process.env['LOCALAPPDATA'] ?? app.getPath('appData'), 'local-transcriber');
const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const smokeOut = arg('smoke');
const smokeFile = arg('smoke-file');
// Jobs, app.log and the last-project marker. Smoke tests use their own folder so they never touch the user's
// history; --state-dir lets a test open a prepared copy of a real project.
const STATE = arg('state-dir') ?? (smokeOut ? path.join(app.getPath('temp'), 'local-transcriber-smoke') : DATA);
const tools: Tools = {
  ffmpeg: path.join(VENDOR, 'ffmpeg', 'ffmpeg.exe'),
  ffprobe: path.join(VENDOR, 'ffmpeg', 'ffprobe.exe'),
  modelsDir: path.join(DATA, 'models'),
  jobsDir: path.join(STATE, 'jobs'),
  engine: new WhisperCppEngine(path.join(VENDOR, 'whisper', 'native', 'whisper-cli.exe')),
};
const rendererReady = Promise.withResolvers<void>();
const jobFinished = Promise.withResolvers<void>();
let jobOutcome = 'not started';
let runningJob: AbortController | null = null; // one job at a time keeps VRAM free for it

// One app instance: two windows running jobs at once fight over VRAM (seen on 2026-12-01). A second launch
// focuses the open window instead. Smoke tests run beside the user's app, so they get their own profile and lock.
if (smokeOut) app.setPath('userData', path.join(app.getPath('temp'), `local-transcriber-smoke-${process.pid}`));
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
app.on('will-quit', () => runningJob?.abort()); // never leave whisper.cpp running on the GPU

void app.whenReady().then(() => {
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

  ipcMain.handle('file:choose', async (event) => {
    assertTrustedSender(event);
    const win = BrowserWindow.fromWebContents(event.sender);
    const options = { properties: ['openFile' as const], filters: [{ name: 'Audio and video', extensions: MEDIA_EXTENSIONS }] };
    const picked = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  });

  ipcMain.handle('job:start', (event, file: unknown, model: unknown) => {
    assertTrustedSender(event);
    let mediaPath: string;
    let modelId: ReturnType<typeof validateModel>;
    try {
      mediaPath = validateMediaPath(file);
      modelId = validateModel(model);
      if (runningJob) throw new Error('A transcription is already running.');
    } catch (err) {
      appLog(`job rejected: ${JSON.stringify(file)} ${String(model)}: ${(err as Error).message}`);
      throw err;
    }
    appLog(`job started: ${mediaPath} (${modelId})`);
    const job = new AbortController();
    runningJob = job;
    const emit = (e: JobEvent) => {
      if (!event.sender.isDestroyed()) event.sender.send('job:event', e);
      if (e.type === 'error') {
        jobOutcome = `failed: ${e.reason}`;
        appLog(`job failed: ${mediaPath}: ${e.reason}`);
      }
      if (e.type === 'done') {
        jobOutcome = 'done';
        appLog(`job done: ${mediaPath} -> ${e.result.jobDir}`);
        void rememberProject(STATE, e.result.jobId).catch(() => {});
      }
      if (e.type === 'done' || e.type === 'error') jobFinished.resolve();
    };
    transcribe(mediaPath, modelId, tools, emit, job.signal)
      .then((result) => emit({ type: 'done', result }))
      .catch((err: unknown) => emit({ type: 'error', reason: err instanceof Error ? err.message : String(err) }))
      .finally(() => (runningJob = null));
  });

  ipcMain.handle('job:cancel', (event) => {
    assertTrustedSender(event);
    runningJob?.abort();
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
      defaultPath: path.join(path.dirname(project.file), `${base}.${format as string}`),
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
    await win.webContents.executeJavaScript(`window.api.transcribe(${JSON.stringify(smokeFile)}, 'large-v3')`)
      .catch((err: unknown) => {
        jobOutcome = `rejected: ${err instanceof Error ? err.message : String(err)}`;
        jobFinished.resolve();
      });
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
  // What the page actually shows: a screenshot of a covered or locked-screen window can be a stale frame.
  const page: string = await win.webContents.executeJavaScript(`JSON.stringify({
    editor: !!document.querySelector('app-editor'),
    lines: document.querySelectorAll('li[id^="seg-"]').length,
    progress: document.querySelector('[aria-live="polite"] .font-medium')?.textContent?.trim() ?? null,
    alert: document.querySelector('[role="alert"]')?.textContent?.replace(/\\s+/g, ' ').trim() ?? null,
    counts: [...document.querySelectorAll('[role="toolbar"] span.tabular-nums')].map((s) => s.textContent.trim()).filter(Boolean),
    media: (() => { const m = document.querySelector('video, audio'); return m && { tag: m.tagName, readyState: m.readyState, duration: Math.round(m.duration || 0), error: m.error?.code ?? null, at: Math.round(m.currentTime * 10) / 10, playing: !m.paused }; })(),
    activeLine: document.querySelector('.seg-active')?.id ?? null,
  })`);
  console.log(`smoke: page ${page}`);
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, (await win.webContents.capturePage()).toPNG());
  clearTimeout(timeout);
  const ok = !smokeFile || jobOutcome === 'done';
  console.log(`smoke: ${ok ? 'ok' : 'FAILED'} ${isolation} -> ${out}`);
  app.exit(ok ? 0 : 1);
}
