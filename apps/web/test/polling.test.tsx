import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { json, doc, stubFetch, ver } from './helpers';
import DocumentsPage from '../app/(app)/documents/page';

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('documents polling', () => {
  it('keeps polling after a failed refresh and recovers', async () => {
    const processing = doc({ latest: ver({ status: 'processing', progress: 40 }), current: null });
    const ready = doc();
    let n = 0;
    const fetchMock = stubFetch({
      'GET /api/documents': () => {
        n += 1;
        if (n === 1) return json({ documents: [processing] });
        if (n === 2) return Promise.reject(new TypeError('network down'));
        return json({ documents: [ready] });
      },
    });
    render(<DocumentsPage />);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.getByText('processing 40%')).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText(/couldn't refresh status/i)).toBeInTheDocument();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(screen.getByText('ready')).toBeInTheDocument();
    expect(screen.queryByText(/couldn't refresh status/i)).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(3);
  });
});
