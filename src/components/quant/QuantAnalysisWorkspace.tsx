import React, { useState, useEffect, useCallback } from 'react';
import {
  Activity,
  BarChart3,
  Calculator,
  GitCompare,
  Layers,
  PieChart,
  Play,
  RefreshCw,
  Search,
  ShieldAlert,
  Sliders,
  TrendingUp,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Scatter,
  ScatterChart,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AssetQuantDiagnosticsResult,
  CorrelationMatrixResult,
  EfficientFrontierResult,
  MomentumBacktestResult,
  MonteCarloRiskResult,
  PairsTradingResult,
  fetchAssetQuantDiagnostics,
  fetchCorrelationMatrix,
  fetchEfficientFrontier,
  fetchMomentumBacktest,
  fetchMonteCarloRisk,
  fetchPairsTrading,
} from '../../services/api/quantPortfolioService';
import { fetchForecast } from '../../services/api';
import { StockData } from '../../types';
import FairValueAnalysis from '../FairValueAnalysis';
import OptionsSimulation from '../OptionsSimulation';
import { TimeVolMomentumOptionsEngine } from './TimeVolMomentumOptionsEngine';
import { cn } from '../../utils/cn';
import { AlgoForecastPanel } from './AlgoForecastPanel';
import { runPairsGridSearch, computeKellyCriterionBasket, PairsGridSearchResult } from '../../utils/algoTradingEngine';

interface QuantAnalysisWorkspaceProps {
  selectedTicker: string;
  onSelectTicker: (ticker: string) => void;
  onNavigateToTerminal?: () => void;
  onNavigateToAnalyst?: () => void;
}

type QuantModuleTab = 'diagnostics' | 'backtest' | 'pairs_mc' | 'portfolio' | 'derivatives' | 'forecast';

const QUICK_TICKERS = ['NVDA', 'AAPL', 'MSFT', 'AMZN', 'TSLA', 'SPY', 'QQQ', 'BTC-USD'];
const PRESET_BASKETS: { label: string; tickers: string[] }[] = [
  { label: 'Mega-Cap Tech', tickers: ['NVDA', 'AAPL', 'MSFT', 'AMZN', 'GOOGL'] },
  { label: 'Multi-Asset Macro', tickers: ['SPY', 'QQQ', 'TLT', 'GLD', 'BTC-USD'] },
  { label: 'Semiconductors', tickers: ['NVDA', 'AMD', 'AVGO', 'TSM', 'SMH'] },
  { label: 'Balanced Quality', tickers: ['SPY', 'MSFT', 'BRK-B', 'JNJ', 'TLT', 'GLD'] },
];

