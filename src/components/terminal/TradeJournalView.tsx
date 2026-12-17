import React, { useState, useEffect, useMemo } from 'react';
import {
  History,
  CheckCircle2,
  AlertTriangle,
  TrendingUp,
  ArrowUpRight,
  LineChart as LineChartIcon
} from 'lucide-react';
import {
  ResponsiveContainer,
  ComposedChart,
  Area,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ReferenceLine,
  ReferenceArea
} from 'recharts';
import {
  quantTraderBrain,
  TraderBrainState
} from '../../services/QuantTraderBrain';
import {
  fetchHistoricalPriceBars,
  HistoricalBarItem,
  HistoryRangeOption
} from '../../services/api/analysisService';
import {
  buildTradeTimelineData,
  TradeTimelineChartPoint
} from '../../utils/tradeTimelineMapper';

interface TradeJournalViewProps {
  onSelectTicker?: (ticker: string) => void;
}

const RANGE_OPTIONS: { id: HistoryRangeOption; label: string }[] = [
  { id: '1mo', label: '1M' },
  { id: '3mo', label: '3M' },
  { id: '6mo', label: '6M' },
  { id: '1y', label: '1Y' }
];

function formatPrice(val: number): string {
  if (!Number.isFinite(val)) return '$0.00';
  return val < 10 ? `$${val.toFixed(3)}` : `$${val.toFixed(2)}`;
}

