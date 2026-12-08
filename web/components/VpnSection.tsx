import { useCallback, useState } from 'react';
import { Loader2, Power, RefreshCw, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react';

import type { VpnLoginInput, VpnStatus } from '@shared/types';
import { useI18n } from '@/i18n';
import { VpnLoginModal } from './VpnLoginModal';
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from './ui';

type VpnSectionProps = {
  label?: string | null;
  status: VpnStatus | null;
  loading: boolean;
  error: string | null;
  onLogin: (input: VpnLoginInput) => Promise<{ ok: boolean; message?: string }>;
  onCancel: (operationId: string) => Promise<{ ok: boolean; message?: string }>;
  onDisconnect: () => Promise<{ ok: boolean; message?: string }>;
  onRefresh: () => Promise<void>;
};

export function VpnSection({
  label,
  status,
  loading,
  error,
  onLogin,
  onCancel,
  onDisconnect,
  onRefresh,
}: VpnSectionProps) {
  const { dict } = useI18n();
  const [loginOpen, setLoginOpen] = useState(false);
  const closeLogin = useCallback(() => setLoginOpen(false), []);

  const state = status?.state ?? 'idle';
  const isConnected = status?.connected ?? false;
  const isAuthenticating = state === 'authenticating';
  const isDisconnecting = state === 'disconnecting';

  const statusLabel = !status
    ? dict.vpn.statusUnknown
    : isConnected
      ? dict.vpn.statusConnected
      : isAuthenticating
        ? dict.vpn.statusAuthenticating
        : isDisconnecting
          ? dict.vpn.statusDisconnecting
          : state === 'error'
            ? dict.vpn.statusError
            : state === 'disabled'
              ? dict.vpn.statusDisabled
              : dict.vpn.statusIdle;

  const badgeVariant = isConnected
    ? 'success'
    : isAuthenticating || isDisconnecting
      ? 'warning'
      : state === 'error'
        ? 'danger'
        : 'neutral';

  const StatusIcon = isConnected ? ShieldCheck : state === 'error' ? ShieldAlert : ShieldOff;

  return (
    <Card>
      <CardHeader className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle className="flex items-center gap-2">
          <StatusIcon className="h-4 w-4" />
          <span>{label || dict.vpn.defaultTitle}</span>
        </CardTitle>
        <Badge variant={badgeVariant}>{statusLabel}</Badge>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-[var(--border)] bg-[var(--muted)]/50 p-3">
          <div className="space-y-0.5">
            <div className="text-sm font-medium">{statusLabel}</div>
            {status?.message && (
              <div className="text-xs text-[var(--muted-fg)]">{status.message}</div>
            )}
          </div>
          {loading && <Loader2 className="h-4 w-4 animate-spin text-[var(--muted-fg)]" />}
        </div>

        {isAuthenticating && (
          <div className="rounded-md border border-sky-500/30 bg-sky-500/10 p-3 text-xs text-sky-700 dark:text-sky-300">
            {dict.vpn.pushPrompt}
          </div>
        )}

        {error && !isAuthenticating && (
          <div className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" onClick={() => void onRefresh()} disabled={loading}>
            <RefreshCw className="h-3.5 w-3.5" />
            {dict.vpn.checkStatus}
          </Button>
          {isConnected ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => void onDisconnect()}
              disabled={loading || isDisconnecting}
            >
              <Power className="h-3.5 w-3.5" />
              {dict.vpn.disconnect}
            </Button>
          ) : isAuthenticating ? (
            <Button
              variant="outline"
              size="sm"
              onClick={() => status?.operationId && void onCancel(status.operationId)}
              disabled={loading || !status?.operationId}
            >
              {dict.vpn.cancel}
            </Button>
          ) : (
            <Button size="sm" onClick={() => setLoginOpen(true)} disabled={loading || state === 'disabled'}>
              {dict.vpn.connect}
            </Button>
          )}
        </div>
      </CardContent>

      {loginOpen && (
        <VpnLoginModal open={loginOpen} onClose={closeLogin} onSubmit={onLogin} loading={loading} />
      )}
    </Card>
  );
}
