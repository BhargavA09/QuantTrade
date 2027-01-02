import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import React from 'react';
import { defaultApiClient } from '../../services/api/client';
import {
  getBotStatus,
  getBotHistory,
  getPredictionLog,
  type BotStatusResponse,
} from '../../services/botTraderService';
import { BotTraderView } from './BotTraderView';

const makeStatus = (overrides: Partial<BotStatusResponse> = {}): BotStatusResponse => ({
  success: true,
  running: false,
  executionMode: 'SIMULATION_PAPER_ONLY',
  modeLabel: 'THEORETICAL / SIMULATED — no real money, no orders placed',
  brokerConnected: false,
  noBrokerNotice: 'No brokerage connection — internal theoretical simulation only.',
  killSwitchTriggered: false,
  killSwitchReason: '',
  tickCount: 0,
  lastTickAt: null,
  lastError: null,
  dataErrors: {},
  config: {
    watchlist: ['SPY', 'AAPL'],
    strategyId: 'composite_brain',
    executionMode: 'SIMULATION_PAPER_ONLY',
    pollIntervalSec: 60,
    initialCapital: 100000,
    cash: 100000,
    maxPositionPct: 0.15,
    maxOpenPositions: 4,
    dailyLossLimitPct: 0.03,
    stopAtrMult: 2,
    takeProfitAtrMult: 3,
    slippageBps: 5,
    allowShort: false,
    totalCommissions: 0,
    totalSlippage: 0,
    realizedPnl: 0,
    killSwitchTriggered: false,
    killSwitchReason: '',
    dayStartDate: '2026-12-30',
    dayStartEquity: 100000,
    autoLearningFeedback: true,
    partialTpEnabled: true,
    tp1AtrMult: 1.5,
    trailingStopEnabled: true,
    regimeFilterEnabled: true,
    maxPositionsPerSector: 2,
    catalystVetoEnabled: true,
    orderCooldownSec: 300,
    maxSpreadPct: 0.75,
  },
  strategies: [
    { id: 'composite_brain', name: 'Composite Quant Brain', description: 'Test' },
  ],
  portfolio: {
    initialCapital: 100000,
    cash: 100000,
    marketValue: 0,
    equity: 100000,
    unrealizedPnl: 0,
    realizedPnl: 0,
    totalReturnPct: 0,
    totalCommissions: 0,
    totalSlippage: 0,
  },
  metrics: {
    sharpe: 0,
    sortino: 0,
    calmar: 0,
    maxDrawdownPct: 0,
    maxDrawdownDuration: 0,
    dailyVar95: 0,
    closedTradeCount: 0,
    winRatePct: 0,
    profitFactor: 0,
    avgWinUsd: 0,
    avgLossUsd: 0,
    expectancyUsd: 0,
  },
  positions: [],
  latestSignals: [],
  equityCurve: [],
  recentClosedTrades: [],
  ...overrides,
});

describe('Sim Bot service caching & BotTraderView hardening', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('bypasses client GET cache for live bot status, history, and prediction log', async () => {
    const spy = vi.spyOn(defaultApiClient, 'fetchWithRetry').mockResolvedValue({ success: true } as any);
    await getBotStatus();
    await getBotHistory(50, 'ALL');
    await getPredictionLog();

    expect(spy).toHaveBeenCalledWith('/api/bot/status', expect.objectContaining({ skipCache: true }));
    expect(spy).toHaveBeenCalledWith('/api/bot/history?limit=50&type=ALL', expect.objectContaining({ skipCache: true }));
    expect(spy).toHaveBeenCalledWith('/api/predictions/log', expect.objectContaining({ skipCache: true }));
  });

  it('preserves slippageBps = 0 when saving config instead of substituting 5', async () => {
    vi.spyOn(defaultApiClient, 'fetchWithRetry').mockResolvedValue(makeStatus());
    const postSpy = vi.spyOn(defaultApiClient, 'post').mockResolvedValue({
      success: true,
      status: makeStatus(),
    });

    render(<BotTraderView />);
    await screen.findByText('Bot Trader');

    fireEvent.click(screen.getByRole('button', { name: /Config/i }));
    const slipInput = screen.getByLabelText(/Slippage \(bps\)/i) as HTMLInputElement;
    fireEvent.change(slipInput, { target: { value: '0' } });

    fireEvent.click(screen.getByRole('button', { name: /Save Config/i }));

    await waitFor(() => {
      expect(postSpy).toHaveBeenCalledWith(
        '/api/bot/config',
        expect.objectContaining({ slippageBps: 0, maxPositionPct: 0.15, dailyLossLimitPct: 0.03 }),
        expect.anything()
      );
    });
  });

  it('guards rapid double-clicks on Run One Cycle with a synchronous in-flight lock', async () => {
    vi.spyOn(defaultApiClient, 'fetchWithRetry').mockResolvedValue(makeStatus());
    let resolveTick!: (v: any) => void;
    const postSpy = vi.spyOn(defaultApiClient, 'post').mockImplementation(
      () =>
        new Promise((res) => {
          resolveTick = res;
        })
    );

    render(<BotTraderView />);
    await screen.findByText('Bot Trader');

    const btn = screen.getByRole('button', { name: /Run One Cycle/i });
    fireEvent.click(btn);
    fireEvent.click(btn);

    expect(postSpy).toHaveBeenCalledTimes(1);
    expect(postSpy).toHaveBeenCalledWith('/api/bot/tick', { forceRefresh: true }, expect.anything());

    await act(async () => {
      resolveTick({
        success: true,
        tickNumber: 1,
        symbolsChecked: 2,
        signalsGenerated: 0,
        fillsExecuted: 0,
        cycleDiagnostics: [],
        status: makeStatus({ tickCount: 1 }),
      });
    });
  });

  it('skips polling when tab is hidden and prevents overlapping silent status polls', async () => {
    vi.useFakeTimers();
    let resolvePoll!: (v: any) => void;
    const fetchSpy = vi
      .spyOn(defaultApiClient, 'fetchWithRetry')
      .mockResolvedValueOnce(makeStatus({ running: true }))
      .mockImplementation(
        () =>
          new Promise((res) => {
            resolvePoll = res;
          })
      );

    render(<BotTraderView />);
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Hidden tab skips poll
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    await act(async () => {
      vi.advanceTimersByTime(15000);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    // Visible tab triggers 1 poll; next interval while still pending must NOT overlap
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    await act(async () => {
      vi.advanceTimersByTime(15000);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    await act(async () => {
      vi.advanceTimersByTime(15000);
    });
    expect(fetchSpy).toHaveBeenCalledTimes(2);

    await act(async () => {
      resolvePoll(makeStatus({ running: true, tickCount: 2 }));
      await Promise.resolve();
    });
  });
});
