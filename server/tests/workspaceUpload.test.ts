import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import express from 'express';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createFilesRouter } from '../routes/files.routes.js';
import { createWorkspaceBrowser } from '../services/workspaceBrowser.js';
import { createWorkspaceUpload, type WorkspaceUpload } from '../services/workspaceUpload.js';

type StartedServer = {
  baseUrl: string;
  close: () => Promise<void>;
};

async function startTestServer(app: express.Application): Promise<StartedServer> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Failed to bind test server'));
        return;
      }
      resolve({
        baseUrl: `http://${address.address}:${address.port}`,
        close: () =>
          new Promise<void>((resClose) => {
            server.close(() => resClose());
          }),
      });
    });
    server.on('error', reject);
  });
}

describe('workspaceUpload service & routes', () => {
  let rootDir: string;
  let stagingDir: string;
  let outsideDir: string;
  let upload: WorkspaceUpload | null = null;
  let server: StartedServer | null = null;

  beforeEach(async () => {
    rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 't3-upload-root-'));
    stagingDir = await fs.mkdtemp(path.join(os.tmpdir(), 't3-upload-stage-'));
    outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), 't3-upload-out-'));
    await fs.mkdir(path.join(rootDir, 'sub', 'nested'), { recursive: true });
    await fs.mkdir(path.join(outsideDir, 'inner'), { recursive: true });
    await fs.symlink(outsideDir, path.join(rootDir, 'escape-dir'));
  });

  afterEach(async () => {
    if (server) {
      await server.close();
      server = null;
    }
    if (upload) {
      await upload.dispose();
      upload = null;
    }
    await fs.rm(rootDir, { recursive: true, force: true });
    await fs.rm(stagingDir, { recursive: true, force: true });
    await fs.rm(outsideDir, { recursive: true, force: true });
  });

  function mountServer(opts: Parameters<typeof createWorkspaceUpload>[1] = {}) {
    upload = createWorkspaceUpload(rootDir, {
      stagingDir,
      diskReserveBytes: 1024,
      chunkSize: 64,
      maxFileBytes: 512,
      maxConcurrent: 2,
      ...opts,
    });
    const browser = createWorkspaceBrowser(rootDir);
    const app = express();
    app.use('/tools/api/files', express.json({ limit: '256kb' }));
    app.use('/tools/api/files', createFilesRouter(browser, { enabled: true, upload }));
    return app;
  }

  it('uploads multi-chunk and zero-byte files atomically into root and nested folders', async () => {
    server = await startTestServer(mountServer({ chunkSize: 16 }));
    const origin = server.baseUrl;

    const payload = Buffer.from('0123456789abcdef-SECOND-CHUNK-end!', 'utf8');
    const startRes = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ folder: 'sub/nested', name: 'artifact.bin', size: payload.length }),
    });
    expect(startRes.status).toBe(201);
    const { id, chunkSize, offset } = (await startRes.json()) as {
      id: string;
      chunkSize: number;
      offset: number;
    };
    expect(chunkSize).toBe(16);
    expect(offset).toBe(0);

    // Send chunks sequentially
    let cursor = 0;
    while (cursor < payload.length) {
      const slice = payload.subarray(cursor, Math.min(cursor + chunkSize, payload.length));
      const putRes = await fetch(`${origin}/tools/api/files/upload/${id}?offset=${cursor}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', Origin: origin },
        body: slice,
      });
      expect(putRes.status).toBe(200);
      const putBody = (await putRes.json()) as { offset: number };
      cursor = putBody.offset;
    }

    const finishRes = await fetch(`${origin}/tools/api/files/upload/${id}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: '{}',
    });
    expect(finishRes.status).toBe(201);
    const finished = (await finishRes.json()) as { path: string; size: number };
    expect(finished).toEqual({ path: 'sub/nested/artifact.bin', size: payload.length });

    const written = await fs.readFile(path.join(rootDir, 'sub', 'nested', 'artifact.bin'));
    expect(written.equals(payload)).toBe(true);
    expect(await fs.readdir(stagingDir)).toEqual([]);

    // Zero-byte file
    const emptyStart = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ folder: '', name: 'empty.txt', size: 0 }),
    });
    expect(emptyStart.status).toBe(201);
    const emptySession = (await emptyStart.json()) as { id: string };
    const emptyFinish = await fetch(`${origin}/tools/api/files/upload/${emptySession.id}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: '{}',
    });
    expect(emptyFinish.status).toBe(201);
    expect((await fs.stat(path.join(rootDir, 'empty.txt'))).size).toBe(0);
  });

  it('enforces same-origin protection across all upload endpoints', async () => {
    server = await startTestServer(mountServer());
    const origin = server.baseUrl;

    const noOriginStart = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ folder: '', name: 'x.txt', size: 1 }),
    });
    expect(noOriginStart.status).toBe(403);

    const evilOriginStart = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ folder: '', name: 'x.txt', size: 1 }),
    });
    expect(evilOriginStart.status).toBe(403);

    const evilPut = await fetch(
      `${origin}/tools/api/files/upload/00000000-0000-0000-0000-000000000000?offset=0`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/octet-stream', Origin: 'https://evil.example' },
        body: Buffer.from('abc'),
      },
    );
    expect(evilPut.status).toBe(403);
  });

  it('blocks path traversal, bad filenames, escaping symlinks, and overwrites (including race)', async () => {
    await fs.writeFile(path.join(rootDir, 'existing.txt'), 'already here');
    server = await startTestServer(mountServer());
    const origin = server.baseUrl;

    const cases = [
      { folder: '../outside', name: 'a.txt', size: 1, expectedStatuses: [403] },
      { folder: '/etc', name: 'a.txt', size: 1, expectedStatuses: [403] },
      { folder: 'escape-dir', name: 'pwn.txt', size: 1, expectedStatuses: [403, 404] },
      { folder: 'escape-dir/inner', name: 'pwn.txt', size: 1, expectedStatuses: [403] },
      { folder: '', name: '../pwn.txt', size: 1, expectedStatuses: [400] },
      { folder: '', name: 'a/b.txt', size: 1, expectedStatuses: [400] },
      { folder: '', name: '..', size: 1, expectedStatuses: [400] },
      { folder: '', name: '', size: 1, expectedStatuses: [400] },
      { folder: '', name: 'existing.txt', size: 1, expectedStatuses: [409] },
      { folder: '', name: 'huge.bin', size: 1024, expectedStatuses: [413] },
    ];

    for (const testCase of cases) {
      const res = await fetch(`${origin}/tools/api/files/upload`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: origin },
        body: JSON.stringify(testCase),
      });
      expect(testCase.expectedStatuses).toContain(res.status);
    }

    // Destination race between start() and finish() -> 409 & clean staging
    const raceStart = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ folder: '', name: 'raced.txt', size: 4 }),
    });
    expect(raceStart.status).toBe(201);
    const { id } = (await raceStart.json()) as { id: string };

    const racePut = await fetch(`${origin}/tools/api/files/upload/${id}?offset=0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', Origin: origin },
      body: Buffer.from('test'),
    });
    expect(racePut.status).toBe(200);

    await fs.writeFile(path.join(rootDir, 'raced.txt'), 'winner');

    const raceFinish = await fetch(`${origin}/tools/api/files/upload/${id}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: '{}',
    });
    expect(raceFinish.status).toBe(409);
    expect(await fs.readFile(path.join(rootDir, 'raced.txt'), 'utf8')).toBe('winner');
    expect(await fs.readdir(stagingDir)).toEqual([]);
  });

  it('supports idempotent identical chunk retries, rejects mismatched offsets or incomplete finish', async () => {
    server = await startTestServer(mountServer({ chunkSize: 16 }));
    const origin = server.baseUrl;

    const startRes = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ folder: '', name: 'retry.txt', size: 10 }),
    });
    const { id } = (await startRes.json()) as { id: string };

    // Wrong Content-Type
    const wrongType = await fetch(`${origin}/tools/api/files/upload/${id}?offset=0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'text/plain', Origin: origin },
      body: 'hello',
    });
    expect(wrongType.status).toBe(415);

    // First chunk [0..5)
    const firstChunk = Buffer.from('hello');
    const ok1 = await fetch(`${origin}/tools/api/files/upload/${id}?offset=0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', Origin: origin },
      body: firstChunk,
    });
    expect(ok1.status).toBe(200);
    expect(await ok1.json()).toEqual({ offset: 5 });

    // Idempotent retry of [0..5) with identical bytes succeeds without duplicating data
    const retrySame = await fetch(`${origin}/tools/api/files/upload/${id}?offset=0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', Origin: origin },
      body: firstChunk,
    });
    expect(retrySame.status).toBe(200);
    expect(await retrySame.json()).toEqual({ offset: 5 });

    // Conflicting retry with different bytes fails with 409
    const retryDifferent = await fetch(`${origin}/tools/api/files/upload/${id}?offset=0`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', Origin: origin },
      body: Buffer.from('Hxllo'),
    });
    expect(retryDifferent.status).toBe(409);

    // Wrong offset fails with 409
    const badOffset = await fetch(`${origin}/tools/api/files/upload/${id}?offset=9`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', Origin: origin },
      body: Buffer.from('x'),
    });
    expect(badOffset.status).toBe(409);

    // Incomplete finish fails with 400 but preserves session so upload can complete
    const prematureFinish = await fetch(`${origin}/tools/api/files/upload/${id}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: '{}',
    });
    expect(prematureFinish.status).toBe(400);

    // Finish remaining [5..10)
    const ok2 = await fetch(`${origin}/tools/api/files/upload/${id}?offset=5`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/octet-stream', Origin: origin },
      body: Buffer.from('world'),
    });
    expect(ok2.status).toBe(200);

    const complete = await fetch(`${origin}/tools/api/files/upload/${id}/finish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: '{}',
    });
    expect(complete.status).toBe(201);
    expect(await fs.readFile(path.join(rootDir, 'retry.txt'), 'utf8')).toBe('helloworld');
  });

  it('enforces disk reserve, concurrency limits, and discard cleanup', async () => {
    // Low reserve allows starting, excessive reserve triggers 507
    server = await startTestServer(mountServer({ maxConcurrent: 1, diskReserveBytes: 1024 }));
    const origin = server.baseUrl;

    const s1 = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ folder: '', name: 'one.txt', size: 10 }),
    });
    expect(s1.status).toBe(201);
    const { id: id1 } = (await s1.json()) as { id: string };
    expect((await fs.readdir(stagingDir)).length).toBe(1);

    // Second concurrent upload rejected with 429
    const s2 = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ folder: '', name: 'two.txt', size: 10 }),
    });
    expect(s2.status).toBe(429);

    // Cancel frees slot & removes staging file
    const del = await fetch(`${origin}/tools/api/files/upload/${id1}`, {
      method: 'DELETE',
      headers: { Origin: origin },
    });
    expect(del.status).toBe(204);
    expect(await fs.readdir(stagingDir)).toEqual([]);

    const s3 = await fetch(`${origin}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: origin },
      body: JSON.stringify({ folder: '', name: 'three.txt', size: 10 }),
    });
    expect(s3.status).toBe(201);
    await server.close();
    server = null;
    await upload?.dispose();

    // Impossible disk reserve rejects with 507 ENOSPC
    const lowDiskApp = mountServer({ diskReserveBytes: Number.MAX_SAFE_INTEGER });
    server = await startTestServer(lowDiskApp);
    const enospc = await fetch(`${server.baseUrl}/tools/api/files/upload`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: server.baseUrl },
      body: JSON.stringify({ folder: '', name: 'nospace.txt', size: 10 }),
    });
    expect(enospc.status).toBe(507);
  });
});
