import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  FileCode,
  FileSpreadsheet,
  History,
  Loader2,
  Plus,
  RotateCcw,
} from 'lucide-react';

import type { HostsContent, HostsPreviewResult, HostsValidationIssue } from '@shared/types';
import { formatTemplate, useI18n } from '@/i18n';
import { parseHostsContent, serializeHostsEntries } from '@/utils/hostsParser';
import { Button, Card, CardContent, CardHeader, CardTitle, Input } from './ui';

type HostsViewMode = 'table' | 'raw';

type HostsSectionProps = {
  content: HostsContent | null;
  draft: string;
  setDraft: (draft: string) => void;
  preview: HostsPreviewResult | null;
  setPreview: (preview: HostsPreviewResult | null) => void;
  loading: boolean;
  error: string | null;
  setError: (error: string | null) => void;
  onPreview: (content: string) => Promise<HostsPreviewResult | null>;
  onApply: (content: string) => Promise<unknown>;
  onRollback: (backupId: string) => Promise<unknown>;
  onRefresh: () => Promise<void>;
};

export function HostsSection({
  content,
  draft,
  setDraft,
  preview,
  setPreview,
  loading,
  error,
  setError,
  onPreview,
  onApply,
  onRollback,
  onRefresh,
}: HostsSectionProps) {
  const { dict } = useI18n();
  const [mode, setMode] = useState<HostsViewMode>('table');
  const [selectedBackup, setSelectedBackup] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [showSystem, setShowSystem] = useState(false);

  const { entries, issues } = useMemo(() => {
    if (!content) return { entries: [], issues: [] };
    return parseHostsContent(draft, content.protectedLines);
  }, [draft, content]);

  const hasConflict = issues.some((issue) => issue.code === 'conflict');

  const formatIssue = (issue: HostsValidationIssue) => {
    const line = formatTemplate(dict.hosts.linePrefix, { line: issue.lineNumber });
    if (issue.code === 'invalid_ip') return `${line}: ${dict.hosts.invalidIp}`;
    if (issue.code === 'missing_alias') return `${line}: ${dict.hosts.missingAlias}`;
    return `${line}: ${formatTemplate(dict.hosts.conflictAlias, { alias: issue.alias ?? '' })}`;
  };

  const updateEntry = (
    index: number,
    updates: Partial<{ ip: string; aliases: string[]; comment: string | null }>,
  ) => {
    const nextEntries = [...entries];
    const target = nextEntries[index];
    if (!target || target.isProtected) return;
    nextEntries[index] = { ...target, ...updates };
    setDraft(serializeHostsEntries(nextEntries));
    setPreview(null);
    setError(null);
  };

  const addEntry = () => {
    const nextEntries = [
      ...entries,
      {
        lineNumber: entries.length + 1,
        ip: '127.0.0.1',
        aliases: ['app.local'],
        comment: null,
        isProtected: false,
        raw: '',
      },
    ];
    setDraft(serializeHostsEntries(nextEntries));
    setPreview(null);
  };

  const removeEntry = (index: number) => {
    const target = entries[index];
    if (!target || target.isProtected) return;
    setDraft(serializeHostsEntries(entries.filter((_, idx) => idx !== index)));
    setPreview(null);
  };

  const handlePreview = async () => {
    setError(null);
    await onPreview(draft);
  };

  const handleApply = async () => {
    setError(null);
    await onApply(draft);
  };

  const handleRollback = async () => {
    if (!selectedBackup) return;
    if (!window.confirm(dict.hosts.confirmRollback)) return;
    setError(null);
    await onRollback(selectedBackup);
    setSelectedBackup(null);
  };

  const handleReload = () => {
    if (draft === content?.content || window.confirm(dict.hosts.confirmReload)) {
      void onRefresh();
    }
  };

  const canApply = !loading && issues.length === 0 && Boolean(preview?.changed) && preview?.content === draft;

  return (
    <Card>
      <CardHeader className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <CardTitle className="font-mono text-sm sm:text-base">{dict.hosts.title}</CardTitle>
        <div className="flex w-fit items-center gap-1 rounded-lg border border-[var(--border)] p-1">
          <button
            type="button"
            onClick={() => setMode('table')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              mode === 'table'
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'text-[var(--muted-fg)] hover:bg-[var(--accent)]/60'
            }`}
          >
            <FileSpreadsheet className="h-3.5 w-3.5" />
            {dict.hosts.tableMode}
          </button>
          <button
            type="button"
            onClick={() => setMode('raw')}
            className={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer ${
              mode === 'raw'
                ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                : 'text-[var(--muted-fg)] hover:bg-[var(--accent)]/60'
            }`}
          >
            <FileCode className="h-3.5 w-3.5" />
            {dict.hosts.rawMode}
          </button>
        </div>
      </CardHeader>

      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <Input
            className="min-w-0 flex-1"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            placeholder={dict.hosts.search}
            aria-label={dict.hosts.search}
          />
          <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--muted-fg)] select-none">
            <input
              type="checkbox"
              checked={showSystem}
              onChange={(event) => setShowSystem(event.target.checked)}
              className="rounded border-[var(--border)]"
            />
            {dict.hosts.showSystem}
          </label>
        </div>

        {mode === 'raw' ? (
          <textarea
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setPreview(null);
              setError(null);
            }}
            rows={12}
            className="w-full rounded-md border border-[var(--border)] bg-[var(--bg)] p-3 font-mono text-xs leading-relaxed text-[var(--fg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-500"
            aria-label={dict.hosts.rawAriaLabel}
            spellCheck={false}
          />
        ) : (
          <div className="h-[320px] overflow-auto rounded-md border border-[var(--border)]">
            <table className="w-full text-sm">
              <thead className="sticky top-0 z-10 bg-[var(--muted)] text-xs">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{dict.hosts.ip}</th>
                  <th className="px-3 py-2 text-left font-medium">{dict.hosts.aliases}</th>
                  <th className="px-3 py-2 text-left font-medium">{dict.hosts.comment}</th>
                  <th className="px-3 py-2 text-right font-medium">{dict.hosts.actions}</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry, index) => {
                  if (!showSystem && entry.isProtected) return null;
                  const query = search.trim().toLowerCase();
                  if (
                    query &&
                    ![entry.ip, ...entry.aliases, entry.comment || '']
                      .join(' ')
                      .toLowerCase()
                      .includes(query)
                  ) {
                    return null;
                  }
                  if (!entry.ip && entry.aliases.length === 0) {
                    return entry.raw.trim() ? (
                      <tr key={`comment-${index}`} className="border-t border-[var(--border)]">
                        <td colSpan={4} className="px-3 py-1.5 font-mono text-xs text-[var(--muted-fg)]">
                          {entry.raw}
                        </td>
                      </tr>
                    ) : null;
                  }
                  return (
                    <tr
                      key={`${entry.lineNumber}-${index}`}
                      className={`border-t border-[var(--border)] ${entry.isProtected ? 'bg-[var(--muted)]/40' : ''}`}
                    >
                      <td className="px-3 py-2">
                        <Input
                          value={entry.ip}
                          onChange={(event) => updateEntry(index, { ip: event.target.value })}
                          disabled={entry.isProtected}
                          className="h-8 min-w-[120px] font-mono text-xs"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          value={entry.aliases.join(' ')}
                          onChange={(event) =>
                            updateEntry(index, {
                              aliases: event.target.value.split(/\s+/).filter(Boolean),
                            })
                          }
                          disabled={entry.isProtected}
                          className="h-8 min-w-[180px] font-mono text-xs"
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          value={entry.comment ?? ''}
                          onChange={(event) =>
                            updateEntry(index, { comment: event.target.value || null })
                          }
                          disabled={entry.isProtected}
                          className="h-8 min-w-[140px] text-xs"
                        />
                      </td>
                      <td className="px-3 py-2 text-right">
                        {entry.isProtected ? (
                          <span className="text-xs text-[var(--muted-fg)]">
                            {dict.hosts.protected}
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => removeEntry(index)}
                            className="cursor-pointer text-xs text-red-600 hover:underline dark:text-red-400"
                          >
                            {dict.hosts.remove}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {issues.length > 0 && (
          <div
            className={`rounded-md border p-3 text-xs ${
              hasConflict
                ? 'border-amber-500/30 bg-amber-500/10 text-amber-700 dark:text-amber-300'
                : 'border-red-500/30 bg-red-500/10 text-red-600 dark:text-red-400'
            }`}
          >
            <div className="mb-1 flex items-center gap-1.5 font-medium">
              <AlertTriangle className="h-3.5 w-3.5" />
              {hasConflict ? dict.hosts.conflictsFound : dict.hosts.validationIssues}
            </div>
            <ul className="list-inside list-disc space-y-0.5">
              {issues.map((issue) => (
                <li key={`${issue.lineNumber}-${issue.code}-${issue.alias ?? ''}`}>
                  {formatIssue(issue)}
                </li>
              ))}
            </ul>
          </div>
        )}

        {preview && (
          <div className="space-y-2 rounded-md border border-[var(--border)] p-3">
            <div className="flex items-center justify-between">
              <div className="text-xs font-semibold">{dict.hosts.previewTitle}</div>
              {preview.changed ? (
                <span className="inline-flex items-center gap-1 text-xs text-amber-600 dark:text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  {dict.hosts.willChange}
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400">
                  <Check className="h-3.5 w-3.5" />
                  {dict.hosts.noChanges}
                </span>
              )}
            </div>
            {preview.warnings.length > 0 && (
              <ul className="list-inside list-disc text-xs text-amber-600 dark:text-amber-400">
                {preview.warnings.map((warning, idx) => (
                  <li key={idx}>{warning}</li>
                ))}
              </ul>
            )}
            <pre className="max-h-52 overflow-auto rounded bg-[var(--muted)] p-2.5 font-mono text-xs leading-relaxed">
              {preview.diff
                ? preview.diff.split('\n').map((line, idx) => {
                    const cls =
                      line.startsWith('+') && !line.startsWith('+++')
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : line.startsWith('-') && !line.startsWith('---')
                          ? 'text-red-600 dark:text-red-400'
                          : line.startsWith('@@')
                            ? 'text-sky-600 dark:text-sky-400'
                            : '';
                    return (
                      <div key={idx} className={cls}>
                        {line}
                      </div>
                    );
                  })
                : dict.hosts.noDiff}
            </pre>
          </div>
        )}

        {error && (
          <div className="rounded-md border border-red-500/30 bg-red-500/10 p-3 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}

        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void handlePreview()}
              disabled={loading || !content}
            >
              {loading && !preview && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {dict.hosts.preview}
            </Button>
            <Button size="sm" onClick={() => void handleApply()} disabled={!canApply}>
              {loading && preview && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {dict.hosts.apply}
            </Button>
            <Button variant="outline" size="sm" onClick={handleReload} disabled={loading}>
              {dict.hosts.reload}
            </Button>
            <Button variant="outline" size="sm" onClick={addEntry} disabled={loading}>
              <Plus className="h-3.5 w-3.5" />
              {dict.hosts.addRow}
            </Button>
          </div>

          {content && content.backups.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <History className="h-4 w-4 text-[var(--muted-fg)]" />
              <select
                value={selectedBackup ?? ''}
                onChange={(event) => setSelectedBackup(event.target.value || null)}
                className="h-8 rounded-md border border-[var(--border)] bg-[var(--bg)] px-2 text-xs text-[var(--fg)]"
              >
                <option value="">{dict.hosts.selectBackup}</option>
                {content.backups.map((backup) => (
                  <option key={backup.id} value={backup.id}>
                    {new Date(backup.createdAt).toLocaleString()}
                  </option>
                ))}
              </select>
              <Button
                variant="outline"
                size="sm"
                onClick={() => void handleRollback()}
                disabled={!selectedBackup || loading}
              >
                <RotateCcw className="h-3.5 w-3.5" />
                {dict.hosts.rollback}
              </Button>
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}
