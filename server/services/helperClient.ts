import crypto from 'node:crypto';
import http from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';

import type {
  HostsApplyResult,
  HostsContent,
  HostsEditInput,
  HostsPreviewResult,
  HostsRollbackInput,
  VpnLoginInput,
  VpnStatus,
} from '../../shared/types.js';

export const TOOLS_JSON_LIMIT_BYTES = 256 * 1024;
const HELPER_REQUEST_TIMEOUT_MS = 5000;

export class ToolsHelperError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ToolsHelperError';
  }
}

export class ToolsHelperResponseError extends Error {
  readonly statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'ToolsHelperResponseError';
    this.statusCode = statusCode;
  }
}

export type ToolsHelperClient = {
  request<T>(params: {
    method: string;
    path: string;
    owner: string;
    body?: unknown;
  }): Promise<{ status: number; body: T }>;
};

export type ToolsService = {
  getVpnStatus(owner: string): Promise<VpnStatus>;
  startVpnLogin(owner: string, input: VpnLoginInput): Promise<VpnStatus>;
  cancelVpnLogin(owner: string, operationId: string): Promise<VpnStatus>;
  disconnectVpn(owner: string): Promise<VpnStatus>;
  getHosts(owner: string): Promise<HostsContent>;
  previewHosts(owner: string, input: HostsEditInput): Promise<HostsPreviewResult>;
  applyHosts(owner: string, input: HostsEditInput): Promise<HostsApplyResult>;
  rollbackHosts(owner: string, input: HostsRollbackInput): Promise<HostsApplyResult>;
};

function readResponseBody(response: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    response.on('data', (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > 1024 * 1024) {
        response.destroy();
        reject(new ToolsHelperError('Helper response too large'));
        return;
      }
      chunks.push(chunk);
    });
    response.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    response.on('error', (error) => reject(error));
  });
}

function parseHelperBody<T>(status: number, bodyText: string): T {
  if (status === 204 || bodyText.trim() === '') {
    return {} as T;
  }
  try {
    return JSON.parse(bodyText) as T;
  } catch {
    throw new ToolsHelperError('Invalid response from helper');
  }
}

export function createHelperClient(socketPath: string): ToolsHelperClient {
  return {
    request<T>({
      method,
      path,
      owner,
      body,
    }: {
      method: string;
      path: string;
      owner: string;
      body?: unknown;
    }): Promise<{ status: number; body: T }> {
      return new Promise((resolve, reject) => {
        const payload = body === undefined ? undefined : JSON.stringify(body);
        const headers: Record<string, string> = {
          'X-Tools-Owner': String(owner),
          Accept: 'application/json',
        };
        if (payload !== undefined) {
          headers['Content-Type'] = 'application/json';
          headers['Content-Length'] = Buffer.byteLength(payload).toString();
        }

        const request = http.request(
          {
            socketPath,
            path,
            method,
            headers,
            timeout: HELPER_REQUEST_TIMEOUT_MS,
          },
          (response) => {
            void readResponseBody(response).then(
              (bodyText) => {
                try {
                  const status = response.statusCode || 0;
                  if (status < 200 || status >= 300) {
                    const parsed = parseHelperBody<{ error?: string }>(status, bodyText);
                    reject(
                      new ToolsHelperResponseError(status, parsed.error || `Helper returned ${status}`),
                    );
                    return;
                  }
                  resolve({ status, body: parseHelperBody<T>(status, bodyText) });
                } catch {
                  reject(new ToolsHelperError('Invalid response from helper'));
                }
              },
              (error) =>
                reject(new ToolsHelperError(error instanceof Error ? error.message : String(error))),
            );
          },
        );

        request.on('error', () => reject(new ToolsHelperError('Helper unavailable')));
        request.on('timeout', () => {
          request.destroy();
          reject(new ToolsHelperError('Helper request timed out'));
        });

        if (payload !== undefined) {
          request.write(payload);
        }
        request.end();
      });
    },
  };
}

