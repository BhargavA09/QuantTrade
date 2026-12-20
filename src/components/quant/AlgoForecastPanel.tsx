import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  BrainCircuit,
  ShieldAlert,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { StockData } from '../../types';
import {
  ForecastModelType,
  runDirectionForecastSuite,
} from '../../utils/algoTradingEngine';
import { cn } from '../../utils/cn';

interface AlgoForecastPanelProps {
  stockData: StockData | null;
  loading: boolean;
  ticker: string;
}

const MODELS: { id: ForecastModelType; label: string }[] = [
  { id: 'LR', label: 'Logistic Reg (LR)' },
  { id: 'LDA', label: 'Linear Discrim (LDA)' },
  { id: 'QDA', label: 'Quadratic Discrim (QDA)' },
  { id: 'Ensemble', label: 'Soft Ensemble' },
];

export const AlgoForecastPanel: React.FC<AlgoForecastPanelProps> = ({
  stockData,
  loading,
  ticker,
}) => {
  const [model, setModel] = useState<ForecastModelType>('LDA');
  const [lags, setLags] = useState<number>(3);
  const [trainSplit, setTrainSplit] = useState<number>(0.7);

  const result = useMemo(() => {
    if (!stockData?.history || stockData.history.length === 0) return null;
    const normalizedBars = stockData.history.map((h) => ({
      date: h.date,
      price: h.price,
      close: h.close ?? h.price,
      volume: h.volume,
    }));
    return runDirectionForecastSuite(normalizedBars, {
      model,
      lags,
      trainSplit,
      initialCapital: 100000,
    });
  }, [stockData, model, lags, trainSplit]);

  const kFoldChartData = useMemo(() => {
    if (!result || !result.supported) return [];
    return result.kFoldCV.foldScoresPct.map((score, idx) => ({
      fold: `Fold ${idx + 1}`,
      accuracyPct: score,
    }));
  }, [result]);

  if (loading && !stockData) {
    return (
      <div className="space-y-6">
        <div className="h-24 bg-zinc-900 border border-zinc-800 rounded-xl animate-pulse" />
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div
              key={i}
              className="h-24 bg-zinc-900 border border-zinc-800 rounded-xl animate-pulse"
            />
          ))}
        </div>
        <div className="h-72 bg-zinc-900 border border-zinc-800 rounded-xl animate-pulse" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Parameter Controls Bar */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <BrainCircuit className="w-4 h-4 text-emerald-400 shrink-0" />
            <h2 className="text-sm font-semibold text-white">
              Discriminant &amp; Logistic Direction Forecaster ({ticker})
            </h2>
          </div>
          <p className="text-xs text-zinc-400">
            Standardized lagged return + volume delta features · Out-of-sample confusion matrix · 5-fold overfitting validation (Ch. 9, 11, 15.2, 16.2)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          {/* Model Segmented Control */}
          <div className="flex flex-wrap items-center gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg">
            {MODELS.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => setModel(m.id)}
                className={cn(
                  'px-2.5 py-1 rounded-md text-xs font-medium transition-colors whitespace-nowrap shrink-0',
                  model === m.id
                    ? 'bg-emerald-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                )}
              >
                {m.label}
              </button>
            ))}
          </div>

          {/* Lag Order */}
          <label className="flex items-center gap-2 text-xs text-zinc-400">
            <span className="whitespace-nowrap">Lags</span>
            <select
              value={lags}
              onChange={(e) => setLags(Number(e.target.value))}
              className="px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-zinc-200"
              aria-label="Lag Order"
            >
              <option value={2}>2 Lags</option>
              <option value={3}>3 Lags</option>
              <option value={4}>4 Lags</option>
              <option value={5}>5 Lags</option>
            </select>
          </label>

          {/* Train Split */}
          <label className="flex items-center gap-2 text-xs text-zinc-400">
            <span className="whitespace-nowrap">Train Split</span>
            <select
              value={trainSplit}
              onChange={(e) => setTrainSplit(Number(e.target.value))}
              className="px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-zinc-200"
              aria-label="Train Test Split"
            >
              <option value={0.6}>60% / 40%</option>
              <option value={0.7}>70% / 30%</option>
              <option value={0.8}>80% / 20%</option>
            </select>
          </label>
        </div>
      </div>

      {!result || !result.supported ? (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-6 text-center space-y-2">
          <ShieldAlert className="w-7 h-7 text-amber-400 mx-auto" />
          <div className="text-sm font-semibold text-white">
            Insufficient Historical Bars for Classifier Calibration
          </div>
          <p className="text-xs text-zinc-400 max-w-lg mx-auto">
            {result && 'reason' in result
              ? result.reason
              : `No historical price series returned for ${ticker}. Select an active ticker with at least 40 trading sessions.`}
          </p>
        </div>
      ) : (
        <>
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1">
              <div className="text-xs text-zinc-400">OOS Hit Rate Accuracy</div>
              <div className="text-xl font-bold font-mono tabular-nums text-white">
                {result.hitRatePct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
                {result.testSamples} test bars · {result.trainSamples} train bars
              </div>
            </div>

            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1">
              <div className="text-xs text-zinc-400">Next-Session Forecast</div>
              <div
                className={cn(
                  'text-xl font-bold font-mono tabular-nums flex items-center gap-1.5',
                  result.latestSignal.direction === 1
                    ? 'text-emerald-400'
                    : 'text-rose-400'
                )}
              >
                {result.latestSignal.direction === 1 ? (
                  <ArrowUpRight className="w-4 h-4 shrink-0" />
                ) : (
                  <ArrowDownRight className="w-4 h-4 shrink-0" />
                )}
                <span>{result.latestSignal.label}</span>
              </div>
              <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
                P(Up) = {result.latestSignal.probabilityUp.toFixed(1)}%
              </div>
            </div>

            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1">
              <div className="text-xs text-zinc-400">
                Long-Only Net vs Buy &amp; Hold
              </div>
              <div
                className={cn(
                  'text-xl font-bold font-mono tabular-nums',
                  result.strategyPerformance.longOnlyReturnPct >=
                    result.strategyPerformance.buyHoldReturnPct
                    ? 'text-emerald-400'
                    : 'text-zinc-100'
                )}
              >
                {result.strategyPerformance.longOnlyReturnPct >= 0 ? '+' : ''}
                {result.strategyPerformance.longOnlyReturnPct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
                B&amp;H {result.strategyPerformance.buyHoldReturnPct >= 0 ? '+' : ''}
                {result.strategyPerformance.buyHoldReturnPct.toFixed(2)}% · IB Fees $
                {result.strategyPerformance.totalIBCommissionLongOnly.toFixed(2)}
              </div>
            </div>

            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 space-y-1">
              <div className="text-xs text-zinc-400">
                Long/Short Net &amp; Sharpe
              </div>
              <div
                className={cn(
                  'text-xl font-bold font-mono tabular-nums',
                  result.strategyPerformance.longShortReturnPct >= 0
                    ? 'text-cyan-400'
                    : 'text-rose-400'
                )}
              >
                {result.strategyPerformance.longShortReturnPct >= 0 ? '+' : ''}
                {result.strategyPerformance.longShortReturnPct.toFixed(2)}%
              </div>
              <div className="text-[11px] text-zinc-400 font-mono tabular-nums">
                Sharpe {result.strategyPerformance.longShortSharpe.toFixed(2)} · IB Fees $
                {result.strategyPerformance.totalIBCommissionLongShort.toFixed(2)}
              </div>
            </div>
          </div>

          {/* 2-Column Diagnostics: Confusion Matrix + 5-Fold Cross Validation */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Ch. 11.1.2 Confusion Matrix */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Out-of-Sample Directional Confusion Matrix
                </h3>
                <p className="text-xs text-zinc-400">
                  Directional precision decomposition across predicted Up vs Down sessions (Ch. 11.1.2)
                </p>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs font-mono tabular-nums border-collapse">
                  <thead>
                    <tr className="border-b border-zinc-800 text-zinc-400 text-left">
                      <th className="py-2 pr-3 font-sans font-medium">
                        Actual \ Predicted
                      </th>
                      <th className="py-2 px-3 text-right">Predicted Up (+1)</th>
                      <th className="py-2 pl-3 text-right">Predicted Down (-1)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800">
                    <tr>
                      <td className="py-3 pr-3 font-sans font-medium text-zinc-300">
                        Actual Up (+1)
                      </td>
                      <td className="py-3 px-3 text-right text-emerald-400 font-bold">
                        {result.confusionMatrix.ut} (True Up)
                      </td>
                      <td className="py-3 pl-3 text-right text-rose-400">
                        {result.confusionMatrix.uf} (Missed Up)
                      </td>
                    </tr>
                    <tr>
                      <td className="py-3 pr-3 font-sans font-medium text-zinc-300">
                        Actual Down (-1)
                      </td>
                      <td className="py-3 px-3 text-right text-amber-400">
                        {result.confusionMatrix.df} (False Long)
                      </td>
                      <td className="py-3 pl-3 text-right text-cyan-400 font-bold">
                        {result.confusionMatrix.dt} (True Down)
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-800 text-xs font-mono tabular-nums">
                <div>
                  <span className="text-zinc-400 font-sans mr-1.5">
                    Up Precision:
                  </span>
                  <span className="text-emerald-400 font-semibold">
                    {result.upPrecisionPct.toFixed(1)}%
                  </span>
                </div>
                <div>
                  <span className="text-zinc-400 font-sans mr-1.5">
                    Down Precision:
                  </span>
                  <span className="text-cyan-400 font-semibold">
                    {result.downPrecisionPct.toFixed(1)}%
                  </span>
                </div>
              </div>

              {result.downPrecisionPct > result.upPrecisionPct + 3 && (
                <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-300">
                  Asymmetric Down-Side Edge: Down precision (
                  <span className="font-mono tabular-nums text-cyan-400 font-semibold">
                    {result.downPrecisionPct.toFixed(1)}%
                  </span>
                  ) exceeds Up precision (
                  <span className="font-mono tabular-nums text-emerald-400 font-semibold">
                    {result.upPrecisionPct.toFixed(1)}%
                  </span>
                  ), supporting asymmetric short or downside hedging filters (Ch. 11.1.2).
                </div>
              )}
            </div>

            {/* Ch. 16.2.1 5-Fold Cross-Validation */}
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-white">
                    5-Fold Cross-Validation Stability
                  </h3>
                  <p className="text-xs text-zinc-400 font-mono tabular-nums">
                    Mean {result.kFoldCV.meanAccuracyPct.toFixed(1)}% · Std Dev{' '}
                    {result.kFoldCV.stdDevPct.toFixed(1)}%
                  </p>
                </div>
                <span
                  className={cn(
                    'text-xs font-mono font-semibold',
                    result.kFoldCV.overfittingAlert
                      ? 'text-amber-400'
                      : 'text-emerald-400'
                  )}
                >
                  {result.kFoldCV.overfittingAlert
                    ? 'Overfitting Warning'
                    : 'Fold Variance Bounded'}
                </span>
              </div>

              <div className="h-48 w-full">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={kFoldChartData}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                    <XAxis
                      dataKey="fold"
                      tick={{ fill: '#a1a1aa', fontSize: 11 }}
                    />
                    <YAxis
                      domain={[0, 100]}
                      tick={{ fill: '#a1a1aa', fontSize: 11 }}
                      unit="%"
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#09090b',
                        borderColor: '#27272a',
                        fontSize: '11px',
                      }}
                    />
                    <ReferenceLine
                      y={50}
                      stroke="#52525b"
                      strokeDasharray="3 3"
                    />
                    <Bar dataKey="accuracyPct" name="Fold Hit Rate %">
                      {kFoldChartData.map((entry, idx) => (
                        <Cell
                          key={idx}
                          fill={entry.accuracyPct >= 50 ? '#10b981' : '#f43f5e'}
                        />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>

              <div
                className={cn(
                  'p-3 rounded-lg border text-xs flex items-start gap-2',
                  result.kFoldCV.overfittingAlert
                    ? 'bg-amber-950/20 border-amber-500/40 text-amber-200'
                    : 'bg-zinc-950 border-zinc-800 text-zinc-300'
                )}
              >
                {result.kFoldCV.overfittingAlert && (
                  <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0 mt-0.5" />
                )}
                <span>{result.kFoldCV.note}</span>
              </div>
            </div>
          </div>

          {/* Ch. 15.2 Out-of-Sample Equity Curve */}
          <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  Out-of-Sample Directional Execution Curve (Net of IB Commissions)
                </h3>
                <p className="text-xs text-zinc-400 font-mono tabular-nums">
                  Long-Only Sharpe {result.strategyPerformance.longOnlySharpe.toFixed(2)} · Long/Short Sharpe{' '}
                  {result.strategyPerformance.longShortSharpe.toFixed(2)} · Initial $100,000
                </p>
              </div>
            </div>

            <div className="h-72 w-full">
              <ResponsiveContainer width="100%" height="100%">
                <LineChart data={result.strategyPerformance.equityCurve}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                  <XAxis
                    dataKey="date"
                    tick={{ fill: '#71717a', fontSize: 10 }}
                    minTickGap={25}
                  />
                  <YAxis
                    tick={{ fill: '#a1a1aa', fontSize: 10 }}
                    domain={['auto', 'auto']}
                  />
                  <Tooltip
                    contentStyle={{
                      backgroundColor: '#09090b',
                      borderColor: '#27272a',
                      fontSize: '11px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Line
                    type="monotone"
                    dataKey="longOnly"
                    name="Classifier Long-Only ($)"
                    stroke="#10b981"
                    strokeWidth={2}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="longShort"
                    name="Classifier Long/Short ($)"
                    stroke="#38bdf8"
                    strokeWidth={2}
                    dot={false}
                  />
                  <Line
                    type="monotone"
                    dataKey="buyHold"
                    name="Buy & Hold ($)"
                    stroke="#a1a1aa"
                    strokeWidth={1.5}
                    strokeDasharray="4 4"
                    dot={false}
                  />
                </LineChart>
              </ResponsiveContainer>
            </div>
          </div>
        </>
      )}
    </div>
  );
};

export default AlgoForecastPanel;
