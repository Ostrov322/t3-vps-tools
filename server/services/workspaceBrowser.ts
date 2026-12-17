import { constants } from 'node:fs';
import { open, opendir, realpath } from 'node:fs/promises';
import path from 'node:path';

import type { WorkspaceDirectory, WorkspaceEntry, WorkspacePreview } from '../../shared/types.js';
import { AppError } from '../errors.js';

const MAX_DIRECTORY_ENTRIES = 3000;
const MAX_PREVIEW_BYTES = 256 * 1024;

function isInside(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

function browserError(message: string, statusCode: number): AppError {
  return new AppError(message, { statusCode, code: 'WORKSPACE_BROWSER_ERROR' });
}

export type WorkspaceBrowser = {
  list(relative: string): Promise<WorkspaceDirectory>;
  preview(relative: string): Promise<WorkspacePreview>;
  download(relative: string): Promise<{ stream: NodeJS.ReadableStream; name: string }>;
};

/**
 * Opens files and directories safely inside `rootDir` by refusing symlinks
 * (`O_NOFOLLOW`) and verifying the opened descriptor's resolved path.
 */
export async function openWorkspaceEntry(rootDir: string, relative: string, directory = false) {
  if (
    path.isAbsolute(relative) ||
    relative.includes('\0') ||
    relative.split(/[/\\]/).includes('..')
  ) {
    throw browserError('Path must stay inside the workspace root.', 403);
  }

  const root = await realpath(rootDir);
  const candidate = path.resolve(root, relative);
  const handle = await open(
    candidate,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK | (directory ? constants.O_DIRECTORY : 0),
  );
  const descriptorPath = `/proc/self/fd/${handle.fd}`;

  try {
    const openedPath = await realpath(descriptorPath);
    if (!isInside(root, openedPath)) {
      throw browserError('Path escapes the workspace root.', 403);
    }
    const stats = await handle.stat();
    if (directory ? !stats.isDirectory() : !stats.isFile()) {
      throw browserError('Unsupported file type.', 400);
    }
    return { handle, descriptorPath, stats, openedPath };
  } catch (error) {
    await handle.close();
    throw error;
  }
}

/**
 * Creates a read-only workspace browser rooted at `rootDir`.
 */
export function createWorkspaceBrowser(rootDir: string): WorkspaceBrowser {
  const openEntry = (relative: string, directory = false) =>
    openWorkspaceEntry(rootDir, relative, directory);

  return {
    async list(relative: string): Promise<WorkspaceDirectory> {
      const { handle, descriptorPath } = await openEntry(relative, true);
      try {
        const entries: WorkspaceEntry[] = [];
        let truncated = false;
        const dir = await opendir(descriptorPath);
        for await (const entry of dir) {
          if (!entry.isDirectory() && !entry.isFile()) continue;
          if (entries.length >= MAX_DIRECTORY_ENTRIES) {
            truncated = true;
            break;
          }
          entries.push({
            name: entry.name,
            kind: entry.isDirectory() ? 'folder' : 'file',
          });
        }
        entries.sort(
          (a, b) =>
            Number(b.kind === 'folder') - Number(a.kind === 'folder') ||
            a.name.localeCompare(b.name, undefined, { numeric: true }),
        );
        return { entries, truncated };
      } finally {
        await handle.close();
      }
    },

    async preview(relative: string): Promise<WorkspacePreview> {
      const { handle, stats } = await openEntry(relative, false);
      try {
        if (stats.size > MAX_PREVIEW_BYTES) {
          throw browserError('File exceeds 256 KiB preview limit. Download it instead.', 413);
        }
        const buffer = Buffer.alloc(MAX_PREVIEW_BYTES + 1);
        let length = 0;
        while (length < buffer.length) {
          const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
          if (bytesRead === 0) break;
          length += bytesRead;
        }
        if (length > MAX_PREVIEW_BYTES) {
          throw browserError('File exceeds 256 KiB preview limit. Download it instead.', 413);
        }
        const slice = buffer.subarray(0, length);
        if (slice.includes(0)) {
          throw browserError('Preview is only available for UTF-8 text files.', 415);
        }
        try {
          return { content: new TextDecoder('utf-8', { fatal: true }).decode(slice) };
        } catch {
          throw browserError('Preview is only available for UTF-8 text files.', 415);
        }
      } finally {
        await handle.close();
      }
    },

    async download(relative: string): Promise<{ stream: NodeJS.ReadableStream; name: string }> {
      const { handle } = await openEntry(relative, false);
      const stream = handle.createReadStream();
      return { stream, name: path.basename(relative) || 'download' };
    },
  };
}
