import type {
  HostsEditInput,
  HostsRollbackInput,
  ToolsCapabilities,
  VpnLoginInput,
  WorkspaceUploadChunkResult,
  WorkspaceUploadFinishResult,
  WorkspaceUploadStartResult,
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
  filesUploadUrl: () => `${API_BASE}/files/upload`,
};

export type UploadProgress = {
  uploadedBytes: number;
  totalBytes: number;
};

export class UploadError extends Error {
  readonly statusCode?: number;

  constructor(message: string, statusCode?: number) {
    super(message);
    this.name = 'UploadError';
    this.statusCode = statusCode;
  }
}

const RETRYABLE_UPLOAD_STATUSES = new Set([408, 500, 502, 503, 504]);
const CHUNK_TIMEOUT_MS = 180_000;
const MAX_CHUNK_ATTEMPTS = 3;

async function extractUploadErrorMessage(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as {
      error?: string | { message?: string };
      message?: string;
    };
    if (typeof body?.error === 'string' && body.error) return body.error;
    if (body?.error && typeof body.error === 'object' && typeof body.error.message === 'string') {
      return body.error.message;
    }
    if (typeof body?.message === 'string' && body.message) return body.message;
  } catch {
    // Ignore non-JSON error responses
  }
  return `Upload failed (${res.status})`;
}

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(new DOMException('Aborted', 'AbortError'));
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithChunkTimeout(
  url: string,
  init: RequestInit,
  outerSignal?: AbortSignal,
): Promise<Response> {
  const controller = new AbortController();
  let timedOut = false;

  const onOuterAbort = () => controller.abort();
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, CHUNK_TIMEOUT_MS);

  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } catch (error) {
    if (timedOut && !outerSignal?.aborted) {
      throw new UploadError('Chunk upload timed out.', 408);
    }
    throw error;
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
}

export async function uploadWorkspaceFile(
  folder: string,
  file: File,
  signal?: AbortSignal,
  onProgress?: (progress: UploadProgress) => void,
): Promise<WorkspaceUploadFinishResult> {
  if (signal?.aborted) {
    throw new DOMException('Aborted', 'AbortError');
  }

  const baseUrl = toolsApi.filesUploadUrl();
  const startRes = await fetch(baseUrl, {
    method: 'POST',
    cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ folder, name: file.name, size: file.size }),
    signal,
  });
  if (!startRes.ok) {
    throw new UploadError(await extractUploadErrorMessage(startRes), startRes.status);
  }

  const session = (await startRes.json()) as WorkspaceUploadStartResult;
  const sessionUrl = `${baseUrl}/${encodeURIComponent(session.id)}`;
  let offset = session.offset;
  let finished = false;
  let discarded = false;

  const discardSession = () => {
    if (discarded || finished) return;
    discarded = true;
    void fetch(sessionUrl, {
      method: 'DELETE',
      cache: 'no-store',
      keepalive: true,
    }).catch(() => {});
  };

  try {
    if (file.size === 0) {
      onProgress?.({ uploadedBytes: 0, totalBytes: 0 });
    }

    while (offset < file.size) {
      const end = Math.min(offset + session.chunkSize, file.size);
      const chunk = file.slice(offset, end);
      let chunkResult: WorkspaceUploadChunkResult | null = null;

      for (let attempt = 1; attempt <= MAX_CHUNK_ATTEMPTS; attempt++) {
        if (signal?.aborted) {
          throw new DOMException('Aborted', 'AbortError');
        }

        try {
          const chunkRes = await fetchWithChunkTimeout(
            `${sessionUrl}?offset=${offset}`,
            {
              method: 'PUT',
              cache: 'no-store',
              headers: { 'Content-Type': 'application/octet-stream' },
              body: chunk,
            },
            signal,
          );

          if (chunkRes.ok) {
            chunkResult = (await chunkRes.json()) as WorkspaceUploadChunkResult;
            break;
          }

          const message = await extractUploadErrorMessage(chunkRes);
          if (attempt < MAX_CHUNK_ATTEMPTS && RETRYABLE_UPLOAD_STATUSES.has(chunkRes.status)) {
            await sleepWithAbort(attempt * 500, signal);
            continue;
          }
          throw new UploadError(message, chunkRes.status);
        } catch (error) {
          if (signal?.aborted) {
            throw error;
          }
          if (error instanceof UploadError && error.statusCode && !RETRYABLE_UPLOAD_STATUSES.has(error.statusCode)) {
            throw error;
          }
          if (attempt < MAX_CHUNK_ATTEMPTS) {
            await sleepWithAbort(attempt * 500, signal);
            continue;
          }
          throw error;
        }
      }

      if (!chunkResult) {
        throw new UploadError('Chunk upload failed after retries.');
      }

      offset = chunkResult.offset;
      onProgress?.({ uploadedBytes: offset, totalBytes: file.size });
    }

    if (signal?.aborted) {
      throw new DOMException('Aborted', 'AbortError');
    }

    const finishRes = await fetch(`${sessionUrl}/finish`, {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
      signal,
    });
    if (!finishRes.ok) {
      throw new UploadError(await extractUploadErrorMessage(finishRes), finishRes.status);
    }

    const result = (await finishRes.json()) as WorkspaceUploadFinishResult;
    finished = true;
    return result;
  } catch (error) {
    discardSession();
    throw error;
  }
}
