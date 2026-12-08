import express from 'express';
import type { Request, Response } from 'express';

import type { ToolsRequest } from '../middleware/t3Session.js';
import { createSameOriginMiddleware } from '../middleware/sameOrigin.js';
import {
  type ToolsService,
  validateToolsMutationBody,
} from '../services/helperClient.js';

export const TOOLS_ERROR_CODES = {
  HELPER_UNAVAILABLE: 'TOOLS_HELPER_UNAVAILABLE',
  VALIDATION_ERROR: 'TOOLS_VALIDATION_ERROR',
  OPERATION_CONFLICT: 'TOOLS_OPERATION_CONFLICT',
  OPERATION_REJECTED: 'TOOLS_OPERATION_REJECTED',
  UNAUTHORIZED: 'TOOLS_UNAUTHORIZED',
  FORBIDDEN_ORIGIN: 'TOOLS_FORBIDDEN_ORIGIN',
  REQUEST_TOO_LARGE: 'TOOLS_REQUEST_TOO_LARGE',
  FEATURE_DISABLED: 'TOOLS_FEATURE_DISABLED',
} as const;

type CreateToolsRouterOptions = {
  toolsService: ToolsService;
  getToolsOrigin?: () => string | undefined;
  hostsEnabled?: boolean;
  vpnEnabled?: boolean;
};

function sendError(
  res: Response,
  statusCode: number,
  code: string,
  message: string,
  details?: unknown,
): void {
  res.status(statusCode).json({
    success: false,
    error: { code, message, details },
  });
}

function requireOwner(req: Request, res: Response): string | null {
  const owner = (req as ToolsRequest).toolsOwner;
  if (!owner) {
    sendError(res, 401, TOOLS_ERROR_CODES.UNAUTHORIZED, 'Authenticated user required.');
    return null;
  }
  return owner;
}

function readString(body: Record<string, unknown>, key: string): string | undefined {
  const value = body[key];
  return typeof value === 'string' ? value : undefined;
}

function validateMutationBody(req: Request, res: Response): boolean {
  try {
    validateToolsMutationBody(req);
    return true;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Invalid request body';
    const tooLarge = message.includes('too large');
    sendError(
      res,
      tooLarge ? 413 : 400,
      tooLarge ? TOOLS_ERROR_CODES.REQUEST_TOO_LARGE : TOOLS_ERROR_CODES.VALIDATION_ERROR,
      message,
    );
    return false;
  }
}

function isValidVpnLogin(body: Record<string, unknown>): { username: string; password: string } | null {
  const username = readString(body, 'username')?.trim();
  const password = readString(body, 'password');
  if (
    !username ||
    username.length > 128 ||
    !password ||
    password.length > 4096 ||
    /[\r\n\x00]/.test(password) ||
    /[\x00-\x1f]/.test(username)
  ) {
    return null;
  }
  return { username, password };
}

function isValidHostsEdit(body: Record<string, unknown>): { content: string; expectedVersion: string } | null {
  const content = readString(body, 'content');
  const expectedVersion = readString(body, 'expectedVersion');
  if (content === undefined || !expectedVersion || !/^[a-f0-9]{64}$/.test(expectedVersion)) {
    return null;
  }
  return { content, expectedVersion };
}

function isValidRollback(body: Record<string, unknown>): { backupId: string; expectedVersion: string } | null {
  const backupId = readString(body, 'backupId');
  const expectedVersion = readString(body, 'expectedVersion');
  if (!backupId || !/^[a-f0-9]{32}$/.test(backupId) || !expectedVersion || !/^[a-f0-9]{64}$/.test(expectedVersion)) {
    return null;
  }
  return { backupId, expectedVersion };
}

function getErrorStatusCode(error: unknown): number | undefined {
  if (error && typeof error === 'object' && 'statusCode' in error) {
    const value = Number((error as { statusCode?: unknown }).statusCode);
    return Number.isFinite(value) ? value : undefined;
  }
  return undefined;
}

async function handleHelperResponse<T>(res: Response, fn: () => Promise<T>): Promise<void> {
  try {
    const result = await fn();
    res.json({ success: true, data: result });
  } catch (error) {
    const statusCode = getErrorStatusCode(error);
    const message = error instanceof Error ? error.message : 'Helper error';

    if (statusCode === 501) {
      sendError(res, 501, TOOLS_ERROR_CODES.FEATURE_DISABLED, message);
      return;
    }
    if (statusCode && [401, 403, 404, 429].includes(statusCode)) {
      sendError(res, statusCode, TOOLS_ERROR_CODES.OPERATION_REJECTED, message);
      return;
    }
    if (statusCode === 409) {
      sendError(res, 409, TOOLS_ERROR_CODES.OPERATION_CONFLICT, message);
      return;
    }
    if (statusCode === 400) {
      sendError(res, 400, TOOLS_ERROR_CODES.VALIDATION_ERROR, message);
      return;
    }
    sendError(
      res,
      503,
      TOOLS_ERROR_CODES.HELPER_UNAVAILABLE,
      statusCode === 503 ? message : 'Helper unavailable. Please try again later.',
    );
  }
}

