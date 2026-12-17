import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Upload, X } from 'lucide-react';

import { UploadError, uploadWorkspaceFile } from '@/api/client';
import { formatTemplate, useI18n } from '@/i18n';
import { Button } from './ui';

type UploadState =
  | { status: 'idle' }
  | { status: 'uploading'; name: string; loaded: number; total: number }
  | { status: 'done'; path: string }
  | { status: 'error'; message: string };

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let value = bytes / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 10 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`;
}

export function FileUpload({
  folder,
  onSaved,
}: {
  folder: string;
  onSaved?: (path: string) => void;
}) {
  const { dict } = useI18n();
  const [state, setState] = useState<UploadState>({ status: 'idle' });
  const [dragging, setDragging] = useState(false);
  const [copied, setCopied] = useState(false);

  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  const uploading = state.status === 'uploading';

  useEffect(() => {
    if (!uploading) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = dict.files.upload.leaveConfirm;
    };
    window.addEventListener('beforeunload', handleBeforeUnload);
    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
    };
  }, [uploading, dict.files.upload.leaveConfirm]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  async function startUpload(file: File | undefined) {
    if (!file || state.status === 'uploading') return;

    const controller = new AbortController();
    abortRef.current = controller;
    setCopied(false);
    setState({ status: 'uploading', name: file.name, loaded: 0, total: file.size });

    try {
      const result = await uploadWorkspaceFile(folder, file, controller.signal, (progress) => {
        setState({
          status: 'uploading',
          name: file.name,
          loaded: progress.uploadedBytes,
          total: progress.totalBytes,
        });
      });

      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      setState({ status: 'done', path: result.path });
      onSaved?.(result.path);
    } catch (error) {
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        setState({ status: 'idle' });
        return;
      }
      const message =
        error instanceof UploadError && error.statusCode === 401
          ? dict.files.sessionExpired
          : error instanceof Error && error.message
            ? error.message
            : dict.files.upload.failed;
      setState({ status: 'error', message });
    }
  }

  function handleCancel() {
    abortRef.current?.abort();
    abortRef.current = null;
    setState({ status: 'idle' });
  }

  async function handleCopyPath(savedPath: string) {
    try {
      await navigator.clipboard?.writeText(savedPath);
      setCopied(true);
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
      copyTimerRef.current = window.setTimeout(() => {
        setCopied(false);
      }, 2000);
    } catch {
      // Clipboard API may be blocked in non-secure contexts
    }
  }

  const targetFolderLabel = folder || dict.files.upload.rootFolder;
  const percent =
    state.status === 'uploading'
      ? state.total > 0
        ? Math.min(100, Math.round((state.loaded / state.total) * 100))
        : 100
      : 0;

  return (
    <div
      className={`mt-3 rounded-lg border border-dashed p-3 transition-colors ${
        dragging
          ? 'border-[var(--primary)] bg-[var(--accent)]'
          : 'border-[var(--border)] bg-[var(--card)]'
      }`}
      onDragEnter={(event) => {
        event.preventDefault();
        if (!uploading) setDragging(true);
      }}
      onDragOver={(event) => {
        event.preventDefault();
        if (!uploading && !dragging) setDragging(true);
      }}
      onDragLeave={(event) => {
        event.preventDefault();
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          setDragging(false);
        }
      }}
      onDrop={(event) => {
        event.preventDefault();
        setDragging(false);
        if (uploading) return;
        const dropped = event.dataTransfer.files?.[0];
        void startUpload(dropped);
      }}
    >
      <input
        ref={inputRef}
        type="file"
        className="sr-only"
        aria-label={dict.files.upload.pickFile}
        onChange={(event) => {
          const picked = event.target.files?.[0];
          event.target.value = '';
          void startUpload(picked);
        }}
      />

      {state.status === 'uploading' ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="truncate font-medium">
              {formatTemplate(dict.files.upload.uploading, {
                name: state.name,
                percent,
                loaded: formatBytes(state.loaded),
                total: formatBytes(state.total),
              })}
            </span>
            <Button variant="outline" size="sm" onClick={handleCancel}>
              <X className="h-3.5 w-3.5" aria-hidden />
              {dict.files.upload.cancel}
            </Button>
          </div>
          <progress
            max={100}
            value={percent}
            aria-label={state.name}
            className="h-1.5 w-full overflow-hidden rounded-full accent-[var(--primary)]"
          />
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2 text-xs text-[var(--muted-fg)]">
            <Upload className="h-4 w-4 shrink-0" aria-hidden />
            <span className="truncate">
              {formatTemplate(dict.files.upload.dropPrompt, { folder: targetFolderLabel })}
            </span>
          </div>
          <Button variant="outline" size="sm" onClick={() => inputRef.current?.click()}>
            {dict.files.upload.pickFile}
          </Button>
        </div>
      )}

      {state.status === 'done' && (
        <div className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-md bg-[var(--muted)] px-2.5 py-1.5 text-xs">
          <span className="flex min-w-0 items-center gap-1.5 truncate font-mono text-[var(--fg)]">
            <Check className="h-3.5 w-3.5 shrink-0 text-emerald-500" aria-hidden />
            <span className="truncate">
              {formatTemplate(dict.files.upload.saved, { path: state.path })}
            </span>
          </span>
          <Button variant="ghost" size="sm" onClick={() => void handleCopyPath(state.path)}>
            <Copy className="h-3 w-3" aria-hidden />
            {copied ? dict.files.upload.copied : dict.files.upload.copyPath}
          </Button>
        </div>
      )}

      {state.status === 'error' && (
        <p role="alert" className="mt-2 text-xs text-[var(--destructive)]">
          {state.message}
        </p>
      )}
    </div>
  );
}
