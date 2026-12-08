import type { Request, RequestHandler } from 'express';

import type { AppConfig } from '../config.js';

type T3SessionPayload = {
  authenticated?: boolean;
  permissions?: unknown;
  scopes?: unknown;
};

export type ToolsRequest = Request & {
  toolsOwner?: string;
};

/**
 * Verifies the caller's T3 Code browser session via the local T3 server
 * and enforces the required administrative scope before mounting tools routes.
 */
export function createT3SessionMiddleware(
  config: Pick<AppConfig, 'demoMode' | 't3UpstreamUrl' | 'requiredScope' | 'toolsOwner'>,
  fetchImpl: typeof fetch = fetch,
): RequestHandler {
  return async (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');

    if (config.demoMode) {
      (req as ToolsRequest).toolsOwner = 'demo-user';
      next();
      return;
    }

    const cookie = req.headers.cookie;
    if (!cookie) {
      res.status(401).json({
        success: false,
        error: { code: 'TOOLS_UNAUTHORIZED', message: 'Open T3 Code and sign in first.' },
      });
      return;
    }

    try {
      const response = await fetchImpl(`${config.t3UpstreamUrl}/api/auth/session`, {
        headers: { cookie },
        redirect: 'error',
        signal: AbortSignal.timeout(2500),
      });

      if (!response.ok) {
        throw new Error(`T3 session endpoint returned ${response.status}`);
      }

      const session = (await response.json()) as T3SessionPayload;
      if (session.authenticated !== true) {
        res.status(401).json({
          success: false,
          error: { code: 'TOOLS_UNAUTHORIZED', message: 'Open T3 Code and sign in first.' },
        });
        return;
      }

      const scopes = session.permissions ?? session.scopes;
      if (!Array.isArray(scopes) || !scopes.includes(config.requiredScope)) {
        res.status(403).json({
          success: false,
          error: { code: 'TOOLS_FORBIDDEN', message: 'This T3 Code session lacks VPS tools access.' },
        });
        return;
      }

      (req as ToolsRequest).toolsOwner = config.toolsOwner;
      next();
    } catch {
      res.status(503).json({
        success: false,
        error: {
          code: 'TOOLS_SESSION_UNAVAILABLE',
          message: 'Unable to verify T3 Code session. Please try again.',
        },
      });
    }
  };
}