export function createToolsService(options: { socketPath?: string; client?: ToolsHelperClient }): ToolsService {
  const client = options.client ?? createHelperClient(options.socketPath || '/run/t3-vps-tools/helper.sock');

  return {
    async getVpnStatus(owner) {
      return (await client.request<VpnStatus>({ method: 'GET', path: '/vpn/status', owner })).body;
    },
    async startVpnLogin(owner, input) {
      return (
        await client.request<VpnStatus>({
          method: 'POST',
          path: '/vpn/login',
          owner,
          body: input,
        })
      ).body;
    },
    async cancelVpnLogin(owner, operationId) {
      return (
        await client.request<VpnStatus>({
          method: 'POST',
          path: '/vpn/cancel',
          owner,
          body: { operationId },
        })
      ).body;
    },
    async disconnectVpn(owner) {
      return (
        await client.request<VpnStatus>({
          method: 'POST',
          path: '/vpn/disconnect',
          owner,
          body: {},
        })
      ).body;
    },
    async getHosts(owner) {
      return (await client.request<HostsContent>({ method: 'GET', path: '/hosts', owner })).body;
    },
    async previewHosts(owner, input) {
      return (
        await client.request<HostsPreviewResult>({
          method: 'POST',
          path: '/hosts/preview',
          owner,
          body: input,
        })
      ).body;
    },
    async applyHosts(owner, input) {
      return (
        await client.request<HostsApplyResult>({
          method: 'POST',
          path: '/hosts/apply',
          owner,
          body: input,
        })
      ).body;
    },
    async rollbackHosts(owner, input) {
      return (
        await client.request<HostsApplyResult>({
          method: 'POST',
          path: '/hosts/rollback',
          owner,
          body: input,
        })
      ).body;
    },
  };
}

