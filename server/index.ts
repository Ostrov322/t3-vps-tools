import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import express from 'express';

import type { ToolsCapabilities } from '../shared/types.js';
import type { AppConfig } from './config.js';
import { createT3SessionMiddleware } from './middleware/t3Session.js';
import { createFilesRouter } from './routes/files.routes.js';
import { createToolsRouter } from './routes/tools.routes.js';
import {
  createDemoToolsService,
  createToolsService,
  type ToolsService,
} from './services/helperClient.js';
import { createWorkspaceBrowser, type WorkspaceBrowser } from './services/workspaceBrowser.js';
import { createWorkspaceUpload, type WorkspaceUpload } from './services/workspaceUpload.js';

export type CreateAppOverrides = {
  toolsService?: ToolsService;
  workspaceBrowser?: WorkspaceBrowser;
  workspaceUpload?: WorkspaceUpload;
  fetchImpl?: typeof fetch;
  webDistDir?: string;
};

function resolveDefaultWebDistDir(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../web'),
    path.resolve(currentDir, '../dist/web'),
    path.resolve(process.cwd(), 'dist/web'),
  ];
  return candidates.find((candidate) => fs.existsSync(path.join(candidate, 'index.html'))) || candidates[2];
}

export function createApp(config: AppConfig, overrides: CreateAppOverrides = {}) {
  const app = express();
  app.set('trust proxy', 1);

  const toolsService =
    overrides.toolsService ??
    (config.demoMode
      ? createDemoToolsService(config.vpnEnabled)
      : createToolsService({ socketPath: config.socketPath }));

  const workspaceBrowser = overrides.workspaceBrowser ?? createWorkspaceBrowser(config.workspaceRoot);
  const workspaceUpload =
    overrides.workspaceUpload ??
    createWorkspaceUpload(config.workspaceRoot, { stagingDir: config.uploadStagingDir });
  const t3Session = createT3SessionMiddleware(config, overrides.fetchImpl);

  app.use('/tools/api', express.json({ limit: '256kb' }));

  app.get('/tools/api/health', (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ok: true, demoMode: config.demoMode });
  });

  app.get('/tools/api/session', t3Session, (_req, res) => {
    res.json({ authenticated: true });
  });

  app.get('/tools/api/capabilities', t3Session, (_req, res) => {
    const capabilities: ToolsCapabilities = {
      demoMode: config.demoMode,
      files: {
        enabled: config.filesEnabled,
        rootLabel: config.demoMode ? 'Demo Workspace' : path.basename(config.workspaceRoot) || 'Workspace',
      },
      browser: {
        enabled: config.browserEnabled,
        checkUrl: config.browserCheckUrl,
        embedUrl: config.browserEmbedUrl,
      },
      hosts: {
        enabled: config.hostsEnabled,
      },
      vpn: {
        enabled: config.vpnEnabled,
        label: config.vpnLabel,
      },
    };
    res.json(capabilities);
  });

  app.use(
    '/tools/api/files',
    t3Session,
    createFilesRouter(workspaceBrowser, {
      enabled: config.filesEnabled,
      upload: workspaceUpload,
      getToolsOrigin: () => config.toolsOrigin,
    }),
  );
  app.use(
    '/tools/api',
    t3Session,
    createToolsRouter({
      toolsService,
      getToolsOrigin: () => config.toolsOrigin,
      hostsEnabled: config.hostsEnabled,
      vpnEnabled: config.vpnEnabled,
    }),
  );

  // Return JSON 413 for oversized payloads hitting the /tools/api body parser.
  app.use(
    '/tools/api',
    (
      err: unknown,
      _req: express.Request,
      res: express.Response,
      next: express.NextFunction,
    ) => {
      if (err && typeof err === 'object' && 'status' in err && Number((err as { status?: number }).status) === 413) {
        res.status(413).json({
          success: false,
          error: { code: 'TOOLS_REQUEST_TOO_LARGE', message: 'Request body too large' },
        });
        return;
      }
      next(err);
    },
  );

  const webDistDir = overrides.webDistDir ?? resolveDefaultWebDistDir();
  const indexHtmlPath = path.join(webDistDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    const assetsDir = path.join(webDistDir, 'assets');
    if (fs.existsSync(assetsDir)) {
      app.use(
        '/tools/assets',
        express.static(assetsDir, {
          immutable: true,
          maxAge: '365d',
        }),
      );
    }

    app.get(['/tools', '/tools/'], (req, res) => {
      if (req.path === '/tools') {
        res.redirect(308, '/tools/');
        return;
      }
      res.setHeader('Cache-Control', 'no-store');
      res.sendFile(indexHtmlPath);
    });

    if (config.demoMode) {
      app.get('/', (_req, res) => {
        res.redirect(302, '/tools/');
      });
    }
  }

  return app;
}
