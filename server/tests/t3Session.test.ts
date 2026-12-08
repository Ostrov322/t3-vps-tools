import express from 'express';
import http from 'node:http';
import { describe, expect, it } from 'vitest';

import { createT3SessionMiddleware } from '../middleware/t3Session.js';

function requestSession(app: express.Application, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: http.IncomingHttpHeaders; body: unknown }>((resolve, reject) => {
    const server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close();
        reject(new Error('Failed to bind'));
        return;
      }
      const req = http.request(
        { hostname: addr.address, port: addr.port, path: '/session', method: 'GET', headers },
        (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c));
          res.on('end', () => {
            server.close();
            resolve({
              status: res.statusCode || 0,
              headers: res.headers,
              body: JSON.parse(Buffer.concat(chunks).toString('utf8')),
            });
          });
        },
      );
      req.on('error', (err) => {
        server.close();
        reject(err);
      });
      req.end();
    });
  });
}

describe('createT3SessionMiddleware', () => {
  const baseConfig = {
    demoMode: false,
    t3UpstreamUrl: 'http://127.0.0.1:3773',
    requiredScope: 'access:write',
    toolsOwner: 't3-operator',
  };

  it('rejects requests without a Cookie header with 401', async () => {
    const app = express();
    app.get('/session', createT3SessionMiddleware(baseConfig), (_req, res) => res.json({ ok: true }));
    const res = await requestSession(app);
    expect(res.status).toBe(401);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  it('rejects unauthenticated upstream sessions with 401', async () => {
    const app = express();
    const fetchStub = async () => new Response(JSON.stringify({ authenticated: false }), { status: 200 });
    app.get('/session', createT3SessionMiddleware(baseConfig, fetchStub), (_req, res) =>
      res.json({ ok: true }),
    );
    const res = await requestSession(app, { Cookie: 't3_sid=abc' });
    expect(res.status).toBe(401);
  });

  it('rejects authenticated sessions missing required scope with 403', async () => {
    const app = express();
    const fetchStub = async () =>
      new Response(JSON.stringify({ authenticated: true, permissions: ['access:read'] }), { status: 200 });
    app.get('/session', createT3SessionMiddleware(baseConfig, fetchStub), (_req, res) =>
      res.json({ ok: true }),
    );
    const res = await requestSession(app, { Cookie: 't3_sid=abc' });
    expect(res.status).toBe(403);
  });

  it('allows valid operator sessions and sets toolsOwner', async () => {
    const app = express();
    const fetchStub = async () =>
      new Response(JSON.stringify({ authenticated: true, scopes: ['access:read', 'access:write'] }), {
        status: 200,
      });
    app.get('/session', createT3SessionMiddleware(baseConfig, fetchStub), (req, res) => {
      res.json({ owner: (req as express.Request & { toolsOwner?: string }).toolsOwner });
    });
    const res = await requestSession(app, { Cookie: 't3_sid=valid' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ owner: 't3-operator' });
  });

  it('returns 503 when upstream T3 server is unreachable', async () => {
    const app = express();
    const fetchStub = async () => {
      throw new Error('ECONNREFUSED');
    };
    app.get('/session', createT3SessionMiddleware(baseConfig, fetchStub), (_req, res) =>
      res.json({ ok: true }),
    );
    const res = await requestSession(app, { Cookie: 't3_sid=abc' });
    expect(res.status).toBe(503);
  });
});
