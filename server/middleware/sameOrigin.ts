import type { RequestHandler } from 'express';

/**
 * Enforces strict same-origin checks on state-changing POST routes
 * to prevent cross-site request forgery even behind reverse proxies.
 */
export function createSameOriginMiddleware(getExpectedOrigin: () => string | undefined): RequestHandler {
  return (req, res, next) => {
    const origin = req.headers.origin;
    if (!origin) {
      res.status(403).json({
        success: false,
        error: { code: 'TOOLS_FORBIDDEN_ORIGIN', message: 'Origin header is required.' },
      });
      return;
    }

    const host = req.get('host');
    const expectedOrigin = getExpectedOrigin() || (host ? `${req.protocol}://${host}` : '');
    if (!expectedOrigin || origin !== expectedOrigin) {
      res.status(403).json({
        success: false,
        error: { code: 'TOOLS_FORBIDDEN_ORIGIN', message: 'Invalid request origin.' },
      });
      return;
    }

    next();
  };
}