export function createToolsRouter(options: CreateToolsRouterOptions) {
  const router = express.Router();
  const sameOrigin = createSameOriginMiddleware(options.getToolsOrigin ?? (() => undefined));
  const hostsEnabled = options.hostsEnabled ?? true;
  const vpnEnabled = options.vpnEnabled ?? true;

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/vpn/status', async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    if (!vpnEnabled) {
      res.json({
        success: true,
        data: {
          enabled: false,
          state: 'disabled',
          operationId: null,
          message: 'VPN integration is disabled',
          updatedAt: new Date().toISOString(),
          connected: false,
        },
      });
      return;
    }
    await handleHelperResponse(res, () => options.toolsService.getVpnStatus(owner));
  });

  router.post('/vpn/login', sameOrigin, async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    if (!vpnEnabled) {
      sendError(res, 501, TOOLS_ERROR_CODES.FEATURE_DISABLED, 'VPN integration is disabled.');
      return;
    }
    if (!validateMutationBody(req, res)) return;
    const input = isValidVpnLogin(req.body as Record<string, unknown>);
    if (!input) {
      sendError(res, 400, TOOLS_ERROR_CODES.VALIDATION_ERROR, 'Username and password are required.');
      return;
    }
    await handleHelperResponse(res, () => options.toolsService.startVpnLogin(owner, input));
  });

  router.post('/vpn/cancel', sameOrigin, async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    if (!vpnEnabled) {
      sendError(res, 501, TOOLS_ERROR_CODES.FEATURE_DISABLED, 'VPN integration is disabled.');
      return;
    }
    if (!validateMutationBody(req, res)) return;
    const operationId = readString(req.body as Record<string, unknown>, 'operationId');
    if (!operationId || operationId.length > 128) {
      sendError(res, 400, TOOLS_ERROR_CODES.VALIDATION_ERROR, 'operationId is required.');
      return;
    }
    await handleHelperResponse(res, () => options.toolsService.cancelVpnLogin(owner, operationId));
  });

  router.post('/vpn/disconnect', sameOrigin, async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    if (!vpnEnabled) {
      sendError(res, 501, TOOLS_ERROR_CODES.FEATURE_DISABLED, 'VPN integration is disabled.');
      return;
    }
    if (!validateMutationBody(req, res)) return;
    await handleHelperResponse(res, () => options.toolsService.disconnectVpn(owner));
  });

  router.get('/hosts', async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    if (!hostsEnabled) {
      sendError(res, 501, TOOLS_ERROR_CODES.FEATURE_DISABLED, 'Hosts editor is disabled.');
      return;
    }
    await handleHelperResponse(res, () => options.toolsService.getHosts(owner));
  });

  router.post('/hosts/preview', sameOrigin, async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    if (!hostsEnabled) {
      sendError(res, 501, TOOLS_ERROR_CODES.FEATURE_DISABLED, 'Hosts editor is disabled.');
      return;
    }
    if (!validateMutationBody(req, res)) return;
    const input = isValidHostsEdit(req.body as Record<string, unknown>);
    if (!input) {
      sendError(res, 400, TOOLS_ERROR_CODES.VALIDATION_ERROR, 'content and expectedVersion are required.');
      return;
    }
    await handleHelperResponse(res, () => options.toolsService.previewHosts(owner, input));
  });

  router.post('/hosts/apply', sameOrigin, async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    if (!hostsEnabled) {
      sendError(res, 501, TOOLS_ERROR_CODES.FEATURE_DISABLED, 'Hosts editor is disabled.');
      return;
    }
    if (!validateMutationBody(req, res)) return;
    const input = isValidHostsEdit(req.body as Record<string, unknown>);
    if (!input) {
      sendError(res, 400, TOOLS_ERROR_CODES.VALIDATION_ERROR, 'content and expectedVersion are required.');
      return;
    }
    await handleHelperResponse(res, () => options.toolsService.applyHosts(owner, input));
  });

  router.post('/hosts/rollback', sameOrigin, async (req, res) => {
    const owner = requireOwner(req, res);
    if (!owner) return;
    if (!hostsEnabled) {
      sendError(res, 501, TOOLS_ERROR_CODES.FEATURE_DISABLED, 'Hosts editor is disabled.');
      return;
    }
    if (!validateMutationBody(req, res)) return;
    const input = isValidRollback(req.body as Record<string, unknown>);
    if (!input) {
      sendError(res, 400, TOOLS_ERROR_CODES.VALIDATION_ERROR, 'backupId and expectedVersion are required.');
      return;
    }
    await handleHelperResponse(res, () => options.toolsService.rollbackHosts(owner, input));
  });

  return router;
}