function sha256(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

function buildLineDiff(before: string, after: string): string {
  if (before === after) return '';
  const oldLines = before.split('\n');
  const newLines = after.split('\n');
  const out = ['--- hosts (current)', '+++ hosts (proposed)'];
  const max = Math.max(oldLines.length, newLines.length);
  for (let i = 0; i < max; i += 1) {
    const a = oldLines[i];
    const b = newLines[i];
    if (a === b) {
      if (a !== undefined) out.push(` ${a}`);
    } else {
      if (a !== undefined) out.push(`-${a}`);
      if (b !== undefined) out.push(`+${b}`);
    }
  }
  return out.join('\n');
}

/**
 * In-memory demo backend used only when DEMO_MODE=true on loopback,
 * allowing contributors to preview and test the UI without root services.
 */
export function createDemoToolsService(vpnEnabled = true): ToolsService {
  const protectedLines = ['127.0.0.1 localhost', '::1 localhost ip6-localhost'];
  let hostsContent = [
    '127.0.0.1 localhost',
    '::1 localhost ip6-localhost',
    '',
    '# BEGIN t3-vps-tools managed',
    '10.0.10.25 staging-api.internal api.internal # Staging backend',
    '10.0.10.42 postgres.internal # Shared dev DB',
    '',
  ].join('\n');
  const backups: { id: string; createdAt: string; content: string }[] = [];

  let vpnState: VpnStatus = vpnEnabled
    ? {
        enabled: true,
        state: 'idle',
        operationId: null,
        message: 'Demo VPN ready (simulates MFA push approval in 1.2s)',
        updatedAt: new Date().toISOString(),
        connected: false,
      }
    : {
        enabled: false,
        state: 'disabled',
        operationId: null,
        message: 'VPN integration is disabled',
        updatedAt: new Date().toISOString(),
        connected: false,
      };
  let vpnTimer: NodeJS.Timeout | null = null;
  let vpnOwner: string | null = null;

  function hostsSnapshot(): HostsContent {
    return {
      content: hostsContent,
      version: sha256(hostsContent),
      protectedLines,
      backups: backups.map(({ id, createdAt }) => ({ id, createdAt })),
    };
  }

  return {
    async getVpnStatus() {
      return { ...vpnState };
    },

    async startVpnLogin(owner, input) {
      if (!vpnEnabled) {
        throw new ToolsHelperResponseError(501, 'VPN integration is disabled');
      }
      if (vpnState.connected || vpnState.state === 'authenticating') {
        throw new ToolsHelperResponseError(409, 'VPN session is already active or authenticating');
      }
      const opId = crypto.randomBytes(16).toString('hex');
      vpnOwner = owner;
      vpnState = {
        enabled: true,
        state: 'authenticating',
        operationId: opId,
        message: `Authenticating ${input.username} (demo push will auto-approve shortly)…`,
        updatedAt: new Date().toISOString(),
        connected: false,
      };
      if (vpnTimer) clearTimeout(vpnTimer);
      vpnTimer = setTimeout(() => {
        if (vpnState.state === 'authenticating' && vpnState.operationId === opId) {
          vpnState = {
            enabled: true,
            state: 'connected',
            operationId: opId,
            message: 'Demo corporate tunnel connected',
            updatedAt: new Date().toISOString(),
            connected: true,
          };
        }
      }, 1200);
      return { ...vpnState };
    },

    async cancelVpnLogin(owner, operationId) {
      if (!vpnEnabled) {
        throw new ToolsHelperResponseError(501, 'VPN integration is disabled');
      }
      if (vpnOwner !== owner) {
        throw new ToolsHelperResponseError(403, 'Operation belongs to another session');
      }
      if (vpnState.state !== 'authenticating' || vpnState.operationId !== operationId) {
        throw new ToolsHelperResponseError(409, 'This login attempt can no longer be cancelled');
      }
      if (vpnTimer) clearTimeout(vpnTimer);
      vpnState = {
        enabled: true,
        state: 'idle',
        operationId: null,
        message: 'Demo login cancelled',
        updatedAt: new Date().toISOString(),
        connected: false,
      };
      return { ...vpnState };
    },

    async disconnectVpn() {
      if (!vpnEnabled) {
        throw new ToolsHelperResponseError(501, 'VPN integration is disabled');
      }
      if (vpnTimer) clearTimeout(vpnTimer);
      vpnState = {
        enabled: true,
        state: 'idle',
        operationId: null,
        message: 'Demo VPN disconnected',
        updatedAt: new Date().toISOString(),
        connected: false,
      };
      return { ...vpnState };
    },

    async getHosts() {
      return hostsSnapshot();
    },

    async previewHosts(_owner, input) {
      const currentVersion = sha256(hostsContent);
      if (input.expectedVersion !== currentVersion) {
        throw new ToolsHelperResponseError(409, 'Hosts content changed; reload before previewing');
      }
      for (const line of protectedLines) {
        if (!input.content.split('\n').includes(line)) {
          throw new ToolsHelperResponseError(400, 'Protected system entries must remain unchanged');
        }
      }
      return {
        ...hostsSnapshot(),
        content: input.content,
        changed: input.content !== hostsContent,
        diff: buildLineDiff(hostsContent, input.content),
        warnings: [],
      };
    },

    async applyHosts(_owner, input) {
      const currentVersion = sha256(hostsContent);
      if (input.expectedVersion !== currentVersion) {
        throw new ToolsHelperResponseError(409, 'Hosts content changed; reload before applying');
      }
      if (input.content === hostsContent) {
        return { ...hostsSnapshot(), changed: false };
      }
      backups.unshift({
        id: crypto.randomBytes(16).toString('hex'),
        createdAt: new Date().toISOString(),
        content: hostsContent,
      });
      if (backups.length > 10) backups.length = 10;
      hostsContent = input.content;
      return { ...hostsSnapshot(), changed: true };
    },

    async rollbackHosts(_owner, input) {
      const currentVersion = sha256(hostsContent);
      if (input.expectedVersion !== currentVersion) {
        throw new ToolsHelperResponseError(409, 'Hosts content changed; reload before rollback');
      }
      const target = backups.find((item) => item.id === input.backupId);
      if (!target) {
        throw new ToolsHelperResponseError(404, 'Backup not found');
      }
      backups.unshift({
        id: crypto.randomBytes(16).toString('hex'),
        createdAt: new Date().toISOString(),
        content: hostsContent,
      });
      if (backups.length > 10) backups.length = 10;
      hostsContent = target.content;
      return { ...hostsSnapshot(), changed: true };
    },
  };
}

export function validateToolsMutationBody(req: {
  body?: unknown;
  headers: IncomingHttpHeaders;
}): void {
  const contentLength = req.headers['content-length'];
  if (contentLength !== undefined) {
    const length = Number.parseInt(String(contentLength), 10);
    if (Number.isNaN(length) || length > TOOLS_JSON_LIMIT_BYTES) {
      throw new Error('Request body too large');
    }
  }
  if (req.body !== undefined && Buffer.byteLength(JSON.stringify(req.body)) > TOOLS_JSON_LIMIT_BYTES) {
    throw new Error('Request body too large');
  }
  if (
    req.body === undefined ||
    req.body === null ||
    typeof req.body !== 'object' ||
    Array.isArray(req.body)
  ) {
    throw new Error('Invalid JSON body');
  }
}
