import { useCallback, useEffect, useMemo, useState } from 'react';
import { Moon, Sun } from 'lucide-react';

import type { ToolsCapabilities } from '@shared/types';
import { useHostsState } from '@/hooks/useHostsState';
import { useVpnStatus } from '@/hooks/useVpnStatus';
import { useI18n } from '@/i18n';
import { FileBrowser } from './components/FileBrowser';
import { HostsSection } from './components/HostsSection';
import { LiveBrowserView } from './components/LiveBrowserView';
import { SessionGate } from './components/SessionGate';
import { VpnSection } from './components/VpnSection';
import { Badge, Button } from './components/ui';

type TabId = 'tools' | 'files' | 'browser';
const THEME_STORAGE_KEY = 't3-vps-tools-theme';

function readInitialDark(): boolean {
  try {
    const saved = window.localStorage.getItem(THEME_STORAGE_KEY);
    if (saved === 'dark') return true;
    if (saved === 'light') return false;
    return window.matchMedia?.('(prefers-color-scheme: dark)').matches ?? false;
  } catch {
    return false;
  }
}

function readRequestedTab(): TabId {
  const param = new URLSearchParams(window.location.search).get('tab');
  if (param === 'files') return 'files';
  if (param === 'browser') return 'browser';
  return 'tools';
}

function ToolsWorkspace({ capabilities }: { capabilities: ToolsCapabilities }) {
  const { lang, setLang, dict } = useI18n();
  const [dark, setDark] = useState(readInitialDark);
  const [requestedTab, setRequestedTab] = useState<TabId>(readRequestedTab);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', dark);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, dark ? 'dark' : 'light');
    } catch {
      // Ignore storage failures.
    }
  }, [dark]);

  useEffect(() => {
    const onPopState = () => setRequestedTab(readRequestedTab());
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  const enabledTabs = useMemo(() => {
    const tabs: { id: TabId; label: string }[] = [];
    if (capabilities.hosts.enabled || capabilities.vpn.enabled) {
      tabs.push({
        id: 'tools',
        label: capabilities.vpn.enabled ? dict.nav.toolsWithVpn : dict.nav.tools,
      });
    }
    if (capabilities.files.enabled) {
      tabs.push({ id: 'files', label: dict.nav.files });
    }
    if (capabilities.browser.enabled) {
      tabs.push({ id: 'browser', label: dict.nav.browser });
    }
    return tabs;
  }, [capabilities, dict.nav]);

  const activeTab = enabledTabs.some((tab) => tab.id === requestedTab)
    ? requestedTab
    : (enabledTabs[0]?.id ?? 'tools');

  const navigateTab = useCallback((tab: TabId) => {
    setRequestedTab(tab);
    const url = new URL(window.location.href);
    if (tab === 'tools') {
      url.searchParams.delete('tab');
    } else {
      url.searchParams.set('tab', tab);
    }
    window.history.pushState(null, '', url.toString());
  }, []);

  const vpn = useVpnStatus(capabilities.vpn.enabled);
  const hosts = useHostsState(activeTab === 'tools' && capabilities.hosts.enabled);

  return (
    <div className="flex h-dvh flex-col bg-[var(--bg)] text-[var(--fg)]">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border)] px-4 py-2.5 text-sm">
        <div className="flex flex-wrap items-center gap-4">
          <a
            className="font-medium underline underline-offset-4 hover:opacity-80"
            href="/"
          >
            {dict.common.backToT3}
          </a>
          <nav className="flex gap-1" aria-label={dict.common.appTitle}>
            {enabledTabs.map((tab) => (
              <button
                key={tab.id}
                type="button"
                aria-current={activeTab === tab.id ? 'page' : undefined}
                onClick={() => navigateTab(tab.id)}
                className={`cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  activeTab === tab.id
                    ? 'bg-[var(--accent)] text-[var(--accent-fg)]'
                    : 'text-[var(--muted-fg)] hover:bg-[var(--muted)] hover:text-[var(--fg)]'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </nav>
          {capabilities.demoMode && <Badge variant="info">{dict.common.demoBadge}</Badge>}
        </div>

        <div className="flex items-center gap-1.5">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => setLang(lang === 'en' ? 'ru' : 'en')}
          >
            {lang === 'en' ? 'RU' : 'EN'}
          </Button>
          <Button
            variant="ghost"
            size="icon"
            aria-label={dark ? dict.common.themeLight : dict.common.themeDark}
            onClick={() => setDark((prev) => !prev)}
          >
            {dark ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
        </div>
      </header>

      <main className="min-h-0 flex-1 overflow-hidden">
        {activeTab === 'files' && capabilities.files.enabled ? (
          <FileBrowser rootLabel={capabilities.files.rootLabel} />
        ) : activeTab === 'browser' && capabilities.browser.enabled ? (
          <LiveBrowserView
            checkUrl={capabilities.browser.checkUrl}
            embedUrl={capabilities.browser.embedUrl}
            demoMode={capabilities.demoMode}
          />
        ) : (
          <div className="h-full overflow-y-auto p-4">
            <div className="mx-auto max-w-4xl space-y-4">
              {capabilities.vpn.enabled && (
                <VpnSection
                  label={capabilities.vpn.label}
                  status={vpn.status}
                  loading={vpn.loading}
                  error={vpn.error}
                  onLogin={vpn.login}
                  onCancel={vpn.cancel}
                  onDisconnect={vpn.disconnect}
                  onRefresh={vpn.refresh}
                />
              )}
              {capabilities.hosts.enabled && (
                <HostsSection
                  content={hosts.content}
                  draft={hosts.draft}
                  setDraft={hosts.setDraft}
                  preview={hosts.preview}
                  setPreview={hosts.setPreview}
                  loading={hosts.loading}
                  error={hosts.error}
                  setError={hosts.setError}
                  onPreview={hosts.previewApply}
                  onApply={hosts.apply}
                  onRollback={hosts.rollback}
                  onRefresh={hosts.refresh}
                />
              )}
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export function App() {
  return (
    <SessionGate>
      {(capabilities) => <ToolsWorkspace capabilities={capabilities} />}
    </SessionGate>
  );
}
