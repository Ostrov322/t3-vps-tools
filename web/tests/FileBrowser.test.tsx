// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileBrowser } from '@/components/FileBrowser';
import { I18nProvider } from '@/i18n';

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('FileBrowser', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('fetches directory listing once and previews selected UTF-8 file once', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({
          entries: [
            { name: 'src', kind: 'folder' },
            { name: 'README.md', kind: 'file' },
          ],
          truncated: false,
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ content: '# Demo Workspace\nHello' }));

    render(
      <I18nProvider>
        <FileBrowser rootLabel="Demo Workspace" />
      </I18nProvider>,
    );

    const fileButton = await screen.findByRole('button', { name: 'README.md' });
    // Wait a tick to ensure no extra render-loop fetches occur.
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/tools/api/files/browse?path=');

    fireEvent.click(fileButton);

    const previewText = await screen.findByText(/# Demo Workspace/);
    expect(previewText).toBeTruthy();
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(fetchSpy.mock.calls[1]?.[0]).toBe('/tools/api/files/preview?path=README.md');
  });
});
