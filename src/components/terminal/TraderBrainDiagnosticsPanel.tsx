import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  FlaskConical,
  GitCompareArrows,
  RefreshCw,
  ShieldAlert,
  TrendingUp,
} from 'lucide-react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BrainDiagnosticsResponse,
  BrainProfileResponse,
  PairsTestResponse,
  getBrainDiagnostics,
  getBrainProfile,
  runPairsTest,
} from '../../services/botTraderService';

interface TraderBrainDiagnosticsPanelProps {
  selectedTicker?: string;
  onSelectTicker?: (ticker: string) => void;
}

const sanitizeTicker = (raw: string): string =>
  raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9.\-^]/g, '')
    .slice(0, 12);

const fmtNum = (val: number | undefined | null, digits = 2): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return val.toFixed(digits);
};

const fmtPct = (val: number | undefined | null, digits = 2): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}%`;
};

const fmtPlainPct = (val: number | undefined | null, digits = 2): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return `${val.toFixed(digits)}%`;
};

const fmtUsd = (val: number | undefined | null, digits = 0): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return `${val < 0 ? '-' : ''}$${Math.abs(val).toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
};

const fmtTime = (iso?: string): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const fmtRatioAsPct = (val: number | undefined | null, digits = 1): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  const pct = Math.abs(val) <= 1.001 ? val * 100 : val;
  return `${pct.toFixed(digits)}%`;
};

