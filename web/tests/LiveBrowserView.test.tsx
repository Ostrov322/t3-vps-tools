// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { LiveBrowserView } from '@/components/LiveBrowserView';
import { I18nProvider } from '@/i18n';

const EXPECTED_EMBED_URL =
  '/tools/browser/vnc.html?autoconnect=true&resize=scale&reconnect=true&path=tools/browser/websockify';

function renderWithI18n() {
  return render(
    <I18nProvider>
      <LiveBrowserView />
    </I18nProvider>,
  );
}

describe('LiveBrowserView', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('renders the noVNC iframe and fullscreen link when endpoint returns 200', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response('<html></html>', { status: 200 }));

    renderWithI18n();

    const iframe = await screen.findByTitle('Live VPS Browser (Firefox)');
    expect(iframe.getAttribute('src')).toBe(EXPECTED_EMBED_URL);

    const fullscreen = screen.getByRole('link', { name: /Fullscreen/i });
    expect(fullscreen.getAttribute('href')).toBe(EXPECTED_EMBED_URL);
    expect(fetchSpy).toHaveBeenCalledWith('/tools/browser/vnc.html', expect.any(Object));
  });

  it('shows a session alert and no iframe when endpoint returns 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 401 }));

    renderWithI18n();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('session expired');
    expect(screen.queryByTitle('Live VPS Browser (Firefox)')).toBeNull();
  });

  it('recovers from 502 error alert when clicking Reconnect', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response('', { status: 502 }))
      .mockResolvedValueOnce(new Response('<html></html>', { status: 200 }));

    renderWithI18n();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('HTTP 502');

    fireEvent.click(screen.getByRole('button', { name: /Reconnect/i }));

    await waitFor(() => {
      const iframe = screen.getByTitle('Live VPS Browser (Firefox)');
      expect(iframe.getAttribute('src')).toBe(EXPECTED_EMBED_URL);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });
});
