import { pipeline } from 'node:stream/promises';

import express from 'express';
import type { Request, Response } from 'express';

import { AppError } from '../errors.js';
import { createSameOriginMiddleware } from '../middleware/sameOrigin.js';
import type { WorkspaceBrowser } from '../services/workspaceBrowser.js';
import type { WorkspaceUpload } from '../services/workspaceUpload.js';

function requestedPath(req: Request): string {
  const { path = '' } = req.query;
  if (typeof path !== 'string' || path.length > 4096) {
    throw new AppError('Invalid workspace path.', { statusCode: 400, code: 'INVALID_WORKSPACE_PATH' });
  }
  return path;
}

function apiAction(action: (req: Request, res: Response) => Promise<void>) {
  return async (req: Request, res: Response) => {
    try {
      await action(req, res);
    } catch (error) {
      if (res.headersSent || res.destroyed) return;
      if (error instanceof AppError) {
        res.status(error.statusCode).json({ error: error.message });
        return;
      }
      const code = (error as NodeJS.ErrnoException)?.code;
      const denied = code === 'EACCES' || code === 'EPERM' || code === 'ELOOP';
      const missing = code === 'ENOENT' || code === 'ENOTDIR';
      const conflict = code === 'EEXIST';
      const noSpace = code === 'ENOSPC';
      res.status(denied ? 403 : missing ? 404 : conflict ? 409 : noSpace ? 507 : 500).json({
        error: denied
          ? 'Access denied to the requested path.'
          : missing
            ? 'File or folder no longer exists.'
            : conflict
              ? 'Destination file already exists.'
              : noSpace
                ? 'Insufficient disk space for upload.'
                : 'Unable to complete workspace request.',
      });
    }
  };
}

const UPLOAD_ID_RE = /^[a-f0-9-]{36}$/i;

function requestedUploadId(req: Request): string {
  const id = String(req.params.id ?? '');
  if (!UPLOAD_ID_RE.test(id)) {
    throw new AppError('Invalid upload session id.', {
      statusCode: 400,
      code: 'INVALID_UPLOAD_ID',
    });
  }
  return id;
}

function requestedOffset(req: Request): number {
  const raw = req.query.offset;
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    throw new AppError('Invalid chunk offset.', { statusCode: 400, code: 'INVALID_OFFSET' });
  }
  const offset = Number(raw);
  if (!Number.isSafeInteger(offset)) {
    throw new AppError('Invalid chunk offset.', { statusCode: 400, code: 'INVALID_OFFSET' });
  }
  return offset;
}

export type FilesRouterOptions = {
  enabled?: boolean;
  upload?: WorkspaceUpload;
  getToolsOrigin?: () => string | undefined;
};

export function createFilesRouter(
  browser: WorkspaceBrowser,
  enabledOrOptions: boolean | FilesRouterOptions = true,
) {
  const options: FilesRouterOptions =
    typeof enabledOrOptions === 'boolean' ? { enabled: enabledOrOptions } : enabledOrOptions;
  const enabled = options.enabled ?? true;
  const upload = options.upload;
  const sameOrigin = createSameOriginMiddleware(options.getToolsOrigin ?? (() => undefined));

  const router = express.Router();

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!enabled) {
      res.status(501).json({ error: 'Workspace file browser is disabled.' });
      return;
    }
    next();
  });

  router.get(
    '/browse',
    apiAction(async (req, res) => {
      res.json(await browser.list(requestedPath(req)));
    }),
  );

  router.get(
    '/preview',
    apiAction(async (req, res) => {
      res.json(await browser.preview(requestedPath(req)));
    }),
  );

  router.get(
    '/download',
    apiAction(async (req, res) => {
      const { stream, name } = await browser.download(requestedPath(req));
      res.attachment(name);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      await pipeline(stream, res);
    }),
  );

  if (upload) {
    router.post(
      '/upload',
      sameOrigin,
      apiAction(async (req, res) => {
        const body = (req.body ?? {}) as Record<string, unknown>;
        const folder = body.folder === undefined ? '' : body.folder;
        if (typeof folder !== 'string') {
          throw new AppError('Invalid target folder.', { statusCode: 400, code: 'INVALID_FOLDER' });
        }
        const name = body.name;
        const size = body.size;
        if (typeof name !== 'string' || typeof size !== 'number') {
          throw new AppError('File name and numeric size are required.', {
            statusCode: 400,
            code: 'INVALID_UPLOAD_INPUT',
          });
        }
        res.status(201).json(await upload.start({ folder, name, size }));
      }),
    );

    router.put(
      '/upload/:id',
      sameOrigin,
      express.raw({
        type: 'application/octet-stream',
        limit: upload.chunkSize,
        inflate: false,
      }),
      apiAction(async (req, res) => {
        const id = requestedUploadId(req);
        const offset = requestedOffset(req);
        if (!Buffer.isBuffer(req.body)) {
          throw new AppError('Chunk Content-Type must be application/octet-stream.', {
            statusCode: 415,
            code: 'UNSUPPORTED_MEDIA_TYPE',
          });
        }
        res.json(await upload.writeChunk(id, offset, req.body));
      }),
    );

    router.post(
      '/upload/:id/finish',
      sameOrigin,
      apiAction(async (req, res) => {
        const id = requestedUploadId(req);
        res.status(201).json(await upload.finish(id));
      }),
    );

    router.delete(
      '/upload/:id',
      sameOrigin,
      apiAction(async (req, res) => {
        const id = requestedUploadId(req);
        await upload.discard(id);
        res.status(204).end();
      }),
    );
  }

  return router;
}
