import http from 'node:http';
import express from 'express';
import { describe, expect, it, vi } from 'vitest';

import { TOOLS_ERROR_CODES, createToolsRouter } from '../routes/tools.routes.js';
import { createDemoToolsService, type ToolsService } from '../services/helperClient.js';

function createTestApp(
  service: ToolsService,
  options: { owner?: string; toolsOrigin?: string; vpnEnabled?: boolean; hostsEnabled?: boolean } = {},
) {
  const app = express();
  app.use((req, _res, next) => {
    if (options.owner !== '') {
      (req as express.Request & { toolsOwner?: string }).toolsOwner = options.owner ?? '42';
    }
    next();
  });
  app.use(express.json({ limit: '50mb' }));
  app.use(
    '/tools/api',
    createToolsRouter({
      toolsService: service,
      getToolsOrigin: () => options.toolsOrigin,
      vpnEnabled: options.vpnEnabled ?? true,
      hostsEnabled: options.hostsEnabled ?? true,
    }),
  );
  return app;
}

function requestJson(
  app: express.Application,
  options: { method: string; path: string; headers?: Record<string, string>; body?: unknown },
): Promise<{ status: number; body: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Failed to bind test server'));
        return;
      }
      const payload = options.body !== undefined ? JSON.stringify(options.body) : undefined;
      const req = http.request(
        {
          hostname: address.address,
          port: address.port,
          path: options.path,
          method: options.method,
          headers: {
            ...(payload
              ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) }
              : {}),
            ...options.headers,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (chunk) => chunks.push(chunk));
          res.on('end', () => {
            server.close();
            resolve({
              status: res.statusCode || 0,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
            });
          });
        },
      );
      req.on('error', (err) => {
        server.close();
        reject(err);
      });
      if (payload !== undefined) req.write(payload);
      req.end();
    });
  });
}

describe('tools routes', () => {
  it('requires an authenticated toolsOwner', async () => {
    const app = createTestApp(createDemoToolsService(), { owner: '' });
    const res = await requestJson(app, { method: 'GET', path: '/tools/api/vpn/status' });
    expect(res.status).toBe(401);
    expect(res.body.success).toBe(false);
  });

  it('rejects cross-origin POST mutations', async () => {
    const app = createTestApp(createDemoToolsService());
    const res = await requestJson(app, {
      method: 'POST',
      path: '/tools/api/vpn/login',
      headers: { Origin: 'https://evil.example', Host: 'localhost' },
      body: { username: 'alice', password: 'secret' },
    });
    expect(res.status).toBe(403);
    expect((res.body.error as { code: string }).code).toBe(TOOLS_ERROR_CODES.FORBIDDEN_ORIGIN);
  });

  it('accepts configured public T3_TOOLS_ORIGIN behind reverse proxy', async () => {
    const service = createDemoToolsService();
    const spy = vi.spyOn(service, 'startVpnLogin');
    const app = createTestApp(service, { toolsOrigin: 'https://t3.example.com' });

    const ok = await requestJson(app, {
      method: 'POST',
      path: '/tools/api/vpn/login',
      headers: { Origin: 'https://t3.example.com', Host: 'localhost' },
      body: { username: 'alice', password: 'test-only-password' },
    });
    expect(ok.status).toBe(200);
    expect(spy).toHaveBeenCalledWith('42', { username: 'alice', password: 'test-only-password' });

    const foreign = await requestJson(app, {
      method: 'POST',
      path: '/tools/api/vpn/login',
      headers: { Origin: 'https://other.example', Host: 'localhost' },
      body: { username: 'alice', password: 'test-only-password' },
    });
    expect(foreign.status).toBe(403);
  });

  it('rejects oversized payloads with 413', async () => {
    const app = createTestApp(createDemoToolsService());
    const res = await requestJson(app, {
      method: 'POST',
      path: '/tools/api/vpn/login',
      headers: { Origin: 'http://localhost', Host: 'localhost' },
      body: { username: 'alice', password: 'x'.repeat(300 * 1024) },
    });
    expect(res.status).toBe(413);
    expect((res.body.error as { code: string }).code).toBe(TOOLS_ERROR_CODES.REQUEST_TOO_LARGE);
  });

  it('validates login and rollback input formats with 400', async () => {
    const app = createTestApp(createDemoToolsService());
    const loginRes = await requestJson(app, {
      method: 'POST',
      path: '/tools/api/vpn/login',
      headers: { Origin: 'http://localhost', Host: 'localhost' },
      body: { username: '', password: '' },
    });
    expect(loginRes.status).toBe(400);

    const rollbackRes = await requestJson(app, {
      method: 'POST',
      path: '/tools/api/hosts/rollback',
      headers: { Origin: 'http://localhost', Host: 'localhost' },
      body: { backupId: '../etc/passwd', expectedVersion: 'invalid' },
    });
    expect(rollbackRes.status).toBe(400);
  });

  it('forwards 429 rate limits and 503 helper unavailability cleanly', async () => {
    const service = createDemoToolsService();
    vi.spyOn(service, 'startVpnLogin').mockRejectedValueOnce(
      Object.assign(new Error('Wait before retry'), { statusCode: 429 }),
    );
    vi.spyOn(service, 'getHosts').mockRejectedValueOnce(new Error('Helper unavailable'));

    const app = createTestApp(service);
    const rateLimited = await requestJson(app, {
      method: 'POST',
      path: '/tools/api/vpn/login',
      headers: { Origin: 'http://localhost', Host: 'localhost' },
      body: { username: 'alice', password: 'secret' },
    });
    expect(rateLimited.status).toBe(429);

    const unavailable = await requestJson(app, { method: 'GET', path: '/tools/api/hosts' });
    expect(unavailable.status).toBe(503);
    expect((unavailable.body.error as { code: string }).code).toBe(TOOLS_ERROR_CODES.HELPER_UNAVAILABLE);
  });

  it('returns disabled status and 501 when VPN is disabled', async () => {
    const app = createTestApp(createDemoToolsService(false), { vpnEnabled: false });
    const statusRes = await requestJson(app, { method: 'GET', path: '/tools/api/vpn/status' });
    expect(statusRes.status).toBe(200);
    expect((statusRes.body.data as { state: string }).state).toBe('disabled');

    const loginRes = await requestJson(app, {
      method: 'POST',
      path: '/tools/api/vpn/login',
      headers: { Origin: 'http://localhost', Host: 'localhost' },
      body: { username: 'alice', password: 'secret' },
    });
    expect(loginRes.status).toBe(501);
  });
});
