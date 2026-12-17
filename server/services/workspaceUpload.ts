import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import {
  type FileHandle,
  link,
  lstat,
  mkdir,
  open,
  readdir,
  stat,
  statfs,
  unlink,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type {
  WorkspaceUploadChunkResult,
  WorkspaceUploadFinishResult,
  WorkspaceUploadStartInput,
  WorkspaceUploadStartResult,
} from '../../shared/types.js';
import { AppError } from '../errors.js';
import { openWorkspaceEntry } from './workspaceBrowser.js';

export const DEFAULT_UPLOAD_CHUNK_SIZE = 4 * 1024 * 1024;
export const DEFAULT_MAX_UPLOAD_BYTES = 5 * 1024 * 1024 * 1024;
export const DEFAULT_MAX_CONCURRENT_UPLOADS = 4;
export const DEFAULT_UPLOAD_IDLE_TIMEOUT_MS = 30 * 60 * 1000;
export const DEFAULT_DISK_RESERVE_BYTES = 1024 * 1024 * 1024;

const REAP_INTERVAL_MS = 60 * 1000;

export type WorkspaceUploadOptions = {
  stagingDir?: string;
  chunkSize?: number;
  maxFileBytes?: number;
  maxConcurrent?: number;
  idleTimeoutMs?: number;
  diskReserveBytes?: number;
};

export type WorkspaceUpload = {
  readonly chunkSize: number;
  start(input: WorkspaceUploadStartInput): Promise<WorkspaceUploadStartResult>;
  writeChunk(id: string, expectedOffset: number, chunk: Buffer): Promise<WorkspaceUploadChunkResult>;
  finish(id: string): Promise<WorkspaceUploadFinishResult>;
  discard(id: string): Promise<void>;
  dispose(): Promise<void>;
};

type UploadSession = {
  id: string;
  folder: string;
  name: string;
  targetDirPath: string;
  targetPath: string;
  tmpPath: string;
  fh: FileHandle | null;
  size: number;
  offset: number;
  lastActivity: number;
  busy: boolean;
  aborted: boolean;
};

function uploadError(message: string, statusCode: number, code = 'WORKSPACE_UPLOAD_ERROR'): AppError {
  return new AppError(message, { statusCode, code });
}

function isErrno(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: unknown }).code === code,
  );
}

function validateFileName(name: string): void {
  if (
    typeof name !== 'string' ||
    name.length === 0 ||
    name === '.' ||
    name === '..' ||
    name.includes('/') ||
    name.includes('\\') ||
    name.includes('\0') ||
    Buffer.byteLength(name, 'utf8') > 255
  ) {
    throw uploadError('Invalid file name.', 400, 'INVALID_FILE_NAME');
  }
}

async function writeAll(fh: FileHandle, chunk: Buffer, position: number): Promise<void> {
  let written = 0;
  while (written < chunk.length) {
    const result = await fh.write(chunk, written, chunk.length - written, position + written);
    if (result.bytesWritten <= 0) {
      throw uploadError('Short write to staging file.', 500, 'STAGING_WRITE_FAILED');
    }
    written += result.bytesWritten;
  }
}

async function readExact(fh: FileHandle, length: number, position: number): Promise<Buffer> {
  const buf = Buffer.allocUnsafe(length);
  let totalRead = 0;
  while (totalRead < length) {
    const result = await fh.read(buf, totalRead, length - totalRead, position + totalRead);
    if (result.bytesRead <= 0) {
      break;
    }
    totalRead += result.bytesRead;
  }
  return totalRead === length ? buf : buf.subarray(0, totalRead);
}

/**
 * Manages staged chunked uploads into `rootDir` with disk reserve checks,
 * symlink protection, idempotent chunk retries, and atomic `link()` publishing.
 */