export const TraderBrainDiagnosticsPanel: React.FC<TraderBrainDiagnosticsPanelProps> = ({
  selectedTicker,
  onSelectTicker,
}) => {
  const [tickerInput, setTickerInput] = useState<string>(sanitizeTicker(selectedTicker || 'SPY') || 'SPY');
  const [range, setRange] = useState<'6mo' | '1y' | '2y'>('1y');
  const [portfolioValue, setPortfolioValue] = useState<string>('100000');

  const [diagnostics, setDiagnostics] = useState<BrainDiagnosticsResponse | null>(null);
  const [diagLoading, setDiagLoading] = useState<boolean>(false);
  const [diagError, setDiagError] = useState<string | null>(null);

  const [symbolA, setSymbolA] = useState<string>('NVDA');
  const [symbolB, setSymbolB] = useState<string>('AMD');
  const [pairRange, setPairRange] = useState<'6mo' | '1y' | '2y'>('1y');
  const [pairsResult, setPairsResult] = useState<PairsTestResponse | null>(null);
  const [pairsLoading, setPairsLoading] = useState<boolean>(false);
  const [pairsError, setPairsError] = useState<string | null>(null);

  const [profile, setProfile] = useState<BrainProfileResponse | null>(null);
  const [profileLoading, setProfileLoading] = useState<boolean>(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const loadDiagnostics = useCallback(
    async (sym: string, rng: '6mo' | '1y' | '2y', pvRaw: string) => {
      const clean = sanitizeTicker(sym);
      if (!clean) {
        setDiagError('Enter a valid ticker symbol.');
        return;
      }
      const pv = Number(pvRaw);
      const safePv = Number.isFinite(pv) && pv >= 1000 ? pv : 100000;
      setDiagLoading(true);
      setDiagError(null);
      try {
        const res = await getBrainDiagnostics(clean, rng, safePv);
        if (res.error) {
          setDiagError(res.error);
          setDiagnostics(null);
        } else {
          setDiagnostics(res);
        }
      } catch (err) {
        setDiagError(err instanceof Error ? err.message : 'Failed to load diagnostics.');
        setDiagnostics(null);
      } finally {
        setDiagLoading(false);
      }
    },
    []
  );

  const loadProfile = useCallback(async () => {
    setProfileLoading(true);
    setProfileError(null);
    try {
      const res = await getBrainProfile();
      setProfile(res);
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : 'Failed to load learning profile.');
    } finally {
      setProfileLoading(false);
    }
  }, []);

  const handleRunPairs = useCallback(async () => {
    const cleanA = sanitizeTicker(symbolA);
    const cleanB = sanitizeTicker(symbolB);
    if (!cleanA || !cleanB || cleanA === cleanB) {
      setPairsError('Enter two distinct valid ticker symbols.');
      return;
    }
    setSymbolA(cleanA);
    setSymbolB(cleanB);
    setPairsLoading(true);
    setPairsError(null);
    try {
      const res = await runPairsTest({ symbolA: cleanA, symbolB: cleanB, range: pairRange, zWindow: 20 });
      if (res.error) {
        setPairsError(res.error);
        setPairsResult(null);
      } else {
        setPairsResult(res);
      }
    } catch (err) {
      setPairsError(err instanceof Error ? err.message : 'Pairs cointegration test failed.');
      setPairsResult(null);
    } finally {
      setPairsLoading(false);
    }
  }, [symbolA, symbolB, pairRange]);

  useEffect(() => {
    const next = sanitizeTicker(selectedTicker || '');
    if (next) {
      setTickerInput(next);
      void loadDiagnostics(next, range, portfolioValue);
    }
  }, [selectedTicker]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    void loadProfile();
  }, [loadProfile]);

  const handleDiagnosticsSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = sanitizeTicker(tickerInput);
    setTickerInput(clean);
    if (clean && onSelectTicker && clean !== sanitizeTicker(selectedTicker || '')) {
      onSelectTicker(clean);
    }
    void loadDiagnostics(clean, range, portfolioValue);
  };

  const weightKeys = Array.from(
    new Set([
      ...Object.keys(profile?.weights || {}),
      ...Object.keys(profile?.core_weights || {}),
      ...Object.keys(profile?.factor_performance || {}),
    ])
  ).sort();

  const regimeColor =
    diagnostics?.hurst?.regime === 'TRENDING'
      ? 'text-emerald-400'
      : diagnostics?.hurst?.regime === 'MEAN_REVERTING'
        ? 'text-sky-400'
        : 'text-zinc-300';

  const adfColor = diagnostics?.adf?.is_stationary_5pct
    ? 'text-emerald-400'
    : diagnostics?.adf?.is_stationary_10pct
      ? 'text-amber-400'
      : 'text-zinc-300';

  const cm = diagnostics?.forecaster?.confusion_matrix;

  return (
    <section className="space-y-4">
      {/* Header & Controls */}
      <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-zinc-100 font-semibold text-sm">
              <FlaskConical className="w-4 h-4 text-emerald-400" />
              <span>Quantitative Time-Series Diagnostics</span>
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">
              Hurst regime, Augmented Dickey-Fuller stationarity, lagged logistic forecast, and variance-covariance risk sizing.
            </p>
          </div>

          <form onSubmit={handleDiagnosticsSubmit} className="flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor="diag-ticker">
              Ticker symbol
            </label>
            <input
              id="diag-ticker"
              type="text"
              value={tickerInput}
              onChange={(e) => setTickerInput(e.target.value.toUpperCase())}
              placeholder="SPY"
              className="w-24 bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
            />
            <label className="sr-only" htmlFor="diag-range">
              Lookback range
            </label>
            <select
              id="diag-range"
              value={range}
              onChange={(e) => {
                const next = e.target.value as '6mo' | '1y' | '2y';
                setRange(next);
                void loadDiagnostics(tickerInput, next, portfolioValue);
              }}
              className="bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500"
            >
              <option value="6mo">6M</option>
              <option value="1y">1Y</option>
              <option value="2y">2Y</option>
            </select>
            <label className="sr-only" htmlFor="diag-pv">
              Portfolio value for VaR
            </label>
            <div className="flex items-center bg-zinc-900 border border-zinc-700 rounded px-2 py-1.5 text-xs">
              <span className="text-zinc-500 font-mono mr-1">VaR $</span>
              <input
                id="diag-pv"
                type="number"
                min={1000}
                step={1000}
                value={portfolioValue}
                onChange={(e) => setPortfolioValue(e.target.value)}
                className="w-24 bg-transparent font-mono text-zinc-100 focus:outline-none tabular-nums"
              />
            </div>
            <button
              type="submit"
              disabled={diagLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 text-xs font-medium disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${diagLoading ? 'animate-spin' : ''}`} />
              <span>{diagLoading ? 'Running…' : 'Analyze'}</span>
            </button>
          </form>
        </div>

        {diagError && (
          <div className="mt-3 border border-rose-500/40 bg-rose-950/30 text-rose-300 rounded px-3 py-2 text-xs flex items-center gap-2">
            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
            <span>{diagError}</span>
          </div>
        )}

        {diagnostics && !diagLoading && (
          <div className="mt-3 pt-3 border-t border-zinc-800/80 flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs font-mono text-zinc-400 tabular-nums">
            <span>
              <strong className="text-zinc-100">{diagnostics.symbol}</strong>
              {diagnostics.exchange ? ` (${diagnostics.exchange})` : ''}
            </span>
            <span>Last: <strong className="text-zinc-100">{fmtUsd(diagnostics.latest_price, 2)}</strong></span>
            <span>Bars: <strong className="text-zinc-200">{diagnostics.cleaned_count}/{diagnostics.bar_count}</strong></span>
            <span>SMA20/50: <strong className="text-zinc-200">{fmtNum(diagnostics.indicators?.sma20)} / {fmtNum(diagnostics.indicators?.sma50)}</strong></span>
            <span>Z-Score(20): <strong className="text-zinc-200">{fmtNum(diagnostics.indicators?.zscore20)}</strong></span>
            <span>ATR(14): <strong className="text-zinc-200">{fmtUsd(diagnostics.indicators?.atr14, 2)} ({fmtPlainPct(diagnostics.indicators?.atr14_pct)})</strong></span>
            <span>Recommended: <strong className="text-emerald-400">{diagnostics.recommended_strategy}</strong></span>
            <span className="ml-auto text-zinc-500">
              {diagnostics.source} · {fmtTime(diagnostics.as_of)}
            </span>
          </div>
        )}
      </div>

      {/* 4-Panel Diagnostics Grid */}
      {diagLoading && !diagnostics ? (
        <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-8 text-center text-xs font-mono text-zinc-400">
          Fetching cleaned OHLCV bars and computing statistical diagnostics…
        </div>
      ) : diagnostics ? (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 gap-3">
          {/* Hurst */}
          <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span className="font-medium text-zinc-200">Hurst Exponent (H)</span>
                <span className={`font-mono font-semibold ${regimeColor}`}>{diagnostics.hurst?.regime || '—'}</span>
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold text-zinc-100 tabular-nums">
                {fmtNum(diagnostics.hurst?.hurst, 3)}
              </div>
              <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">
                {diagnostics.hurst?.interpretation || 'Measures persistence vs mean reversion relative to H = 0.50 random walk.'}
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-zinc-800/80 flex items-center justify-between text-[11px] font-mono text-zinc-500 tabular-nums">
              <span>H &lt; 0.5 Revert · H &gt; 0.5 Trend</span>
              <span>Lags: {diagnostics.hurst?.lags_used ?? '—'}</span>
            </div>
          </div>

          {/* ADF */}
          <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span className="font-medium text-zinc-200">ADF Stationarity Test</span>
                <span className={`font-mono font-semibold ${adfColor}`}>
                  {diagnostics.adf?.is_stationary_5pct
                    ? 'STATIONARY 5%'
                    : diagnostics.adf?.is_stationary_10pct
                      ? 'MARGINAL 10%'
                      : 'NON-STATIONARY'}
                </span>
              </div>
              <div className="mt-2 font-mono text-2xl font-semibold text-zinc-100 tabular-nums">
                {fmtNum(diagnostics.adf?.test_statistic, 3)}
              </div>
              <p className="mt-1.5 text-xs text-zinc-400 leading-relaxed">
                {diagnostics.adf?.verdict || 'Tests unit-root null hypothesis (random walk).'}
              </p>
            </div>
            <div className="mt-3 pt-2.5 border-t border-zinc-800/80 grid grid-cols-3 gap-1 text-[11px] font-mono text-zinc-400 tabular-nums">
              <div>1%: {fmtNum(diagnostics.adf?.critical_values?.['1%'], 2)}</div>
              <div>5%: {fmtNum(diagnostics.adf?.critical_values?.['5%'], 2)}</div>
              <div>10%: {fmtNum(diagnostics.adf?.critical_values?.['10%'], 2)}</div>
              <div className="col-span-3 text-zinc-500 pt-0.5">
                p {diagnostics.adf?.approx_p_bucket || '—'} · N={diagnostics.adf?.sample_size ?? '—'} · lags={diagnostics.adf?.lags ?? '—'}
              </div>
            </div>
          </div>

          {/* Lagged Logistic Forecaster */}
          <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span className="font-medium text-zinc-200">Lagged Logistic Forecaster</span>
                <span
                  className={`font-mono font-semibold ${
                    diagnostics.forecaster?.predicted_direction === 'UP'
                      ? 'text-emerald-400'
                      : diagnostics.forecaster?.predicted_direction === 'DOWN'
                        ? 'text-rose-400'
                        : 'text-zinc-300'
                  }`}
                >
                  {diagnostics.forecaster?.predicted_direction || diagnostics.forecaster?.status || '—'}
                </span>
              </div>
              <div className="mt-2 flex items-baseline gap-3">
                <span className="font-mono text-2xl font-semibold text-zinc-100 tabular-nums">
                  {fmtRatioAsPct(diagnostics.forecaster?.hit_rate, 1)}
                </span>
                <span className="text-xs font-mono text-zinc-400 tabular-nums">
                  P(UP): {fmtRatioAsPct(diagnostics.forecaster?.prob_up_next, 1)}
                </span>
              </div>
              <div className="mt-1 text-[11px] font-mono text-zinc-500 tabular-nums">
                Baseline UP: {fmtRatioAsPct(diagnostics.forecaster?.baseline_up_rate, 1)} · Split: {diagnostics.forecaster?.train_size ?? '—'}/{diagnostics.forecaster?.test_size ?? '—'}
              </div>
            </div>

            {cm ? (
              <div className="mt-3 pt-2.5 border-t border-zinc-800/80">
                <div className="grid grid-cols-3 text-[11px] font-mono tabular-nums text-center border border-zinc-800 rounded overflow-hidden">
                  <div className="bg-zinc-900/80 text-zinc-500 py-1 px-1">Actual \ Pred</div>
                  <div className="bg-zinc-900/80 text-zinc-400 py-1 px-1 border-l border-zinc-800">Pred UP</div>
                  <div className="bg-zinc-900/80 text-zinc-400 py-1 px-1 border-l border-zinc-800">Pred DN</div>
                  <div className="text-zinc-400 py-1 px-1 border-t border-zinc-800">Act UP</div>
                  <div className="text-emerald-400 py-1 px-1 border-t border-l border-zinc-800">{cm.ut}</div>
                  <div className="text-zinc-400 py-1 px-1 border-t border-l border-zinc-800">{cm.uf}</div>
                  <div className="text-zinc-400 py-1 px-1 border-t border-zinc-800">Act DN</div>
                  <div className="text-zinc-400 py-1 px-1 border-t border-l border-zinc-800">{cm.df}</div>
                  <div className="text-rose-400 py-1 px-1 border-t border-l border-zinc-800">{cm.dt}</div>
                </div>
              </div>
            ) : (
              <div className="mt-3 pt-2.5 border-t border-zinc-800/80 text-[11px] text-zinc-500">
                Insufficient history for out-of-sample confusion matrix.
              </div>
            )}
          </div>

          {/* Risk & Money Management */}
          <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between text-xs text-zinc-400">
                <span className="font-medium text-zinc-200">Risk &amp; Sizing Metrics</span>
                <span className="font-mono text-zinc-400">Ann. / Daily VaR</span>
              </div>
              <div className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs font-mono tabular-nums">
                <div className="flex justify-between">
                  <span className="text-zinc-500">Ann Ret</span>
                  <span className="text-zinc-100">{fmtPct(diagnostics.risk?.annualized_return_pct, 1)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Ann Vol</span>
                  <span className="text-zinc-100">{fmtPlainPct(diagnostics.risk?.annualized_vol_pct, 1)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Sharpe</span>
                  <span className="text-zinc-100">{fmtNum(diagnostics.risk?.sharpe, 2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Sortino</span>
                  <span className="text-zinc-100">{fmtNum(diagnostics.risk?.sortino, 2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Calmar</span>
                  <span className="text-zinc-100">{fmtNum(diagnostics.risk?.calmar, 2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Max DD</span>
                  <span className="text-rose-400">{fmtPlainPct(diagnostics.risk?.max_drawdown_pct, 1)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Kelly</span>
                  <span className="text-zinc-200">{fmtNum(diagnostics.risk?.kelly_fraction, 2)}x</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Half-K</span>
                  <span className="text-emerald-400">{fmtNum(diagnostics.risk?.half_kelly_fraction, 2)}x</span>
                </div>
              </div>
            </div>
            <div className="mt-3 pt-2.5 border-t border-zinc-800/80 grid grid-cols-2 gap-2 text-[11px] font-mono tabular-nums">
              <div>
                <span className="text-zinc-500 block">95% 1-Day VaR</span>
                <span className="text-amber-300">{fmtUsd(diagnostics.risk?.var_95_dollar)} ({fmtPlainPct(diagnostics.risk?.var_95_pct)})</span>
              </div>
              <div>
                <span className="text-zinc-500 block">99% 1-Day VaR</span>
                <span className="text-rose-300">{fmtUsd(diagnostics.risk?.var_99_dollar)} ({fmtPlainPct(diagnostics.risk?.var_99_pct)})</span>
              </div>
              <div className="col-span-2 text-zinc-500">
                DD Duration: {diagnostics.risk?.max_drawdown_duration ?? '—'} bars · Current DD: {fmtPlainPct(diagnostics.risk?.current_drawdown_pct, 2)}
              </div>
            </div>
          </div>
        </div>
      ) : (
        <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-6 text-center text-xs text-zinc-400">
          Enter a ticker symbol and select <span className="text-zinc-200 font-medium">Analyze</span> to run quantitative time-series diagnostics.
        </div>
      )}

      {/* OLS / CADF Pairs Cointegration Tester */}
      <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 text-zinc-100 font-semibold text-sm">
              <GitCompareArrows className="w-4 h-4 text-sky-400" />
              <span>OLS / CADF Pairs Cointegration Tester</span>
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">
              Estimates OLS hedge ratio β, residual spread stationarity via ADF, Ornstein-Uhlenbeck half-life, and rolling Z-score.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              aria-label="Pair symbol A"
              type="text"
              value={symbolA}
              onChange={(e) => setSymbolA(e.target.value.toUpperCase())}
              className="w-20 bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-sky-500"
              placeholder="NVDA"
            />
            <span className="text-xs font-mono text-zinc-500">vs</span>
            <input
              aria-label="Pair symbol B"
              type="text"
              value={symbolB}
              onChange={(e) => setSymbolB(e.target.value.toUpperCase())}
              className="w-20 bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs font-mono text-zinc-100 focus:outline-none focus:border-sky-500"
              placeholder="AMD"
            />
            <select
              aria-label="Pairs lookback range"
              value={pairRange}
              onChange={(e) => setPairRange(e.target.value as '6mo' | '1y' | '2y')}
              className="bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 text-xs font-mono text-zinc-200 focus:outline-none focus:border-sky-500"
            >
              <option value="6mo">6M</option>
              <option value="1y">1Y</option>
              <option value="2y">2Y</option>
            </select>
            <button
              type="button"
              onClick={() => void handleRunPairs()}
              disabled={pairsLoading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-sky-500/40 bg-sky-500/10 text-sky-300 hover:bg-sky-500/20 text-xs font-medium disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${pairsLoading ? 'animate-spin' : ''}`} />
              <span>{pairsLoading ? 'Testing…' : 'Run CADF Test'}</span>
            </button>
          </div>
        </div>

        {pairsError && (
          <div className="border border-rose-500/40 bg-rose-950/30 text-rose-300 rounded px-3 py-2 text-xs">
            {pairsError}
          </div>
        )}

        {pairsResult ? (
          <>
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 pt-2 border-t border-zinc-800/80 text-xs font-mono tabular-nums">
              <div>
                <span className="text-zinc-500 block text-[11px]">Hedge β</span>
                <span className="text-zinc-100">{fmtNum(pairsResult.hedge_ratio, 3)}</span>
              </div>
              <div>
                <span className="text-zinc-500 block text-[11px]">Corr / R²</span>
                <span className="text-zinc-100">{fmtNum(pairsResult.correlation, 2)} / {fmtNum(pairsResult.r_squared, 2)}</span>
              </div>
              <div>
                <span className="text-zinc-500 block text-[11px]">Half-Life</span>
                <span className="text-zinc-100">{pairsResult.half_life_days != null ? `${fmtNum(pairsResult.half_life_days, 1)}d` : '—'}</span>
              </div>
              <div>
                <span className="text-zinc-500 block text-[11px]">Spread Z</span>
                <span
                  className={
                    Math.abs(pairsResult.latest_zscore) >= 2
                      ? 'text-amber-300 font-semibold'
                      : 'text-zinc-100'
                  }
                >
                  {fmtNum(pairsResult.latest_zscore, 2)}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 block text-[11px]">CADF Stat</span>
                <span className={pairsResult.cointegrated_5pct ? 'text-emerald-400' : 'text-zinc-200'}>
                  {fmtNum(pairsResult.adf?.test_statistic, 2)}
                </span>
              </div>
              <div>
                <span className="text-zinc-500 block text-[11px]">Spread H</span>
                <span className="text-zinc-100">{fmtNum(pairsResult.hurst?.hurst, 2)}</span>
              </div>
              <div>
                <span className="text-zinc-500 block text-[11px]">Obs</span>
                <span className="text-zinc-200">{pairsResult.common_observations}</span>
              </div>
              <div>
                <span className="text-zinc-500 block text-[11px]">Signal</span>
                <span className={pairsResult.cointegrated_5pct ? 'text-emerald-400' : 'text-zinc-300'}>
                  {pairsResult.signal_hint || (pairsResult.cointegrated_5pct ? 'COINTEGRATED' : 'WEAK')}
                </span>
              </div>
            </div>

            {Array.isArray(pairsResult.series) && pairsResult.series.length > 2 ? (
              <div className="h-56 w-full pt-1">
                <ResponsiveContainer width="100%" height="100%">
                  <LineChart data={pairsResult.series} margin={{ top: 8, right: 16, left: -12, bottom: 0 }}>
                    <CartesianGrid stroke="#27272a" strokeDasharray="3 3" vertical={false} />
                    <XAxis
                      dataKey="date"
                      tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'monospace' }}
                      minTickGap={36}
                    />
                    <YAxis
                      tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'monospace' }}
                      domain={['auto', 'auto']}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#09090b',
                        borderColor: '#27272a',
                        fontSize: '11px',
                        fontFamily: 'monospace',
                      }}
                      labelStyle={{ color: '#a1a1aa' }}
                      formatter={(value: unknown) => [fmtNum(Number(value), 3), 'Spread Z-Score']}
                    />
                    <ReferenceLine y={2} stroke="#f59e0b" strokeDasharray="4 4" />
                    <ReferenceLine y={0} stroke="#52525b" />
                    <ReferenceLine y={-2} stroke="#38bdf8" strokeDasharray="4 4" />
                    <Line
                      type="monotone"
                      dataKey="zScore"
                      stroke="#10b981"
                      strokeWidth={1.6}
                      dot={false}
                      isAnimationActive={false}
                    />
                  </LineChart>
                </ResponsiveContainer>
              </div>
            ) : (
              <div className="border border-zinc-800/80 rounded p-6 text-center text-xs text-zinc-500">
                No overlapping spread series returned for this pair.
              </div>
            )}
          </>
        ) : (
          <div className="border-t border-zinc-800/80 pt-3 text-xs text-zinc-500">
            Select two correlated symbols (e.g. <span className="font-mono text-zinc-300">NVDA / AMD</span> or <span className="font-mono text-zinc-300">KO / PEP</span>) and run the CADF test to plot the residual Z-score spread.
          </div>
        )}
      </div>

      {/* Backend Continuous Learning Profile */}
      <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="flex items-center gap-2 text-zinc-100 font-semibold text-sm">
              <Activity className="w-4 h-4 text-emerald-400" />
              <span>Continuous Learning Profile &amp; Trade Autopsies</span>
            </div>
            <p className="text-xs text-zinc-400 mt-0.5">
              Server-persisted factor weights updated from realized trade outcomes.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-xs font-mono tabular-nums text-zinc-400">
            <span className="whitespace-nowrap">Status: <strong className="text-zinc-200">{profile?.engine_status || '—'}</strong></span>
            <span className="whitespace-nowrap">Acc: <strong className="text-emerald-400">{profile?.cumulative_accuracy != null ? fmtRatioAsPct(profile.cumulative_accuracy, 1) : '—'}</strong></span>
            <span className="whitespace-nowrap">Epochs: <strong className="text-zinc-200">{profile?.total_epochs_trained ?? 0}</strong></span>
            <button
              type="button"
              onClick={() => void loadProfile()}
              disabled={profileLoading}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-700 hover:bg-zinc-900 text-zinc-300"
            >
              <RefreshCw className={`w-3 h-3 ${profileLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {profileError && (
          <div className="border border-rose-500/40 bg-rose-950/30 text-rose-300 rounded px-3 py-2 text-xs">
            {profileError}
          </div>
        )}

        {/* Factor Performance Table */}
        <div className="overflow-x-auto border border-zinc-800 rounded">
          <table className="w-full min-w-[600px] text-xs font-mono tabular-nums">
            <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
              <tr>
                <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Factor</th>
                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Active Weight</th>
                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Core Weight</th>
                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Trades</th>
                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">W / L</th>
                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Win Rate</th>
                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Total P&amp;L</th>
                <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Sharpe</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {weightKeys.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-3 py-5 text-left sm:text-center text-zinc-500 font-sans whitespace-normal">
                    {profileLoading ? 'Loading backend factor profile…' : 'No factor weights available yet.'}
                  </td>
                </tr>
              ) : (
                weightKeys.map((key) => {
                  const perf = profile?.factor_performance?.[key];
                  const activeW = profile?.weights?.[key];
                  const coreW = profile?.core_weights?.[key];
                  const pnl = perf?.total_pnl;
                  return (
                    <tr key={key} className="hover:bg-zinc-900/40">
                      <td className="px-3 py-2 text-zinc-200 whitespace-nowrap">{key}</td>
                      <td className="px-3 py-2 text-right text-emerald-300 whitespace-nowrap">{fmtNum(activeW, 3)}</td>
                      <td className="px-3 py-2 text-right text-zinc-400 whitespace-nowrap">{fmtNum(coreW, 3)}</td>
                      <td className="px-3 py-2 text-right text-zinc-300 whitespace-nowrap">{perf?.trades ?? 0}</td>
                      <td className="px-3 py-2 text-right text-zinc-400 whitespace-nowrap">
                        {perf?.wins ?? 0} / {perf?.losses ?? 0}
                      </td>
                      <td className="px-3 py-2 text-right text-zinc-200 whitespace-nowrap">
                        {perf?.win_rate != null ? fmtRatioAsPct(perf.win_rate, 1) : '—'}
                      </td>
                      <td
                        className={`px-3 py-2 text-right whitespace-nowrap ${
                          pnl == null ? 'text-zinc-500' : pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {pnl != null ? fmtUsd(pnl, 2) : '—'}
                      </td>
                      <td className="px-3 py-2 text-right text-zinc-300 whitespace-nowrap">
                        {perf?.sharpe != null ? fmtNum(perf.sharpe, 2) : '—'}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Trade Autopsies Table */}
        <div>
          <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-300 mb-2">
            <TrendingUp className="w-3.5 h-3.5 text-zinc-400" />
            <span>Recent Trade Autopsies</span>
          </div>
          <div className="overflow-x-auto border border-zinc-800 rounded">
            <table className="w-full min-w-[600px] text-xs font-mono tabular-nums">
              <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                <tr>
                  <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Time</th>
                  <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Symbol</th>
                  <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Dir</th>
                  <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Factor</th>
                  <th className="text-right px-3 py-2 font-medium whitespace-nowrap">P&amp;L</th>
                  <th className="text-right px-3 py-2 font-medium whitespace-nowrap">Weight Δ</th>
                  <th className="text-left px-3 py-2 font-medium whitespace-nowrap">Lesson</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-zinc-800/70">
                {!profile?.trade_autopsies?.length ? (
                  <tr>
                    <td colSpan={7} className="px-3 py-5 text-left sm:text-center text-zinc-500 font-sans whitespace-normal">
                      No trade autopsies recorded yet. Closed Bot Trader positions automatically post post-mortems here.
                    </td>
                  </tr>
                ) : (
                  profile.trade_autopsies.slice(0, 20).map((item) => (
                    <tr key={item.id} className="hover:bg-zinc-900/40">
                      <td className="px-3 py-2 text-zinc-400 whitespace-nowrap">{fmtTime(item.timestamp)}</td>
                      <td className="px-3 py-2 text-zinc-100 font-semibold whitespace-nowrap">{item.ticker}</td>
                      <td className={`px-3 py-2 whitespace-nowrap ${item.direction === 'LONG' || item.direction === 'BUY' ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {item.direction}
                      </td>
                      <td className="px-3 py-2 text-zinc-300 whitespace-nowrap">{item.factor}</td>
                      <td className={`px-3 py-2 text-right whitespace-nowrap ${item.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                        {fmtUsd(item.pnl, 2)} ({fmtPct(item.pnl_pct, 1)})
                      </td>
                      <td className="px-3 py-2 text-right whitespace-nowrap text-zinc-300">
                        {fmtNum(item.weight_before, 3)} → {fmtNum(item.weight_after, 3)}
                      </td>
                      <td className="px-3 py-2 text-zinc-400 font-sans max-w-xs truncate" title={item.lesson}>
                        {item.lesson}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    </section>
  );
};
