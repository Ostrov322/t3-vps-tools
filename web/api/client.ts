import type {
  HostsEditInput,
  HostsRollbackInput,
  ToolsCapabilities,
  VpnLoginInput,
} from '@shared/types';

const API_BASE = '/tools/api';

function getJson(path: string, signal?: AbortSignal) {
  return fetch(`${API_BASE}${path}`, {
    method: 'GET',
    cache: 'no-store',
    signal,
  });
}

function postJson(path: string, body: unknown) {
  return fetch(`${API_BASE}${path}`, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

export const toolsApi = {
  session: (signal?: AbortSignal) => getJson('/session', signal),
  capabilities: async (signal?: AbortSignal): Promise<ToolsCapabilities> => {
    const res = await getJson('/capabilities', signal);
    if (!res.ok) throw new Error(`Failed to load capabilities (${res.status})`);
    return (await res.json()) as ToolsCapabilities;
  },
  vpnStatus: () => getJson('/vpn/status'),
  vpnLogin: (input: VpnLoginInput) => postJson('/vpn/login', input),
  vpnCancel: (operationId: string) => postJson('/vpn/cancel', { operationId }),
  vpnDisconnect: () => postJson('/vpn/disconnect', {}),
  hosts: () => getJson('/hosts'),
  hostsPreview: (input: HostsEditInput) => postJson('/hosts/preview', input),
  hostsApply: (input: HostsEditInput) => postJson('/hosts/apply', input),
  hostsRollback: (input: HostsRollbackInput) => postJson('/hosts/rollback', input),
  filesBrowseUrl: (relativePath: string) =>
    `${API_BASE}/files/browse?${new URLSearchParams({ path: relativePath })}`,
  filesPreviewUrl: (relativePath: string) =>
    `${API_BASE}/files/preview?${new URLSearchParams({ path: relativePath })}`,
  filesBrowse: (relativePath: string, signal?: AbortSignal) =>
    getJson(`/files/browse?${new URLSearchParams({ path: relativePath })}`, signal),
  filesPreview: (relativePath: string, signal?: AbortSignal) =>
    getJson(`/files/preview?${new URLSearchParams({ path: relativePath })}`, signal),
  filesDownloadUrl: (relativePath: string) =>
    `${API_BASE}/files/download?${new URLSearchParams({ path: relativePath })}`,
};
