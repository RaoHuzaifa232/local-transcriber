import { app, BrowserWindow, dialog, ipcMain, net, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppInfo, JobEvent } from '../shared/api';
import { WhisperCppEngine } from './engine/whisper-cpp';
import { APP_ORIGIN, isTrustedUrl, resolveAppFile } from './security';
import { MEDIA_EXTENSIONS, transcribe, validateMediaPath, validateModel, type Tools } from './transcribe';

const RENDERER_ROOT = path.join(__dirname, '..', '..', 'dist', 'local-transcriber', 'browser');
// ponytail: development layout (repo vendor/ folder); the Phase 4 installer moves these into resources/.
const VENDOR = path.join(__dirname, '..', '..', 'vendor');
const DATA = path.join(process.env['LOCALAPPDATA'] ?? app.getPath('appData'), 'local-transcriber');
// ponytail: LT_WHISPER_VARIANT picks the build to measure in Phase 1 (native or sm86); removed once one wins.
const WHISPER_VARIANT = process.env['LT_WHISPER_VARIANT'] === 'sm86' ? 'sm86' : 'native';
const tools: Tools = {
  ffmpeg: path.join(VENDOR, 'ffmpeg', 'ffmpeg.exe'),
  ffprobe: path.join(VENDOR, 'ffmpeg', 'ffprobe.exe'),
  modelsDir: path.join(DATA, 'models'),
  jobsDir: path.join(DATA, 'jobs'),
  engine: new WhisperCppEngine(path.join(VENDOR, 'whisper', WHISPER_VARIANT, 'whisper-cli.exe')),
};

const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
const smokeOut = arg('smoke');
const smokeFile = arg('smoke-file');
const rendererReady = Promise.withResolvers<void>();
const jobFinished = Promise.withResolvers<void>();
let runningJob: AbortController | null = null; // one job at a time keeps VRAM free for it

protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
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
    const mediaPath = validateMediaPath(file);
    const modelId = validateModel(model);
    if (runningJob) throw new Error('A transcription is already running.');
    const job = new AbortController();
    runningJob = job;
    const emit = (e: JobEvent) => {
      if (!event.sender.isDestroyed()) event.sender.send('job:event', e);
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
  await new Promise((resolve) => setTimeout(resolve, 500)); // let Angular render the reply
  const isolation: string = await win.webContents.executeJavaScript(
    'JSON.stringify({ require: typeof require, process: typeof process, api: Object.keys(window.api) })',
  );
  if (smokeFile) {
    clearTimeout(timeout);
    timeout = failAfter(60 * 60_000, 'the transcription did not finish within 60 min');
    await win.webContents.executeJavaScript(`window.api.transcribe(${JSON.stringify(smokeFile)}, 'large-v3')`);
    await jobFinished.promise;
    await new Promise((resolve) => setTimeout(resolve, 1000)); // let the result render
  }
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, (await win.webContents.capturePage()).toPNG());
  clearTimeout(timeout);
  console.log(`smoke: ok ${isolation} -> ${out}`);
  app.exit(0);
}
