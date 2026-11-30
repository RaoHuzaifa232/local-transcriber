import { app, BrowserWindow, ipcMain, net, protocol, session, type IpcMainInvokeEvent } from 'electron';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppInfo } from '../shared/api';
import { APP_ORIGIN, isTrustedUrl, resolveAppFile } from './security';

const RENDERER_ROOT = path.join(__dirname, '..', '..', 'dist', 'local-transcriber', 'browser');
const smokeOut = process.argv.find((a) => a.startsWith('--smoke='))?.slice('--smoke='.length);
const rendererReady = Promise.withResolvers<void>();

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

/** `electron . --smoke=out.png`: waits for the UI to call window.api, checks isolation, saves a screenshot, exits. */
async function runSmokeTest(win: BrowserWindow, out: string): Promise<void> {
  const timeout = setTimeout(() => {
    console.error('smoke: FAILED, the UI did not call window.api within 20 s');
    app.exit(1);
  }, 20_000);
  await rendererReady.promise;
  await new Promise((resolve) => setTimeout(resolve, 500)); // let Angular render the reply
  const isolation: string = await win.webContents.executeJavaScript(
    'JSON.stringify({ require: typeof require, process: typeof process, api: Object.keys(window.api) })',
  );
  await mkdir(path.dirname(path.resolve(out)), { recursive: true });
  await writeFile(out, (await win.webContents.capturePage()).toPNG());
  clearTimeout(timeout);
  console.log(`smoke: ok ${isolation} -> ${out}`);
  app.exit(0);
}
