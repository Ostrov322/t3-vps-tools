import { useCallback, useEffect, useRef, useState } from 'react';

import type { ApiEnvelope, VpnLoginInput, VpnStatus } from '@shared/types';
import { toolsApi } from '@/api/client';
import { useI18n } from '@/i18n';

export function useVpnStatus(enabled = true) {
  const { dict } = useI18n();
  const [status, setStatus] = useState<VpnStatus | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestIdRef = useRef(0);
  const actionBusyRef = useRef(false);

  useEffect(() => {
    return () => {
      requestIdRef.current += 1;
    };
  }, []);

  const performAction = useCallback(
    async (action: () => Promise<Response>): Promise<{ ok: boolean; message?: string }> => {
      if (actionBusyRef.current) {
        return { ok: false, message: dict.vpn.busyError };
      }
      actionBusyRef.current = true;
      const requestId = (requestIdRef.current += 1);
      setLoading(true);

      try {
        const response = await action();
        const body = (await response.json()) as ApiEnvelope<VpnStatus>;
        if (requestIdRef.current !== requestId) {
          return { ok: false, message: 'Request superseded' };
        }
        if (!response.ok || !body.success) {
          const message = !body.success ? body.error.message : 'VPN action failed';
          setError(message);
          return { ok: false, message };
        }
        setStatus(body.data);
        setError(null);
        return { ok: true };
      } catch (err) {
        if (requestIdRef.current !== requestId) {
          return { ok: false, message: 'Request superseded' };
        }
        const message = err instanceof Error ? err.message : 'VPN action failed';
        setError(message);
        return { ok: false, message };
      } finally {
        actionBusyRef.current = false;
        if (requestIdRef.current === requestId) {
          setLoading(false);
        }
      }
    },
    [dict.vpn.busyError],
  );

  const refresh = useCallback(async () => {
    await performAction(() => toolsApi.vpnStatus());
  }, [performAction]);

  useEffect(() => {
    if (enabled) {
      void refresh();
    }
  }, [enabled, refresh]);

  useEffect(() => {
    if (!enabled || status?.state !== 'authenticating') return;
    const timer = window.setTimeout(() => {
      if (!actionBusyRef.current) {
        void refresh();
      }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [enabled, status?.state, status?.updatedAt, refresh]);

  const login = useCallback(
    (input: VpnLoginInput) => performAction(() => toolsApi.vpnLogin(input)),
    [performAction],
  );

  const cancel = useCallback(
    (operationId: string) => performAction(() => toolsApi.vpnCancel(operationId)),
    [performAction],
  );

  const disconnect = useCallback(
    () => performAction(() => toolsApi.vpnDisconnect()),
    [performAction],
  );

  return {
    status,
    loading,
    error,
    login,
    cancel,
    disconnect,
    refresh,
  };
}
