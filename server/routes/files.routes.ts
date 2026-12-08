import { pipeline } from 'node:stream/promises';

import express from 'express';
import type { Request, Response } from 'express';

import { AppError } from '../errors.js';
import type { WorkspaceBrowser } from '../services/workspaceBrowser.js';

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
      res.status(denied ? 403 : missing ? 404 : 500).json({
        error: denied
          ? 'Access denied to the requested path.'
          : missing
            ? 'File or folder no longer exists.'
            : 'Unable to read workspace entry.',
      });
    }
  };
}

export function createFilesRouter(browser: WorkspaceBrowser, enabled = true) {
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

  return router;
}
