import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Search,
  ShieldAlert,
  SlidersHorizontal,
  Target,
} from 'lucide-react';
import {
  evaluateScanOutcomes,
  fetchMarketWideIntradayPicks,
  IntradayScanMode,
  MarketWideIntradayPick,
  MarketWideScanResponse,
  ScanOutcomeSummary,
} from '../../services/api/marketWideScannerService';
import { autoScanBotWatchlist } from '../../services/botTraderService';
import { quantTraderBrain } from '../../services/QuantTraderBrain';
import { livePriceStreamService, LivePriceTick } from '../../services/api/livePriceStreamService';
import { IntradayScanHeader } from './intraday/IntradayScanHeader';
import { IntradayPickCard } from './intraday/IntradayPickCard';
import {
  buildCopyPlanText,
  INTRADAY_MODE_TABS,
  priceDecimalsFor,
} from './intraday/intradayUtils';

interface IntradaySuggestiveTradeViewProps {
  onNavigateToTerminal?: (ticker: string) => void;
  onTradeExecuted?: (message: string) => void;
}

export const IntradaySuggestiveTradeView: React.FC<IntradaySuggestiveTradeViewProps> = ({
  onNavigateToTerminal,
  onTradeExecuted,
}) => {
  const [activeMode, setActiveMode] = useState<IntradayScanMode>('ALL');
  const [excludePopular, setExcludePopular] = useState<boolean>(false);
  const [minDollarVolM, setMinDollarVolM] = useState<number>(2);
  const [scanData, setScanData] = useState<MarketWideScanResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [sendingToBot, setSendingToBot] = useState<boolean>(false);
  const [scanError, setScanError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState<string>('');
  const [customPick, setCustomPick] = useState<MarketWideIntradayPick | null>(null);
  const [customLoading, setCustomLoading] = useState<boolean>(false);

  const [expandedTicker, setExpandedTicker] = useState<string | null>(null);
  const [empiricalRecs, setEmpiricalRecs] = useState<Record<string, any>>({});
  const [outcomeStats, setOutcomeStats] = useState<ScanOutcomeSummary | null>(null);
  const [evaluatingOutcomes, setEvaluatingOutcomes] = useState<boolean>(false);
  const [showOutcomesPanel, setShowOutcomesPanel] = useState<boolean>(false);
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const [copiedTicker, setCopiedTicker] = useState<string | null>(null);
  const [flashingTickers, setFlashingTickers] = useState<Record<string, 'UP' | 'DOWN'>>({});
  const [livePrices, setLivePrices] = useState<Record<string, number>>({});
  const [lastRefreshed, setLastRefreshed] = useState<string>(() =>
    new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  );

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage((cur) => (cur === msg ? null : cur)), 4500);
  }, []);

  const scanAbortRef = useRef<AbortController | null>(null);

  const cancelScan = useCallback(() => {
    if (scanAbortRef.current) {
      scanAbortRef.current.abort();
      scanAbortRef.current = null;
    }
    setLoading(false);
    setRefreshing(false);
    setScanError('Scan cancelled. Click Rescan to try again.');
  }, []);

  const runScan = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      if (scanAbortRef.current) {
        scanAbortRef.current.abort();
      }
      const controller = new AbortController();
      scanAbortRef.current = controller;
      const timeoutId = window.setTimeout(() => controller.abort(), 15000);

      if (opts?.forceRefresh) setRefreshing(true);
      else setLoading(true);
      setScanError(null);
      try {
        const res = await Promise.race([
          fetchMarketWideIntradayPicks({
            mode: activeMode,
            limit: 16,
            excludePopular,
            minDollarVol: minDollarVolM * 1_000_000,
            deepVerify: true,
            refresh: Boolean(opts?.forceRefresh),
          }),
          new Promise<never>((_, reject) => {
            controller.signal.addEventListener('abort', () => {
              reject(new DOMException('Scan timed out or was cancelled.', 'AbortError'));
            }, { once: true });
          }),
        ]);
        if (controller.signal.aborted) return;
        if (!res.success) {
          throw new Error(res.error || 'Market scan failed');
        }
        setScanData(res);
        if (res.outcomeStats) setOutcomeStats(res.outcomeStats);
        setLastRefreshed(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }));
        const syms = (res.picks || []).map((p) => p.ticker).filter(Boolean);
        if (syms.length > 0) {
          livePriceStreamService.addTickers(syms.slice(0, 14));
        }
        if (opts?.forceRefresh) {
          showToast(
            `Scanned ${res.candidatesDiscovered} liquid stocks across US exchanges · ${res.positiveEvCount} positive-EV setups`
          );
        }
      } catch (err: any) {
        if (scanAbortRef.current === controller) {
          setScanError(
            err?.name === 'AbortError'
              ? 'Market scan timed out after 15s (upstream feed busy). Click Retry to rescan.'
              : err?.message || 'Unable to scan market right now.'
          );
        }
      } finally {
        window.clearTimeout(timeoutId);
        if (scanAbortRef.current === controller) {
          scanAbortRef.current = null;
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [activeMode, excludePopular, minDollarVolM, showToast]
  );

  useEffect(() => {
    void runScan();
    return () => {
      if (scanAbortRef.current) {
        scanAbortRef.current.abort();
        scanAbortRef.current = null;
      }
    };
  }, [runScan]);

  useEffect(() => {
    const unsub = livePriceStreamService.subscribeTick((tick: LivePriceTick) => {
      if (tick.price > 0) {
        const sym = tick.ticker.toUpperCase();
        setLivePrices((prev) => (prev[sym] === tick.price ? prev : { ...prev, [sym]: tick.price }));
      }
      if (tick.direction === 'UP' || tick.direction === 'DOWN') {
        const dir: 'UP' | 'DOWN' = tick.direction;
        setFlashingTickers((prev) => ({ ...prev, [tick.ticker]: dir }));
        setTimeout(() => {
          setFlashingTickers((prev) => {
            const next = { ...prev };
            delete next[tick.ticker];
            return next;
          });
        }, 850);
      }
    });
    return () => unsub();
  }, []);

  const loadEmpiricalBacktest = async (ticker: string) => {
    const clean = (ticker || '').trim().toUpperCase();
    if (!/^[A-Z0-9.\-=^]{1,12}$/.test(clean) || empiricalRecs[clean]) return;
    try {
      const res = await fetch(`/api/stock/recommendation/${encodeURIComponent(clean)}`);
      if (res.ok) {
        const json = await res.json();
        if (json?.ticker) {
          setEmpiricalRecs((prev) => ({ ...prev, [clean]: json }));
        }
      }
    } catch {
      // silent
    }
  };

  // On-demand single-ticker lookup when searching outside current scan results
  useEffect(() => {
    const q = searchQuery.trim().toUpperCase();
    if (!q) {
      setCustomPick(null);
      return;
    }
    const existing = (scanData?.picks || []).some(
      (p) => p.ticker === q || p.name.toUpperCase().includes(q)
    );
    if (existing) {
      setCustomPick(null);
      return;
    }

    let cancelled = false;
    const target = q;
    if (!/^[A-Z0-9.\-=^]{1,12}$/.test(target)) {
      setCustomPick(null);
      return;
    }

    const timer = setTimeout(async () => {
      setCustomLoading(true);
      try {
        const res = await fetch(`/api/stock/recommendation/${encodeURIComponent(target)}`);
        if (!cancelled && res.ok) {
          const json = await res.json();
          const p = Number(json?.currentPrice || 0);
          if (p > 0) {
            setEmpiricalRecs((prev) => ({ ...prev, [target]: json }));
            const entry = Number(json.suggestedBuyEntry || p);
            const stop = Number(json.hardStopLoss || p * 0.97);
            const tp1 = Number(json.scalpTrimCap || p * 1.02);
            const tp2 = Number(json.outPriceCap || p * 1.04);
            const stopPct = ((entry - stop) / Math.max(1e-6, entry)) * 100;
            const tp1Pct = ((tp1 - entry) / Math.max(1e-6, entry)) * 100;
            const tp2Pct = ((tp2 - entry) / Math.max(1e-6, entry)) * 100;
            const hasMeasuredWr = typeof json?.empiricalBacktest?.winRatePct === 'number' && Number.isFinite(json.empiricalBacktest.winRatePct);
            const wr = hasMeasuredWr ? Number(json.empiricalBacktest.winRatePct) / 100 : null;
            const ev = wr !== null ? Number((wr * (0.5 * tp1Pct + 0.5 * tp2Pct) - (1 - wr) * stopPct - 0.14).toFixed(2)) : 0;
            setCustomPick({
              ticker: target,
              name: json.ticker || target,
              exchange: target.endsWith('.TO') ? 'TSX' : target.endsWith('.L') ? 'LSE' : 'US',
              sector: 'Custom Lookup',
              industry: '',
              capTier: p < 5 ? 'PENNY_RUNNER' : 'CUSTOM',
              isPopular: false,
              isHiddenGem: false,
              setupType: 'CUSTOM_ATR_PLAN',
              direction: 'LONG',
              recommendation: json.recommendation || 'BUY_ON_PULLBACK',
              recommendationScore: Number(json.recommendationScore || 60),
              rankScore: Number(json.recommendationScore || 60),
              actionTag: json.actionTag || 'ATR CALIBRATED',
              currentPrice: p,
              changePercent: 0,
              gapPercent: 0,
              open: p,
              high: p,
              low: p,
              vwap: p,
              volume: 0,
              relativeVolume: 1,
              dollarVolume: 0,
              marketCap: 0,
              rsi: 50,
              atrPct: Number(json.atrPct || 2.5),
              closeLocationPct: 50,
              suggestedBuyEntry: entry,
              suggestedBuyZone: json.suggestedBuyZone || { min: entry * 0.99, max: entry * 1.005, optimal: entry },
              scalpTrimCap: tp1,
              scalpTrimGainPct: Number(tp1Pct.toFixed(2)),
              outPriceCap: tp2,
              outPriceCapGainPct: Number(tp2Pct.toFixed(2)),
              hardStopLoss: stop,
              stopRiskPct: Number(stopPct.toFixed(2)),
              riskRewardRatio: json.riskRewardRatio || '1 : 1.7',
              riskRewardNumeric: (tp2 - entry) / Math.max(1e-6, entry - stop),
              winProbEstPct: wr !== null ? Number((wr * 100).toFixed(1)) : 0,
              expectedValuePct: ev,
              roundtripCostPct: 0.14,
              recommendedAllocPct: 5.0,
              suggestiveTimeWindow: json.suggestiveTimeWindow || '09:30 - 11:00 AM EST',
              capOutTimeLimit: json.capOutTimeLimit || '15:45 PM EST',
              optimalHoldingMinutes: json?.everydayResearch?.optimalHoldingMinutes || '30 - 90 Minutes',
              brainDiagnostics: {
                verified: Boolean(json?.empiricalBacktest?.hasHistoricalData),
                barCount: Number(json?.empiricalBacktest?.lookbackBars || 0),
                hurst: null,
                hurstRegime: 'UNVERIFIED',
                zScore20: null,
                forecasterHitRatePct: json?.empiricalBacktest?.winRatePct ?? null,
                forecasterProbUpPct: null,
                forecasterDirection: 'NEUTRAL',
                sharpe: 0,
                halfKellyPct: 0,
                brainWeightsUsed: {},
              },
              thesis: json?.everydayResearch?.whyBuyReason || `ATR-calibrated intraday plan for ${target}.`,
              riskFlags: ['Custom lookup — verify volume and bid/ask spread before entry'],
              source: 'Live-ATR-Endpoint',
              sleeves: ['CUSTOM'],
              scannedAt: new Date().toISOString(),
            });
          }
        }
      } catch {
        // ignore
      } finally {
        if (!cancelled) setCustomLoading(false);
      }
    }, 350);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery, scanData]);

  const displayedPicks = useMemo(() => {
    const base = scanData?.picks || [];
    const q = searchQuery.trim().toUpperCase();
    if (!q) return base;
    const filtered = base.filter(
      (p) =>
        p.ticker.includes(q) ||
        p.name.toUpperCase().includes(q) ||
        p.sector.toUpperCase().includes(q) ||
        p.setupType.includes(q)
    );
    if (customPick && !filtered.some((p) => p.ticker === customPick.ticker)) {
      return [customPick, ...filtered];
    }
    return filtered;
  }, [scanData, searchQuery, customPick]);

  const handleCopyPlan = (pick: MarketWideIntradayPick) => {
    try {
      void navigator?.clipboard?.writeText(buildCopyPlanText(pick));
    } catch {
      // ignore
    }
    setCopiedTicker(pick.ticker);
    showToast(`Copied intraday trade plan for ${pick.ticker}`);
    setTimeout(() => setCopiedTicker(null), 2500);
  };

  const handleLogEntry = (pick: MarketWideIntradayPick) => {
    const dir = pick.direction === 'SHORT' ? 'SHORT' : 'LONG';
    try {
      quantTraderBrain.executeOrder(
        pick.ticker,
        dir,
        pick.suggestedBuyEntry,
        `Market-Wide Scan: ${pick.setupType} (EV ${pick.expectedValuePct >= 0 ? '+' : ''}${pick.expectedValuePct.toFixed(2)}%)`
      );
      const dec = priceDecimalsFor(pick.currentPrice);
      const msg = `Logged ${dir} setup for ${pick.ticker} @ $${pick.suggestedBuyEntry.toFixed(dec)} · Target $${pick.outPriceCap.toFixed(dec)}`;
      showToast(msg);
      if (onTradeExecuted) onTradeExecuted(msg);
    } catch {
      showToast(`Prepared ${dir} entry for ${pick.ticker} @ $${pick.suggestedBuyEntry}`);
    }
  };

  const handleEvaluateOutcomes = async () => {
    setEvaluatingOutcomes(true);
    try {
      const res = await evaluateScanOutcomes();
      setOutcomeStats(res);
      showToast(
        `Outcomes refreshed: ${res.updatedCount ?? 0} updated · ${res.resolvedCount} resolved (${
          res.overall.winRatePct != null ? `${res.overall.winRatePct}% win` : 'pending'
        })`
      );
    } catch (err: any) {
      showToast(err?.message || 'Unable to evaluate outcomes right now.');
    } finally {
      setEvaluatingOutcomes(false);
    }
  };

  const handleSendTopPicksToBot = async () => {
    const syms = displayedPicks.slice(0, 8).map((p) => p.ticker);
    if (syms.length === 0) return;
    setSendingToBot(true);
    try {
      const res = await autoScanBotWatchlist({
        symbols: syms,
        excludePopular,
        forceRefresh: false,
      });
      if (res.success) {
        showToast(`Sent ${syms.length} market-wide picks to Bot Trader: ${syms.join(', ')}`);
      } else {
        showToast(res.error || 'Could not update Bot Trader watchlist');
      }
    } catch (err: any) {
      showToast(err?.message || 'Failed to sync with Bot Trader');
    } finally {
      setSendingToBot(false);
    }
  };

  return (
    <div className="space-y-5">
      {toastMessage && (
        <div className="p-3 rounded-xl bg-emerald-950/80 border border-emerald-500/40 text-emerald-200 text-xs font-mono flex items-center justify-between shadow-xl">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{toastMessage}</span>
          </div>
          <button onClick={() => setToastMessage(null)} className="text-zinc-500 hover:text-white ml-2">
            ✕
          </button>
        </div>
      )}

      <IntradayScanHeader
        scanData={scanData}
        lastRefreshed={lastRefreshed}
        loading={loading}
        refreshing={refreshing}
        sendingToBot={sendingToBot}
        canSendToBot={displayedPicks.length > 0}
        outcomeStats={outcomeStats}
        evaluatingOutcomes={evaluatingOutcomes}
        showOutcomesPanel={showOutcomesPanel}
        onToggleOutcomesPanel={() => setShowOutcomesPanel((v) => !v)}
        onEvaluateOutcomes={() => void handleEvaluateOutcomes()}
        onSendTopPicksToBot={() => void handleSendTopPicksToBot()}
        onRescan={() => void runScan({ forceRefresh: true })}
      />

      {/* Filters & Controls Bar */}
      <div className="flex flex-col gap-3 p-3 rounded-2xl bg-zinc-900/90 border border-zinc-800 shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
            {INTRADAY_MODE_TABS.map((tab) => (
              <button
                key={tab.id}
                onClick={() => setActiveMode(tab.id)}
                className={`px-3 py-1.5 rounded-xl text-xs font-mono font-bold whitespace-nowrap transition-all ${
                  activeMode === tab.id
                    ? 'bg-emerald-600 text-white shadow-md shadow-emerald-950/40'
                    : 'bg-zinc-950 text-zinc-400 hover:text-white hover:bg-zinc-800 border border-zinc-800'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="relative w-full lg:w-64 shrink-0">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter or check any ticker…"
              className="w-full bg-zinc-950 border border-zinc-800 rounded-xl pl-8 pr-7 py-1.5 text-xs text-white placeholder-zinc-500 font-mono focus:outline-none focus:border-emerald-500"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white text-xs font-mono"
              >
                ✕
              </button>
            )}
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800/80 text-xs font-mono">
          <div className="flex flex-wrap items-center gap-4">
            <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
              <input
                type="checkbox"
                checked={excludePopular}
                onChange={(e) => setExcludePopular(e.target.checked)}
                className="accent-cyan-500"
              />
              <span>Hide Popular Mega-Caps</span>
            </label>

            <div className="inline-flex items-center gap-2 text-zinc-400">
              <SlidersHorizontal className="w-3.5 h-3.5 text-zinc-500" />
              <span>Min $ Volume:</span>
              <select
                value={minDollarVolM}
                onChange={(e) => setMinDollarVolM(Number(e.target.value))}
                className="bg-zinc-950 border border-zinc-800 rounded-lg px-2 py-1 text-zinc-200 focus:outline-none focus:border-emerald-500"
              >
                <option value={1}>$1M+ (Broadest)</option>
                <option value={2}>$2M+ (Balanced)</option>
                <option value={5}>$5M+ (Liquid)</option>
                <option value={15}>$15M+ (Institutional)</option>
              </select>
            </div>
          </div>

          <span className="text-[11px] text-zinc-500 tabular-nums">
            Showing {displayedPicks.length} ranked opportunities{customLoading ? ' · checking custom ticker…' : ''}
          </span>
        </div>
      </div>

      {/* Error Banner */}
      {scanError && (
        <div className="p-4 rounded-xl bg-rose-950/50 border border-rose-500/40 text-rose-200 text-xs font-mono flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{scanError}</span>
          </div>
          <button
            onClick={() => void runScan({ forceRefresh: true })}
            className="px-3 py-1 rounded-lg bg-rose-900/60 hover:bg-rose-800/60 text-rose-100 border border-rose-500/30"
          >
            Retry
          </button>
        </div>
      )}

      {/* Picks Grid */}
      {loading ? (
        <div className="space-y-3">
          <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-zinc-900 border border-zinc-800 text-xs font-mono text-zinc-300">
            <span>Scanning market feeds (15s timeout)…</span>
            <button
              type="button"
              onClick={cancelScan}
              className="px-3 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-rose-300 border border-zinc-700 font-semibold"
            >
              Cancel Scan
            </button>
          </div>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="rounded-2xl bg-zinc-900/60 border border-zinc-800 p-5 space-y-4 animate-pulse"
              >
                <div className="flex justify-between">
                  <div className="h-6 w-32 bg-zinc-800 rounded" />
                  <div className="h-6 w-28 bg-zinc-800 rounded" />
                </div>
                <div className="h-24 bg-zinc-950 rounded-xl border border-zinc-800/80" />
                <div className="h-12 bg-zinc-950/60 rounded-xl" />
              </div>
            ))}
          </div>
        </div>
      ) : displayedPicks.length === 0 ? (
        <div className="p-12 text-center rounded-2xl bg-zinc-900/60 border border-zinc-800 space-y-2 font-mono">
          <Target className="w-8 h-8 text-zinc-600 mx-auto" />
          <div className="text-sm font-bold text-zinc-300">No stocks matched these scan filters</div>
          <p className="text-xs text-zinc-500">
            Try lowering Min $ Volume, turning off "Hide Popular Mega-Caps", or switching to "All Market EV".
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
          {displayedPicks.map((pick, idx) => (
            <IntradayPickCard
              key={pick.ticker}
              pick={pick}
              rank={idx + 1}
              liveSpot={livePrices[pick.ticker] || pick.currentPrice}
              flash={flashingTickers[pick.ticker]}
              isExpanded={expandedTicker === pick.ticker}
              copied={copiedTicker === pick.ticker}
              empiricalRec={empiricalRecs[pick.ticker]}
              onToggleExpand={() => {
                const next = expandedTicker === pick.ticker ? null : pick.ticker;
                setExpandedTicker(next);
                if (next) void loadEmpiricalBacktest(next);
              }}
              onCopyPlan={() => handleCopyPlan(pick)}
              onLogEntry={() => handleLogEntry(pick)}
              onNavigateToTerminal={onNavigateToTerminal}
            />
          ))}
        </div>
      )}

      {/* Disclaimer */}
      <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/80 text-[11px] text-zinc-400 font-mono flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            <strong>Quantitative Research Notice:</strong> Intraday picks are ranked by 5m intraday microstructure,
            historical OHLCV statistics, catalyst risk screening, and cost-adjusted expected value across US
            exchanges. Markets carry risk; use hard stop-losses and limit orders. Not financial advice.
          </span>
        </div>
        <span className="text-zinc-500 text-[10px]">
          Sources: {scanData?.sourcesUsed?.join(', ') || 'TradingView · Yahoo Finance'}
        </span>
      </div>
    </div>
  );
};
