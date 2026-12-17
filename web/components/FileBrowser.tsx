import { useEffect, useState } from 'react';
import { ChevronRight, Download, FileText, Folder, RefreshCw } from 'lucide-react';

import type { WorkspaceDirectory, WorkspacePreview } from '@shared/types';
import { toolsApi } from '@/api/client';
import { formatTemplate, useI18n } from '@/i18n';
import { FileUpload } from './FileUpload';
import { Button, Input } from './ui';

function useWorkspaceResource<T>(
  url: string | undefined,
  refresh: number,
  expiredMsg: string,
  failedMsg: string,
) {
  const [result, setResult] = useState<{
    url: string;
    refresh: number;
    value?: T;
    error?: string;
  }>();

  useEffect(() => {
    if (!url) return;
    const abort = new AbortController();
    void fetch(url, { signal: abort.signal, cache: 'no-store' })
      .then(async (response) => {
        if (response.status === 401) throw new Error(expiredMsg);
        const body = (await response.json()) as T & { error?: string };
        if (!response.ok) throw new Error(body.error || failedMsg);
        if (!abort.signal.aborted) setResult({ url, refresh, value: body });
      })
      .catch((err: unknown) => {
        if (!abort.signal.aborted) {
          setResult({
            url,
            refresh,
            error: err instanceof Error ? err.message : failedMsg,
          });
        }
      });
    return () => abort.abort();
  }, [url, refresh, expiredMsg, failedMsg]);

  return result && result.url === url && result.refresh === refresh ? result : undefined;
}

export function FileBrowser({ rootLabel }: { rootLabel?: string }) {
  const { dict } = useI18n();
  const [folders, setFolders] = useState<string[]>([]);
  const [revision, setRevision] = useState(0);
  const [filter, setFilter] = useState('');
  const [selection, setSelection] = useState<string>();

  const currentDir = folders.join('/');
  const listing = useWorkspaceResource<WorkspaceDirectory>(
    toolsApi.filesBrowseUrl(currentDir),
    revision,
    dict.files.sessionExpired,
    dict.files.loadFailed,
  );
  const preview = useWorkspaceResource<WorkspacePreview>(
    selection ? toolsApi.filesPreviewUrl(selection) : undefined,
    revision,
    dict.files.sessionExpired,
    dict.files.loadFailed,
  );

  function openFolder(next: string[]) {
    setFolders(next);
    setFilter('');
    setSelection(undefined);
  }

  const shown = listing?.value?.entries.filter((entry) =>
    entry.name.toLowerCase().includes(filter.trim().toLowerCase()),
  );

  return (
    <section className="mx-auto h-full max-w-6xl overflow-y-auto p-4">
      <div className="flex flex-wrap items-center gap-2">
        <nav className="flex min-w-0 flex-1 flex-wrap items-center gap-1 text-sm">
          <Button variant="ghost" size="sm" onClick={() => openFolder([])}>
            {rootLabel || dict.files.rootLabel}
          </Button>
          {folders.map((folder, index) => (
            <span
              key={folders.slice(0, index + 1).join('/')}
              className="flex min-w-0 items-center gap-1"
            >
              <ChevronRight className="h-4 w-4 shrink-0 text-[var(--muted-fg)]" aria-hidden />
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openFolder(folders.slice(0, index + 1))}
              >
                {folder}
              </Button>
            </span>
          ))}
        </nav>
        <Button variant="outline" size="sm" onClick={() => setRevision((n) => n + 1)}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />
          {dict.common.refresh}
        </Button>
      </div>

      <FileUpload folder={folders.join('/')} onSaved={() => setRevision((n) => n + 1)} />

      <Input
        className="my-3 sm:max-w-xs"
        aria-label={dict.files.filterPlaceholder}
        placeholder={dict.files.filterPlaceholder}
        value={filter}
        onChange={(event) => setFilter(event.target.value)}
      />

      <div className={selection ? 'grid gap-4 md:grid-cols-2' : ''}>
        <div className="min-w-0 rounded-xl border border-[var(--border)] bg-[var(--card)]">
          {!listing && (
            <p role="status" className="p-4 text-xs text-[var(--muted-fg)]">
              {dict.files.loadingDir}
            </p>
          )}
          {listing?.error && (
            <p role="alert" className="p-4 text-xs text-red-600 dark:text-red-400">
              {listing.error}
            </p>
          )}
          {listing?.value?.truncated && (
            <p className="border-b border-[var(--border)] p-3 text-xs text-[var(--muted-fg)]">
              {dict.files.truncated}
            </p>
          )}
          {shown?.length === 0 && (
            <p className="p-4 text-xs text-[var(--muted-fg)]">
              {filter ? dict.files.emptyFilter : dict.files.emptyDir}
            </p>
          )}
          {shown && shown.length > 0 && (
            <ul className="divide-y divide-[var(--border)]">
              {shown.map((entry) => {
                const relative = [...folders, entry.name].join('/');
                const isFolder = entry.kind === 'folder';
                const Icon = isFolder ? Folder : FileText;
                return (
                  <li key={entry.name} className="flex min-w-0 items-center gap-2 pr-2">
                    <button
                      type="button"
                      title={entry.name}
                      className="flex h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 text-left text-sm hover:bg-[var(--muted)]"
                      onClick={() =>
                        isFolder ? openFolder([...folders, entry.name]) : setSelection(relative)
                      }
                    >
                      <Icon className="h-4 w-4 shrink-0 text-[var(--muted-fg)]" aria-hidden />
                      <span className="truncate">{entry.name}</span>
                    </button>
                    {!isFolder && (
                      <a
                        className="rounded p-2 hover:bg-[var(--muted)]"
                        href={toolsApi.filesDownloadUrl(relative)}
                        aria-label={formatTemplate(dict.files.download, { name: entry.name })}
                        download
                      >
                        <Download className="h-4 w-4" aria-hidden />
                      </a>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        {selection && (
          <article className="min-w-0 self-start rounded-xl border border-[var(--border)] bg-[var(--card)]">
            <header className="flex items-center justify-between gap-2 border-b border-[var(--border)] p-3">
              <strong className="truncate font-mono text-xs" title={selection}>
                {selection.split('/').at(-1)}
              </strong>
              <Button variant="ghost" size="sm" onClick={() => setSelection(undefined)}>
                {dict.common.close}
              </Button>
            </header>
            {!preview && (
              <p role="status" className="p-4 text-xs text-[var(--muted-fg)]">
                {dict.files.loadingPreview}
              </p>
            )}
            {preview?.error && (
              <p role="alert" className="p-4 text-xs text-red-600 dark:text-red-400">
                {preview.error}
              </p>
            )}
            {preview?.value && (
              <pre className="max-h-[65vh] overflow-auto p-3 font-mono text-xs leading-relaxed">
                {preview.value.content}
              </pre>
            )}
          </article>
        )}
      </div>
    </section>
  );
}
