import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  ApiEnvelope,
  HostsApplyResult,
  HostsContent,
  HostsPreviewResult,
} from '@shared/types';
import { toolsApi } from '@/api/client';
import { useI18n } from '@/i18n';

export function useHostsState(isVisible: boolean) {
  const { dict } = useI18n();
  const [content, setContent] = useState<HostsContent | null>(null);
  const [draft, updateDraft] = useState('');
  const [preview, setPreview] = useState<HostsPreviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const generation = useRef(0);
  const busy = useRef(false);
  const loaded = useRef(false);

  const readEnvelope = useCallback(async <T,>(response: Response): Promise<T> => {
    const body = (await response.json()) as ApiEnvelope<T>;
    if (!response.ok || !body.success) {
      throw new Error(!body.success ? body.error.message : 'Operation failed');
    }
    return body.data;
  }, []);

  const refresh = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    const request = ++generation.current;
    setLoading(true);
    try {
      const next = await readEnvelope<HostsContent>(await toolsApi.hosts());
      if (request !== generation.current) return;
      setContent(next);
      updateDraft(next.content);
      setPreview(null);
      setError(null);
      loaded.current = true;
    } catch (err) {
      if (request === generation.current) {
        setError(err instanceof Error ? err.message : 'Unable to load hosts');
      }
    } finally {
      busy.current = false;
      if (request === generation.current) setLoading(false);
    }
  }, [readEnvelope]);

  useEffect(() => {
    if (isVisible && !loaded.current) {
      void refresh();
    }
  }, [isVisible, refresh]);

  useEffect(() => {
    return () => {
      generation.current += 1;
    };
  }, []);

  const setDraft = useCallback((text: string) => {
    updateDraft(text);
    setPreview(null);
  }, []);

  const operate = useCallback(
    async <T,>(requestFn: () => Promise<Response>): Promise<T | null> => {
      if (busy.current) return null;
      busy.current = true;
      const request = ++generation.current;
      setLoading(true);
      try {
        const value = await readEnvelope<T>(await requestFn());
        if (request !== generation.current) return null;
        setError(null);
        return value;
      } catch (err) {
        if (request === generation.current) {
          setError(err instanceof Error ? err.message : 'Operation failed');
        }
        return null;
      } finally {
        busy.current = false;
        if (request === generation.current) setLoading(false);
      }
    },
    [readEnvelope],
  );

  const previewApply = useCallback(
    async (text: string) => {
      if (!content) return null;
      setPreview(null);
      const result = await operate<HostsPreviewResult>(() =>
        toolsApi.hostsPreview({ content: text, expectedVersion: content.version }),
      );
      if (result) setPreview(result);
      return result;
    },
    [content, operate],
  );

  const acceptApply = useCallback((result: HostsApplyResult | null) => {
    if (result) {
      setContent(result);
      updateDraft(result.content);
      setPreview(null);
    }
    return result;
  }, []);

  const apply = useCallback(
    async (text: string) => {
      if (!preview || preview.content !== text) {
        setError(dict.hosts.previewRequired);
        return null;
      }
      return acceptApply(
        await operate<HostsApplyResult>(() =>
          toolsApi.hostsApply({ content: preview.content, expectedVersion: preview.version }),
        ),
      );
    },
    [preview, dict.hosts.previewRequired, operate, acceptApply],
  );

  const rollback = useCallback(
    async (backupId: string) => {
      if (!content) return null;
      return acceptApply(
        await operate<HostsApplyResult>(() =>
          toolsApi.hostsRollback({ backupId, expectedVersion: content.version }),
        ),
      );
    },
    [content, operate, acceptApply],
  );

  return {
    content,
    draft,
    setDraft,
    preview,
    setPreview,
    loading,
    error,
    setError,
    previewApply,
    apply,
    rollback,
    refresh,
  };
}
