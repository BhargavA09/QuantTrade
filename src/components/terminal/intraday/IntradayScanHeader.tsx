import React from 'react';
import { Bot, Clock, Radar, Radio, RotateCw } from 'lucide-react';
import type {
  MarketWideScanResponse,
  ScanOutcomeSummary,
} from '../../../services/api/marketWideScannerService';

interface IntradayScanHeaderProps {
  scanData: MarketWideScanResponse | null;
  lastRefreshed: string;
  loading: boolean;
  refreshing: boolean;
  sendingToBot: boolean;
  canSendToBot: boolean;
  outcomeStats: ScanOutcomeSummary | null;
  evaluatingOutcomes: boolean;
  showOutcomesPanel: boolean;
  onToggleOutcomesPanel: () => void;
  onEvaluateOutcomes: () => void;
  onSendTopPicksToBot: () => void;
  onRescan: () => void;
}

export const IntradayScanHeader: React.FC<IntradayScanHeaderProps> = ({
  scanData,
  lastRefreshed,
  loading,
  refreshing,
  sendingToBot,
  canSendToBot,
  outcomeStats,
  evaluatingOutcomes,
  showOutcomesPanel,
  onToggleOutcomesPanel,
  onEvaluateOutcomes,
  onSendTopPicksToBot,
  onRescan,
}) => {
  const bw = scanData?.brainWeights || {};

  return (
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
              <span>
                {lastRefreshed}
                {scanData?.scanTimeMs ? ` · ${(scanData.scanTimeMs / 1000).toFixed(1)}s` : ''}
              </span>
            </span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-black text-white tracking-tight">
            Whole-Market Intraday Picks
          </h1>

          <p className="text-xs text-zinc-300 max-w-3xl leading-relaxed">
            Scans <strong>hundreds of moving stocks across the entire market</strong>—small-caps, mid-caps,
            penny runners, gap-and-go breakouts, oversold bounces, and shorts—ranked by{' '}
            <strong>cost-adjusted Expected Value (EV%)</strong>, 5m VWAP/ORB microstructure, catalyst risk
            screening, and live Brain verification.
          </p>
        </div>

        <div className="flex items-center gap-2 flex-wrap shrink-0">
          <button
            onClick={onSendTopPicksToBot}
            disabled={sendingToBot || !canSendToBot}
            className="px-3.5 py-2.5 rounded-xl text-xs font-mono font-bold bg-zinc-800 hover:bg-zinc-700 text-cyan-300 border border-cyan-500/30 transition-all flex items-center gap-2 disabled:opacity-50"
            title="Push today's top market-wide EV picks directly into the Bot Trader watchlist"
          >
            <Bot className="w-4 h-4" />
            <span>{sendingToBot ? 'Syncing Bot…' : 'Send Top Picks to Bot'}</span>
          </button>
          <button
            onClick={onRescan}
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
            {scanData
              ? `${scanData.candidatesDiscovered} unique · ${scanData.candidatesDeepVerified} OHLCV verified`
              : 'Querying screeners…'}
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
            MOM {Math.round((bw.momentum || 0.29) * 100)}% · MR {Math.round((bw.mean_reversion || 0.21) * 100)}% · BRK{' '}
            {Math.round((bw.pattern_breakout || 0.19) * 100)}%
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
              {scanData.marketRegime.session?.phase?.replace(/_/g, ' ')} · Long ×{scanData.marketRegime.longSizeMult} / Short ×
              {scanData.marketRegime.shortSizeMult}
            </span>
          </div>
        ) : (
          <div className="text-zinc-500">Fetching SPY/QQQ 5m regime…</div>
        )}

        <div className="flex flex-wrap items-center gap-2">
          {outcomeStats && (
            <button
              onClick={onToggleOutcomesPanel}
              className="px-2.5 py-1 rounded-lg bg-zinc-950 border border-zinc-800 hover:border-zinc-600 text-zinc-300 tabular-nums"
            >
              Tracker: {outcomeStats.totalLogged} logged · {outcomeStats.resolvedCount} resolved
              {outcomeStats.overall.winRatePct != null ? ` (${outcomeStats.overall.winRatePct}% win)` : ''}
            </button>
          )}
          <button
            onClick={onEvaluateOutcomes}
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
              {outcomeStats.overall.avgReturnPct != null
                ? `${outcomeStats.overall.avgReturnPct >= 0 ? '+' : ''}${outcomeStats.overall.avgReturnPct}%`
                : '—'}{' '}
              · PF: {outcomeStats.overall.profitFactor != null ? outcomeStats.overall.profitFactor.toFixed(2) : '—'} · TP1 Hit:{' '}
              {outcomeStats.overall.tp1HitRatePct != null ? `${outcomeStats.overall.tp1HitRatePct}%` : '—'} · Brier:{' '}
              {outcomeStats.overall.brierScore != null ? outcomeStats.overall.brierScore : '—'}
            </span>
          </div>
          {(outcomeStats.bestSetup || outcomeStats.overall.expectancyGapPct != null) && (
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[10px] tabular-nums">
              <div className="rounded-lg bg-zinc-900/70 border border-zinc-800 px-2.5 py-1.5">
                <div className="text-zinc-500 uppercase">Avg Win / Loss</div>
                <div className="font-bold text-zinc-200">
                  <span className="text-emerald-400">
                    {outcomeStats.overall.avgWinPct != null ? `+${outcomeStats.overall.avgWinPct.toFixed(2)}%` : '—'}
                  </span>{' '}
                  /{' '}
                  <span className="text-rose-400">
                    {outcomeStats.overall.avgLossPct != null ? `${outcomeStats.overall.avgLossPct.toFixed(2)}%` : '—'}
                  </span>
                </div>
              </div>
              <div className="rounded-lg bg-zinc-900/70 border border-zinc-800 px-2.5 py-1.5">
                <div className="text-zinc-500 uppercase">Real vs Pred EV</div>
                <div className="font-bold text-zinc-200">
                  {outcomeStats.overall.expectancyGapPct != null ? (
                    <span className={outcomeStats.overall.expectancyGapPct >= 0 ? 'text-emerald-400' : 'text-amber-400'}>
                      {outcomeStats.overall.expectancyGapPct >= 0 ? '+' : ''}
                      {outcomeStats.overall.expectancyGapPct.toFixed(2)}%
                    </span>
                  ) : (
                    '—'
                  )}
                </div>
              </div>
              <div className="rounded-lg bg-zinc-900/70 border border-zinc-800 px-2.5 py-1.5 sm:col-span-2">
                <div className="text-zinc-500 uppercase">Best Performing Setup</div>
                <div className="font-bold text-emerald-300 truncate">
                  {outcomeStats.bestSetup
                    ? `${outcomeStats.bestSetup.setupType.replace(/_/g, ' ')} (${outcomeStats.bestSetup.winRatePct}% win · ${outcomeStats.bestSetup.avgReturnPct != null && outcomeStats.bestSetup.avgReturnPct >= 0 ? '+' : ''}${outcomeStats.bestSetup.avgReturnPct}%)`
                    : 'Collecting resolved setups…'}
                </div>
              </div>
            </div>
          )}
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
                      <td className={`py-1 pr-2 ${r.direction === 'SHORT' ? 'text-rose-400' : 'text-emerald-400'}`}>
                        {r.direction}
                      </td>
                      <td className="py-1 pr-2 text-right text-zinc-300">${r.entryPrice.toFixed(2)}</td>
                      <td className="py-1 pr-2 text-right text-zinc-400">
                        ${r.tp1Price.toFixed(2)} / ${r.stopPrice.toFixed(2)}
                      </td>
                      <td className="py-1 pr-2 text-center text-zinc-300">{r.status}</td>
                      <td
                        className={`py-1 text-right font-bold ${
                          (r.realizedReturnPct ?? 0) > 0
                            ? 'text-emerald-400'
                            : (r.realizedReturnPct ?? 0) < 0
                              ? 'text-rose-400'
                              : 'text-zinc-500'
                        }`}
                      >
                        {r.realizedReturnPct != null
                          ? `${r.realizedReturnPct >= 0 ? '+' : ''}${r.realizedReturnPct.toFixed(2)}%`
                          : 'OPEN'}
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
  );
};