export const QuantAnalysisWorkspace: React.FC<QuantAnalysisWorkspaceProps> = ({
  selectedTicker,
  onSelectTicker,
  onNavigateToAnalyst,
}) => {
  const [activeModule, setActiveModule] = useState<QuantModuleTab>('diagnostics');
  const [tickerInput, setTickerInput] = useState<string>(selectedTicker);
  const [lookbackDays, setLookbackDays] = useState<number>(252);
  const [benchmark, setBenchmark] = useState<string>('SPY');

  // Module 1: Time-Series & Risk Diagnostics
  const [diagData, setDiagData] = useState<AssetQuantDiagnosticsResult | null>(null);
  const [diagLoading, setDiagLoading] = useState<boolean>(false);
  const [diagError, setDiagError] = useState<string | null>(null);

  // Module 2: Strategy Backtester
  const [signalType, setSignalType] = useState<'sma_cross' | 'breakout' | 'rsi_momentum' | 'bollinger'>('sma_cross');
  const [btLookback, setBtLookback] = useState<number>(20);
  const [btStopLoss, setBtStopLoss] = useState<number>(5.0);
  const [btTakeProfit, setBtTakeProfit] = useState<number>(15.0);
  const [btCommissionBps, setBtCommissionBps] = useState<number>(5.0);
  const [btData, setBtData] = useState<MomentumBacktestResult | null>(null);
  const [btLoading, setBtLoading] = useState<boolean>(false);

  // Module 3: Pairs Cointegration + Calibrated Monte Carlo
  const [pairY, setPairY] = useState<string>(selectedTicker || 'NVDA');
  const [pairX, setPairX] = useState<string>(selectedTicker === 'AMD' ? 'NVDA' : 'AMD');
  const [pairEntryZ, setPairEntryZ] = useState<number>(2.0);
  const [pairsData, setPairsData] = useState<PairsTradingResult | null>(null);
  const [pairsLoading, setPairsLoading] = useState<boolean>(false);
  const [pairsGridResult, setPairsGridResult] = useState<PairsGridSearchResult | null>(null);
  const [pairsGridError, setPairsGridError] = useState<string | null>(null);
  const [pairsGridLoading, setPairsGridLoading] = useState<boolean>(false);
  const [selectedLookback, setSelectedLookback] = useState<number>(100);

  const [mcHorizon, setMcHorizon] = useState<number>(90);
  const [mcSims, setMcSims] = useState<number>(1500);
  const [mcData, setMcData] = useState<MonteCarloRiskResult | null>(null);
  const [mcLoading, setMcLoading] = useState<boolean>(false);

  // Module 4: Efficient Frontier & Cross-Asset Correlation
  const [basket, setBasket] = useState<string[]>(['NVDA', 'AAPL', 'MSFT', 'AMZN', 'GOOGL']);
  const [newBasketTicker, setNewBasketTicker] = useState<string>('');
  const [maxWeight, setMaxWeight] = useState<number>(0.4);
  const [rfRate, setRfRate] = useState<number>(0.0425);
  const [frontierData, setFrontierData] = useState<EfficientFrontierResult | null>(null);
  const [corrData, setCorrData] = useState<CorrelationMatrixResult | null>(null);
  const [portfolioLoading, setPortfolioLoading] = useState<boolean>(false);

  // Module 5: Derivatives & SEC Intrinsic Valuation
  const [derivSubTab, setDerivSubTab] = useState<'tvm' | 'options' | 'fairvalue'>('tvm');
  const [stockData, setStockData] = useState<StockData | null>(null);
  const [stockLoading, setStockLoading] = useState<boolean>(false);

  useEffect(() => {
    setTickerInput(selectedTicker);
    setPairY(selectedTicker);
    if (selectedTicker === pairX) {
      setPairX(selectedTicker === 'SPY' ? 'QQQ' : 'SPY');
    }
  }, [selectedTicker]);

  const loadDiagnostics = useCallback(async () => {
    setDiagLoading(true);
    setDiagError(null);
    try {
      const res = await fetchAssetQuantDiagnostics({
        ticker: selectedTicker,
        lookback: lookbackDays,
        benchmark,
        rf: rfRate,
      });
      if (!res.success) {
        setDiagError(res.error || `Diagnostics unavailable for ${selectedTicker}.`);
        setDiagData(res);
      } else {
        setDiagData(res);
      }
    } catch (e: any) {
      setDiagError(e?.message || 'Unable to compute quantitative diagnostics.');
    } finally {
      setDiagLoading(false);
    }
  }, [selectedTicker, lookbackDays, benchmark, rfRate]);

  const loadBacktest = useCallback(async () => {
    setBtLoading(true);
    try {
      const res = await fetchMomentumBacktest({
        ticker: selectedTicker,
        lookback: btLookback,
        signalType,
        stopLoss: btStopLoss,
        takeProfit: btTakeProfit,
        commissionBps: btCommissionBps,
      });
      setBtData(res);
    } catch {
      setBtData(null);
    } finally {
      setBtLoading(false);
    }
  }, [selectedTicker, btLookback, signalType, btStopLoss, btTakeProfit, btCommissionBps]);

  const loadPairsGrid = useCallback(async () => {
    setPairsGridLoading(true);
    setPairsGridError(null);
    try {
      const cleanY = pairY.trim().toUpperCase();
      const cleanX = pairX.trim().toUpperCase();
      if (!cleanY || !cleanX || cleanY === cleanX) {
        setPairsGridResult(null);
        setPairsGridError('Select two distinct tickers for grid search.');
        return;
      }
      const [resY, resX] = await Promise.all([
        fetch(`/api/stock/history/${encodeURIComponent(cleanY)}?range=1y&interval=1d`),
        fetch(`/api/stock/history/${encodeURIComponent(cleanX)}?range=1y&interval=1d`),
      ]);
      if (!resY.ok || !resX.ok) {
        setPairsGridResult(null);
        setPairsGridError('Aligned daily history unavailable for grid search.');
        return;
      }
      const [jsonY, jsonX] = await Promise.all([resY.json(), resX.json()]);
      const rowsY: Array<{ date?: string; adjClose?: number; close?: number }> = Array.isArray(jsonY)
        ? jsonY
        : Array.isArray(jsonY?.history)
          ? jsonY.history
          : [];
      const rowsX: Array<{ date?: string; adjClose?: number; close?: number }> = Array.isArray(jsonX)
        ? jsonX
        : Array.isArray(jsonX?.history)
          ? jsonX.history
          : [];

      const mapY = new Map<string, number>();
      for (const row of rowsY) {
        const d = typeof row.date === 'string' ? row.date.slice(0, 10) : '';
        const p = Number(row.adjClose ?? row.close);
        if (d && Number.isFinite(p) && p > 0) mapY.set(d, p);
      }

      const alignedSeries: Array<{ date: string; closeA: number; closeB: number }> = [];
      for (const row of rowsX) {
        const d = typeof row.date === 'string' ? row.date.slice(0, 10) : '';
        const closeB = Number(row.adjClose ?? row.close);
        const closeA = mapY.get(d);
        if (d && closeA !== undefined && Number.isFinite(closeB) && closeB > 0) {
          alignedSeries.push({ date: d, closeA, closeB });
        }
      }
      alignedSeries.sort((a, b) => a.date.localeCompare(b.date));

      const res = runPairsGridSearch(alignedSeries, 100000);
      if (res.supported) {
        setPairsGridResult(res);
        setPairsGridError(null);
        setSelectedLookback((prev) => (res.lookbacks.includes(prev) ? prev : res.bestCell.lookback));
      } else {
        setPairsGridResult(null);
        setPairsGridError('reason' in res && res.reason ? res.reason : 'Insufficient aligned daily history for grid search.');
      }
    } catch {
      setPairsGridResult(null);
      setPairsGridError('Aligned daily history unavailable for grid search.');
    } finally {
      setPairsGridLoading(false);
    }
  }, [pairY, pairX]);

  const loadPairsAndMC = useCallback(async () => {
    setPairsLoading(true);
    setMcLoading(true);
    try {
      const [pRes, mRes] = await Promise.all([
        fetchPairsTrading({ tickerY: pairY, tickerX: pairX, lookback: 252, entryZ: pairEntryZ }).catch(() => null),
        fetchMonteCarloRisk({ ticker: selectedTicker, horizon: mcHorizon, sims: mcSims }).catch(() => null),
        loadPairsGrid(),
      ]);
      setPairsData(pRes);
      setMcData(mRes);
    } finally {
      setPairsLoading(false);
      setMcLoading(false);
    }
  }, [pairY, pairX, pairEntryZ, selectedTicker, mcHorizon, mcSims, loadPairsGrid]);

  const loadPortfolioAndCorr = useCallback(async () => {
    setPortfolioLoading(true);
    try {
      const [efRes, cmRes] = await Promise.all([
        fetchEfficientFrontier({ tickers: basket, rf: rfRate, maxWeight }).catch(() => null),
        fetchCorrelationMatrix({ ticker: selectedTicker, universe: 'all', lookback: 90 }).catch(() => null),
      ]);
      setFrontierData(efRes);
      setCorrData(cmRes);
    } finally {
      setPortfolioLoading(false);
    }
  }, [basket, rfRate, maxWeight, selectedTicker]);

  const loadStockSnapshot = useCallback(async () => {
    setStockLoading(true);
    try {
      const res = await fetchForecast(selectedTicker);
      setStockData(res as unknown as StockData);
    } catch {
      setStockData(null);
    } finally {
      setStockLoading(false);
    }
  }, [selectedTicker]);

  useEffect(() => {
    if (activeModule === 'diagnostics') loadDiagnostics();
    if (activeModule === 'backtest') loadBacktest();
    if (activeModule === 'pairs_mc') loadPairsAndMC();
    if (activeModule === 'portfolio') loadPortfolioAndCorr();
    if (activeModule === 'derivatives' || activeModule === 'forecast') loadStockSnapshot();
  }, [activeModule, loadDiagnostics, loadBacktest, loadPairsAndMC, loadPortfolioAndCorr, loadStockSnapshot]);

  const handleTickerSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tickerInput.trim().toUpperCase();
    if (clean) onSelectTicker(clean);
  };

  const handleAddBasketTicker = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = newBasketTicker.trim().toUpperCase();
    if (clean && !basket.includes(clean) && basket.length < 8) {
      setBasket([...basket, clean]);
      setNewBasketTicker('');
    }
  };

  const fmtPct = (v: number | undefined | null, decimals = 2) => {
    if (v === undefined || v === null || !Number.isFinite(v)) return '--';
    return `${v >= 0 ? '+' : ''}${v.toFixed(decimals)}%`;
  };

  const fmtNum = (v: number | undefined | null, decimals = 2) => {
    if (v === undefined || v === null || !Number.isFinite(v)) return '--';
    return v.toFixed(decimals);
  };

  return (
    <div className="space-y-6">
      {/* Workspace Header Bar */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              Quantitative Analysis Workbench
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 font-mono tabular-nums">
              <span className="text-zinc-200 font-semibold">{selectedTicker}</span>
              <span aria-hidden="true">·</span>
              <span>Benchmark: {benchmark}</span>
              <span aria-hidden="true">·</span>
              <span>Window: {lookbackDays}D</span>
              <span aria-hidden="true">·</span>
              <span>Rf: {(rfRate * 100).toFixed(2)}%</span>
              {diagData?.spotPrice ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-emerald-400 font-semibold">Spot ${diagData.spotPrice.toFixed(2)}</span>
                </>
              ) : null}
              <span aria-hidden="true">·</span>
              <span className="text-zinc-500">Yahoo Finance v8 OHLCV · SEC EDGAR · Coinbase Spot</span>
            </div>
          </div>

          <form onSubmit={handleTickerSubmit} className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={tickerInput}
                onChange={(e) => setTickerInput(e.target.value.toUpperCase())}
                placeholder="Ticker (e.g. NVDA)"
                className="pl-8 pr-3 py-1.5 w-36 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-white focus:outline-none focus:border-emerald-500"
              />
            </div>
            <select
              value={lookbackDays}
              onChange={(e) => setLookbackDays(Number(e.target.value))}
              className="px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500"
              aria-label="Lookback period"
            >
              <option value={90}>90D Window</option>
              <option value={180}>180D Window</option>
              <option value={252}>1Y (252D)</option>
              <option value={504}>2Y (504D)</option>
            </select>
            <button
              type="submit"
              className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
            >
              Analyze Asset
            </button>
            {onNavigateToAnalyst && (
              <button
                type="button"
                onClick={onNavigateToAnalyst}
                className="px-3 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 font-medium whitespace-nowrap shrink-0"
              >
                AI Analyst Suite
              </button>
            )}
          </form>
        </div>

        {/* Quick Asset Switcher + Segmented Module Tabs */}
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-3 pt-3 border-t border-zinc-800 w-full min-w-0">
          <div className="flex items-center gap-1 overflow-x-auto no-scrollbar w-full md:w-auto min-w-0">
            {QUICK_TICKERS.map((sym) => (
              <button
                key={sym}
                onClick={() => onSelectTicker(sym)}
                className={cn(
                  'px-2.5 py-1 rounded-md text-[11px] font-mono font-medium transition-colors whitespace-nowrap shrink-0',
                  selectedTicker === sym
                    ? 'bg-zinc-800 text-white border border-zinc-700'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-950'
                )}
              >
                {sym}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg w-full md:w-auto min-w-0">
            {[
              { id: 'diagnostics', label: 'Time-Series & Risk', shortLabel: 'Time-Series', icon: Activity },
              { id: 'backtest', label: 'Strategy Backtester', shortLabel: 'Backtester', icon: TrendingUp },
              { id: 'pairs_mc', label: 'Cointegration & VaR', shortLabel: 'Pairs & VaR', icon: GitCompare },
              { id: 'portfolio', label: 'MPT & Correlations', shortLabel: 'MPT & Corr', icon: PieChart },
              { id: 'derivatives', label: 'Options & SEC Valuation', shortLabel: 'Options & SEC', icon: Calculator },
              { id: 'forecast', label: 'ML Forecasting', shortLabel: 'ML Forecast', icon: Sliders },
            ].map((tab) => {
              const Icon = tab.icon;
              return (
                <button
                  key={tab.id}
                  onClick={() => setActiveModule(tab.id as QuantModuleTab)}
                  className={cn(
                    'min-h-[38px] sm:min-h-0 px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium flex items-center justify-center sm:justify-start gap-1.5 transition-colors whitespace-nowrap',
                    activeModule === tab.id
                      ? 'bg-emerald-600 text-white'
                      : 'text-zinc-400 hover:text-zinc-200'
                  )}
                >
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="sm:hidden">{tab.shortLabel}</span>
                  <span className="hidden sm:inline truncate">{tab.label}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      {/* MODULE 1: TIME-SERIES, REGIME & TAIL RISK DIAGNOSTICS */}
      {activeModule === 'diagnostics' && (
        <div className="space-y-6">
          {diagLoading && !diagData ? (
            <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-7 gap-3">
              {Array.from({ length: 7 }).map((_, i) => (
                <div key={i} className="h-20 bg-zinc-900 border border-zinc-800 rounded-xl animate-pulse" />
              ))}
            </div>
          ) : diagError || !diagData?.success ? (
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center space-y-3">
              <ShieldAlert className="w-8 h-8 text-amber-400 mx-auto" />
              <div className="text-sm font-semibold text-white">Historical Market Series Unavailable</div>
              <p className="text-xs text-zinc-400 max-w-md mx-auto">
                {diagError || `Insufficient exchange OHLCV bars returned for ${selectedTicker}. Try an active equity or index symbol.`}
              </p>
              <button
                onClick={loadDiagnostics}
                className="px-4 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-white inline-flex items-center gap-1.5"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry Fetch
              </button>
            </div>
          ) : (
            <>
              {/* Top Performance & Risk-Adjusted Metric Grid */}
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {[
                  {
                    label: 'Annualized CAGR',
                    value: fmtPct(diagData.performance.cagrPct),
                    sub: `Total ${fmtPct(diagData.performance.totalReturnPct)}`,
                    tone: diagData.performance.cagrPct >= 0 ? 'text-emerald-400' : 'text-rose-400',
                  },
                  {
                    label: 'Annual Volatility',
                    value: `${diagData.performance.annualizedVolPct.toFixed(2)}%`,
                    sub: `20D ${diagData.volatilityTerm.vol20dPct.toFixed(1)}%`,
                    tone: 'text-white',
                  },
                  {
                    label: `Sharpe (Rf ${(rfRate * 100).toFixed(2)}%, 252D)`,
                    value: fmtNum(diagData.performance.sharpeRatio),
                    sub: `Omega ${fmtNum(diagData.performance.omegaRatio)} · Historical`,
                    tone: diagData.performance.sharpeRatio >= 1 ? 'text-emerald-400' : 'text-zinc-100',
                  },
                  {
                    label: 'Sortino Ratio',
                    value: fmtNum(diagData.performance.sortinoRatio),
                    sub: `Calmar ${fmtNum(diagData.performance.calmarRatio)}`,
                    tone: diagData.performance.sortinoRatio >= 1 ? 'text-emerald-400' : 'text-zinc-100',
                  },
                  {
                    label: 'Max Drawdown',
                    value: `-${diagData.performance.maxDrawdownPct.toFixed(2)}%`,
                    sub: `${diagData.performance.maxDrawdownDurationDays}D underwater`,
                    tone: 'text-rose-400',
                  },
                  {
                    label: 'Hurst Exponent',
                    value: diagData.timeSeriesStructure.hurstExponent.toFixed(3),
                    sub:
                      diagData.timeSeriesStructure.hurstRegime === 'PERSISTENT_TRENDING'
                        ? 'Persistent Trend'
                        : diagData.timeSeriesStructure.hurstRegime === 'ANTI_PERSISTENT_MEAN_REVERTING'
                          ? 'Mean-Reverting'
                          : 'Random Walk',
                    tone: 'text-cyan-400',
                  },
                  {
                    label: `OLS Beta (${benchmark})`,
                    value: fmtNum(diagData.factorAttribution.betaSPY),
                    sub: `R² ${(diagData.factorAttribution.rSquaredSPY * 100).toFixed(1)}%`,
                    tone: 'text-white',
                  },
                ].map((m) => (
                  <div key={m.label} className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                    <div className="text-[11px] text-zinc-400 font-medium">{m.label}</div>
                    <div className={cn('text-lg font-mono font-bold tabular-nums mt-1', m.tone)}>{m.value}</div>
                    <div className="text-[11px] font-mono tabular-nums text-zinc-500 mt-0.5">{m.sub}</div>
                  </div>
                ))}
              </div>

              {/* Charts Row: Underwater Drawdown + Rolling 30D Risk */}
              <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <h2 className="text-sm font-semibold text-white">Price & Underwater Drawdown Curve</h2>
                      <p className="text-xs text-zinc-400 font-mono tabular-nums">
                        {diagData.dateRange.start} to {diagData.dateRange.end} · {diagData.observations} trading sessions
                      </p>
                    </div>
                    <span className="text-xs font-mono tabular-nums text-rose-400">
                      Current DD: {diagData.performance.currentDrawdownPct.toFixed(2)}%
                    </span>
                  </div>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={diagData.underwaterSeries}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                        <XAxis dataKey="date" tick={{ fill: '#71717a', fontSize: 10 }} minTickGap={30} />
                        <YAxis yAxisId="left" tick={{ fill: '#a1a1aa', fontSize: 10 }} domain={['auto', 'auto']} />
                        <YAxis yAxisId="right" orientation="right" tick={{ fill: '#f43f5e', fontSize: 10 }} domain={['auto', 0]} />
                        <Tooltip
                          contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }}
                        />
                        <Legend wrapperStyle={{ fontSize: '11px' }} />
                        <Area
                          yAxisId="right"
                          type="monotone"
                          dataKey="drawdownPct"
                          name="Drawdown (%)"
                          fill="#f43f5e"
                          fillOpacity={0.18}
                          stroke="#f43f5e"
                          strokeWidth={1.5}
                        />
                        <Line
                          yAxisId="left"
                          type="monotone"
                          dataKey="price"
                          name={`${diagData.ticker} Close ($)`}
                          stroke="#10b981"
                          strokeWidth={2}
                          dot={false}
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>

                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
                  <div className="flex items-center justify-between mb-3">
                    <div>
                      <h2 className="text-sm font-semibold text-white">Rolling 30-Day Realized Volatility & Beta</h2>
                      <p className="text-xs text-zinc-400">Regime shift sensitivity against {benchmark}</p>
                    </div>
                  </div>
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <ComposedChart data={diagData.rollingMetrics}>
                        <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                        <XAxis dataKey="date" tick={{ fill: '#71717a', fontSize: 10 }} minTickGap={25} />
                        <YAxis yAxisId="vol" tick={{ fill: '#f59e0b', fontSize: 10 }} />
                        <YAxis yAxisId="beta" orientation="right" tick={{ fill: '#38bdf8', fontSize: 10 }} />
                        <Tooltip
                          contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }}
                        />
                        <Legend wrapperStyle={{ fontSize: '11px' }} />
                        <ReferenceLine yAxisId="beta" y={1} stroke="#52525b" strokeDasharray="3 3" />
                        <Line
                          yAxisId="vol"
                          type="monotone"
                          dataKey="rollingVolPct"
                          name="30D Ann. Vol (%)"
                          stroke="#f59e0b"
                          strokeWidth={2}
                          dot={false}
                        />
                        <Line
                          yAxisId="beta"
                          type="monotone"
                          dataKey="rollingBeta"
                          name={`30D Beta vs ${benchmark}`}
                          stroke="#38bdf8"
                          strokeWidth={1.75}
                          dot={false}
                        />
                      </ComposedChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>

              {/* Econometric Tables & Empirical Return Distribution */}
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Volatility Estimators & Time-Series Structure */}
                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
                  <h3 className="text-sm font-semibold text-white mb-3">Time-Series & Volatility Estimators</h3>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-zinc-800/80 font-mono tabular-nums">
                      {[
                        ['Close-to-Close Vol (20D)', `${diagData.volatilityTerm.vol20dPct.toFixed(2)}%`],
                        ['Close-to-Close Vol (60D)', `${diagData.volatilityTerm.vol60dPct.toFixed(2)}%`],
                        ['Parkinson High-Low Vol', `${diagData.volatilityTerm.parkinsonVolPct.toFixed(2)}%`],
                        ['Garman-Klass OHLC Vol', `${diagData.volatilityTerm.garmanKlassVolPct.toFixed(2)}%`],
                        ['Hurst Exponent (R/S)', diagData.timeSeriesStructure.hurstExponent.toFixed(3)],
                        [
                          'Lo-MacKinlay VR(5) [Z]',
                          `${diagData.timeSeriesStructure.varianceRatio5.toFixed(3)} [${diagData.timeSeriesStructure.varianceRatio5Z.toFixed(2)}]`,
                        ],
                        ['Variance Ratio VR(10)', diagData.timeSeriesStructure.varianceRatio10.toFixed(3)],
                        ['OU Mean-Rev Half-Life', `${diagData.timeSeriesStructure.ouHalfLifeDays.toFixed(1)} days`],
                        ['Return ACF(1) / ACF(5)', `${diagData.timeSeriesStructure.acf1.toFixed(3)} / ${diagData.timeSeriesStructure.acf5.toFixed(3)}`],
                      ].map(([k, v]) => (
                        <tr key={k} className="h-9">
                          <td className="text-zinc-400 font-sans">{k}</td>
                          <td className="text-right text-zinc-100 font-semibold">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Factor Attribution & Benchmark Regression */}
                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
                  <h3 className="text-sm font-semibold text-white mb-3">Factor Attribution & Benchmark Beta</h3>
                  <table className="w-full text-xs">
                    <tbody className="divide-y divide-zinc-800/80 font-mono tabular-nums">
                      {[
                        [`OLS Beta (${benchmark})`, fmtNum(diagData.factorAttribution.betaSPY)],
                        [`Jensen Alpha (${benchmark} Ann.)`, fmtPct(diagData.factorAttribution.alphaAnnualSPY)],
                        [`Systematic R² (${benchmark})`, `${(diagData.factorAttribution.rSquaredSPY * 100).toFixed(1)}%`],
                        ['Idiosyncratic Variance', `${((1 - diagData.factorAttribution.rSquaredSPY) * 100).toFixed(1)}%`],
                        ['Nasdaq OLS Beta (QQQ)', fmtNum(diagData.factorAttribution.betaQQQ)],
                        ['Tracking Error (Ann.)', `${diagData.factorAttribution.trackingErrorPct.toFixed(2)}%`],
                        ['Information Ratio', fmtNum(diagData.factorAttribution.informationRatio)],
                        ['Upside Capture', `${diagData.factorAttribution.upsideCapturePct.toFixed(1)}%`],
                        ['Downside Capture', `${diagData.factorAttribution.downsideCapturePct.toFixed(1)}%`],
                      ].map(([k, v]) => (
                        <tr key={k} className="h-9">
                          <td className="text-zinc-400 font-sans">{k}</td>
                          <td className="text-right text-zinc-100 font-semibold">{v}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {/* Tail Risk Moments & Histogram */}
                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 flex flex-col justify-between">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                      <h3 className="text-sm font-semibold text-white">Tail Risk &amp; Return Distribution</h3>
                      <span className="text-[10px] font-mono text-zinc-400">1D Horizon · Historical &amp; CF-Parametric</span>
                    </div>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2 text-xs font-mono tabular-nums mb-4 pb-3 border-b border-zinc-800">
                      <div className="flex justify-between">
                        <span className="text-zinc-400 font-sans">Hist VaR 95%</span>
                        <span className="text-rose-400 font-semibold">-{diagData.tailRisk.historicalVar95Pct.toFixed(2)}%</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-400 font-sans">CVaR 95% (ES)</span>
                        <span className="text-rose-400 font-semibold">-{diagData.tailRisk.cvar95Pct.toFixed(2)}%</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-400 font-sans">CF-VaR 95%</span>
                        <span className="text-amber-400 font-semibold">-{diagData.tailRisk.cornishFisherVar95Pct.toFixed(2)}%</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-400 font-sans">Hist VaR 99%</span>
                        <span className="text-rose-400 font-semibold">-{diagData.tailRisk.historicalVar99Pct.toFixed(2)}%</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-400 font-sans">Skew / Ex.Kurt</span>
                        <span className="text-zinc-100">{diagData.tailRisk.skewness.toFixed(2)} / {diagData.tailRisk.excessKurtosis.toFixed(2)}</span>
                      </div>
                      <div className="flex justify-between">
                        <span className="text-zinc-400 font-sans">Jarque-Bera</span>
                        <span className={diagData.tailRisk.isNormalDistribution ? 'text-emerald-400' : 'text-amber-400'}>
                          {diagData.tailRisk.jarqueBeraStat.toFixed(1)}
                        </span>
                      </div>
                    </div>
                  </div>
                  <div className="h-36 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart data={diagData.tailRisk.histogram}>
                        <XAxis dataKey="range" tick={{ fill: '#71717a', fontSize: 9 }} minTickGap={16} />
                        <YAxis hide />
                        <Tooltip contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }} />
                        <Bar dataKey="count" name="Sessions" radius={[2, 2, 0, 0]}>
                          {diagData.tailRisk.histogram.map((entry, idx) => (
                            <Cell key={idx} fill={entry.isTail ? '#f43f5e' : '#10b981'} fillOpacity={0.85} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>
      )}

      {/* MODULE 2: WALK-FORWARD STRATEGY BACKTESTER */}
      {activeModule === 'backtest' && (
        <div className="space-y-6">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Signal Model</label>
                <select
                  value={signalType}
                  onChange={(e) => setSignalType(e.target.value as any)}
                  className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-white"
                >
                  <option value="sma_cross">Dual SMA Crossover</option>
                  <option value="breakout">Donchian Channel Breakout</option>
                  <option value="rsi_momentum">RSI(14) Mean Reversion</option>
                  <option value="bollinger">Bollinger Band Deviation</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Fast Window (Days)</label>
                <input
                  type="number"
                  min={5}
                  max={100}
                  value={btLookback}
                  onChange={(e) => setBtLookback(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Stop Loss (%)</label>
                <input
                  type="number"
                  step={0.5}
                  min={1}
                  max={30}
                  value={btStopLoss}
                  onChange={(e) => setBtStopLoss(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Take Profit (%)</label>
                <input
                  type="number"
                  step={1}
                  min={2}
                  max={100}
                  value={btTakeProfit}
                  onChange={(e) => setBtTakeProfit(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono tabular-nums text-white"
                />
              </div>
              <div>
                <label className="block text-[11px] text-zinc-400 mb-1">Slippage / Fee (bps)</label>
                <input
                  type="number"
                  step={1}
                  min={0}
                  max={50}
                  value={btCommissionBps}
                  onChange={(e) => setBtCommissionBps(Number(e.target.value))}
                  className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono tabular-nums text-white"
                />
              </div>
              <button
                onClick={loadBacktest}
                disabled={btLoading}
                className="px-4 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                <Play className="w-3.5 h-3.5" />
                {btLoading ? 'Running...' : 'Run Backtest'}
              </button>
            </div>
          </div>

          {btLoading && !btData ? (
            <div className="h-72 bg-zinc-900 border border-zinc-800 rounded-xl animate-pulse" />
          ) : !btData?.success ? (
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center text-xs text-zinc-400">
              {btData?.error || `No historical OHLCV bars available to backtest ${selectedTicker}.`}
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3">
                {[
                  { label: 'Strategy Return', value: fmtPct(btData.totalReturnPct), tone: btData.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400' },
                  { label: 'SPY Benchmark', value: fmtPct(btData.benchmarkReturnPct), tone: 'text-zinc-200' },
                  { label: 'Excess Alpha', value: fmtPct(btData.alpha), tone: btData.alpha >= 0 ? 'text-emerald-400' : 'text-rose-400' },
                  { label: 'Sharpe / Sortino', value: `${fmtNum(btData.sharpeRatio)} / ${fmtNum(btData.sortinoRatio)}`, tone: 'text-cyan-400' },
                  { label: 'Profit Factor', value: fmtNum(btData.profitFactor), tone: 'text-white' },
                  { label: 'Win Rate', value: `${btData.winRate.toFixed(1)}% (${btData.totalTrades})`, tone: 'text-white' },
                  { label: 'Max Drawdown', value: `-${btData.maxDrawdownPct.toFixed(2)}%`, tone: 'text-rose-400' },
                ].map((stat) => (
                  <div key={stat.label} className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                    <div className="text-[11px] text-zinc-400">{stat.label}</div>
                    <div className={cn('text-base font-mono font-bold tabular-nums mt-1', stat.tone)}>{stat.value}</div>
                  </div>
                ))}
              </div>

              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-2 mb-3">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/40 text-amber-300 text-[10px] font-mono font-bold">
                        BACKTEST (NOT LIVE)
                      </span>
                      <h2 className="text-sm font-semibold text-white">Cumulative Equity Curve vs SPY ($100,000 Initial)</h2>
                    </div>
                    <p className="text-xs text-zinc-400 font-mono">
                      {btData.dataSource} · {btData.barsAnalyzed} sessions · Friction {(btData as any).commissionBps ?? btCommissionBps} bps fee + {(btData as any).slippageBps ?? 5} bps slippage · Rf {(rfRate * 100).toFixed(2)}% (252D)
                    </p>
                    <p className="text-[11px] text-zinc-500">
                      Signals evaluate on bar t−1 close and execute at bar t open to prevent same-bar look-ahead bias. Single-ticker backtests remain subject to survivorship bias and overfitting risk — past simulated results do not guarantee future performance.
                    </p>
                  </div>
                </div>
                <div className="h-72 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={btData.chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                      <XAxis dataKey="date" tick={{ fill: '#71717a', fontSize: 10 }} minTickGap={25} />
                      <YAxis tick={{ fill: '#a1a1aa', fontSize: 10 }} domain={['auto', 'auto']} />
                      <Tooltip contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }} />
                      <Legend wrapperStyle={{ fontSize: '11px' }} />
                      <Line type="monotone" dataKey="portfolio" name={`${selectedTicker} Strategy ($)`} stroke="#10b981" strokeWidth={2} dot={false} />
                      <Line type="monotone" dataKey="benchmark" name="SPY Buy & Hold ($)" stroke="#71717a" strokeWidth={1.5} strokeDasharray="4 4" dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </div>

              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 overflow-x-auto">
                <h3 className="text-sm font-semibold text-white mb-3">Executed Backtest Order Ledger</h3>
                {btData.trades.length === 0 ? (
                  <p className="text-xs text-zinc-400">No round-trip signals fired under the current parameters. Try tightening the lookback window or switching signal model.</p>
                ) : (
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-zinc-800 text-zinc-400 text-left">
                        <th className="py-2 pr-3 font-medium">Date</th>
                        <th className="py-2 pr-3 font-medium">Side</th>
                        <th className="py-2 pr-3 font-medium text-right">Price</th>
                        <th className="py-2 pr-3 font-medium text-right">Shares</th>
                        <th className="py-2 pr-3 font-medium text-right">Net P&amp;L</th>
                        <th className="py-2 font-medium">Signal Rule</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70 font-mono tabular-nums">
                      {btData.trades.map((tr) => (
                        <tr key={tr.id} className="h-10 hover:bg-zinc-950/60">
                          <td className="pr-3 text-zinc-300">{tr.date}</td>
                          <td className={cn('pr-3 font-semibold', tr.type === 'BUY' ? 'text-emerald-400' : 'text-amber-400')}>
                            {tr.type}
                          </td>
                          <td className="pr-3 text-right text-zinc-100">${tr.price.toFixed(2)}</td>
                          <td className="pr-3 text-right text-zinc-300">{tr.shares.toLocaleString()}</td>
                          <td className={cn('pr-3 text-right font-semibold', (tr.pnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400')}>
                            {tr.pnl !== undefined ? `${tr.pnl >= 0 ? '+' : ''}$${tr.pnl.toFixed(2)} (${tr.pnlPct?.toFixed(1)}%)` : '--'}
                          </td>
                          <td className="text-zinc-400 font-sans">{tr.reason}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>
            </>
          )}
        </div>
      )}

      {/* MODULE 3: PAIRS COINTEGRATION & CALIBRATED MONTE CARLO */}
      {activeModule === 'pairs_mc' && (
        <div className="space-y-6">
        <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
          {/* Left: Engle-Granger Pairs Cointegration */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-semibold text-white">Engle-Granger Statistical Arbitrage Pair</h2>
                <p className="text-xs text-zinc-400">Real OLS hedge ratio β, ADF stationarity test &amp; OU half-life</p>
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  value={pairY}
                  onChange={(e) => setPairY(e.target.value.toUpperCase())}
                  className="w-20 px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-xs font-mono text-white"
                  aria-label="Pair ticker Y"
                />
                <span className="text-xs text-zinc-500">/</span>
                <input
                  value={pairX}
                  onChange={(e) => setPairX(e.target.value.toUpperCase())}
                  className="w-20 px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-xs font-mono text-white"
                  aria-label="Pair ticker X"
                />
                <input
                  type="number"
                  step={0.25}
                  min={1.0}
                  max={3.5}
                  value={pairEntryZ}
                  onChange={(e) => setPairEntryZ(Number(e.target.value))}
                  className="w-16 px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-xs font-mono tabular-nums text-white"
                  title="Entry Z-score threshold"
                />
                <button
                  onClick={loadPairsAndMC}
                  className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold whitespace-nowrap shrink-0"
                >
                  Test
                </button>
              </div>
            </div>

            {pairsLoading && !pairsData ? (
              <div className="h-64 bg-zinc-950 rounded-lg animate-pulse" />
            ) : !pairsData?.success ? (
              <div className="p-4 text-xs text-zinc-400 bg-zinc-950 rounded-lg">{pairsData?.error || 'Unable to align pair history.'}</div>
            ) : (
              <>
                <div className="grid grid-cols-3 sm:grid-cols-5 gap-2 font-mono tabular-nums">
                  {[
                    ['Hedge β (OLS)', pairsData.hedgeRatioBeta.toFixed(3)],
                    ['ADF t-Stat', pairsData.adfStatistic.toFixed(2)],
                    ['Cointegrated', pairsData.isCointegrated ? 'YES (p<0.05)' : `NO (p=${pairsData.pValue})`],
                    ['OU Half-Life', `${pairsData.halfLifeDays.toFixed(1)}d`],
                    ['Spread Z', `${(pairsData.currentZScore ?? 0).toFixed(2)}`],
                  ].map(([k, v]) => (
                    <div key={k} className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                      <div className="text-[10px] text-zinc-400 font-sans">{k}</div>
                      <div className="text-xs font-bold text-white mt-0.5">{v}</div>
                    </div>
                  ))}
                </div>
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={pairsData.chartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                      <XAxis dataKey="date" tick={{ fill: '#71717a', fontSize: 10 }} minTickGap={25} />
                      <YAxis tick={{ fill: '#a1a1aa', fontSize: 10 }} domain={[-4, 4]} />
                      <Tooltip contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }} />
                      <ReferenceLine y={pairEntryZ} stroke="#f43f5e" strokeDasharray="3 3" />
                      <ReferenceLine y={0} stroke="#52525b" />
                      <ReferenceLine y={-pairEntryZ} stroke="#10b981" strokeDasharray="3 3" />
                      <Line type="monotone" dataKey="zScore" name="Spread Z-Score" stroke="#38bdf8" strokeWidth={2} dot={false} />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              </>
            )}
          </div>

          {/* Right: Historically-Calibrated Merton Jump-Diffusion Tail Risk */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="px-1.5 py-0.5 rounded bg-indigo-500/20 border border-indigo-500/40 text-indigo-300 text-[10px] font-mono font-bold">
                    SIMULATION
                  </span>
                  <h2 className="text-sm font-semibold text-white">Merton Jump-Diffusion Tail Simulator ({selectedTicker})</h2>
                </div>
                <p className="text-xs text-zinc-400">
                  {mcData?.calibratedParams
                    ? `Calibrated from 1Y returns: σ ${(mcData.calibratedParams.annualVol * 100).toFixed(1)}% · μ ${(mcData.calibratedParams.annualDrift * 100).toFixed(1)}% · λ ${mcData.calibratedParams.jumpLambda}/yr`
                    : 'Calibrated from historical market return distribution'}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={mcHorizon}
                  onChange={(e) => setMcHorizon(Number(e.target.value))}
                  className="px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-xs font-mono text-white"
                >
                  <option value={30}>30D</option>
                  <option value={60}>60D</option>
                  <option value={90}>90D</option>
                  <option value={180}>180D</option>
                </select>
                <select
                  value={mcSims}
                  onChange={(e) => setMcSims(Number(e.target.value))}
                  className="px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-xs font-mono text-white"
                >
                  <option value={1000}>1,000 Paths</option>
                  <option value={1500}>1,500 Paths</option>
                  <option value={3000}>3,000 Paths</option>
                </select>
              </div>
            </div>

            {mcLoading && !mcData ? (
              <div className="h-64 bg-zinc-950 rounded-lg animate-pulse" />
            ) : mcData ? (
              <>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono tabular-nums">
                  {[
                    ['Median Target', `$${mcData.expectedMedian.toFixed(2)}`, 'text-emerald-400'],
                    ['Prob. Profit', `${mcData.probProfit.toFixed(1)}%`, 'text-cyan-400'],
                    ['95% / 99% VaR', `-${mcData.var95Pct.toFixed(1)}% / -${mcData.var99Pct.toFixed(1)}%`, 'text-amber-400'],
                    ['95% CVaR (ES)', `-${mcData.cvar95Pct.toFixed(1)}%`, 'text-rose-400'],
                  ].map(([k, v, cls]) => (
                    <div key={k} className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                      <div className="text-[10px] text-zinc-400 font-sans">{k}</div>
                      <div className={cn('text-xs font-bold mt-0.5', cls)}>{v}</div>
                    </div>
                  ))}
                </div>
                <div className="h-60 w-full">
                  <ResponsiveContainer width="100%" height="100%">
                    <AreaChart data={mcData.fanChartData}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                      <XAxis dataKey="day" tick={{ fill: '#71717a', fontSize: 10 }} />
                      <YAxis tick={{ fill: '#a1a1aa', fontSize: 10 }} domain={['auto', 'auto']} />
                      <Tooltip contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }} />
                      <Area type="monotone" dataKey="p95" name="95th Pct" stroke="#10b981" fill="#10b981" fillOpacity={0.08} />
                      <Area type="monotone" dataKey="p75" name="75th Pct" stroke="#34d399" fill="#34d399" fillOpacity={0.12} />
                      <Line type="monotone" dataKey="median" name="Median" stroke="#f8fafc" strokeWidth={2} dot={false} />
                      <Area type="monotone" dataKey="p25" name="25th Pct" stroke="#f59e0b" fill="#f59e0b" fillOpacity={0.08} />
                      <Area type="monotone" dataKey="p5" name="5th Pct (VaR)" stroke="#f43f5e" fill="#f43f5e" fillOpacity={0.08} />
                    </AreaChart>
                  </ResponsiveContainer>
                </div>
              </>
            ) : null}
          </div>
        </div>

          {/* Ch. 16.3 Pairs 3x3x3 Grid Search */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white">Mean-Reversion Pairs 3×3×3 Grid Search</h2>
                <p className="text-xs text-zinc-400">
                  {pairY.trim().toUpperCase()} / {pairX.trim().toUpperCase()} · Rolling lookback × Z-entry × Z-exit optimization with Interactive Brokers commissions
                </p>
              </div>
              {pairsGridResult && (
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[11px] text-zinc-400 mr-1">Lookback:</span>
                  {pairsGridResult.lookbacks.map((lb) => (
                    <button
                      key={lb}
                      onClick={() => setSelectedLookback(lb)}
                      className={cn(
                        'px-2.5 py-1 rounded-md text-xs font-mono tabular-nums border transition-colors whitespace-nowrap shrink-0',
                        selectedLookback === lb
                          ? 'bg-emerald-600 border-emerald-500 text-white font-semibold'
                          : 'bg-zinc-950 border-zinc-800 text-zinc-300 hover:text-white'
                      )}
                    >
                      {lb}D
                    </button>
                  ))}
                </div>
              )}
            </div>

            {pairsGridLoading && !pairsGridResult ? (
              <div className="h-56 bg-zinc-950 rounded-lg animate-pulse" />
            ) : !pairsGridResult ? (
              <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-4 text-xs text-zinc-400">
                {pairsGridError || 'Aligned daily history unavailable for grid search.'}
              </div>
            ) : (
              <div className="space-y-4">
                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5">
                  {[
                    { label: 'Best Lookback', value: `${pairsGridResult.bestCell.lookback}D`, tone: 'text-white' },
                    { label: 'Z-Entry / Exit', value: `${pairsGridResult.bestCell.zEntry.toFixed(1)} / ${pairsGridResult.bestCell.zExit.toFixed(1)}`, tone: 'text-white' },
                    { label: 'Sharpe', value: pairsGridResult.bestCell.sharpe.toFixed(2), tone: pairsGridResult.bestCell.sharpe >= 0 ? 'text-emerald-400' : 'text-rose-400' },
                    { label: 'Max DD', value: `${pairsGridResult.bestCell.maxDrawdownPct.toFixed(2)}%`, tone: 'text-amber-400' },
                    { label: 'Total Return', value: `${pairsGridResult.bestCell.totalReturnPct >= 0 ? '+' : ''}${pairsGridResult.bestCell.totalReturnPct.toFixed(2)}%`, tone: pairsGridResult.bestCell.totalReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400' },
                    { label: 'Trades', value: `${pairsGridResult.bestCell.trades}`, tone: 'text-zinc-200' },
                    { label: 'IB Commission', value: `$${pairsGridResult.bestCell.totalCommission.toFixed(0)}`, tone: 'text-zinc-300' },
                  ].map((kpi) => (
                    <div key={kpi.label} className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                      <div className="text-[11px] text-zinc-400">{kpi.label}</div>
                      <div className={cn('text-sm font-mono tabular-nums font-semibold mt-0.5', kpi.tone)}>{kpi.value}</div>
                    </div>
                  ))}
                </div>

                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <div className="overflow-x-auto bg-zinc-950 border border-zinc-800/80 rounded-lg p-3">
                    <div className="text-xs font-medium text-zinc-300 mb-2">Sharpe Ratio Heatmap ({selectedLookback}D Lookback)</div>
                    <table className="w-full text-xs font-mono tabular-nums border-separate border-spacing-1">
                      <thead>
                        <tr className="text-zinc-400">
                          <th className="text-left font-sans font-medium py-1 px-2">Entry \ Exit</th>
                          {pairsGridResult.zExits.map((zx) => (
                            <th key={zx} className="text-center font-medium py-1 px-2">{zx.toFixed(1)}σ</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {pairsGridResult.zEntries.map((ze) => (
                          <tr key={ze}>
                            <td className="text-zinc-300 font-medium py-1.5 px-2 whitespace-nowrap">{ze.toFixed(1)}σ</td>
                            {pairsGridResult.zExits.map((zx) => {
                              const cell = pairsGridResult.cells.find(
                                (c) => c.lookback === selectedLookback && c.zEntry === ze && c.zExit === zx
                              );
                              const isBest =
                                cell &&
                                cell.lookback === pairsGridResult.bestCell.lookback &&
                                cell.zEntry === pairsGridResult.bestCell.zEntry &&
                                cell.zExit === pairsGridResult.bestCell.zExit;
                              const val = cell?.sharpe ?? 0;
                              const colorClass =
                                val >= 1.5
                                  ? 'bg-emerald-500/25 text-emerald-300'
                                  : val >= 0.75
                                    ? 'bg-emerald-500/15 text-emerald-300'
                                    : val >= 0
                                      ? 'bg-zinc-800/70 text-zinc-200'
                                      : 'bg-rose-500/15 text-rose-300';
                              return (
                                <td
                                  key={zx}
                                  className={cn(
                                    'text-center py-2 px-2 rounded-md whitespace-nowrap',
                                    colorClass,
                                    isBest && 'ring-1 ring-emerald-400 font-semibold'
                                  )}
                                >
                                  {cell ? val.toFixed(2) : '—'}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div className="overflow-x-auto bg-zinc-950 border border-zinc-800/80 rounded-lg p-3">
                    <div className="text-xs font-medium text-zinc-300 mb-2">Max Drawdown Heatmap ({selectedLookback}D Lookback)</div>
                    <table className="w-full text-xs font-mono tabular-nums border-separate border-spacing-1">
                      <thead>
                        <tr className="text-zinc-400">
                          <th className="text-left font-sans font-medium py-1 px-2">Entry \ Exit</th>
                          {pairsGridResult.zExits.map((zx) => (
                            <th key={zx} className="text-center font-medium py-1 px-2">{zx.toFixed(1)}σ</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {pairsGridResult.zEntries.map((ze) => (
                          <tr key={ze}>
                            <td className="text-zinc-300 font-medium py-1.5 px-2 whitespace-nowrap">{ze.toFixed(1)}σ</td>
                            {pairsGridResult.zExits.map((zx) => {
                              const cell = pairsGridResult.cells.find(
                                (c) => c.lookback === selectedLookback && c.zEntry === ze && c.zExit === zx
                              );
                              const isBest =
                                cell &&
                                cell.lookback === pairsGridResult.bestCell.lookback &&
                                cell.zEntry === pairsGridResult.bestCell.zEntry &&
                                cell.zExit === pairsGridResult.bestCell.zExit;
                              const val = cell?.maxDrawdownPct ?? 0;
                              const colorClass =
                                val <= 10
                                  ? 'bg-emerald-500/20 text-emerald-300'
                                  : val <= 20
                                    ? 'bg-amber-500/15 text-amber-300'
                                    : 'bg-rose-500/20 text-rose-300';
                              return (
                                <td
                                  key={zx}
                                  className={cn(
                                    'text-center py-2 px-2 rounded-md whitespace-nowrap',
                                    colorClass,
                                    isBest && 'ring-1 ring-emerald-400 font-semibold'
                                  )}
                                >
                                  {cell ? `${val.toFixed(1)}%` : '—'}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>

                <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
                    <span className="text-xs font-medium text-zinc-300">
                      Best-Cell Equity Curve ({pairsGridResult.bestCell.lookback}D · {pairsGridResult.bestCell.zEntry.toFixed(1)}σ / {pairsGridResult.bestCell.zExit.toFixed(1)}σ)
                    </span>
                    <span className="text-[11px] font-mono tabular-nums text-zinc-400">
                      {pairsGridResult.barsCount} aligned daily bars
                    </span>
                  </div>
                  <div className="h-52">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={pairsGridResult.bestEquityCurve}>
                        <CartesianGrid stroke="#27272a" strokeDasharray="3 3" />
                        <XAxis dataKey="date" tick={{ fill: '#a1a1aa', fontSize: 10 }} minTickGap={32} />
                        <YAxis tick={{ fill: '#a1a1aa', fontSize: 10 }} domain={['auto', 'auto']} tickFormatter={(v) => `$${(Number(v) / 1000).toFixed(0)}k`} />
                        <Tooltip
                          contentStyle={{ backgroundColor: '#09090b', border: '1px solid #27272a', borderRadius: 8, fontSize: 11 }}
                          formatter={(val: unknown) => [`$${Number(val).toLocaleString(undefined, { maximumFractionDigits: 0 })}`, 'Equity']}
                        />
                        <Line type="monotone" dataKey="equity" name="Best-Cell Equity" stroke="#10b981" strokeWidth={2} dot={false} />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* MODULE 4: MARKOWITZ EFFICIENT FRONTIER & CORRELATION MATRIX */}
      {activeModule === 'portfolio' && (
        <div className="space-y-6">
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {PRESET_BASKETS.map((p) => (
                  <button
                    key={p.label}
                    onClick={() => setBasket(p.tickers)}
                    className="px-2.5 py-1 rounded-md bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300"
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <form onSubmit={handleAddBasketTicker} className="flex items-center gap-2">
                <input
                  value={newBasketTicker}
                  onChange={(e) => setNewBasketTicker(e.target.value.toUpperCase())}
                  placeholder="Add ticker..."
                  className="w-28 px-2.5 py-1 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-white"
                />
                <select
                  value={maxWeight}
                  onChange={(e) => setMaxWeight(Number(e.target.value))}
                  className="px-2 py-1 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-zinc-200"
                >
                  <option value={0.3}>Max 30% Wt</option>
                  <option value={0.4}>Max 40% Wt</option>
                  <option value={0.6}>Max 60% Wt</option>
                  <option value={1.0}>Unconstrained</option>
                </select>
                <button
                  type="submit"
                  className="px-3 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white"
                >
                  Add
                </button>
              </form>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-xs font-mono">
              <span className="text-zinc-400 font-sans mr-1">Active Basket:</span>
              {basket.map((t) => (
                <button
                  key={t}
                  onClick={() => basket.length > 2 && setBasket(basket.filter((x) => x !== t))}
                  className="px-2 py-0.5 rounded bg-zinc-950 border border-zinc-800 text-zinc-200 hover:border-rose-500/60"
                  title={basket.length > 2 ? 'Click to remove' : 'Minimum 2 assets required'}
                >
                  {t} {basket.length > 2 ? '×' : ''}
                </button>
              ))}
            </div>
          </div>

          {portfolioLoading && !frontierData ? (
            <div className="h-80 bg-zinc-900 border border-zinc-800 rounded-xl animate-pulse" />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              {/* Efficient Frontier Scatter + Optimal Allocation Table */}
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
                <div>
                  <h2 className="text-sm font-semibold text-white">Markowitz Mean-Variance Efficient Frontier</h2>
                  <p className="text-xs text-zinc-400">
                    {frontierData?.dataSource || 'Empirical 1Y log-return covariance'} · {frontierData?.observations || '--'} common sessions
                  </p>
                </div>
                {frontierData?.success ? (
                  <>
                    <div className="h-64 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <ScatterChart>
                          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                          <XAxis type="number" dataKey="vol" name="Volatility" unit="%" tick={{ fill: '#a1a1aa', fontSize: 10 }} />
                          <YAxis type="number" dataKey="ret" name="Return" unit="%" tick={{ fill: '#a1a1aa', fontSize: 10 }} />
                          <Tooltip contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }} />
                          <Scatter name="Feasible Portfolios" data={frontierData.simulatedPortfolios} fill="#38bdf8" fillOpacity={0.35} />
                          <Scatter name="Max Sharpe (Tangency)" data={[frontierData.maxSharpePortfolio]} fill="#10b981" />
                          <Scatter name="Min Variance" data={[frontierData.minVolatilityPortfolio]} fill="#f59e0b" />
                        </ScatterChart>
                      </ResponsiveContainer>
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs">
                        <thead>
                          <tr className="border-b border-zinc-800 text-zinc-400 text-left">
                            <th className="py-2 font-medium">Asset</th>
                            <th className="py-2 font-medium text-right">Max Sharpe Wt</th>
                            <th className="py-2 font-medium text-right">Min Vol Wt</th>
                            <th className="py-2 font-medium text-right">Risk Parity Wt</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-zinc-800/70 font-mono tabular-nums">
                          {frontierData.tickers.map((t) => (
                            <tr key={t} className="h-9">
                              <td className="font-semibold text-white">{t}</td>
                              <td className="text-right text-emerald-400">{(frontierData.maxSharpePortfolio.weights[t] ?? 0).toFixed(1)}%</td>
                              <td className="text-right text-amber-400">{(frontierData.minVolatilityPortfolio.weights[t] ?? 0).toFixed(1)}%</td>
                              <td className="text-right text-cyan-400">{(frontierData.riskParityPortfolio?.weights[t] ?? 0).toFixed(1)}%</td>
                            </tr>
                          ))}
                          <tr className="h-9 bg-zinc-950/60 font-semibold">
                            <td className="text-zinc-300 font-sans">Portfolio Sharpe / Vol</td>
                            <td className="text-right text-emerald-400">{frontierData.maxSharpePortfolio.sharpe.toFixed(2)} / {frontierData.maxSharpePortfolio.vol.toFixed(1)}%</td>
                            <td className="text-right text-amber-400">{frontierData.minVolatilityPortfolio.sharpe.toFixed(2)} / {frontierData.minVolatilityPortfolio.vol.toFixed(1)}%</td>
                            <td className="text-right text-cyan-400">{(frontierData.riskParityPortfolio?.sharpe ?? 0).toFixed(2)} / {(frontierData.riskParityPortfolio?.vol ?? 0).toFixed(1)}%</td>
                          </tr>
                        </tbody>
                      </table>
                    </div>
                  </>
                ) : (
                  <p className="text-xs text-zinc-400">{frontierData?.error || 'Frontier calculation unavailable for selected tickers.'}</p>
                )}
              </div>

              {/* Cross-Asset Empirical Correlation Heatmap */}
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
                <div>
                  <h2 className="text-sm font-semibold text-white">Cross-Asset Correlation Decomposition ({selectedTicker})</h2>
                  <p className="text-xs text-zinc-400">
                    {corrData?.dataSource || 'Empirical Pearson daily log-return correlation'} · Diversification Score: {corrData?.insights.diversificationScore ?? '--'}
                  </p>
                </div>
                {corrData ? (
                  <div className="overflow-x-auto">
                    <table className="w-full text-[11px] font-mono tabular-nums border-collapse">
                      <thead>
                        <tr>
                          <th className="p-1.5 text-left text-zinc-400">Asset</th>
                          {corrData.tickers.slice(0, 7).map((t) => (
                            <th key={t} className="p-1.5 text-right text-zinc-300">{t}</th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {corrData.tickers.slice(0, 7).map((rowTicker, rIdx) => (
                          <tr key={rowTicker} className="border-t border-zinc-800/60">
                            <td className="p-1.5 font-semibold text-white">{rowTicker}</td>
                            {corrData.matrix[rIdx].slice(0, 7).map((val, cIdx) => {
                              const bg =
                                rIdx === cIdx
                                  ? 'bg-zinc-800 text-zinc-300'
                                  : val >= 0.65
                                    ? 'bg-emerald-500/20 text-emerald-300'
                                    : val <= -0.15
                                      ? 'bg-rose-500/20 text-rose-300'
                                      : 'bg-zinc-950 text-zinc-300';
                              return (
                                <td key={cIdx} className={cn('p-1.5 text-right rounded-sm', bg)}>
                                  {val.toFixed(2)}
                                </td>
                              );
                            })}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                ) : null}
              </div>
            </div>
          )}

          {frontierData?.success && Array.isArray(frontierData.assetStats) && frontierData.assetStats.length > 0 && (() => {
            const kelly = computeKellyCriterionBasket(frontierData.assetStats, rfRate);
            return (
              <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
                <div>
                  <h2 className="text-sm font-semibold text-white">Kelly Criterion &amp; Half-Kelly Position Sizing</h2>
                  <p className="text-xs text-zinc-400">
                    Continuous-time leverage formula f* = (μ − r) / σ² · Optimal growth rate and ruin-risk guardrails
                  </p>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                  <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                    <div className="text-[11px] text-zinc-400">Risk-Free Rate</div>
                    <div className="text-sm font-mono tabular-nums font-semibold text-white mt-0.5">{kelly.riskFreeRatePct.toFixed(2)}%</div>
                  </div>
                  <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                    <div className="text-[11px] text-zinc-400">Raw Kelly Lev.</div>
                    <div className={cn('text-sm font-mono tabular-nums font-semibold mt-0.5', kelly.ruinWarning ? 'text-amber-400' : 'text-emerald-400')}>
                      {kelly.totalRawKellyLeverage.toFixed(2)}×
                    </div>
                  </div>
                  <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                    <div className="text-[11px] text-zinc-400">Half-Kelly Lev.</div>
                    <div className="text-sm font-mono tabular-nums font-semibold text-cyan-400 mt-0.5">{kelly.totalHalfKellyLeverage.toFixed(2)}×</div>
                  </div>
                  <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                    <div className="text-[11px] text-zinc-400">Exp. Growth g</div>
                    <div className="text-sm font-mono tabular-nums font-semibold text-emerald-400 mt-0.5">{kelly.basketExpectedGrowthPct.toFixed(2)}%</div>
                  </div>
                </div>

                {kelly.ruinWarning && (
                  <div className="border border-amber-500/40 bg-amber-500/10 rounded-lg p-3 text-xs text-amber-300">
                    {kelly.warningText}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-xs">
                    <thead>
                      <tr className="border-b border-zinc-800 text-zinc-400 text-left">
                        <th className="py-2 pr-3 font-medium">Ticker</th>
                        <th className="py-2 px-2 font-medium text-right">Ann Ret</th>
                        <th className="py-2 px-2 font-medium text-right">Ann Vol</th>
                        <th className="py-2 px-2 font-medium text-right">Sharpe</th>
                        <th className="py-2 px-2 font-medium text-right">Full Kelly f*</th>
                        <th className="py-2 px-2 font-medium text-right">Half Kelly</th>
                        <th className="py-2 px-2 font-medium text-right">Norm Wt</th>
                        <th className="py-2 pl-2 font-medium text-right">Exp Growth g</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70 font-mono tabular-nums">
                      {kelly.assets.map((asset) => (
                        <tr key={asset.ticker} className="h-9">
                          <td className="pr-3 font-semibold text-white whitespace-nowrap">{asset.ticker}</td>
                          <td className={cn('px-2 text-right whitespace-nowrap', asset.annualReturnPct >= 0 ? 'text-emerald-400' : 'text-rose-400')}>
                            {asset.annualReturnPct >= 0 ? '+' : ''}{asset.annualReturnPct.toFixed(2)}%
                          </td>
                          <td className="px-2 text-right text-zinc-300 whitespace-nowrap">{asset.annualVolPct.toFixed(2)}%</td>
                          <td className="px-2 text-right text-zinc-200 whitespace-nowrap">{asset.sharpeRatio.toFixed(2)}</td>
                          <td className={cn('px-2 text-right whitespace-nowrap', asset.fullKellyLeverage > 0 ? 'text-amber-300' : 'text-zinc-500')}>
                            {asset.fullKellyLeverage.toFixed(2)}×
                          </td>
                          <td className="px-2 text-right text-cyan-400 whitespace-nowrap">{asset.halfKellyLeverage.toFixed(2)}×</td>
                          <td className="px-2 text-right text-emerald-400 whitespace-nowrap">{asset.normalizedWeightPct.toFixed(1)}%</td>
                          <td className="pl-2 text-right text-zinc-200 whitespace-nowrap">{asset.expectedGrowthPct.toFixed(2)}%</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })()}
        </div>
      )}

      {/* MODULE 5: DERIVATIVES & SEC INTRINSIC VALUATION */}
      {activeModule === 'derivatives' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setDerivSubTab('tvm')}
              className={cn(
                'px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0',
                derivSubTab === 'tvm'
                  ? 'bg-emerald-600 border-emerald-500 text-white'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              )}
            >
              TVM Model (Time · Vol · Momentum)
            </button>
            <button
              onClick={() => setDerivSubTab('options')}
              className={cn(
                'px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0',
                derivSubTab === 'options'
                  ? 'bg-emerald-600 border-emerald-500 text-white'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              )}
            >
              Nasdaq Options Chain &amp; Volatility Greeks
            </button>
            <button
              onClick={() => setDerivSubTab('fairvalue')}
              className={cn(
                'px-3.5 py-1.5 rounded-lg text-xs font-medium border transition-colors whitespace-nowrap shrink-0',
                derivSubTab === 'fairvalue'
                  ? 'bg-emerald-600 border-emerald-500 text-white'
                  : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
              )}
            >
              SEC EDGAR Intrinsic Fair Value (DCF / Graham)
            </button>
          </div>

          {stockLoading || !stockData ? (
            <div className="h-72 bg-zinc-900 border border-zinc-800 rounded-xl animate-pulse" />
          ) : derivSubTab === 'tvm' ? (
            <TimeVolMomentumOptionsEngine
              ticker={stockData.ticker || selectedTicker}
              currentPrice={stockData.currentPrice || diagData?.spotPrice || 0}
              historicalPrices={(stockData.history || []).map((h) => h.price || h.close || 0).filter((p) => p > 0)}
              riskFreeRateDefault={rfRate}
            />
          ) : derivSubTab === 'options' ? (
            <OptionsSimulation data={stockData} />
          ) : (
            <FairValueAnalysis data={stockData} />
          )}
        </div>
      )}

      {/* MODULE 6: ML DIRECTION FORECASTING */}
      {activeModule === 'forecast' && (
        <AlgoForecastPanel stockData={stockData} loading={stockLoading} ticker={selectedTicker} />
      )}
    </div>
  );
};

export default QuantAnalysisWorkspace;
