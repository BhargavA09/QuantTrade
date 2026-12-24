import React from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  Copy,
  DollarSign,
  Sparkles,
  Target,
} from 'lucide-react';
import type { MarketWideIntradayPick } from '../../../services/api/marketWideScannerService';
import {
  currencySymbolForTicker,
  fmtCapTier,
  fmtMoneyShort,
  priceDecimalsFor,
} from './intradayUtils';

interface IntradayPickCardProps {
  pick: MarketWideIntradayPick;
  rank: number;
  liveSpot: number;
  flash?: 'UP' | 'DOWN';
  isExpanded: boolean;
  copied: boolean;
  empiricalRec?: any;
  onToggleExpand: () => void;
  onCopyPlan: () => void;
  onLogEntry: () => void;
  onNavigateToTerminal?: (ticker: string) => void;
}

export const IntradayPickCard: React.FC<IntradayPickCardProps> = ({
  pick,
  rank,
  liveSpot,
  flash,
  isExpanded,
  copied,
  empiricalRec,
  onToggleExpand,
  onCopyPlan,
  onLogEntry,
  onNavigateToTerminal,
}) => {
  const symCurr = currencySymbolForTicker(pick.ticker);
  const dec = priceDecimalsFor(liveSpot);
  const bd = pick.brainDiagnostics;
  const bt = empiricalRec?.empiricalBacktest;
  const isPosEv = pick.expectedValuePct >= 0;

  return (
    <div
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
              <span className="text-[10px] font-mono text-zinc-500 font-bold">#{rank}</span>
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
            onClick={onToggleExpand}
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
                    <strong className="text-zinc-200">{empiricalRec.atrPct}%</strong>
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
            onClick={onCopyPlan}
            className="px-3 py-2 rounded-xl text-xs font-mono font-bold bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition-all flex items-center gap-1.5 border border-zinc-700/60"
          >
            {copied ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copied ? 'Copied' : 'Plan'}</span>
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
          onClick={onLogEntry}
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
};
