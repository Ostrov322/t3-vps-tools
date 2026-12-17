import os from 'node:os';
import path from 'node:path';

export type AppConfig = {
  host: string;
  port: number;
  demoMode: boolean;
  t3UpstreamUrl: string;
  toolsOrigin?: string;
  requiredScope: string;
  toolsOwner: string;
  socketPath: string;
  filesEnabled: boolean;
  workspaceRoot: string;
  uploadStagingDir: string;
  browserEnabled: boolean;
  browserCheckUrl: string;
  browserEmbedUrl: string;
  hostsEnabled: boolean;
  vpnEnabled: boolean;
  vpnLabel: string | null;
};

export function isLoopbackHost(host: string): boolean {
  const normalized = host.trim().toLowerCase();
  return normalized === '127.0.0.1' || normalized === '::1' || normalized === 'localhost';
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const demoMode = env.DEMO_MODE === 'true';
  const portRaw = Number.parseInt(env.PORT || '3880', 10);
  const port = Number.isSafeInteger(portRaw) && portRaw > 0 && portRaw <= 65535 ? portRaw : 3880;
  const workspaceRoot = env.WORKSPACE_ROOT?.trim() || path.join(os.homedir(), 'projects');
  const vpnGatewayConfigured = Boolean(env.T3_VPN_GATEWAY_URL?.trim());
  const vpnEnabled = vpnGatewayConfigured || (demoMode && env.T3_VPN_DEMO !== 'false');

  return {
    host: env.HOST?.trim() || '127.0.0.1',
    port,
    demoMode,
    t3UpstreamUrl: (env.T3_UPSTREAM_URL?.trim() || 'http://127.0.0.1:3773').replace(/\/+$/, ''),
    toolsOrigin: env.T3_TOOLS_ORIGIN?.trim() || undefined,
    requiredScope: env.T3_REQUIRED_SCOPE?.trim() || 'access:write',
    toolsOwner: env.T3_TOOLS_OWNER?.trim() || 't3-operator',
    socketPath: env.T3_TOOLS_SOCKET?.trim() || '/run/t3-vps-tools/helper.sock',
    filesEnabled: env.FILES_ENABLED !== 'false',
    workspaceRoot,
    uploadStagingDir:
      env.UPLOAD_STAGING_DIR?.trim() || path.join(os.homedir(), '.cache', 't3-vps-tools-uploads'),
    browserEnabled: env.BROWSER_ENABLED !== 'false',
    browserCheckUrl: env.BROWSER_CHECK_URL?.trim() || '/tools/browser/vnc.html',
    browserEmbedUrl:
      env.BROWSER_EMBED_URL?.trim() ||
      '/tools/browser/vnc.html?autoconnect=true&resize=scale&reconnect=true&path=tools/browser/websockify',
    hostsEnabled: env.HOSTS_ENABLED !== 'false',
    vpnEnabled,
    vpnLabel: vpnEnabled ? env.T3_VPN_LABEL?.trim() || null : null,
  };
}
