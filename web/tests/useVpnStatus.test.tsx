// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { useVpnStatus } from '@/hooks/useVpnStatus';
import { I18nProvider } from '@/i18n';

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('useVpnStatus', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('refreshes status, starts login, cancels, and handles server error responses', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            enabled: true,
            state: 'idle',
            operationId: null,
            message: null,
            updatedAt: '2026-12-08T10:00:00Z',
            connected: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            enabled: true,
            state: 'authenticating',
            operationId: 'op-1',
            message: 'Push sent',
            updatedAt: '2026-12-08T10:00:01Z',
            connected: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            enabled: true,
            state: 'idle',
            operationId: null,
            message: 'Cancelled',
            updatedAt: '2026-12-08T10:00:02Z',
            connected: false,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { success: false, error: { code: 'TOOLS_OPERATION_REJECTED', message: 'Wait before retry' } },
          429,
        ),
      );

    const { result } = renderHook(() => useVpnStatus(true), { wrapper });

    await waitFor(() => {
      expect(result.current.status?.state).toBe('idle');
    });

    await act(async () => {
      const res = await result.current.login({ username: 'alice', password: 'secret' });
      expect(res.ok).toBe(true);
    });
    expect(result.current.status?.operationId).toBe('op-1');

    await act(async () => {
      const res = await result.current.cancel('op-1');
      expect(res.ok).toBe(true);
    });
    expect(result.current.status?.state).toBe('idle');

    await act(async () => {
      const res = await result.current.disconnect();
      expect(res.ok).toBe(false);
      expect(res.message).toBe('Wait before retry');
    });
    expect(result.current.error).toBe('Wait before retry');
  });
});
