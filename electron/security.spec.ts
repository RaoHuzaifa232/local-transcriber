import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { isTrustedUrl, resolveAppFile } from './security';

const root = path.resolve('/app/browser');

describe('isTrustedUrl', () => {
  it('accepts only app://local', () => {
    expect(isTrustedUrl('app://local/index.html')).toBe(true);
    for (const url of ['https://example.com/', 'app://other/index.html', 'file:///C:/Windows/win.ini', 'not a url', '']) {
      expect(isTrustedUrl(url), url).toBe(false);
    }
  });
});

describe('resolveAppFile', () => {
  it('serves files inside the root, and index.html for /', () => {
    expect(resolveAppFile(root, 'app://local/')).toBe(path.join(root, 'index.html'));
    expect(resolveAppFile(root, 'app://local/main-ABC123.js')).toBe(path.join(root, 'main-ABC123.js'));
    expect(resolveAppFile(root, 'app://local/media/a%20b.png')).toBe(path.join(root, 'media', 'a b.png'));
  });

  it('refuses paths that escape the root', () => {
    for (const url of [
      'app://local/..%2f..%2fsecret.txt',
      'app://local/..%5c..%5csecret.txt',
      'app://local/%2e%2e%2f%2e%2e%2fsecret.txt',
      'app://local/C:/Windows/win.ini',
      'app://local/%E0%A4%A',
      'app://other/index.html',
      'https://local/index.html',
    ]) {
      expect(resolveAppFile(root, url), url).toBeNull();
    }
  });
});
