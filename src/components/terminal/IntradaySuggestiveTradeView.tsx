import React, { useState, useEffect, useMemo, useCallback } from 'react';
import {
  Clock,
  Target,
  ArrowUpRight,
  Sparkles,
  CheckCircle2,
  Copy,
  BarChart3,
  Search,
  RotateCw,
  ShieldAlert,
  Radio,
  BookOpen,
  DollarSign,
  ArrowRight,
  Radar,
  Bot,
  AlertTriangle,
  SlidersHorizontal,
} from 'lucide-react';
import {
  fetchMarketWideIntradayPicks,
  evaluateScanOutcomes,
  IntradayScanMode,
  MarketWideIntradayPick,
  MarketWideScanResponse,
  ScanOutcomeSummary,
} from '../../services/api/marketWideScannerService';
import { autoScanBotWatchlist } from '../../services/botTraderService';
import { quantTraderBrain } from '../../services/QuantTraderBrain';
import { findNearestRelevantMatch } from '../../utils/intelligentSearch';
import { livePriceStreamService, LivePriceTick } from '../../services/api/livePriceStreamService';

interface IntradaySuggestiveTradeViewProps {
  onNavigateToTerminal?: (ticker: string) => void;
  onTradeExecuted?: (message: string) => void;
}

const MODE_TABS: Array<{ id: IntradayScanMode; label: string }> = [
  { id: 'ALL', label: 'All Market EV' },
  { id: 'HIDDEN_GEMS', label: 'Hidden Gems' },
  { id: 'MOMENTUM', label: 'Momentum' },
  { id: 'BREAKOUT', label: 'Gap & Go' },
  { id: 'MEAN_REVERSION', label: 'Oversold Bounce' },
  { id: 'SHORT', label: 'Short Setups' },
  { id: 'PENNY', label: 'Penny (<$5)' },
];

function fmtMoneyShort(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  if (val >= 1e9) return `$${(val / 1e9).toFixed(1)}B`;
  if (val >= 1e6) return `$${(val / 1e6).toFixed(1)}M`;
  if (val >= 1e3) return `$${(val / 1e3).toFixed(0)}K`;
  return `$${val.toFixed(0)}`;
}

