// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileUpload } from '@/components/FileUpload';
import { I18nProvider } from '@/i18n';

function jsonResponse(payload: unknown, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('FileUpload', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    cleanup();
  });

  it('uploads multi-chunk files with retry recovery and invokes onSaved + copy path', async () => {
    const clipboardSpy = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: clipboardSpy },
    });

    const content = 'abcdefghij'; // 10 bytes, chunkSize=4 => 3 chunks
    const file = new File([content], 'bundle.tar.gz', { type: 'application/gzip' });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      // start
      .mockResolvedValueOnce(jsonResponse({ id: 'session-1', chunkSize: 4, offset: 0 }, 201))
      // chunk 1 succeeds
      .mockResolvedValueOnce(jsonResponse({ offset: 4 }))
      // chunk 2 fails transiently with 502, then succeeds on retry
      .mockResolvedValueOnce(jsonResponse({ error: 'Bad gateway' }, 502))
      .mockResolvedValueOnce(jsonResponse({ offset: 8 }))
      // chunk 3 succeeds
      .mockResolvedValueOnce(jsonResponse({ offset: 10 }))
      // finish
      .mockResolvedValueOnce(jsonResponse({ path: 'apps/bundle.tar.gz', size: 10 }, 201));

    const onSaved = vi.fn();
    render(
      <I18nProvider>
        <FileUpload folder="apps" onSaved={onSaved} />
      </I18nProvider>,
    );

    const input = screen.getByLabelText('Choose file') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [file] } });

    const savedBanner = await screen.findByText(/Saved to apps\/bundle\.tar\.gz/, {}, { timeout: 3000 });
    expect(savedBanner).toBeTruthy();
    expect(onSaved).toHaveBeenCalledWith('apps/bundle.tar.gz');
    expect(fetchSpy).toHaveBeenCalledTimes(6);

    const copyBtn = screen.getByRole('button', { name: /Copy path/i });
    await act(async () => {
      fireEvent.click(copyBtn);
    });
    expect(clipboardSpy).toHaveBeenCalledWith('apps/bundle.tar.gz');
  });

  it('aborts in-flight upload on cancel, calls DELETE cleanup, and avoids error banner', async () => {
    let deleteCalled = false;
    let putSignal: AbortSignal | undefined;

    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/files/upload') && init?.method === 'POST') {
        return Promise.resolve(jsonResponse({ id: 'session-cancel', chunkSize: 1024, offset: 0 }, 201));
      }
      if (init?.method === 'PUT') {
        putSignal = init.signal ?? undefined;
        return new Promise((_resolve, reject) => {
          putSignal?.addEventListener('abort', () => {
            reject(new DOMException('Aborted', 'AbortError'));
          });
        });
      }
      if (init?.method === 'DELETE' && url.includes('/files/upload/session-cancel')) {
        deleteCalled = true;
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      return Promise.reject(new Error(`Unexpected fetch: ${init?.method} ${url}`));
    });

    const addBeforeUnload = vi.spyOn(window, 'addEventListener');
    const removeBeforeUnload = vi.spyOn(window, 'removeEventListener');

    render(
      <I18nProvider>
        <FileUpload folder="" />
      </I18nProvider>,
    );

    const input = screen.getByLabelText('Choose file') as HTMLInputElement;
    const file = new File([new Uint8Array(64)], 'large.iso');
    fireEvent.change(input, { target: { files: [file] } });

    const cancelBtn = await screen.findByRole('button', { name: /Cancel/i });
    expect(addBeforeUnload).toHaveBeenCalledWith('beforeunload', expect.any(Function));

    fireEvent.click(cancelBtn);

    await waitFor(() => {
      expect(deleteCalled).toBe(true);
    });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(removeBeforeUnload).toHaveBeenCalledWith('beforeunload', expect.any(Function));
  });

  it('supports drag-and-drop and shows localized error on session expiration (401)', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse({ error: 'Authentication required' }, 401),
    );

    const { container } = render(
      <I18nProvider>
        <FileUpload folder="builds" />
      </I18nProvider>,
    );

    const dropzone = container.firstElementChild as HTMLElement;
    const file = new File(['abc'], 'drop.txt', { type: 'text/plain' });
    fireEvent.drop(dropzone, { dataTransfer: { files: [file] } });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Session expired');
  });
});
