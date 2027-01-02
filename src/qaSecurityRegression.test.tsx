import React from 'react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { resolveTickerSymbol } from './services/api/symbols';
import { resolveCurrencyDisplay, formatMarketPrice } from './utils/currencyFormat';
import { ErrorBoundary } from './components/ErrorBoundary';
import { offlineMarketVaultService } from './services/offlineMarketVaultService';
import { ApiClient } from './services/api/client';

describe('QA & Security Regression Suite', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('Ticker Resolution (no silent substitution)', () => {
    it('returns empty string for empty/whitespace queries instead of defaulting to SPY/NVDA', () => {
      expect(resolveTickerSymbol('')).toBe('');
      expect(resolveTickerSymbol('   ')).toBe('');
    });

    it('preserves unknown invalid tickers instead of fuzzy-substituting another company', () => {
      expect(resolveTickerSymbol('ZZZZINVALID123')).toBe('ZZZZINVALID123');
      expect(resolveTickerSymbol('INVALID_ZZZ999')).not.toBe('AMZN');
    });

    it('resolves exact known company names cleanly', () => {
      expect(resolveTickerSymbol('APPLE')).toBe('AAPL');
      expect(resolveTickerSymbol('Boeing')).toBe('BA');
    });
  });

  describe('Currency & Exchange Unit Formatting (GBp vs GBP)', () => {
    it('preserves London Stock Exchange pence (GBp/GBX) without mislabelling as GBP pounds', () => {
      const gbpMinor = resolveCurrencyDisplay('SHEL.L', 'GBp');
      expect(gbpMinor.code).toBe('GBp');
      expect(gbpMinor.isMinorUnit).toBe(true);
      expect(formatMarketPrice(3890, 'SHEL.L', 'GBp')).toBe('3890.00p');

      const gbxMinor = resolveCurrencyDisplay('SHEL.L', 'GBX');
      expect(gbxMinor.code).toBe('GBp');
      expect(formatMarketPrice(2540.5, 'SHEL.L', 'GBX')).toBe('2540.50p');
    });

    it('formats explicit GBP pounds with £ symbol and defaults missing .L currency to GBp', () => {
      expect(formatMarketPrice(38.9, 'SHEL.L', 'GBP')).toBe('£38.90');
      expect(resolveCurrencyDisplay('AZN.L', undefined).code).toBe('GBp');
      expect(formatMarketPrice(11250, 'AZN.L', '')).toBe('11250.00p');
    });

    it('returns em-dash for zero, negative, or non-finite prices', () => {
      expect(formatMarketPrice(0, 'AAPL', 'USD')).toBe('—');
      expect(formatMarketPrice(-10, 'AAPL', 'USD')).toBe('—');
      expect(formatMarketPrice(Number.NaN, 'AAPL', 'USD')).toBe('—');
      expect(formatMarketPrice(Number.POSITIVE_INFINITY, 'AAPL', 'USD')).toBe('—');
    });
  });

  describe('ErrorBoundary Sanitization & Recovery', () => {
    it('renders safe generic recovery UI without exposing internal paths, URLs, or stack traces', () => {
      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

      const ThrowingModule: React.FC = () => {
        throw new Error(
          'Failed to fetch dynamically imported module: https://internal.dev/src/components/analyst/AIAnalystView.tsx'
        );
      };

      render(
        <ErrorBoundary scopeLabel="AI Analyst" compact>
          <ThrowingModule />
        </ErrorBoundary>
      );

      expect(screen.getByRole('alert')).toBeInTheDocument();
      expect(screen.getByText(/Workspace Module Unavailable/i)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Retry/i })).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Terminal/i })).toBeInTheDocument();

      const bodyText = document.body.textContent || '';
      expect(bodyText).not.toContain('.tsx');
      expect(bodyText).not.toContain('http://');
      expect(bodyText).not.toContain('https://');
      expect(bodyText).not.toContain('AIAnalystView');

      consoleErrorSpy.mockRestore();
    });
  });

  describe('Offline Market Vault Schema Validation', () => {
    it('purges corrupt quote entries with negative or invalid prices', () => {
      const key = 'quant_market_vault_v5_quote_AAPL';
      localStorage.setItem(
        key,
        JSON.stringify({ ticker: 'AAPL', price: -5, cachedAtMs: Date.now() })
      );

      expect(offlineMarketVaultService.getQuote('AAPL')).toBeNull();
      expect(localStorage.getItem(key)).toBeNull();
    });

    it('purges corrupt bar entries that are not valid arrays', () => {
      const key = 'quant_market_vault_v5_bars_MSFT';
      localStorage.setItem(key, JSON.stringify({ not: 'an-array' }));

      expect(offlineMarketVaultService.getBars('MSFT')).toBeNull();
      expect(localStorage.getItem(key)).toBeNull();
    });
  });

  describe('ApiClient Coalescing & Rate-Limit Circuit Breaker', () => {
    it('coalesces concurrent identical GET requests into a single network fetch', async () => {
      const client = new ApiClient('');
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: true, symbol: 'AAPL' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      const [r1, r2, r3] = await Promise.all([
        client.fetchWithRetry('/api/test/coalesce'),
        client.fetchWithRetry('/api/test/coalesce'),
        client.fetchWithRetry('/api/test/coalesce'),
      ]);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(r1).toEqual({ ok: true, symbol: 'AAPL' });
      expect(r2).toEqual({ ok: true, symbol: 'AAPL' });
      expect(r3).toEqual({ ok: true, symbol: 'AAPL' });
    });

    it('opens circuit breaker after HTTP 429 and avoids hammering upstream', async () => {
      const client = new ApiClient('');
      const fetchMock = vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ error: 'Rate exceeded' }), {
          status: 429,
          headers: { 'content-type': 'application/json' },
        })
      );
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        client.fetchWithRetry('/api/test/ratelimit', { maxRetries: 1, skipCache: true })
      ).rejects.toThrow(/Rate limit|Rate exceeded/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);

      await expect(
        client.fetchWithRetry('/api/test/ratelimit', { maxRetries: 1, skipCache: true })
      ).rejects.toThrow(/circuit breaker/i);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