const LongEntryDot = (props: any) => {
  const { cx, cy, value } = props;
  if (value === null || value === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return (
    <g>
      <polygon
        points={`${cx},${cy - 7} ${cx - 6},${cy + 5} ${cx + 6},${cy + 5}`}
        fill="#10b981"
        stroke="#09090b"
        strokeWidth={1.5}
      />
    </g>
  );
};

const ShortEntryDot = (props: any) => {
  const { cx, cy, value } = props;
  if (value === null || value === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return (
    <g>
      <polygon
        points={`${cx},${cy + 7} ${cx - 6},${cy - 5} ${cx + 6},${cy - 5}`}
        fill="#f59e0b"
        stroke="#09090b"
        strokeWidth={1.5}
      />
    </g>
  );
};

const WinExitDot = (props: any) => {
  const { cx, cy, value } = props;
  if (value === null || value === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return (
    <g>
      <circle cx={cx} cy={cy} r={8} fill="#10b981" fillOpacity={0.22} />
      <circle cx={cx} cy={cy} r={4.5} fill="#34d399" stroke="#09090b" strokeWidth={1.5} />
    </g>
  );
};

const LossExitDot = (props: any) => {
  const { cx, cy, value } = props;
  if (value === null || value === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return (
    <g>
      <circle cx={cx} cy={cy} r={8} fill="#f43f5e" fillOpacity={0.22} />
      <circle cx={cx} cy={cy} r={4.5} fill="#fb7185" stroke="#09090b" strokeWidth={1.5} />
    </g>
  );
};

const ActiveEntryDot = (props: any) => {
  const { cx, cy, value } = props;
  if (value === null || value === undefined || !Number.isFinite(cx) || !Number.isFinite(cy)) return null;
  return (
    <g>
      <polygon
        points={`${cx},${cy - 7} ${cx + 7},${cy} ${cx},${cy + 7} ${cx - 7},${cy}`}
        fill="#38bdf8"
        stroke="#09090b"
        strokeWidth={1.5}
      />
    </g>
  );
};

export const TradeJournalView: React.FC<TradeJournalViewProps> = ({ onSelectTicker }) => {
  const [brainState, setBrainState] = useState<TraderBrainState>(() => quantTraderBrain.getState());
  const [filter, setFilter] = useState<'ALL' | 'WIN' | 'LOSS'>('ALL');
  const [historyRange, setHistoryRange] = useState<HistoryRangeOption>('1mo');
  const [selectedChartTicker, setSelectedChartTicker] = useState<string>(() => {
    const init = quantTraderBrain.getState();
    return init.closedTrades?.[0]?.ticker || init.activeTrades?.[0]?.ticker || 'NVDA';
  });
  const [selectedTradeId, setSelectedTradeId] = useState<string | null>(null);
  const [historicalBars, setHistoricalBars] = useState<HistoricalBarItem[]>([]);
  const [isLoadingBars, setIsLoadingBars] = useState<boolean>(false);

  useEffect(() => {
    return quantTraderBrain.subscribe(setBrainState);
  }, []);

  const closedTrades = brainState.closedTrades || [];
  const activeTrades = brainState.activeTrades || [];

  const availableTickers = useMemo(() => {
    const seen = new Set<string>();
    const list: string[] = [];
    closedTrades.forEach((t) => {
      const sym = t.ticker.trim().toUpperCase();
      if (sym && !seen.has(sym)) {
        seen.add(sym);
        list.push(sym);
      }
    });
    activeTrades.forEach((t) => {
      const sym = t.ticker.trim().toUpperCase();
      if (sym && !seen.has(sym)) {
        seen.add(sym);
        list.push(sym);
      }
    });
    return list.length > 0 ? list : ['NVDA'];
  }, [closedTrades, activeTrades]);

  useEffect(() => {
    if (!availableTickers.includes(selectedChartTicker)) {
      setSelectedChartTicker(availableTickers[0]);
    }
  }, [availableTickers, selectedChartTicker]);

  useEffect(() => {
    let cancelled = false;
    setIsLoadingBars(true);
    fetchHistoricalPriceBars(selectedChartTicker, historyRange)
      .then((bars) => {
        if (!cancelled) {
          setHistoricalBars(bars);
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoadingBars(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [selectedChartTicker, historyRange]);

  const timeline = useMemo(() => {
    return buildTradeTimelineData({
      ticker: selectedChartTicker,
      bars: historicalBars,
      closedTrades,
      activeTrades
    });
  }, [selectedChartTicker, historicalBars, closedTrades, activeTrades]);

  // Focused trade span (defaults to explicit selection or first trade for ticker)
  const focusedSpan = useMemo(() => {
    if (timeline.spans.length === 0) return null;
    if (selectedTradeId) {
      const match = timeline.spans.find((s) => s.tradeId === selectedTradeId);
      if (match) return match;
    }
    return timeline.spans[0];
  }, [timeline.spans, selectedTradeId]);

  const focusedEntryLabel = useMemo(() => {
    if (!focusedSpan) return undefined;
    return timeline.points.find((p) => p.date === focusedSpan.entryDate)?.dateLabel;
  }, [focusedSpan, timeline.points]);

  const focusedExitLabel = useMemo(() => {
    if (!focusedSpan) return undefined;
    return timeline.points.find((p) => p.date === focusedSpan.exitDate)?.dateLabel;
  }, [focusedSpan, timeline.points]);

  const filteredTrades = filter === 'ALL'
    ? closedTrades
    : closedTrades.filter((t) => t.outcome === filter);

  const handleSelectRowTrade = (ticker: string, tradeId: string) => {
    const clean = ticker.trim().toUpperCase();
    setSelectedChartTicker(clean);
    setSelectedTradeId(tradeId);
  };

  const tickerTradesCount = useMemo(() => {
    const clean = selectedChartTicker.toUpperCase();
    const cCount = closedTrades.filter((t) => t.ticker.toUpperCase() === clean).length;
    const aCount = activeTrades.filter((t) => t.ticker.toUpperCase() === clean).length;
    return { closed: cCount, active: aCount, total: cCount + aCount };
  }, [selectedChartTicker, closedTrades, activeTrades]);

  return (
    <div className="space-y-6">
      {/* 1. Performance Overview Banner */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800">
          <span className="text-[10px] uppercase font-bold text-zinc-400 block mb-1">Portfolio Balance</span>
          <div className="text-xl font-black text-white font-mono tabular-nums">
            ${brainState.stats.capital.toLocaleString()}
          </div>
          <span className={`text-[11px] font-mono font-bold mt-1 block tabular-nums ${brainState.stats.netPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {brainState.stats.netPnl >= 0 ? '+' : ''}${brainState.stats.netPnl.toLocaleString()} ({brainState.stats.netPnlPct >= 0 ? '+' : ''}{brainState.stats.netPnlPct.toFixed(2)}%)
          </span>
        </div>

        <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800">
          <span className="text-[10px] uppercase font-bold text-zinc-400 block mb-1">Win Rate</span>
          <div className="text-xl font-black text-emerald-400 font-mono tabular-nums">
            {brainState.stats.winRate.toFixed(1)}%
          </div>
          <span className="text-[11px] text-zinc-400 font-mono mt-1 block tabular-nums">
            {brainState.stats.winningTrades} W / {brainState.stats.losingTrades} L
          </span>
        </div>

        <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800">
          <span className="text-[10px] uppercase font-bold text-zinc-400 block mb-1">Profit Factor</span>
          <div className="text-xl font-black text-indigo-400 font-mono tabular-nums">
            {brainState.stats.profitFactor.toFixed(2)}x
          </div>
          <span className="text-[11px] text-zinc-400 font-mono mt-1 block tabular-nums">
            Avg Win ${brainState.stats.averageWin.toFixed(0)} / Loss ${brainState.stats.averageLoss.toFixed(0)}
          </span>
        </div>

        <div className="p-4 rounded-xl bg-zinc-900/60 border border-zinc-800">
          <span className="text-[10px] uppercase font-bold text-zinc-400 block mb-1">Sharpe Ratio</span>
          <div className="text-xl font-black text-amber-400 font-mono tabular-nums">
            {brainState.stats.sharpeRatio.toFixed(2)}
          </div>
          <span className="text-[11px] text-zinc-400 font-mono mt-1 block tabular-nums">
            Max Drawdown -{brainState.stats.maxDrawdown.toFixed(1)}%
          </span>
        </div>
      </div>

      {/* 2. Trade Execution vs. Historical Price Timeline Chart */}
      <div className="rounded-xl bg-zinc-900/60 border border-zinc-800 p-5 space-y-4">
        {/* Chart Header & Controls */}
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 border-b border-zinc-800 pb-4">
          <div className="space-y-1">
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <LineChartIcon className="w-4 h-4 text-emerald-400" />
              <span>Executed Trades vs. {selectedChartTicker} Price History</span>
            </h3>
            <p className="text-xs text-zinc-400 font-mono tabular-nums">
              {tickerTradesCount.closed} closed {tickerTradesCount.closed === 1 ? 'trade' : 'trades'}
              {tickerTradesCount.active > 0 ? ` · ${tickerTradesCount.active} active position` : ''}
              {' · Click any trade row below to inspect entry & exit levels'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 w-full lg:w-auto min-w-0">
            {/* Ticker Switcher Tabs */}
            <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-950 border border-zinc-800 overflow-x-auto no-scrollbar max-w-full min-w-0">
              {availableTickers.slice(0, 6).map((sym) => (
                <button
                  key={sym}
                  onClick={() => {
                    setSelectedChartTicker(sym);
                    setSelectedTradeId(null);
                  }}
                  className={`px-2.5 py-1 rounded text-xs font-mono font-bold transition-colors whitespace-nowrap shrink-0 ${
                    selectedChartTicker === sym
                      ? 'bg-emerald-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {sym}
                </button>
              ))}
              {availableTickers.length > 6 && (
                <select
                  value={selectedChartTicker}
                  onChange={(e) => {
                    setSelectedChartTicker(e.target.value);
                    setSelectedTradeId(null);
                  }}
                  aria-label="Select traded ticker"
                  className="bg-zinc-900 text-zinc-200 text-xs font-mono px-2 py-1 rounded border border-zinc-800 focus:outline-none"
                >
                  {availableTickers.map((sym) => (
                    <option key={sym} value={sym}>{sym}</option>
                  ))}
                </select>
              )}
            </div>

            {/* Range Selector */}
            <div className="flex items-center gap-1 p-1 rounded-lg bg-zinc-950 border border-zinc-800">
              {RANGE_OPTIONS.map((r) => (
                <button
                  key={r.id}
                  onClick={() => setHistoryRange(r.id)}
                  className={`px-2.5 py-1 rounded text-xs font-mono font-bold transition-colors ${
                    historyRange === r.id
                      ? 'bg-zinc-800 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  }`}
                >
                  {r.label}
                </button>
              ))}
            </div>

            {onSelectTicker && (
              <button
                onClick={() => onSelectTicker(selectedChartTicker)}
                className="px-3 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs font-mono text-emerald-400 flex items-center gap-1 transition-colors whitespace-nowrap shrink-0"
              >
                <span>Terminal</span>
                <ArrowUpRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Focused Trade Selection Strip (if multiple trades exist on selected ticker) */}
        {timeline.spans.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs font-mono">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[11px] uppercase text-zinc-500">Focus Trade:</span>
              {timeline.spans.map((span) => {
                const isFocused = focusedSpan?.tradeId === span.tradeId;
                const isWin = span.status === 'WIN';
                const isActive = span.status === 'ACTIVE';
                return (
                  <button
                    key={span.tradeId}
                    onClick={() => setSelectedTradeId(span.tradeId)}
                    className={`px-2.5 py-1 rounded border text-[11px] transition-colors tabular-nums ${
                      isFocused
                        ? 'bg-zinc-800 border-zinc-600 text-white font-bold'
                        : 'bg-zinc-950 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                    }`}
                  >
                    {span.tradeId} · {span.tradeType}{' '}
                    <span className={isActive ? 'text-sky-400' : isWin ? 'text-emerald-400' : 'text-rose-400'}>
                      {isActive ? 'OPEN' : `${span.pnl >= 0 ? '+' : ''}$${span.pnl.toFixed(0)}`}
                    </span>
                  </button>
                );
              })}
            </div>

            {focusedSpan && (
              <div className="text-[11px] text-zinc-400 tabular-nums">
                Entry <span className="text-sky-400 font-semibold">{formatPrice(focusedSpan.entryPrice)}</span>
                <span className="mx-1.5 text-zinc-600">→</span>
                {focusedSpan.status === 'ACTIVE' ? 'Current' : 'Exit'}{' '}
                <span className={focusedSpan.status === 'LOSS' ? 'text-rose-400 font-semibold' : 'text-emerald-400 font-semibold'}>
                  {formatPrice(focusedSpan.exitPrice)}
                </span>
                <span className="mx-1.5 text-zinc-600">·</span>
                <span className="text-zinc-300">{focusedSpan.setup}</span>
              </div>
            )}
          </div>
        )}

        {/* Chart Area */}
        {isLoadingBars && timeline.points.length === 0 ? (
          <div className="h-80 w-full rounded-lg bg-zinc-950/60 border border-zinc-800/80 animate-pulse flex items-center justify-center text-xs font-mono text-zinc-500">
            Loading {selectedChartTicker} historical price bars...
          </div>
        ) : timeline.points.length === 0 ? (
          <div className="h-80 w-full rounded-lg bg-zinc-950/60 border border-zinc-800/80 flex flex-col items-center justify-center gap-2 text-center p-6">
            <TrendingUp className="w-6 h-6 text-zinc-600" />
            <p className="text-xs text-zinc-400 font-mono">
              Historical price bars unavailable for {selectedChartTicker}. Select another traded ticker above.
            </p>
          </div>
        ) : (
          <div className="h-80 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={timeline.points} margin={{ top: 14, right: 16, left: 0, bottom: 4 }}>
                <defs>
                  <linearGradient id="tradePriceGradient" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#38bdf8" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#38bdf8" stopOpacity={0.0} />
                  </linearGradient>
                </defs>

                <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />

                <XAxis
                  dataKey="dateLabel"
                  stroke="#71717a"
                  fontSize={11}
                  tickLine={false}
                  interval="preserveStartEnd"
                />

                <YAxis
                  yAxisId="price"
                  stroke="#71717a"
                  fontSize={11}
                  tickLine={false}
                  domain={timeline.yDomain}
                  width={62}
                  tickFormatter={(val: number) => (val < 10 ? `$${val.toFixed(2)}` : `$${val.toFixed(0)}`)}
                />

                {/* Holding period shading for focused trade */}
                {focusedSpan && focusedEntryLabel && focusedExitLabel && (
                  <ReferenceArea
                    yAxisId="price"
                    x1={focusedEntryLabel}
                    x2={focusedExitLabel}
                    fill={
                      focusedSpan.status === 'ACTIVE'
                        ? '#38bdf8'
                        : focusedSpan.status === 'WIN'
                          ? '#10b981'
                          : '#f43f5e'
                    }
                    fillOpacity={0.08}
                  />
                )}

                {/* Entry & Exit price reference levels for focused trade */}
                {focusedSpan && (
                  <ReferenceLine
                    yAxisId="price"
                    y={focusedSpan.entryPrice}
                    stroke="#38bdf8"
                    strokeDasharray="4 4"
                    strokeOpacity={0.75}
                    label={{
                      value: `Entry ${formatPrice(focusedSpan.entryPrice)}`,
                      position: 'insideTopLeft',
                      fill: '#38bdf8',
                      fontSize: 10
                    }}
                  />
                )}
                {focusedSpan && focusedSpan.status !== 'ACTIVE' && (
                  <ReferenceLine
                    yAxisId="price"
                    y={focusedSpan.exitPrice}
                    stroke={focusedSpan.status === 'WIN' ? '#34d399' : '#fb7185'}
                    strokeDasharray="4 4"
                    strokeOpacity={0.75}
                    label={{
                      value: `Exit ${formatPrice(focusedSpan.exitPrice)}`,
                      position: 'insideBottomLeft',
                      fill: focusedSpan.status === 'WIN' ? '#34d399' : '#fb7185',
                      fontSize: 10
                    }}
                  />
                )}

                <Tooltip
                  content={({ active, payload }) => {
                    if (!active || !payload || payload.length === 0) return null;
                    const pt = payload[0].payload as TradeTimelineChartPoint;
                    return (
                      <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-700 shadow-xl text-xs font-mono space-y-2 max-w-xs">
                        <div className="flex items-center justify-between border-b border-zinc-800 pb-1.5">
                          <span className="text-zinc-200 font-bold">{pt.date}</span>
                          <span className="text-sky-400 font-bold tabular-nums">{formatPrice(pt.close)}</span>
                        </div>

                        <div className="grid grid-cols-2 gap-x-4 gap-y-0.5 text-[11px] tabular-nums">
                          <span className="text-zinc-500">Open: <span className="text-zinc-300">{formatPrice(pt.open)}</span></span>
                          <span className="text-zinc-500">High: <span className="text-zinc-300">{formatPrice(pt.high)}</span></span>
                          <span className="text-zinc-500">Low: <span className="text-zinc-300">{formatPrice(pt.low)}</span></span>
                          <span className="text-zinc-500">Close: <span className="text-zinc-100">{formatPrice(pt.close)}</span></span>
                        </div>

                        {pt.executions && pt.executions.length > 0 && (
                          <div className="pt-1.5 border-t border-zinc-800 space-y-1.5">
                            <span className="text-[10px] uppercase text-zinc-500 block font-bold">
                              Executed Trade Events
                            </span>
                            {pt.executions.map((ex, eIdx) => {
                              const isEntry = ex.kind === 'ENTRY' || ex.kind === 'ACTIVE_ENTRY';
                              const isWin = ex.outcome === 'WIN';
                              const isActive = ex.outcome === 'ACTIVE';
                              return (
                                <div key={`${ex.tradeId}-${ex.kind}-${eIdx}`} className="text-[11px] space-y-0.5">
                                  <div className="flex items-center justify-between gap-2">
                                    <span className={
                                      ex.kind === 'ACTIVE_ENTRY'
                                        ? 'text-sky-400 font-bold'
                                        : isEntry
                                          ? 'text-emerald-400 font-bold'
                                          : isWin
                                            ? 'text-emerald-300 font-bold'
                                            : 'text-rose-400 font-bold'
                                    }>
                                      {ex.tradeId} · {ex.tradeType} {ex.kind === 'ACTIVE_ENTRY' ? 'OPEN' : ex.kind}
                                    </span>
                                    <span className="text-white font-bold tabular-nums">{formatPrice(ex.price)}</span>
                                  </div>
                                  <div className="flex items-center justify-between text-[10px] text-zinc-400 tabular-nums">
                                    <span>{ex.quantity} shs · {ex.timeLabel}</span>
                                    {ex.pnl !== undefined && (
                                      <span className={isActive ? 'text-sky-400' : isWin ? 'text-emerald-400' : 'text-rose-400'}>
                                        {ex.pnl >= 0 ? '+' : ''}${ex.pnl.toFixed(2)}
                                      </span>
                                    )}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  }}
                />

                {/* Historical Price Line & Subtle Area */}
                <Area
                  yAxisId="price"
                  type="monotone"
                  dataKey="close"
                  stroke="#94a3b8"
                  strokeWidth={2}
                  fill="url(#tradePriceGradient)"
                  dot={false}
                  activeDot={{ r: 4, fill: '#38bdf8', stroke: '#09090b', strokeWidth: 1.5 }}
                  isAnimationActive={false}
                />

                {/* Executed Trade Markers Plotted at Exact Execution Price */}
                <Line
                  yAxisId="price"
                  type="monotone"
                  dataKey="longEntryPrice"
                  stroke="none"
                  connectNulls={false}
                  dot={<LongEntryDot />}
                  activeDot={false}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="price"
                  type="monotone"
                  dataKey="shortEntryPrice"
                  stroke="none"
                  connectNulls={false}
                  dot={<ShortEntryDot />}
                  activeDot={false}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="price"
                  type="monotone"
                  dataKey="winExitPrice"
                  stroke="none"
                  connectNulls={false}
                  dot={<WinExitDot />}
                  activeDot={false}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="price"
                  type="monotone"
                  dataKey="lossExitPrice"
                  stroke="none"
                  connectNulls={false}
                  dot={<LossExitDot />}
                  activeDot={false}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="price"
                  type="monotone"
                  dataKey="activeEntryPrice"
                  stroke="none"
                  connectNulls={false}
                  dot={<ActiveEntryDot />}
                  activeDot={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        )}

        {/* Clean Chart Legend (Zero-Pill Inline Readout) */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800 text-[11px] font-mono text-zinc-400">
          <div className="flex flex-wrap items-center gap-4">
            <span className="flex items-center gap-1.5">
              <span className="w-3 h-0.5 bg-slate-400 inline-block" />
              <span>{selectedChartTicker} Close Price</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="text-emerald-400 leading-none">▲</span>
              <span>Long Entry</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="text-amber-400 leading-none">▼</span>
              <span>Short Entry</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="text-emerald-300 leading-none">●</span>
              <span>Winning Exit</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="text-rose-400 leading-none">●</span>
              <span>Losing Exit</span>
            </span>
            <span className="flex items-center gap-1.5">
              <span className="text-sky-400 leading-none">◆</span>
              <span>Active Entry</span>
            </span>
          </div>
          <span className="text-zinc-500">Live historical OHLCV vs execution log</span>
        </div>
      </div>

      {/* 3. Trade Ledger Table */}
      <div className="rounded-xl bg-zinc-900/60 border border-zinc-800 p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-white flex items-center gap-2">
              <History className="w-4 h-4 text-emerald-400" />
              Algorithmic Trade Log &amp; Post-Mortem Records
            </h3>
            <p className="text-xs text-zinc-400">
              Select any executed trade to plot its entry and exit levels on the timeline above
            </p>
          </div>

          {/* Filter Buttons */}
          <div className="flex items-center gap-1.5 p-1 rounded-lg bg-zinc-950 border border-zinc-800">
            <button
              onClick={() => setFilter('ALL')}
              className={`px-3 py-1 rounded text-xs font-bold transition-all ${
                filter === 'ALL' ? 'bg-zinc-800 text-white' : 'text-zinc-400 hover:text-white'
              }`}
            >
              All ({closedTrades.length})
            </button>
            <button
              onClick={() => setFilter('WIN')}
              className={`px-3 py-1 rounded text-xs font-bold transition-all flex items-center gap-1 ${
                filter === 'WIN' ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-400" />
              Wins
            </button>
            <button
              onClick={() => setFilter('LOSS')}
              className={`px-3 py-1 rounded text-xs font-bold transition-all flex items-center gap-1 ${
                filter === 'LOSS' ? 'bg-rose-500/20 text-rose-300 border border-rose-500/30' : 'text-zinc-400 hover:text-white'
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5 text-rose-400" />
              Mistakes
            </button>
          </div>
        </div>

        {/* Table */}
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="bg-zinc-950/80 text-zinc-400 uppercase text-[10px] font-bold tracking-wider border-y border-zinc-800">
              <tr>
                <th className="py-2.5 px-3">Trade ID</th>
                <th className="py-2.5 px-3">Ticker</th>
                <th className="py-2.5 px-3">Type</th>
                <th className="py-2.5 px-3 text-right">Entry</th>
                <th className="py-2.5 px-3 text-right">Exit</th>
                <th className="py-2.5 px-3 text-right">Quantity</th>
                <th className="py-2.5 px-3 text-right">PnL ($)</th>
                <th className="py-2.5 px-3 text-right">Return</th>
                <th className="py-2.5 px-3">Setup &amp; Learning Lesson</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/60">
              {filteredTrades.map((t, idx) => {
                const isWin = t.outcome === 'WIN';
                const isSelectedRow = focusedSpan?.tradeId === t.id && selectedChartTicker === t.ticker.toUpperCase();
                return (
                  <tr
                    key={`${t.id || 'tr'}-${idx}`}
                    onClick={() => handleSelectRowTrade(t.ticker, t.id)}
                    className={`cursor-pointer transition-colors ${
                      isSelectedRow ? 'bg-zinc-800/50' : 'hover:bg-zinc-800/25'
                    }`}
                  >
                    <td className="py-2.5 px-3 font-bold text-white tabular-nums">{t.id}</td>
                    <td className="py-2.5 px-3 font-bold text-emerald-400">
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          if (onSelectTicker) onSelectTicker(t.ticker);
                        }}
                        className="hover:underline inline-flex items-center gap-0.5"
                        title={`Open ${t.ticker} in Terminal`}
                      >
                        <span>{t.ticker}</span>
                        <ArrowUpRight className="w-3 h-3 opacity-70" />
                      </button>
                    </td>
                    <td className="py-2.5 px-3">
                      <span className={`font-bold text-[11px] ${
                        t.tradeType === 'LONG' ? 'text-emerald-400' : 'text-amber-400'
                      }`}>
                        {t.tradeType}
                      </span>
                    </td>
                    <td className="py-2.5 px-3 text-right text-zinc-300 tabular-nums">${t.entryPrice.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-right text-zinc-300 tabular-nums">${t.exitPrice.toFixed(2)}</td>
                    <td className="py-2.5 px-3 text-right text-zinc-400 tabular-nums">{t.quantity}</td>
                    <td className={`py-2.5 px-3 text-right font-bold tabular-nums ${isWin ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {isWin ? '+' : ''}${t.pnl.toFixed(2)}
                    </td>
                    <td className={`py-2.5 px-3 text-right font-bold tabular-nums ${isWin ? 'text-emerald-400' : 'text-rose-400'}`}>
                      {isWin ? '+' : ''}{t.pnlPct.toFixed(2)}%
                    </td>
                    <td className="py-2.5 px-3 font-sans text-zinc-300 text-[11px] max-w-sm truncate" title={t.lesson || t.setup}>
                      <span className="text-zinc-400 font-bold font-mono mr-1">[{t.setup}]</span>
                      {t.lesson || 'Routine execution'}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
