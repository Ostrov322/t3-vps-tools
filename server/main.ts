import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { isLoopbackHost, loadConfig } from './config.js';
import { createApp } from './index.js';

async function prepareDemoWorkspace(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 't3-vps-tools-demo-'));
  await fs.mkdir(path.join(root, 'sample-api/src'), { recursive: true });
  await fs.mkdir(path.join(root, 'infra'), { recursive: true });

  await fs.writeFile(
    path.join(root, 'README.md'),
    '# Demo Workspace\n\nThis ephemeral directory is created automatically when running `DEMO_MODE=true`.\nYou can browse directories, preview UTF-8 files, and download files safely.\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(root, 'sample-api/src/app.ts'),
    'export function health() {\n  return { ok: true, service: "demo-api" };\n}\n',
    'utf8',
  );
  await fs.writeFile(
    path.join(root, 'infra/compose.yml'),
    'services:\n  api:\n    image: node:22-alpine\n    ports:\n      - "127.0.0.1:4000:4000"\n',
    'utf8',
  );

  return root;
}

async function main() {
  const config = loadConfig();

  if (config.demoMode && !isLoopbackHost(config.host)) {
    console.error(
      `Refusing to start DEMO_MODE=true on non-loopback host "${config.host}". Use 127.0.0.1 or ::1.`,
    );
    process.exit(1);
  }

  let demoWorkspaceDir: string | null = null;
  let demoStagingDir: string | null = null;
  if (config.demoMode && !process.env.WORKSPACE_ROOT?.trim()) {
    demoWorkspaceDir = await prepareDemoWorkspace();
    config.workspaceRoot = demoWorkspaceDir;
    if (!process.env.UPLOAD_STAGING_DIR?.trim()) {
      demoStagingDir = `${demoWorkspaceDir}-uploads`;
      await fs.mkdir(demoStagingDir, { recursive: true });
      config.uploadStagingDir = demoStagingDir;
    }
  }

  const app = createApp(config);
  const server = app.listen(config.port, config.host, () => {
    const modeLabel = config.demoMode ? ' [DEMO_MODE]' : '';
    console.log(`t3-vps-tools listening on http://${config.host}:${config.port}/tools/${modeLabel}`);
  });

  const shutdown = async () => {
    server.close();
    if (demoWorkspaceDir) {
      await fs.rm(demoWorkspaceDir, { recursive: true, force: true }).catch(() => {});
    }
    if (demoStagingDir) {
      await fs.rm(demoStagingDir, { recursive: true, force: true }).catch(() => {});
    }
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown());
  process.on('SIGTERM', () => void shutdown());
}

void main();
