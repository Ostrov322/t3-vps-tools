export type ToolsCapabilities = {
  demoMode: boolean;
  files: {
    enabled: boolean;
    rootLabel: string;
  };
  browser: {
    enabled: boolean;
    checkUrl: string;
    embedUrl: string;
  };
  hosts: {
    enabled: boolean;
  };
  vpn: {
    enabled: boolean;
    label: string | null;
  };
};

export type VpnState =
  | 'disabled'
  | 'idle'
  | 'authenticating'
  | 'connected'
  | 'disconnecting'
  | 'error';

export type VpnStatus = {
  enabled: boolean;
  state: VpnState;
  operationId: string | null;
  message: string | null;
  updatedAt: string;
  connected: boolean;
};

export type VpnLoginInput = {
  username: string;
  password: string;
};

export type HostsBackup = {
  id: string;
  createdAt: string;
};

export type HostsContent = {
  content: string;
  version: string;
  protectedLines: string[];
  backups: HostsBackup[];
};

export type HostsEditInput = {
  content: string;
  expectedVersion: string;
};

export type HostsPreviewResult = HostsContent & {
  diff: string;
  changed: boolean;
  warnings: string[];
};

export type HostsApplyResult = HostsContent & {
  changed: boolean;
};

export type HostsRollbackInput = {
  backupId: string;
  expectedVersion: string;
};

export type HostsEntry = {
  lineNumber: number;
  ip: string;
  aliases: string[];
  comment: string | null;
  isProtected: boolean;
  raw: string;
};

export type HostsValidationIssue = {
  lineNumber: number;
  code: 'invalid_ip' | 'missing_alias' | 'conflict';
  alias?: string;
};

export type WorkspaceEntry = {
  name: string;
  kind: 'folder' | 'file';
};

export type WorkspaceDirectory = {
  entries: WorkspaceEntry[];
  truncated: boolean;
};

export type WorkspacePreview = {
  content: string;
};

export type WorkspaceUploadStartInput = {
  folder: string;
  name: string;
  size: number;
};

export type WorkspaceUploadStartResult = {
  id: string;
  chunkSize: number;
  offset: number;
};

export type WorkspaceUploadChunkResult = {
  offset: number;
};

export type WorkspaceUploadFinishResult = {
  path: string;
  size: number;
};

export type ApiEnvelope<T> =
  | { success: true; data: T }
  | { success: false; error: { code: string; message: string; details?: unknown } };
