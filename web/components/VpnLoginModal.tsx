import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';

import type { VpnLoginInput } from '@shared/types';
import { useI18n } from '@/i18n';
import { Button, Dialog, Input } from './ui';

type VpnLoginModalProps = {
  open: boolean;
  onClose: () => void;
  onSubmit: (input: VpnLoginInput) => Promise<{ ok: boolean; message?: string }>;
  loading: boolean;
};

export function VpnLoginModal({ open, onClose, onSubmit, loading }: VpnLoginModalProps) {
  const { dict } = useI18n();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const usernameRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => usernameRef.current?.focus(), 0);
    return () => window.clearTimeout(timer);
  }, [open]);

  const handleClose = useCallback(() => {
    setUsername('');
    setPassword('');
    setError(null);
    onClose();
  }, [onClose]);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next) handleClose();
    },
    [handleClose],
  );

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);

    const trimmedUsername = username.trim();
    if (!trimmedUsername || !password) {
      setError(dict.vpn.loginRequired);
      return;
    }

    const credentials = { username: trimmedUsername, password };
    setPassword('');
    const result = await onSubmit(credentials);
    if (result.ok) {
      setUsername('');
      setPassword('');
      onClose();
    } else if (result.message) {
      setError(result.message);
    }
  };

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <div className="border-b border-[var(--border)] p-4">
        <h2 className="text-base font-semibold">{dict.vpn.loginTitle}</h2>
        <p className="mt-1 text-xs text-[var(--muted-fg)]">{dict.vpn.loginDescription}</p>
      </div>
      <form onSubmit={handleSubmit} className="space-y-4 p-4">
        <div className="space-y-1.5">
          <label htmlFor="vpn-username" className="text-xs font-medium">
            {dict.vpn.usernameLabel}
          </label>
          <Input
            id="vpn-username"
            ref={usernameRef}
            type="text"
            value={username}
            onChange={(event) => setUsername(event.target.value)}
            placeholder={dict.vpn.usernamePlaceholder}
            disabled={loading}
            autoComplete="username"
          />
        </div>
        <div className="space-y-1.5">
          <label htmlFor="vpn-password" className="text-xs font-medium">
            {dict.vpn.passwordLabel}
          </label>
          <Input
            id="vpn-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={dict.vpn.passwordPlaceholder}
            disabled={loading}
            autoComplete="current-password"
          />
        </div>
        {error && (
          <div className="rounded-md border border-red-500/30 bg-red-500/10 p-2.5 text-xs text-red-600 dark:text-red-400">
            {error}
          </div>
        )}
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="outline" onClick={handleClose} disabled={loading}>
            {dict.common.cancel}
          </Button>
          <Button type="submit" disabled={loading || !username.trim() || !password}>
            {loading ? dict.vpn.connecting : dict.vpn.loginSubmit}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
