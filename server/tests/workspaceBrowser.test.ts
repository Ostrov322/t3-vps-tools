import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createWorkspaceBrowser } from '../services/workspaceBrowser.js';

describe('createWorkspaceBrowser', () => {
  let rootDir: string;
  let outsideDir: string;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 't3-browser-root-'));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 't3-browser-out-'));
    await fs.mkdir(path.join(rootDir, 'src'));
    await fs.writeFile(path.join(rootDir, 'README.md'), 'hello world\n', 'utf8');
    await fs.writeFile(path.join(rootDir, 'src/index.ts'), 'export const x = 1;\n', 'utf8');
    await fs.writeFile(path.join(rootDir, 'binary.bin'), Buffer.from([0x00, 0xff, 0x10]));
    await fs.writeFile(path.join(rootDir, 'huge.txt'), 'a'.repeat(260 * 1024), 'utf8');
    await fs.writeFile(path.join(outsideDir, 'secret.txt'), 'top secret', 'utf8');
    await fs.symlink(path.join(outsideDir, 'secret.txt'), path.join(rootDir, 'escape-link.txt'));
  });

  afterEach(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  it('lists folders first and files sorted naturally', async () => {
    const browser = createWorkspaceBrowser(rootDir);
    const listing = await browser.list('');
    expect(listing.truncated).toBe(false);
    expect(listing.entries[0]).toEqual({ name: 'src', kind: 'folder' });
    expect(listing.entries.some((entry) => entry.name === 'README.md' && entry.kind === 'file')).toBe(true);
  });

  it('previews UTF-8 text files and rejects binary or oversized files', async () => {
    const browser = createWorkspaceBrowser(rootDir);
    expect(await browser.preview('src/index.ts')).toEqual({ content: 'export const x = 1;\n' });
    await expect(browser.preview('binary.bin')).rejects.toMatchObject({ statusCode: 415 });
    await expect(browser.preview('huge.txt')).rejects.toMatchObject({ statusCode: 413 });
  });

  it('blocks path traversal and symlinks escaping root', async () => {
    const browser = createWorkspaceBrowser(rootDir);
    await expect(browser.preview('../secret.txt')).rejects.toMatchObject({ statusCode: 403 });
    await expect(browser.preview('/etc/passwd')).rejects.toMatchObject({ statusCode: 403 });
    await expect(browser.preview('escape-link.txt')).rejects.toThrow();
  });
});
