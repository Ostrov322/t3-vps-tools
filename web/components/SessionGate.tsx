import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

import type { ToolsCapabilities } from '@shared/types';
import { toolsApi } from '@/api/client';
import { useI18n } from '@/i18n';

type GateState =
  | { status: 'loading' }
  | { status: 'allowed'; capabilities: ToolsCapabilities }
  | { status: 'sign-in' | 'forbidden' | 'unavailable' };

export function SessionGate({
  children,
}: {
  children: (capabilities: ToolsCapabilities) => ReactNode;
}) {
  const { dict } = useI18n();
  const [state, setState] = useState<GateState>({ status: 'loading' });

  useEffect(() => {
    const abort = new AbortController();

    async function check() {
      try {
        const sessionRes = await toolsApi.session(abort.signal);
        if (sessionRes.status === 401) {
          if (!abort.signal.aborted) setState({ status: 'sign-in' });
          return;
        }
        if (sessionRes.status === 403) {
          if (!abort.signal.aborted) setState({ status: 'forbidden' });
          return;
        }
        if (!sessionRes.ok) {
          if (!abort.signal.aborted) setState({ status: 'unavailable' });
          return;
        }
        const sessionBody = (await sessionRes.json()) as { authenticated?: boolean };
        if (sessionBody.authenticated !== true) {
          if (!abort.signal.aborted) setState({ status: 'unavailable' });
          return;
        }
        const capabilities = await toolsApi.capabilities(abort.signal);
        if (!abort.signal.aborted) setState({ status: 'allowed', capabilities });
      } catch {
        if (!abort.signal.aborted) setState({ status: 'unavailable' });
      }
    }

    void check();
    return () => abort.abort();
  }, []);

  if (state.status === 'allowed') {
    return <>{children(state.capabilities)}</>;
  }

  const messages: Record<'loading' | 'sign-in' | 'forbidden' | 'unavailable', string> = {
    loading: dict.session.checking,
    'sign-in': dict.session.signIn,
    forbidden: dict.session.forbidden,
    unavailable: dict.session.unavailable,
  };

  return (
    <main className="mx-auto flex max-w-lg flex-col gap-4 p-8 text-sm">
      <p role="status" className="text-[var(--fg)]">
        {messages[state.status]}
      </p>
      <a className="w-fit underline underline-offset-4 hover:opacity-80" href="/">
        {dict.session.openT3}
      </a>
    </main>
  );
}
