import { useEffect, useState } from 'react';
import { ExternalLink, Monitor, RefreshCw } from 'lucide-react';

import { useI18n } from '@/i18n';
import { Button, Card, CardContent, CardHeader, CardTitle, buttonVariants } from './ui';

type LiveBrowserViewProps = {
  checkUrl?: string;
  embedUrl?: string;
  demoMode?: boolean;
};

const DEFAULT_CHECK_URL = '/tools/browser/vnc.html';
const DEFAULT_EMBED_URL =
  '/tools/browser/vnc.html?autoconnect=true&resize=scale&reconnect=true&path=tools/browser/websockify';

type CheckResult = {
  revision: number;
  status: 'ready' | 'unauthorized' | 'unavailable';
  statusCode: number | null;
};

export function LiveBrowserView({
  checkUrl = DEFAULT_CHECK_URL,
  embedUrl = DEFAULT_EMBED_URL,
  demoMode = false,
}: LiveBrowserViewProps) {
  const { dict } = useI18n();
  const [revision, setRevision] = useState(0);
  const [result, setResult] = useState<CheckResult | null>(null);

  useEffect(() => {
    if (demoMode) return;
    const abort = new AbortController();

    void fetch(checkUrl, { signal: abort.signal, cache: 'no-store' })
      .then((response) => {
        if (abort.signal.aborted) return;
        if (response.status === 401 || response.status === 403) {
          setResult({ revision, status: 'unauthorized', statusCode: null });
          return;
        }
        if (!response.ok) {
          setResult({ revision, status: 'unavailable', statusCode: response.status });
          return;
        }
        setResult({ revision, status: 'ready', statusCode: null });
      })
      .catch(() => {
        if (!abort.signal.aborted) {
          setResult({ revision, status: 'unavailable', statusCode: null });
        }
      });

    return () => abort.abort();
  }, [revision, checkUrl, demoMode]);

  if (demoMode) {
    return (
      <div className="mx-auto max-w-3xl p-6">
        <Card>
          <CardHeader className="flex items-center gap-2">
            <Monitor className="h-4 w-4" />
            <CardTitle>{dict.browser.demoTitle}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3 text-sm text-[var(--muted-fg)]">
            <p>{dict.browser.demoDescription}</p>
            <div className="rounded-lg border border-[var(--border)] bg-[var(--muted)]/50 p-3 font-mono text-xs text-[var(--fg)]">
              <div>checkUrl: {checkUrl}</div>
              <div>embedUrl: {embedUrl}</div>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }

  const activeResult = result?.revision === revision ? result : null;
  const status = activeResult?.status ?? 'loading';
  const statusCode = activeResult?.statusCode ?? null;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--border)] px-4 py-2 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="font-medium">{dict.browser.title}</span>
          <span className="text-xs text-[var(--muted-fg)]">{dict.browser.hint}</span>
        </div>
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={() => setRevision((n) => n + 1)}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            {dict.browser.reconnect}
          </Button>
          <a
            href={embedUrl}
            target="_blank"
            rel="noopener noreferrer"
            className={buttonVariants({ variant: 'outline', size: 'sm' })}
          >
            <ExternalLink className="h-3.5 w-3.5" aria-hidden />
            {dict.browser.fullscreen}
          </a>
        </div>
      </div>

      <div className="min-h-0 flex-1">
        {status === 'loading' && (
          <p role="status" className="p-6 text-sm text-[var(--muted-fg)]">
            {dict.browser.connecting}
          </p>
        )}

        {status === 'unauthorized' && (
          <div role="alert" className="space-y-3 p-6 text-sm">
            <p className="text-red-600 dark:text-red-400">{dict.browser.unauthorized}</p>
            <a className="underline underline-offset-4" href="/">
              {dict.session.openT3}
            </a>
          </div>
        )}

        {status === 'unavailable' && (
          <div role="alert" className="space-y-2 p-6 text-sm">
            <p className="text-red-600 dark:text-red-400">
              {dict.browser.unavailable}
              {statusCode ? ` (HTTP ${statusCode})` : ''}.
            </p>
            <p className="text-xs text-[var(--muted-fg)]">{dict.browser.unavailableHint}</p>
          </div>
        )}

        {status === 'ready' && (
          <div className="h-full w-full bg-black">
            <iframe
              key={revision}
              title={dict.browser.title}
              src={embedUrl}
              className="h-full w-full border-0"
              allow="clipboard-read; clipboard-write; fullscreen"
            />
          </div>
        )}
      </div>
    </div>
  );
}
