// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { useHostsState } from '@/hooks/useHostsState';
import { I18nProvider } from '@/i18n';

const wrapper = ({ children }: { children: ReactNode }) => <I18nProvider>{children}</I18nProvider>;

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('useHostsState', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('loads hosts, enforces preview-before-apply, applies, and rolls back', async () => {
    const initial = {
      content: '127.0.0.1 localhost\n',
      version: 'a'.repeat(64),
      protectedLines: ['127.0.0.1 localhost'],
      backups: [],
    };
    const nextContent = '127.0.0.1 localhost\n10.0.0.5 api.internal\n';
    const backupId = 'b'.repeat(32);

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ success: true, data: initial }))
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            ...initial,
            content: nextContent,
            changed: true,
            diff: '+10.0.0.5 api.internal\n',
            warnings: [],
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            content: nextContent,
            version: 'c'.repeat(64),
            protectedLines: initial.protectedLines,
            backups: [{ id: backupId, createdAt: '2026-12-08T10:00:00Z' }],
            changed: true,
          },
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          success: true,
          data: {
            ...initial,
            version: 'd'.repeat(64),
            backups: [{ id: 'e'.repeat(32), createdAt: '2026-12-08T10:01:00Z' }],
            changed: true,
          },
        }),
      );

    const { result } = renderHook(() => useHostsState(true), { wrapper });

    await waitFor(() => {
      expect(result.current.content?.version).toBe(initial.version);
    });

    await act(async () => {
      result.current.setDraft(nextContent);
    });

    // Apply without preview is blocked locally.
    await act(async () => {
      expect(await result.current.apply(nextContent)).toBeNull();
    });
    expect(result.current.error).toContain('Preview');

    await act(async () => {
      const preview = await result.current.previewApply(nextContent);
      expect(preview?.changed).toBe(true);
    });

    await act(async () => {
      const applied = await result.current.apply(nextContent);
      expect(applied?.changed).toBe(true);
    });
    expect(result.current.content?.content).toBe(nextContent);

    await act(async () => {
      await result.current.rollback(backupId);
    });
    expect(result.current.content?.content).toBe(initial.content);
    expect(fetchSpy).toHaveBeenCalledTimes(4);
  });
});
