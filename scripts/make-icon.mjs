// Renders build/icon.svg into build/icon.png (512 px) and build/icon.ico (16-256 px, PNG entries).
// Run with Electron, which draws the SVG on a canvas:   npx electron scripts/make-icon.mjs
// (The work runs inside whenReady().then: Electron does not fire "ready" while the main module is awaiting at top level.)
import { app, BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const svg = readFileSync(path.join(ROOT, 'build', 'icon.svg'), 'utf8');
const SIZES = [16, 24, 32, 48, 64, 128, 256];

setTimeout(() => {
  console.error('icon: timed out');
  app.exit(1);
}, 40000);

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadURL('data:text/html,<body></body>');
  // Each size is drawn straight from the vector, so small icons stay sharp. No window is painted or captured.
  const draw = (n) => win.webContents.executeJavaScript(`(async () => {
    const img = new Image();
    img.src = 'data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}';
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = ${n};
    canvas.getContext('2d').drawImage(img, 0, 0, ${n}, ${n});
    return canvas.toDataURL('image/png').split(',')[1];
  })()`).then((b64) => Buffer.from(b64, 'base64'));

  writeFileSync(path.join(ROOT, 'build', 'icon.png'), await draw(512));
  const images = [];
  for (const n of SIZES) images.push({ n, png: await draw(n) });
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2); // type: icon
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ n, png }, i) => {
    const at = 6 + 16 * i;
    head.writeUInt8(n === 256 ? 0 : n, at); // width (0 means 256)
    head.writeUInt8(n === 256 ? 0 : n, at + 1);
    head.writeUInt16LE(1, at + 4); // planes
    head.writeUInt16LE(32, at + 6); // bits per pixel
    head.writeUInt32LE(png.length, at + 8);
    head.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  writeFileSync(path.join(ROOT, 'build', 'icon.ico'), Buffer.concat([head, ...images.map((i) => i.png)]));
  console.log(`icon: wrote build/icon.png (512 px) and build/icon.ico (${SIZES.join(', ')} px)`);
  app.exit(0);
}).catch((err) => {
  console.error(err);
  app.exit(1);
});
