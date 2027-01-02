import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ApiClient } from './services/api/client';
import { rateLimitBus } from './services/api/rateLimitBus';
import { OfflineConnectivityBanner } from './components/OfflineConnectivityBanner';
import App from './App';

describe('Cold-Load Request Budget & HTTP 429 Degraded Mode', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    rateLimitBus.resetForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('never auto-retries HTTP 429 and serves cached snapshot labeled CACHED if available', async () => {
    const client = new ApiClient('');
    localStorage.setItem(
      'quant_offline_resp_/api/stock/live-data/NVDA',
      JSON.stringify({ ticker: 'NVDA', quote: { currentPrice: 140.5 }, bars: [] })
    );

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Rate exceeded' }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'Retry-After': '45' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const res = await client.fetchWithRetry('/api/stock/live-data/NVDA', { maxRetries: 3 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res._isOfflineCached).toBe(true);
    expect(res.dataMode).toBe('CACHED');
    expect(rateLimitBus.getState().isRateLimited).toBe(true);
    expect(rateLimitBus.getState().retryAfterSec).toBe(45);
  });

  it('renders clear degraded banner on 429 and triggers manual Retry once on click', async () => {
    const retrySpy = vi.fn();
    const unsub = rateLimitBus.onUserRetry(retrySpy);

    rateLimitBus.reportRateLimit({
      status: 429,
      message: 'Rate limit exceeded. Auto-retries are paused.',
      retryAfterSec: 30,
      endpoint: '/api/stock/live-data/NVDA',
    });

    render(<OfflineConnectivityBanner />);

    expect(screen.getByRole('status')).toBeInTheDocument();
    expect(screen.getByText(/Rate Limit Reached \(HTTP 429\)/i)).toBeInTheDocument();
    expect(screen.getByText(/Suggested wait: ~30s/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Retry/i }));
    expect(retrySpy).toHaveBeenCalledTimes(1);
    expect(rateLimitBus.getState().isRateLimited).toBe(false);

    unsub();
  });

  it('keeps cold-load request budget <= 1 API call and opens 0 WebSockets / 0 SSE streams', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Rate exceeded' }), {
        status: 429,
        headers: { 'content-type': 'application/json' },
      })
    );
    const wsSpy = vi.fn();
    const esSpy = vi.fn();

    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('WebSocket', wsSpy);
    vi.stubGlobal('EventSource', esSpy);

    render(<App />);

    // App shell (sidebar, header, simulation disclaimer) renders immediately even when APIs 429
    expect(screen.getByText(/THEORETICAL \/ PAPER SIMULATION ONLY/i)).toBeInTheDocument();
    expect(screen.getAllByText(/Terminal/i).length).toBeGreaterThan(0);

    // Wait briefly for lazy terminal chunk mount & initial effect
    await waitFor(
      () => {
        expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
      },
      { timeout: 3000 }
    );

    expect(wsSpy).toHaveBeenCalledTimes(0);
    expect(esSpy).toHaveBeenCalledTimes(0);

    // Ensure no auto-retry storms or background polling calls fire after cold load
    await new Promise((r) => setTimeout(r, 300));
    expect(fetchMock.mock.calls.length).toBeLessThanOrEqual(1);
  });
});