export function createWorkspaceUpload(
  rootDir: string,
  options: WorkspaceUploadOptions = {},
): WorkspaceUpload {
  const stagingDir =
    options.stagingDir?.trim() || path.join(os.homedir(), '.cache', 't3-vps-tools-uploads');
  const chunkSize = options.chunkSize ?? DEFAULT_UPLOAD_CHUNK_SIZE;
  const maxFileBytes = options.maxFileBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
  const maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT_UPLOADS;
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_UPLOAD_IDLE_TIMEOUT_MS;
  const diskReserveBytes = options.diskReserveBytes ?? DEFAULT_DISK_RESERVE_BYTES;

  const sessions = new Map<string, UploadSession>();
  let exdevVerified = false;
  let stagingInitialized = false;

  async function cleanupSession(session: UploadSession, unlinkTmp = true): Promise<void> {
    sessions.delete(session.id);
    if (session.fh) {
      const handle = session.fh;
      session.fh = null;
      await handle.close().catch(() => {});
    }
    if (unlinkTmp) {
      await unlink(session.tmpPath).catch(() => {});
    }
  }

  async function checkAvailableSpace(dirPath: string, neededBytes: number): Promise<void> {
    const fsStats = await statfs(dirPath);
    const available = Number(fsStats.bavail) * Number(fsStats.bsize);
    let inFlightRemaining = 0;
    for (const active of sessions.values()) {
      inFlightRemaining += Math.max(0, active.size - active.offset);
    }
    if (available - neededBytes - inFlightRemaining < diskReserveBytes) {
      throw uploadError('Insufficient disk space for upload.', 507, 'ENOSPC');
    }
  }

  async function ensureStagingReady(): Promise<void> {
    if (stagingInitialized) return;
    await mkdir(stagingDir, { recursive: true, mode: 0o700 });
    stagingInitialized = true;
    await reapOrphans(idleTimeoutMs).catch(() => {});
  }

  async function reapOrphans(maxAgeMs: number): Promise<void> {
    const now = Date.now();
    for (const session of [...sessions.values()]) {
      if (!session.busy && now - session.lastActivity > idleTimeoutMs) {
        await cleanupSession(session, true);
      }
    }

    const activePaths = new Set([...sessions.values()].map((s) => path.basename(s.tmpPath)));
    const entries = await readdir(stagingDir).catch(() => [] as string[]);
    for (const entry of entries) {
      if (!entry.startsWith('upload-') || activePaths.has(entry)) continue;
      const fullPath = path.join(stagingDir, entry);
      const info = await stat(fullPath).catch(() => null);
      if (info && info.isFile() && now - info.mtimeMs >= maxAgeMs) {
        await unlink(fullPath).catch(() => {});
      }
    }
  }

  const reaper = setInterval(() => {
    void reapOrphans(idleTimeoutMs);
  }, Math.min(REAP_INTERVAL_MS, Math.max(1000, Math.floor(idleTimeoutMs / 2))));
  reaper.unref();

  return {
    chunkSize,

    async start(input: WorkspaceUploadStartInput): Promise<WorkspaceUploadStartResult> {
      const folder = typeof input.folder === 'string' ? input.folder : '';
      const name = input.name;
      const size = input.size;

      validateFileName(name);
      if (typeof size !== 'number' || !Number.isInteger(size) || size < 0) {
        throw uploadError('Invalid file size.', 400, 'INVALID_FILE_SIZE');
      }
      if (size > maxFileBytes) {
        throw uploadError(
          `File exceeds maximum upload limit of ${maxFileBytes} bytes.`,
          413,
          'FILE_TOO_LARGE',
        );
      }
      if (sessions.size >= maxConcurrent) {
        throw uploadError('Too many concurrent uploads in progress.', 429, 'TOO_MANY_UPLOADS');
      }

      const dirEntry = await openWorkspaceEntry(rootDir, folder, true);
      const targetDirPath = dirEntry.openedPath;
      await dirEntry.handle.close().catch(() => {});

      const targetPath = path.join(targetDirPath, name);
      const existing = await lstat(targetPath).catch((error) => {
        if (isErrno(error, 'ENOENT')) return null;
        throw error;
      });
      if (existing) {
        throw uploadError('Destination file already exists.', 409, 'EEXIST');
      }

      await ensureStagingReady();
      await checkAvailableSpace(targetDirPath, size);

      const id = randomUUID();
      const tmpPath = path.join(stagingDir, `upload-${id}.part`);
      const fh = await open(
        tmpPath,
        constants.O_RDWR | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
        0o600,
      );

      try {
        if (!exdevVerified) {
          const probePath = path.join(targetDirPath, `.t3-upload-probe-${id}`);
          try {
            await link(tmpPath, probePath);
            exdevVerified = true;
          } catch (error) {
            if (isErrno(error, 'EXDEV')) {
              throw uploadError(
                'Upload staging directory must be on the same filesystem as workspace root (EXDEV). Configure UPLOAD_STAGING_DIR.',
                500,
                'CROSS_DEVICE_STAGING',
              );
            }
            throw error;
          } finally {
            await unlink(probePath).catch(() => {});
          }
        }

        const session: UploadSession = {
          id,
          folder,
          name,
          targetDirPath,
          targetPath,
          tmpPath,
          fh,
          size,
          offset: 0,
          lastActivity: Date.now(),
          busy: false,
          aborted: false,
        };
        sessions.set(id, session);
        return { id, chunkSize, offset: 0 };
      } catch (error) {
        await fh.close().catch(() => {});
        await unlink(tmpPath).catch(() => {});
        throw error;
      }
    },

    async writeChunk(
      id: string,
      expectedOffset: number,
      chunk: Buffer,
    ): Promise<WorkspaceUploadChunkResult> {
      const session = sessions.get(id);
      if (!session || session.aborted) {
        throw uploadError('Upload session not found.', 404, 'UPLOAD_NOT_FOUND');
      }
      if (session.busy) {
        throw uploadError('Upload session is busy.', 409, 'UPLOAD_BUSY');
      }
      if (typeof expectedOffset !== 'number' || !Number.isInteger(expectedOffset) || expectedOffset < 0) {
        throw uploadError('Invalid chunk offset.', 400, 'INVALID_OFFSET');
      }
      if (!Buffer.isBuffer(chunk)) {
        throw uploadError('Chunk body must be binary data.', 400, 'INVALID_CHUNK');
      }
      if (chunk.length > chunkSize) {
        throw uploadError('Chunk exceeds configured chunk size.', 413, 'CHUNK_TOO_LARGE');
      }

      session.busy = true;
      session.lastActivity = Date.now();
      try {
        const fh = session.fh;
        if (!fh || session.aborted) {
          throw uploadError('Upload session was aborted.', 404, 'UPLOAD_NOT_FOUND');
        }

        // Idempotent retry check for previously committed chunk ranges
        if (expectedOffset < session.offset && expectedOffset + chunk.length <= session.offset) {
          if (chunk.length === 0) {
            return { offset: session.offset };
          }
          const existing = await readExact(fh, chunk.length, expectedOffset);
          if (existing.equals(chunk)) {
            return { offset: session.offset };
          }
          throw uploadError(
            `Offset mismatch: expected ${session.offset}, got ${expectedOffset}.`,
            409,
            'OFFSET_MISMATCH',
          );
        }

        if (expectedOffset !== session.offset) {
          throw uploadError(
            `Offset mismatch: expected ${session.offset}, got ${expectedOffset}.`,
            409,
            'OFFSET_MISMATCH',
          );
        }

        if (chunk.length === 0 && session.size > 0) {
          throw uploadError('Chunk cannot be empty.', 400, 'EMPTY_CHUNK');
        }
        if (session.offset + chunk.length > session.size) {
          throw uploadError('Chunk exceeds declared upload size.', 400, 'SIZE_EXCEEDED');
        }

        if (chunk.length > 0) {
          await writeAll(fh, chunk, session.offset);
          session.offset += chunk.length;
        }
        return { offset: session.offset };
      } finally {
        session.busy = false;
        session.lastActivity = Date.now();
        if (session.aborted) {
          await cleanupSession(session, true);
        }
      }
    },

    async finish(id: string): Promise<WorkspaceUploadFinishResult> {
      const session = sessions.get(id);
      if (!session || session.aborted) {
        throw uploadError('Upload session not found.', 404, 'UPLOAD_NOT_FOUND');
      }
      if (session.busy) {
        throw uploadError('Upload session is busy.', 409, 'UPLOAD_BUSY');
      }

      session.busy = true;
      session.lastActivity = Date.now();
      let completed = false;
      let clearSession = false;

      try {
        if (session.offset !== session.size) {
          throw uploadError(
            `Upload incomplete: received ${session.offset} of ${session.size} bytes.`,
            400,
            'UPLOAD_INCOMPLETE',
          );
        }

        clearSession = true;

        const dirEntry = await openWorkspaceEntry(rootDir, session.folder, true);
        const verifiedDirPath = dirEntry.openedPath;
        await dirEntry.handle.close().catch(() => {});

        if (verifiedDirPath !== session.targetDirPath) {
          throw uploadError('Target directory changed during upload.', 403, 'PATH_CHANGED');
        }

        if (session.fh) {
          const handle = session.fh;
          session.fh = null;
          await handle.sync().catch(() => {});
          await handle.close();
        }

        if (session.aborted) {
          throw uploadError('Upload session was aborted.', 404, 'UPLOAD_NOT_FOUND');
        }

        await link(session.tmpPath, session.targetPath);
        completed = true;

        const cleanFolder = session.folder
          .replace(/\\/g, '/')
          .split('/')
          .filter((segment) => segment && segment !== '.')
          .join('/');
        const relativeTarget = cleanFolder ? `${cleanFolder}/${session.name}` : session.name;
        return { path: relativeTarget, size: session.size };
      } finally {
        session.busy = false;
        if (completed || clearSession || session.aborted) {
          await cleanupSession(session, true);
        }
      }
    },

    async discard(id: string): Promise<void> {
      const session = sessions.get(id);
      if (!session) return;
      session.aborted = true;
      if (!session.busy) {
        await cleanupSession(session, true);
      }
    },

    async dispose(): Promise<void> {
      clearInterval(reaper);
      for (const session of [...sessions.values()]) {
        session.aborted = true;
        if (!session.busy) {
          await cleanupSession(session, true);
        }
      }
    },
  };
}