function fmtCapTier(tier: string): string {
  switch (tier) {
    case 'PENNY_RUNNER':
      return 'PENNY';
    case 'MICRO_CAP':
      return 'MICRO';
    case 'SMALL_CAP':
      return 'SMALL CAP';
    case 'MID_CAP':
      return 'MID CAP';
    case 'LARGE_CAP':
      return 'LARGE CAP';
    case 'MEGA_CAP':
      return 'MEGA CAP';
    default:
      return tier.replace(/_/g, ' ');
  }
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

  const runScan = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      if (opts?.forceRefresh) setRefreshing(true);
      else setLoading(true);
      setScanError(null);
      try {
        const res = await fetchMarketWideIntradayPicks({
          mode: activeMode,
          limit: 16,
          excludePopular,
          minDollarVol: minDollarVolM * 1_000_000,
          deepVerify: true,
          refresh: Boolean(opts?.forceRefresh),
        });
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
        setScanError(err?.message || 'Unable to scan market right now.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [activeMode, excludePopular, minDollarVolM, showToast]
  );

  useEffect(() => {
    void runScan();
  }, [runScan]);

  // Subscribe to real-time ticks so displayed prices stay live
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

  // On-demand single-ticker analysis when searching any stock outside the current scan list
  useEffect(() => {
    const q = searchQuery.trim().toUpperCase();
    if (!q || q.length < 1) {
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
    const fuzzy = findNearestRelevantMatch(q, 1);
    const target = (fuzzy.resolvedTicker || q).trim().toUpperCase();
    if (!/^[A-Z0-9.\-=^]{1,12}$/.test(target)) return;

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
            const wr = Number(json?.empiricalBacktest?.winRatePct ?? 50) / 100;
            const ev = Number((wr * (0.5 * tp1Pct + 0.5 * tp2Pct) - (1 - wr) * stopPct - 0.14).toFixed(2));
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
              winProbEstPct: Number((wr * 100).toFixed(1)),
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
    const symCurr =
      pick.ticker.endsWith('.TO') || pick.ticker.endsWith('.V')
        ? 'C$'
        : pick.ticker.endsWith('.L')
          ? '£'
          : pick.ticker.endsWith('.AS') || pick.ticker.endsWith('.PA') || pick.ticker.endsWith('.DE')
            ? '€'
            : '$';
    const dec = pick.currentPrice > 0 && pick.currentPrice < 1 ? 4 : pick.currentPrice < 5 ? 3 : 2;
    const planText = [
      `INTRADAY PICK · ${pick.ticker} (${pick.name}) [${fmtCapTier(pick.capTier)} · ${pick.exchange}]`,
      `Setup: ${pick.setupType.replace(/_/g, ' ')} · ${pick.recommendation.replace(/_/g, ' ')} · Score ${pick.recommendationScore}% · Net EV ${pick.expectedValuePct >= 0 ? '+' : ''}${pick.expectedValuePct.toFixed(2)}%`,
      `Spot: ${symCurr}${pick.currentPrice.toFixed(dec)} · VWAP: ${symCurr}${pick.vwap.toFixed(dec)} · RVol: ${pick.relativeVolume.toFixed(1)}x`,
      `Entry: ${symCurr}${pick.suggestedBuyEntry.toFixed(dec)} (Zone ${symCurr}${pick.suggestedBuyZone.min.toFixed(dec)} - ${symCurr}${pick.suggestedBuyZone.max.toFixed(dec)})`,
      `TP1 Scalp Trim (50%): ${symCurr}${pick.scalpTrimCap.toFixed(dec)} (+${pick.scalpTrimGainPct.toFixed(1)}%)`,
      `TP2 Out Price Cap: ${symCurr}${pick.outPriceCap.toFixed(dec)} (+${pick.outPriceCapGainPct.toFixed(1)}%)`,
      `Hard Stop-Loss: ${symCurr}${pick.hardStopLoss.toFixed(dec)} (-${pick.stopRiskPct.toFixed(1)}%) · R:R ${pick.riskRewardRatio}`,
      `Suggested Allocation (Half-Kelly): ${pick.recommendedAllocPct.toFixed(1)}% of equity`,
      `Window: ${pick.suggestiveTimeWindow} · Flat by ${pick.capOutTimeLimit}`,
      `Thesis: ${pick.thesis}`,
    ].join('\n');

    try {
      void navigator?.clipboard?.writeText(planText);
    } catch {
      // ignore
    }
    setCopiedTicker(pick.ticker);
    showToast(`Copied intraday trade plan for ${pick.ticker}`);
    setTimeout(() => setCopiedTicker(null), 2500);
  };

  const handleExecuteBuyOrder = (pick: MarketWideIntradayPick) => {
    const dir = pick.direction === 'SHORT' ? 'SHORT' : 'LONG';
    try {
      quantTraderBrain.executeOrder(
        pick.ticker,
        dir,
        pick.suggestedBuyEntry,
        `Market-Wide Scan: ${pick.setupType} (EV ${pick.expectedValuePct >= 0 ? '+' : ''}${pick.expectedValuePct.toFixed(2)}%)`
      );
      const dec = pick.currentPrice > 0 && pick.currentPrice < 1 ? 4 : pick.currentPrice < 5 ? 3 : 2;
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
        `Outcomes refreshed: ${res.updatedCount ?? 0} updated · ${res.resolvedCount} resolved (${res.overall.winRatePct != null ? `${res.overall.winRatePct}% win` : 'pending'})`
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

  const bw = scanData?.brainWeights || {};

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

      {/* Header Banner */}
      <div className="rounded-2xl bg-gradient-to-r from-zinc-900 via-zinc-900/95 to-emerald-950/40 border border-zinc-800 p-5 sm:p-6 shadow-2xl relative overflow-hidden">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-2">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="px-2.5 py-0.5 rounded-full text-[10px] font-black font-mono tracking-wider bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 flex items-center gap-1.5">
                <Radar className="w-3 h-3 text-emerald-400" />
                MARKET-WIDE INTRADAY SCANNER
              </span>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold font-mono bg-cyan-500/15 text-cyan-300 border border-cyan-500/30">
                NASDAQ · NYSE · AMEX
              </span>
              <span className="px-2 py-0.5 rounded text-[10px] font-bold font-mono bg-zinc-800 text-emerald-400 border border-zinc-700 flex items-center gap-1">
                <Radio className="w-3 h-3 animate-pulse" />
                LIVE EV RANKED
              </span>
              <span className="text-[11px] text-zinc-400 font-mono flex items-center gap-1">
                <Clock className="w-3 h-3 text-emerald-400" />
                <span>{lastRefreshed}{scanData?.scanTimeMs ? ` · ${(scanData.scanTimeMs / 1000).toFixed(1)}s` : ''}</span>
              </span>
            </div>

            <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
              Whole-Market Intraday Picks
            </h1>

            <p className="text-xs text-zinc-300 max-w-3xl leading-relaxed">
              Scans <strong>hundreds of moving stocks across the entire market</strong>—small-caps, mid-caps,
              penny runners, gap-and-go breakouts, and oversold bounces—not just popular mega-caps. Ranked
              strictly by <strong>cost-adjusted Expected Value (EV%)</strong>, live Brain weights, Hurst regime,
              and lagged logistic forecaster verification.
            </p>
          </div>

          <div className="flex items-center gap-2 flex-wrap shrink-0">
            <button
              onClick={() => void handleSendTopPicksToBot()}
              disabled={sendingToBot || displayedPicks.length === 0}
              className="px-3.5 py-2.5 rounded-xl text-xs font-mono font-bold bg-zinc-800 hover:bg-zinc-700 text-cyan-300 border border-cyan-500/30 transition-all flex items-center gap-2 disabled:opacity-50"
              title="Push today's top market-wide EV picks directly into the Bot Trader watchlist"
            >
              <Bot className="w-4 h-4" />
              <span>{sendingToBot ? 'Syncing Bot…' : 'Send Top Picks to Bot'}</span>
            </button>
            <button
              onClick={() => void runScan({ forceRefresh: true })}
              disabled={refreshing || loading}
              className="px-4 py-2.5 rounded-xl text-xs font-mono font-bold bg-emerald-600 hover:bg-emerald-500 text-white transition-all flex items-center gap-2 shadow-lg shadow-emerald-950/50 disabled:opacity-60"
            >
              <RotateCw className={`w-4 h-4 ${refreshing || loading ? 'animate-spin' : ''}`} />
              <span>{refreshing ? 'Scanning…' : 'Rescan Market'}</span>
            </button>
          </div>
        </div>

        {/* Live Scan Telemetry Strip */}
        <div className="mt-5 pt-4 border-t border-zinc-800/80 grid grid-cols-2 lg:grid-cols-4 gap-3 font-mono">
          <div className="p-3 rounded-xl bg-zinc-950/60 border border-zinc-800">
            <span className="text-[10px] text-zinc-500 uppercase block">Market Matches Scanned</span>
            <div className="text-lg font-black text-white tabular-nums">
              {scanData ? scanData.totalMatchesAcrossMarket.toLocaleString() : '—'}
            </div>
            <div className="text-[10px] text-zinc-400">
              {scanData ? `${scanData.candidatesDiscovered} unique · ${scanData.candidatesDeepVerified} OHLCV verified` : 'Querying screeners…'}
            </div>
          </div>

          <div className="p-3 rounded-xl bg-zinc-950/60 border border-zinc-800">
            <span className="text-[10px] text-zinc-500 uppercase block">Hidden Gems Found</span>
            <div className="text-lg font-black text-cyan-400 tabular-nums">
              {scanData ? scanData.hiddenGemsFound : '—'}
            </div>
            <div className="text-[10px] text-zinc-400">Non-popular small/mid/micro caps</div>
          </div>

          <div className="p-3 rounded-xl bg-zinc-950/60 border border-zinc-800">
            <span className="text-[10px] text-zinc-500 uppercase block">Positive Net EV Setups</span>
            <div className="text-lg font-black text-emerald-400 tabular-nums">
              {scanData ? `${scanData.positiveEvCount} / ${scanData.candidatesDeepVerified}` : '—'}
            </div>
            <div className="text-[10px] text-zinc-400">After slippage &amp; fee deductions</div>
          </div>

          <div className="p-3 rounded-xl bg-zinc-950/60 border border-zinc-800">
            <span className="text-[10px] text-zinc-500 uppercase block">Live Brain Weights</span>
            <div className="text-[11px] font-bold text-zinc-200 tabular-nums mt-0.5 leading-snug">
              MOM {Math.round((bw.momentum || 0.29) * 100)}% · MR {Math.round((bw.mean_reversion || 0.21) * 100)}% · BRK {Math.round((bw.pattern_breakout || 0.19) * 100)}%
            </div>
            <div className="text-[10px] text-zinc-400">Synced with continuous learning engine</div>
          </div>
        </div>

        {/* Live Market Regime & Outcome Calibration Bar */}
        <div className="mt-3 pt-3 border-t border-zinc-800/70 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5 text-[11px] font-mono">
          {scanData?.marketRegime ? (
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-2 py-0.5 rounded font-black text-[10px] border ${
                  scanData.marketRegime.regime === 'RISK_ON'
                    ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/40'
                    : scanData.marketRegime.regime === 'RISK_OFF'
                      ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                      : 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                }`}
              >
                {scanData.marketRegime.regime.replace('_', '-')}
              </span>
              <span className="text-zinc-300 tabular-nums">
                SPY{' '}
                <strong className={(scanData.marketRegime.spy?.changePercent ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {scanData.marketRegime.spy?.changePercent != null
                    ? `${scanData.marketRegime.spy.changePercent >= 0 ? '+' : ''}${scanData.marketRegime.spy.changePercent.toFixed(2)}%`
                    : '—'}
                </strong>
              </span>
              <span className="text-zinc-300 tabular-nums">
                QQQ{' '}
                <strong className={(scanData.marketRegime.qqq?.changePercent ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {scanData.marketRegime.qqq?.changePercent != null
                    ? `${scanData.marketRegime.qqq.changePercent >= 0 ? '+' : ''}${scanData.marketRegime.qqq.changePercent.toFixed(2)}%`
                    : '—'}
                </strong>
              </span>
              <span className="text-zinc-500">
                {scanData.marketRegime.session?.phase?.replace(/_/g, ' ')} · Long ×{scanData.marketRegime.longSizeMult} / Short ×{scanData.marketRegime.shortSizeMult}
              </span>
            </div>
          ) : (
            <div className="text-zinc-500">Fetching SPY/QQQ 5m regime…</div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {outcomeStats && (
              <button
                onClick={() => setShowOutcomesPanel((v) => !v)}
                className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-600 text-zinc-300 tabular-nums"
              >
                Tracker: {outcomeStats.totalLogged} logged · {outcomeStats.resolvedCount} resolved
                {outcomeStats.overall.winRatePct != null ? ` (${outcomeStats.overall.winRatePct}% win)` : ''}
              </button>
            )}
            <button
              onClick={() => void handleEvaluateOutcomes()}
              disabled={evaluatingOutcomes}
              className="px-2.5 py-1 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-cyan-300 border border-cyan-500/30 disabled:opacity-50"
            >
              {evaluatingOutcomes ? 'Evaluating…' : 'Check Outcomes'}
            </button>
          </div>
        </div>

        {showOutcomesPanel && outcomeStats && (
          <div className="mt-3 p-3.5 rounded-xl bg-zinc-950/90 border border-zinc-800 space-y-2.5 text-[11px] font-mono">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-bold text-zinc-200 uppercase text-[10px]">
                Empirical Pick Calibration (5m High/Low First-Touch Evaluation)
              </span>
              <span className="text-zinc-500 text-[10px] tabular-nums">
                Open: {outcomeStats.openCount} · Avg Return:{' '}
                {outcomeStats.overall.avgReturnPct != null ? `${outcomeStats.overall.avgReturnPct >= 0 ? '+' : ''}${outcomeStats.overall.avgReturnPct}%` : '—'}
                {' '}· TP1 Hit: {outcomeStats.overall.tp1HitRatePct != null ? `${outcomeStats.overall.tp1HitRatePct}%` : '—'}
                {' '}· Brier: {outcomeStats.overall.brierScore != null ? outcomeStats.overall.brierScore : '—'}
              </span>
            </div>
            {outcomeStats.recentOutcomes.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-[10px] tabular-nums">
                  <thead className="text-zinc-500 border-b border-zinc-800">
                    <tr>
                      <th className="text-left py-1 pr-2">Ticker</th>
                      <th className="text-left py-1 pr-2">Setup</th>
                      <th className="text-left py-1 pr-2">Dir</th>
                      <th className="text-right py-1 pr-2">Entry</th>
                      <th className="text-right py-1 pr-2">TP1 / SL</th>
                      <th className="text-center py-1 pr-2">Status</th>
                      <th className="text-right py-1">Realized</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/50">
                    {outcomeStats.recentOutcomes.slice(0, 8).map((r) => (
                      <tr key={r.id}>
                        <td className="py-1 pr-2 text-white font-bold">{r.ticker}</td>
                        <td className="py-1 pr-2 text-zinc-400">{r.setupType.replace(/_/g, ' ')}</td>
                        <td className={`py-1 pr-2 ${r.direction === 'SHORT' ? 'text-rose-400' : 'text-emerald-400'}`}>{r.direction}</td>
                        <td className="py-1 pr-2 text-right text-zinc-300">${r.entryPrice.toFixed(2)}</td>
                        <td className="py-1 pr-2 text-right text-zinc-400">${r.tp1Price.toFixed(2)} / ${r.stopPrice.toFixed(2)}</td>
                        <td className="py-1 pr-2 text-center text-zinc-300">{r.status}</td>
                        <td className={`py-1 text-right font-bold ${(r.realizedReturnPct ?? 0) > 0 ? 'text-emerald-400' : (r.realizedReturnPct ?? 0) < 0 ? 'text-rose-400' : 'text-zinc-500'}`}>
                          {r.realizedReturnPct != null ? `${r.realizedReturnPct >= 0 ? '+' : ''}${r.realizedReturnPct.toFixed(2)}%` : 'OPEN'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Filters & Controls Bar */}
      <div className="flex flex-col gap-3 p-3 rounded-2xl bg-zinc-900/90 border border-zinc-800 shadow-xl">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar py-0.5">
            {MODE_TABS.map((tab) => (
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
          {displayedPicks.map((pick, idx) => {
            const symCurr =
              pick.ticker.endsWith('.TO') || pick.ticker.endsWith('.V')
                ? 'C$'
                : pick.ticker.endsWith('.L')
                  ? '£'
                  : pick.ticker.endsWith('.AS') || pick.ticker.endsWith('.PA') || pick.ticker.endsWith('.DE')
                    ? '€'
                    : '$';
            const liveSpot = livePrices[pick.ticker] || pick.currentPrice;
            const dec = liveSpot > 0 && liveSpot < 1 ? 4 : liveSpot < 5 ? 3 : 2;
            const isExpanded = expandedTicker === pick.ticker;
            const flash = flashingTickers[pick.ticker];
            const bd = pick.brainDiagnostics;
            const emp = empiricalRecs[pick.ticker];
            const bt = emp?.empiricalBacktest;
            const isPosEv = pick.expectedValuePct >= 0;

            return (
              <div
                key={pick.ticker}
                className={`rounded-2xl bg-zinc-900/90 border p-5 space-y-4 shadow-xl transition-all duration-300 flex flex-col justify-between ${
                  flash === 'UP'
                    ? 'border-emerald-500/80 ring-1 ring-emerald-500/40'
                    : flash === 'DOWN'
                      ? 'border-rose-500/80 ring-1 ring-rose-500/40'
                      : 'border-zinc-800 hover:border-zinc-700'
                }`}
              >
                <div className="space-y-3">
                  {/* Card Header */}
                  <div className="flex items-start justify-between gap-3">
                    <div className="space-y-1 min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10px] font-mono text-zinc-500 font-bold">#{idx + 1}</span>
                        <span className="font-mono font-black text-lg text-white">{pick.ticker}</span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-zinc-800 text-zinc-300">
                          {pick.exchange}
                        </span>
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-mono bg-zinc-800/80 text-zinc-300 border border-zinc-700">
                          {fmtCapTier(pick.capTier)}
                        </span>
                        {pick.isHiddenGem && (
                          <span className="px-1.5 py-0.5 rounded text-[10px] font-mono font-bold bg-cyan-500/15 text-cyan-300 border border-cyan-500/35">
                            HIDDEN GEM
                          </span>
                        )}
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border ${
                            pick.direction === 'SHORT'
                              ? 'bg-rose-500/15 text-rose-300 border-rose-500/40'
                              : 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                          }`}
                        >
                          {pick.direction}
                        </span>
                        {pick.catalyst && pick.catalyst.sentiment !== 'NEUTRAL' && (
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-bold border ${
                              pick.catalyst.isToxic
                                ? 'bg-rose-600/25 text-rose-200 border-rose-500/60'
                                : pick.catalyst.sentiment === 'NEGATIVE'
                                  ? 'bg-amber-500/15 text-amber-300 border-amber-500/40'
                                  : 'bg-emerald-500/20 text-emerald-200 border-emerald-500/40'
                            }`}
                            title={pick.catalyst.headline || pick.catalyst.tag}
                          >
                            {pick.catalyst.tag.replace(/_/g, ' ')}
                          </span>
                        )}
                      </div>
                      <div className="text-xs text-zinc-300 truncate">{pick.name}</div>
                      <div className="text-[10px] font-mono text-zinc-500">
                        {pick.setupType.replace(/_/g, ' ')} · {pick.sector}
                        {pick.intradayMicro?.available ? ` · ${pick.intradayMicro.orbStatus.replace(/_/g, ' ')}` : ''}
                      </div>
                    </div>

                    <div className="text-right shrink-0 space-y-1">
                      <span
                        className={`px-2.5 py-1 rounded-xl text-[11px] font-black font-mono tracking-wider inline-flex items-center gap-1 ${
                          pick.recommendation === 'STRONG_BUY'
                            ? 'bg-emerald-600 text-white'
                            : pick.recommendation === 'STRONG_SHORT'
                              ? 'bg-rose-600 text-white'
                              : pick.recommendation === 'AVOID_CATALYST'
                                ? 'bg-rose-900 text-rose-200 border border-rose-500/50'
                                : pick.recommendation === 'BUY_ON_PULLBACK' || pick.recommendation === 'SHORT_ON_POP'
                                  ? 'bg-cyan-600 text-white'
                                  : 'bg-amber-600 text-white'
                        }`}
                      >
                        <Sparkles className="w-3 h-3" />
                        <span>{pick.recommendation.replace(/_/g, ' ')}</span>
                      </span>
                      <div className="text-[11px] font-mono tabular-nums">
                        <span className={isPosEv ? 'text-emerald-400 font-bold' : 'text-rose-400 font-bold'}>
                          EV {isPosEv ? '+' : ''}
                          {pick.expectedValuePct.toFixed(2)}%
                        </span>
                        <span className="text-zinc-500"> · {pick.recommendationScore}%</span>
                      </div>
                    </div>
                  </div>

                  {/* Entry vs Out Price Cap Grid */}
                  <div className="grid grid-cols-2 gap-3 p-3.5 rounded-xl bg-zinc-950 border border-zinc-800/80 font-mono tabular-nums">
                    <div className="space-y-1">
                      <div className="text-[10px] uppercase font-bold text-zinc-400 flex items-center gap-1">
                        <Target className="w-3 h-3 text-emerald-400" />
                        <span>Entry Price</span>
                      </div>
                      <div className="text-xl font-black text-white">
                        {symCurr}
                        {pick.suggestedBuyEntry.toFixed(dec)}
                      </div>
                      <div className="text-[10px] text-zinc-400">
                        Zone:{' '}
                        <strong className="text-emerald-300">
                          {symCurr}
                          {pick.suggestedBuyZone.min.toFixed(dec)} – {symCurr}
                          {pick.suggestedBuyZone.max.toFixed(dec)}
                        </strong>
                      </div>
                      <div className="text-[10px] text-zinc-400">
                        Spot {symCurr}
                        {liveSpot.toFixed(dec)}{' '}
                        <span className={pick.changePercent >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                          ({pick.changePercent >= 0 ? '+' : ''}
                          {pick.changePercent.toFixed(2)}%)
                        </span>
                      </div>
                    </div>

                    <div className="space-y-1 text-right border-l border-zinc-800/80 pl-3">
                      <div className="text-[10px] uppercase font-bold text-zinc-400 flex items-center justify-end gap-1">
                        <ArrowUpRight className="w-3 h-3 text-cyan-400" />
                        <span>Out Cap (TP2)</span>
                      </div>
                      <div className="text-xl font-black text-cyan-400">
                        {symCurr}
                        {pick.outPriceCap.toFixed(dec)}
                      </div>
                      <div className="text-[10px] text-emerald-400 font-bold">
                        +{pick.outPriceCapGainPct.toFixed(1)}% · Trim 50% @ {symCurr}
                        {pick.scalpTrimCap.toFixed(dec)}
                      </div>
                      <div className="text-[10px] text-zinc-400">
                        VWAP {symCurr}
                        {pick.vwap.toFixed(dec)}
                      </div>
                    </div>
                  </div>

                  {/* Risk, Sizing & Liquidity Metrics Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px] font-mono tabular-nums p-2.5 rounded-xl bg-zinc-900/60 border border-zinc-800/60">
                    <div>
                      <span className="text-[9px] text-zinc-500 block uppercase">Stop / R:R</span>
                      <span className="text-rose-400 font-bold">
                        {symCurr}
                        {pick.hardStopLoss.toFixed(dec)}
                      </span>
                      <span className="text-[9px] text-zinc-400 block">{pick.riskRewardRatio}</span>
                    </div>
                    <div>
                      <span className="text-[9px] text-zinc-500 block uppercase">Half-Kelly Size</span>
                      <span className="text-emerald-300 font-bold">{pick.recommendedAllocPct.toFixed(1)}%</span>
                      <span className="text-[9px] text-zinc-400 block">
                        Win {pick.winProbEstPct.toFixed(0)}%{bd.calibrated ? ' (Cal)' : ''}
                      </span>
                    </div>
                    <div>
                      <span className="text-[9px] text-zinc-500 block uppercase">RVol / $Vol</span>
                      <span className="text-zinc-100 font-bold">{pick.relativeVolume.toFixed(1)}x</span>
                      <span className="text-[9px] text-zinc-400 block">{fmtMoneyShort(pick.dollarVolume)}</span>
                    </div>
                    <div>
                      <span className="text-[9px] text-zinc-500 block uppercase">Regime / RSI</span>
                      <span className="text-cyan-300 font-bold">
                        {bd.hurst != null ? `H ${bd.hurst.toFixed(2)}` : `ATR ${pick.atrPct}%`}
                      </span>
                      <span className="text-[9px] text-zinc-400 block">
                        RSI {pick.rsi.toFixed(0)} · CLV {pick.closeLocationPct}%
                      </span>
                    </div>
                  </div>

                  {/* Expandable Thesis & Diagnostics */}
                  <div>
                    <button
                      onClick={() => {
                        const next = isExpanded ? null : pick.ticker;
                        setExpandedTicker(next);
                        if (next) void loadEmpiricalBacktest(next);
                      }}
                      className="w-full flex items-center justify-between text-xs font-mono font-bold text-zinc-300 hover:text-white py-1"
                    >
                      <span className="flex items-center gap-1.5">
                        <BookOpen className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Why This Pick · Risk &amp; Brain Diagnostics</span>
                      </span>
                      <span className="text-[10px] text-cyan-400">{isExpanded ? 'Hide ▲' : 'Expand ▼'}</span>
                    </button>

                    {isExpanded && (
                      <div className="mt-1.5 p-3.5 rounded-xl bg-zinc-950 border border-zinc-800 space-y-2.5 text-[11px] font-mono text-zinc-300">
                        <p className="leading-relaxed text-zinc-200">{pick.thesis}</p>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-zinc-800/80 text-[10px] tabular-nums">
                          <div>
                            <span className="text-zinc-500 block">Hurst Regime</span>
                            <strong className="text-cyan-300">{bd.hurstRegime.replace(/_/g, ' ')}</strong>
                          </div>
                          <div>
                            <span className="text-zinc-500 block">OOS Hit Rate</span>
                            <strong className="text-emerald-400">
                              {bd.forecasterHitRatePct != null ? `${bd.forecasterHitRatePct}%` : '—'}
                            </strong>
                          </div>
                          <div>
                            <span className="text-zinc-500 block">Z-Score (20D)</span>
                            <strong className="text-zinc-200">{bd.zScore20 != null ? bd.zScore20 : '—'}</strong>
                          </div>
                          <div>
                            <span className="text-zinc-500 block">Cost Buffer</span>
                            <strong className="text-amber-300">-{pick.roundtripCostPct.toFixed(2)}%</strong>
                          </div>
                        </div>

                        {bt?.hasHistoricalData && (
                          <div className="pt-2 border-t border-zinc-800/80 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] tabular-nums">
                            <div>
                              <span className="text-zinc-500 block">60D ATR Win%</span>
                              <strong className={bt.winRatePct >= 50 ? 'text-emerald-400' : 'text-rose-400'}>
                                {bt.winRatePct}%
                              </strong>
                            </div>
                            <div>
                              <span className="text-zinc-500 block">Sample Signals</span>
                              <strong className="text-zinc-200">{bt.sampleTrades}</strong>
                            </div>
                            <div>
                              <span className="text-zinc-500 block">Profit Factor</span>
                              <strong className="text-cyan-400">{bt.profitFactor}x</strong>
                            </div>
                            <div>
                              <span className="text-zinc-500 block">14D Realized ATR</span>
                              <strong className="text-zinc-200">{emp.atrPct}%</strong>
                            </div>
                          </div>
                        )}

                        {pick.riskFlags.length > 0 && (
                          <div className="pt-2 border-t border-zinc-800/80 space-y-1">
                            <span className="text-[10px] text-amber-400 font-bold uppercase block">Risk Checks</span>
                            <ul className="list-disc list-inside text-[10px] text-zinc-400 space-y-0.5">
                              {pick.riskFlags.map((flag, i) => (
                                <li key={i}>{flag}</li>
                              ))}
                            </ul>
                          </div>
                        )}

                        <div className="pt-1 text-[10px] text-zinc-500">
                          Window: {pick.suggestiveTimeWindow} · Mandatory Exit: {pick.capOutTimeLimit}
                        </div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Action Bar */}
                <div className="pt-3 border-t border-zinc-800/80 flex items-center justify-between gap-2 flex-wrap">
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleCopyPlan(pick)}
                      className="px-3 py-2 rounded-xl text-xs font-mono font-bold bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition-all flex items-center gap-1.5 border border-zinc-700/60"
                    >
                      {copiedTicker === pick.ticker ? (
                        <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      <span>{copiedTicker === pick.ticker ? 'Copied' : 'Plan'}</span>
                    </button>

                    {onNavigateToTerminal && (
                      <button
                        onClick={() => onNavigateToTerminal(pick.ticker)}
                        className="px-3 py-2 rounded-xl text-xs font-mono font-bold bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition-all flex items-center gap-1.5 border border-zinc-700/60"
                      >
                        <BarChart3 className="w-3.5 h-3.5 text-cyan-400" />
                        <span>Chart</span>
                      </button>
                    )}
                  </div>

                  <button
                    onClick={() => handleExecuteBuyOrder(pick)}
                    className={`px-4 py-2 rounded-xl text-xs font-mono font-black uppercase tracking-wider text-white flex items-center gap-1.5 transition-all shadow-md ${
                      pick.direction === 'SHORT'
                        ? 'bg-rose-600 hover:bg-rose-500 shadow-rose-950/50'
                        : 'bg-emerald-600 hover:bg-emerald-500 shadow-emerald-950/50'
                    }`}
                  >
                    <DollarSign className="w-3.5 h-3.5" />
                    <span>{pick.direction === 'SHORT' ? 'Log Short' : 'Log Entry'}</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Disclaimer */}
      <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800/80 text-[11px] text-zinc-400 font-mono flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
          <span>
            <strong>Quantitative Research Notice:</strong> Intraday picks are ranked by historical OHLCV statistics,
            relative volume, and cost-adjusted expected value across US exchanges. Markets carry risk; use hard
            stop-losses and limit orders. Not financial advice.
          </span>
        </div>
        <span className="text-zinc-500 text-[10px]">
          Sources: {scanData?.sourcesUsed?.join(', ') || 'TradingView · Yahoo Finance'}
        </span>
      </div>
    </div>
  );
};
