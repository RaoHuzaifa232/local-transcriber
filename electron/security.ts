import path from 'node:path';

/** The UI is served from this custom origin, never from file:// or http. */
export const APP_ORIGIN = 'app://local';

/** True only for pages served by our own app:// protocol. */
export function isTrustedUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'app:' && u.host === 'local';
  } catch {
    return false;
  }
}

/** Maps an app:// request to a file inside `root`. Returns null for anything that would escape it. */
export function resolveAppFile(root: string, requestUrl: string): string | null {
  if (!isTrustedUrl(requestUrl)) return null;
  let rel: string;
  try {
    rel = decodeURIComponent(new URL(requestUrl).pathname);
  } catch {
    return null; // malformed percent-encoding
  }
  const file = path.resolve(root, '.' + (rel === '/' ? '/index.html' : rel));
  const inside = path.relative(root, file);
  const escapes = inside === '' || inside === '..' || inside.startsWith('..' + path.sep) || path.isAbsolute(inside);
  return escapes ? null : file;
}
