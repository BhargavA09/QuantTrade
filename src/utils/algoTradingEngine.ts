import {
  BarData,
  SignalCondition,
  StrategyConfig,
  runBacktestSimulation,
} from './backtestEngine';

export interface UnsupportedResult {
  supported: false;
  reason: string;
}

/**
 * Interactive Brokers US Equities Pro/Fixed commission model (Halls-Moore Ch. 14).
 */
export function calculateIBCommission(quantity: number): number {
  const qty = Math.abs(Math.floor(quantity || 0));
  if (qty === 0) return 0;
  const perShare = qty <= 500 ? 0.013 : 0.008;
  return Math.max(1.3, qty * perShare);
}

function getClose(bar: { close?: number; price?: number }): number {
  const c = bar.close ?? bar.price ?? 0;
  return Number.isFinite(c) && c > 0 ? c : 0;
}

function inferPeriodsPerYear(bars: Array<{ date?: string }>): number {
  if (!bars || bars.length < 2) return 252;
  const d0 = Date.parse(bars[0]?.date || '');
  const dLast = Date.parse(bars[bars.length - 1]?.date || '');
  if (!Number.isFinite(d0) || !Number.isFinite(dLast) || dLast <= d0) return 252;
  const days = (dLast - d0) / 86400000;
  const avgDaysPerBar = days / Math.max(1, bars.length - 1);
  if (avgDaysPerBar < 0.2) return 252 * 6.5; // hourly
  if (avgDaysPerBar < 0.7) return 252 * 2;
  if (avgDaysPerBar <= 2.2) return 252; // daily
  if (avgDaysPerBar <= 9) return 52; // weekly
  return 12;
}

function annualisedSharpe(
  barReturns: number[],
  periodsPerYear: number,
  riskFreeAnnual = 0.04
): number {
  if (!barReturns || barReturns.length < 2) return 0;
  const rfPerBar = riskFreeAnnual / Math.max(1, periodsPerYear);
  const excess = barReturns.map((r) => r - rfPerBar);
  const mean = excess.reduce((a, b) => a + b, 0) / excess.length;
  const variance =
    excess.reduce((s, r) => s + (r - mean) ** 2, 0) /
    Math.max(1, excess.length - 1);
  const std = Math.sqrt(variance);
  if (!Number.isFinite(std) || std < 1e-10) return 0;
  return (Math.sqrt(periodsPerYear) * mean) / std;
}

function computeDrawdownSeries(equities: number[]): {
  drawdowns: number[];
  maxDrawdownPct: number;
  maxDurationBars: number;
} {
  let hwm = equities[0] || 1;
  let maxDd = 0;
  let currDur = 0;
  let maxDur = 0;
  const drawdowns: number[] = [];

  for (let i = 0; i < equities.length; i++) {
    const eq = equities[i];
    if (eq >= hwm) {
      hwm = eq;
      currDur = 0;
    } else {
      currDur += 1;
      if (currDur > maxDur) maxDur = currDur;
    }
    const dd = hwm > 0 ? (hwm - eq) / hwm : 0;
    if (dd > maxDd) maxDd = dd;
    drawdowns.push(dd);
  }

  return {
    drawdowns,
    maxDrawdownPct: maxDd * 100,
    maxDurationBars: maxDur,
  };
}

function varCovVar(
  portfolioValue: number,
  confidence: 0.95 | 0.99,
  meanBarRet: number,
  stdBarRet: number
): number {
  if (portfolioValue <= 0 || !Number.isFinite(stdBarRet)) return 0;
  // Standard normal inverse CDF z-scores for 95% and 99%
  const z = confidence === 0.99 ? 2.326348 : 1.644854;
  const pctLoss = Math.max(0, -(meanBarRet - z * stdBarRet));
  return portfolioValue * pctLoss;
}

// Gauss-Jordan linear system solver for A * x = b
function solveLinearSystem(A: number[][], b: number[]): number[] {
  const n = A.length;
  const M = A.map((row, i) => [...row, b[i]]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = Math.abs(M[col][col]) < 1e-10 ? 1e-10 : M[col][col];
    for (let j = col; j <= n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r !== col) {
        const factor = M[r][col];
        for (let j = col; j <= n; j++) M[r][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row[n]);
}

function invertMatrix(A: number[][]): number[][] {
  const n = A.length;
  const M = A.map((row, i) => [
    ...row,
    ...Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)),
  ]);

  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) {
      if (Math.abs(M[r][col]) > Math.abs(M[pivot][col])) pivot = r;
    }
    [M[col], M[pivot]] = [M[pivot], M[col]];
    const diag = Math.abs(M[col][col]) < 1e-9 ? 1e-9 : M[col][col];
    for (let j = 0; j < 2 * n; j++) M[col][j] /= diag;
    for (let r = 0; r < n; r++) {
      if (r !== col) {
        const factor = M[r][col];
        for (let j = 0; j < 2 * n; j++) M[r][j] -= factor * M[col][j];
      }
    }
  }
  return M.map((row) => row.slice(n));
}

function logDeterminant(A: number[][]): number {
  const n = A.length;
  const M = A.map((row) => [...row]);
  let logDet = 0;
  for (let col = 0; col < n; col++) {
    const diag = Math.max(1e-9, Math.abs(M[col][col]));
    logDet += Math.log(diag);
    for (let r = col + 1; r < n; r++) {
      const factor = M[r][col] / M[col][col];
      for (let j = col; j < n; j++) M[r][j] -= factor * M[col][j];
    }
  }
  return logDet;
}

// ---------- Chapter 12-14 & 16: Causal FIFO Event-Driven Backtest & 70/30 Walk-Forward Audit ----------

export interface EventLogEntry {
  seq: number;
  barIndex: number;
  date: string;
  type: 'MARKET' | 'SIGNAL' | 'ORDER' | 'FILL';
  symbol: string;
  direction?: 'LONG' | 'EXIT' | 'BUY' | 'SELL';
  quantity?: number;
  price: number;
  commission?: number;
  detail: string;
}

export interface EventDrivenBacktestResult {
  supported: true;
  ticker: string;
  barsCount: number;
  periodsPerYear: number;
  initialCapital: number;
  finalEquity: number;
  totalReturnPct: number;
  annualisedSharpe: number;
  maxDrawdownPct: number;
  maxDrawdownDurationBars: number;
  var95: number;
  var99: number;
  totalCommission: number;
  commissionDragPct: number;
  estimatedSlippageCost: number;
  netVsGrossDragBps: number;
  counts: {
    marketEvents: number;
    signalEvents: number;
    orderEvents: number;
    fillEvents: number;
  };
  walkForward: {
    splitIndex: number;
    inSampleBars: number;
    outOfSampleBars: number;
    inSampleSharpe: number;
    outOfSampleSharpe: number;
    inSampleReturnPct: number;
    outOfSampleReturnPct: number;
    sharpeDecayPct: number;
    overfitRisk: 'LOW' | 'MODERATE' | 'HIGH';
    summary: string;
  };
  equitySeries: Array<{
    date: string;
    equity: number;
    drawdownPct: number;
    position: number;
  }>;
  eventLog: EventLogEntry[];
}

export function runEventDrivenBacktest(
  rawBars: BarData[],
  config: StrategyConfig,
  tickerOverride?: string
): EventDrivenBacktestResult | UnsupportedResult {
  const bars = (rawBars || []).filter((b) => getClose(b) > 0);
  if (bars.length < 30) {
    return {
      supported: false,
      reason:
        'At least 30 real market OHLCV bars are required for causal FIFO event-driven simulation and 70/30 walk-forward validation.',
    };
  }

  const symbol = tickerOverride || config.ticker || 'ASSET';
  const initialCapital =
    config.initialCapital && config.initialCapital > 0
      ? config.initialCapital
      : 100000;
  const periodsPerYear = inferPeriodsPerYear(bars);

  const fastP = Math.max(2, config.indicatorParams?.emaFastPeriod || 12);
  const slowP = Math.max(fastP + 1, config.indicatorParams?.emaSlowPeriod || 26);
  const smaP = Math.max(2, config.indicatorParams?.smaPeriod || 20);
  const rsiP = Math.max(2, config.indicatorParams?.rsiPeriod || 14);
  const slippageRate = Math.max(0, (config.frictions?.slippageBps ?? 5) / 10000);
  const sizingPct = Math.min(1, Math.max(0.05, (config.sizingParam || 95) / 100));
  const stopLossPct = (config.exitRules?.stopLossPct ?? 0) / 100;
  const takeProfitPct = (config.exitRules?.takeProfitPct ?? 0) / 100;

  // Incremental causal indicators (strictly index t depends ONLY on 0..t)
  const kFast = 2 / (fastP + 1);
  const kSlow = 2 / (slowP + 1);
  let emaFast = getClose(bars[0]);
  let emaSlow = getClose(bars[0]);
  let prevEmaFast = emaFast;
  let prevEmaSlow = emaSlow;

  let avgGain = 0;
  let avgLoss = 0;
  const closeQueue: number[] = [];

  let cash = initialCapital;
  let positionShares = 0;
  let entryPrice = 0;
  let totalCommission = 0;
  let estimatedSlippageCost = 0;

  let marketEvents = 0;
  let signalEvents = 0;
  let orderEvents = 0;
  let fillEvents = 0;
  let seqCounter = 0;

  const eventLog: EventLogEntry[] = [];
  const equitySeries: EventDrivenBacktestResult['equitySeries'] = [];

  interface QueueEvent {
    type: 'MARKET' | 'SIGNAL' | 'ORDER' | 'FILL';
    direction?: 'LONG' | 'EXIT' | 'BUY' | 'SELL';
    quantity?: number;
    fillPrice?: number;
    commission?: number;
    detail: string;
  }

  for (let t = 0; t < bars.length; t++) {
    const close = getClose(bars[t]);
    const date = bars[t].date || `Bar ${t + 1}`;
    const prevClose = t > 0 ? getClose(bars[t - 1]) : close;

    prevEmaFast = emaFast;
    prevEmaSlow = emaSlow;
    emaFast = t === 0 ? close : close * kFast + emaFast * (1 - kFast);
    emaSlow = t === 0 ? close : close * kSlow + emaSlow * (1 - kSlow);

    closeQueue.push(close);
    if (closeQueue.length > smaP) closeQueue.shift();
    const sma = closeQueue.reduce((a, b) => a + b, 0) / closeQueue.length;

    const diff = close - prevClose;
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    if (t <= rsiP) {
      avgGain = (avgGain * Math.max(0, t - 1) + gain) / Math.max(1, t);
      avgLoss = (avgLoss * Math.max(0, t - 1) + loss) / Math.max(1, t);
    } else {
      avgGain = (avgGain * (rsiP - 1) + gain) / rsiP;
      avgLoss = (avgLoss * (rsiP - 1) + loss) / rsiP;
    }
    const rs = avgLoss > 1e-12 ? avgGain / avgLoss : 100;
    const rsi = 100 - 100 / (1 + rs);

    // FIFO Queue for current heartbeat bar t
    const queue: QueueEvent[] = [
      {
        type: 'MARKET',
        detail: `MarketEvent bar ${t + 1}: Close ${close.toFixed(2)}`,
      },
    ];

    while (queue.length > 0) {
      const ev = queue.shift()!;
      seqCounter += 1;

      if (ev.type === 'MARKET') {
        marketEvents += 1;
        if (t >= Math.min(8, Math.floor(bars.length / 4))) {
          const wantsCrossEntry =
            emaFast > emaSlow && (prevEmaFast <= prevEmaSlow || t === slowP);
          const hasRsiRule = (config.entryRules || []).some(
            (r) => r.indicator === 'RSI'
          );
          const hasSmaRule = (config.entryRules || []).some(
            (r) => r.indicator === 'SMA_200'
          );
          const entryTriggered = hasRsiRule
            ? rsi < 38 && close >= emaFast * 0.995
            : hasSmaRule
              ? close > sma && prevClose <= sma
              : wantsCrossEntry;

          if (positionShares === 0 && entryTriggered) {
            queue.push({
              type: 'SIGNAL',
              direction: 'LONG',
              detail: `SignalEvent LONG ${symbol} @ ${close.toFixed(2)} (EMA ${emaFast.toFixed(2)} > ${emaSlow.toFixed(2)})`,
            });
          } else if (positionShares > 0) {
            const retSinceEntry =
              entryPrice > 0 ? (close - entryPrice) / entryPrice : 0;
            const stopHit = stopLossPct > 0 && retSinceEntry <= -stopLossPct;
            const tpHit = takeProfitPct > 0 && retSinceEntry >= takeProfitPct;
            const crossExit = emaFast < emaSlow && prevEmaFast >= prevEmaSlow;
            if (crossExit || stopHit || tpHit) {
              const reasonTag = stopHit
                ? 'Stop-Loss'
                : tpHit
                  ? 'Take-Profit'
                  : 'EMA Cross-Down';
              queue.push({
                type: 'SIGNAL',
                direction: 'EXIT',
                detail: `SignalEvent EXIT ${symbol} (${reasonTag}) @ ${close.toFixed(2)}`,
              });
            }
          }
        }
      } else if (ev.type === 'SIGNAL') {
        signalEvents += 1;
        if (eventLog.length < 180) {
          eventLog.push({
            seq: seqCounter,
            barIndex: t,
            date,
            type: 'SIGNAL',
            symbol,
            direction: ev.direction,
            price: close,
            detail: ev.detail,
          });
        }
        if (ev.direction === 'LONG' && positionShares === 0) {
          const allocCapital = cash * sizingPct;
          const fillEst = close * (1 + slippageRate);
          const qty = Math.floor(allocCapital / Math.max(1e-6, fillEst));
          if (qty >= 1) {
            queue.push({
              type: 'ORDER',
              direction: 'BUY',
              quantity: qty,
              detail: `OrderEvent MKT BUY ${qty} ${symbol}`,
            });
          }
        } else if (ev.direction === 'EXIT' && positionShares > 0) {
          queue.push({
            type: 'ORDER',
            direction: 'SELL',
            quantity: positionShares,
            detail: `OrderEvent MKT SELL ${positionShares} ${symbol}`,
          });
        }
      } else if (ev.type === 'ORDER') {
        orderEvents += 1;
        const qty = ev.quantity || 0;
        const isBuy = ev.direction === 'BUY';
        const execPrice = isBuy
          ? close * (1 + slippageRate)
          : close * (1 - slippageRate);
        const comm = calculateIBCommission(qty);
        estimatedSlippageCost += Math.abs(execPrice - close) * qty;
        if (eventLog.length < 180) {
          eventLog.push({
            seq: seqCounter,
            barIndex: t,
            date,
            type: 'ORDER',
            symbol,
            direction: ev.direction,
            quantity: qty,
            price: close,
            detail: ev.detail,
          });
        }
        queue.push({
          type: 'FILL',
          direction: ev.direction,
          quantity: qty,
          fillPrice: execPrice,
          commission: comm,
          detail: `FillEvent SMART ${ev.direction} ${qty} ${symbol} @ ${execPrice.toFixed(2)} (IB Fee $${comm.toFixed(2)})`,
        });
      } else if (ev.type === 'FILL') {
        fillEvents += 1;
        const qty = ev.quantity || 0;
        const price = ev.fillPrice || close;
        const comm = ev.commission ?? calculateIBCommission(qty);
        totalCommission += comm;

        if (ev.direction === 'BUY') {
          positionShares += qty;
          cash -= qty * price + comm;
          entryPrice = price;
        } else {
          positionShares = Math.max(0, positionShares - qty);
          cash += qty * price - comm;
          entryPrice = 0;
        }
        if (eventLog.length < 180) {
          eventLog.push({
            seq: seqCounter,
            barIndex: t,
            date,
            type: 'FILL',
            symbol,
            direction: ev.direction,
            quantity: qty,
            price,
            commission: comm,
            detail: ev.detail,
          });
        }
      }
    }

    const totalEq = cash + positionShares * close;
    equitySeries.push({
      date,
      equity: totalEq,
      drawdownPct: 0,
      position: positionShares,
    });
  }

  const eqValues = equitySeries.map((e) => e.equity);
  const ddInfo = computeDrawdownSeries(eqValues);
  for (let i = 0; i < equitySeries.length; i++) {
    equitySeries[i].drawdownPct = Number((ddInfo.drawdowns[i] * 100).toFixed(3));
  }

  const barReturns: number[] = [];
  for (let i = 1; i < eqValues.length; i++) {
    const prev = eqValues[i - 1];
    barReturns.push(prev > 0 ? (eqValues[i] - prev) / prev : 0);
  }

  const finalEquity = eqValues[eqValues.length - 1];
  const totalReturnPct = ((finalEquity - initialCapital) / initialCapital) * 100;
  const sharpe = annualisedSharpe(barReturns, periodsPerYear, 0.04);

  const meanBarRet =
    barReturns.length > 0
      ? barReturns.reduce((a, b) => a + b, 0) / barReturns.length
      : 0;
  const stdBarRet =
    barReturns.length > 1
      ? Math.sqrt(
          barReturns.reduce((s, r) => s + (r - meanBarRet) ** 2, 0) /
            (barReturns.length - 1)
        )
      : 0;

  const var95 = varCovVar(finalEquity, 0.95, meanBarRet, stdBarRet);
  const var99 = varCovVar(finalEquity, 0.99, meanBarRet, stdBarRet);

  // Ch. 3 & 16 Walk-Forward 70% / 30% Audit
  const splitIdx = Math.max(
    15,
    Math.min(bars.length - 10, Math.floor(bars.length * 0.7))
  );
  const isReturns = barReturns.slice(0, Math.max(1, splitIdx - 1));
  const oosReturns = barReturns.slice(Math.max(1, splitIdx - 1));
  const isSharpe = annualisedSharpe(isReturns, periodsPerYear, 0.04);
  const oosSharpe = annualisedSharpe(oosReturns, periodsPerYear, 0.04);
  const eqAtSplit = eqValues[splitIdx] || initialCapital;
  const isRetPct = ((eqAtSplit - initialCapital) / initialCapital) * 100;
  const oosRetPct = ((finalEquity - eqAtSplit) / eqAtSplit) * 100;

  const sharpeDecayPct =
    Math.abs(isSharpe) > 1e-6
      ? ((isSharpe - oosSharpe) / Math.abs(isSharpe)) * 100
      : 0;

  let overfitRisk: 'LOW' | 'MODERATE' | 'HIGH' = 'LOW';
  let wfSummary =
    'Out-of-sample Sharpe remains consistent with in-sample behavior.';
  if (
    (isSharpe > 0.4 && oosSharpe <= 0) ||
    (isSharpe > 0.5 && oosSharpe < isSharpe * 0.4)
  ) {
    overfitRisk = 'HIGH';
    wfSummary =
      'Sharp OOS Sharpe decay indicates high probability of in-sample parameter overfitting or regime shift.';
  } else if (isSharpe > 0.25 && oosSharpe < isSharpe * 0.7) {
    overfitRisk = 'MODERATE';
    wfSummary =
      'Moderate OOS Sharpe attenuation detected; review parameter plateau stability.';
  }

  return {
    supported: true,
    ticker: symbol,
    barsCount: bars.length,
    periodsPerYear,
    initialCapital,
    finalEquity,
    totalReturnPct,
    annualisedSharpe: sharpe,
    maxDrawdownPct: ddInfo.maxDrawdownPct,
    maxDrawdownDurationBars: ddInfo.maxDurationBars,
    var95,
    var99,
    totalCommission,
    commissionDragPct: (totalCommission / initialCapital) * 100,
    estimatedSlippageCost,
    netVsGrossDragBps:
      ((totalCommission + estimatedSlippageCost) / initialCapital) * 10000,
    counts: {
      marketEvents,
      signalEvents,
      orderEvents,
      fillEvents,
    },
    walkForward: {
      splitIndex: splitIdx,
      inSampleBars: splitIdx,
      outOfSampleBars: bars.length - splitIdx,
      inSampleSharpe: isSharpe,
      outOfSampleSharpe: oosSharpe,
      inSampleReturnPct: isRetPct,
      outOfSampleReturnPct: oosRetPct,
      sharpeDecayPct,
      overfitRisk,
      summary: wfSummary,
    },
    equitySeries,
    eventLog,
  };
}

// ---------- Chapter 3.2.1 & 16.3: 4x4 Strategy EMA Parameter Surface ----------

export interface StrategyGridCell {
  fast: number;
  slow: number;
  valid: boolean;
  sharpe: number | null;
  maxDrawdownPct: number | null;
  totalReturnPct: number | null;
  trades: number;
}

export interface StrategyParameterGridResult {
  supported: true;
  fastPeriods: number[];
  slowPeriods: number[];
  cells: StrategyGridCell[];
  bestCell: StrategyGridCell | null;
  neighborAvgSharpe: number;
  isPlateauRobust: boolean;
  plateauAssessment: string;
}

export function runStrategyParameterGridSearch(
  bars: BarData[],
  baseConfig: StrategyConfig
): StrategyParameterGridResult | UnsupportedResult {
  if (!bars || bars.length < 30) {
    return {
      supported: false,
      reason:
        'At least 30 real historical bars are required to evaluate the 4x4 EMA parameter surface.',
    };
  }

  const fastPeriods = [8, 12, 20, 30];
  const slowPeriods = [21, 34, 50, 80];

  const usesEma =
    (baseConfig.entryRules || []).some(
      (r) => r.indicator === 'EMA_FAST' || r.indicator === 'EMA_SLOW'
    ) ||
    (baseConfig.exitRules?.exitSignalConditions || []).some(
      (r) => r.indicator === 'EMA_FAST' || r.indicator === 'EMA_SLOW'
    );

  const emaEntry: SignalCondition[] = [
    {
      id: 'grid-ema-entry',
      indicator: 'EMA_FAST',
      operator: 'CROSSES_ABOVE',
      compareType: 'INDICATOR',
      compareIndicator: 'EMA_SLOW',
    },
  ];
  const emaExit: SignalCondition[] = [
    {
      id: 'grid-ema-exit',
      indicator: 'EMA_FAST',
      operator: 'CROSSES_BELOW',
      compareType: 'INDICATOR',
      compareIndicator: 'EMA_SLOW',
    },
  ];

  const cells: StrategyGridCell[] = [];
  let bestCell: StrategyGridCell | null = null;

  for (let r = 0; r < fastPeriods.length; r++) {
    for (let c = 0; c < slowPeriods.length; c++) {
      const fast = fastPeriods[r];
      const slow = slowPeriods[c];
      if (fast >= slow) {
        cells.push({
          fast,
          slow,
          valid: false,
          sharpe: null,
          maxDrawdownPct: null,
          totalReturnPct: null,
          trades: 0,
        });
        continue;
      }

      const cfg: StrategyConfig = {
        ...baseConfig,
        indicatorParams: {
          ...baseConfig.indicatorParams,
          emaFastPeriod: fast,
          emaSlowPeriod: slow,
        },
        ...(usesEma
          ? {}
          : {
              entryRules: emaEntry,
              exitRules: {
                ...baseConfig.exitRules,
                exitSignalConditions: emaExit,
              },
            }),
      };

      const sim = runBacktestSimulation(bars, cfg, { generateTicks: false });
      const cell: StrategyGridCell = {
        fast,
        slow,
        valid: true,
        sharpe: sim.metrics.sharpeRatio,
        maxDrawdownPct: sim.metrics.maxDrawdownPct,
        totalReturnPct: sim.metrics.totalReturnPct,
        trades: sim.metrics.totalTrades,
      };
      cells.push(cell);

      if (
        !bestCell ||
        (cell.sharpe ?? -999) > (bestCell.sharpe ?? -999)
      ) {
        bestCell = cell;
      }
    }
  }

  let neighborAvgSharpe = 0;
  let isPlateauRobust = false;
  let plateauAssessment = 'Insufficient valid grid combinations.';

  if (bestCell) {
    const bestR = fastPeriods.indexOf(bestCell.fast);
    const bestC = slowPeriods.indexOf(bestCell.slow);
    const neighborSharpes: number[] = [];

    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nr = bestR + dr;
        const nc = bestC + dc;
        if (
          nr >= 0 &&
          nr < fastPeriods.length &&
          nc >= 0 &&
          nc < slowPeriods.length
        ) {
          const found = cells.find(
            (x) =>
              x.fast === fastPeriods[nr] &&
              x.slow === slowPeriods[nc] &&
              x.valid &&
              x.sharpe !== null
          );
          if (found && found.sharpe !== null) {
            neighborSharpes.push(found.sharpe);
          }
        }
      }
    }

    if (neighborSharpes.length > 0) {
      neighborAvgSharpe =
        neighborSharpes.reduce((a, b) => a + b, 0) / neighborSharpes.length;
      const peakSharpe = bestCell.sharpe ?? 0;
      isPlateauRobust =
        peakSharpe > 0 &&
        neighborAvgSharpe > 0 &&
        peakSharpe - neighborAvgSharpe <= 0.7 &&
        neighborAvgSharpe >= peakSharpe * 0.5;
      plateauAssessment = isPlateauRobust
        ? `Optimal cell (${bestCell.fast}/${bestCell.slow}, Sharpe ${peakSharpe.toFixed(2)}) sits on a stable parameter plateau (neighbor avg ${neighborAvgSharpe.toFixed(2)}), reducing overfitting hazard (Ch. 3.2.1).`
        : `Optimal cell (${bestCell.fast}/${bestCell.slow}, Sharpe ${peakSharpe.toFixed(2)}) diverges from neighbors (avg ${neighborAvgSharpe.toFixed(2)}), indicating a sharp parameter spike vulnerable to regime noise.`;
    }
  }

  return {
    supported: true,
    fastPeriods,
    slowPeriods,
    cells,
    bestCell,
    neighborAvgSharpe,
    isPlateauRobust,
    plateauAssessment,
  };
}

// ---------- Chapter 15.3 & 16.3: Rolling OLS Pairs 3D Parameter Grid Search ----------

export interface PairsGridCell {
  lookback: number;
  zEntry: number;
  zExit: number;
  sharpe: number;
  maxDrawdownPct: number;
  totalReturnPct: number;
  trades: number;
  totalCommission: number;
}

export interface PairsGridSearchResult {
  supported: true;
  barsCount: number;
  lookbacks: number[];
  zEntries: number[];
  zExits: number[];
  cells: PairsGridCell[];
  bestCell: PairsGridCell;
  bestEquityCurve: Array<{ date: string; equity: number }>;
}

export function runPairsGridSearch(
  alignedSeries: Array<{ date: string; closeA: number; closeB: number }>,
  initialCapital = 100000
): PairsGridSearchResult | UnsupportedResult {
  const clean = (alignedSeries || []).filter(
    (d) =>
      Number.isFinite(d.closeA) &&
      d.closeA > 0 &&
      Number.isFinite(d.closeB) &&
      d.closeB > 0
  );

  if (clean.length < 60) {
    return {
      supported: false,
      reason:
        'At least 60 aligned trading sessions are required for rolling OLS pairs 3D grid optimization (Ch. 15.3 & 16.3).',
    };
  }

  const lookbacks =
    clean.length >= 160
      ? [50, 100, 150]
      : clean.length >= 110
        ? [40, 60, 85]
        : [25, 35, 45];
  const zEntries = [1.5, 2.0, 2.5];
  const zExits = [0.25, 0.5, 0.75];

  const cells: PairsGridCell[] = [];
  let bestCell: PairsGridCell | null = null;
  let bestEquityCurve: Array<{ date: string; equity: number }> = [];

  for (const lb of lookbacks) {
    // Precompute causal rolling OLS hedge ratio beta and spread z-score for lookback lb
    const betas: number[] = new Array(clean.length).fill(1);
    const zScores: number[] = new Array(clean.length).fill(0);

    for (let t = lb; t < clean.length; t++) {
      let sumX = 0;
      let sumY = 0;
      for (let i = t - lb; i < t; i++) {
        sumX += clean[i].closeB;
        sumY += clean[i].closeA;
      }
      const meanX = sumX / lb;
      const meanY = sumY / lb;
      let cov = 0;
      let varX = 0;
      for (let i = t - lb; i < t; i++) {
        const dx = clean[i].closeB - meanX;
        const dy = clean[i].closeA - meanY;
        cov += dx * dy;
        varX += dx * dx;
      }
      const beta = varX > 1e-10 ? cov / varX : 1;
      betas[t] = beta;

      const spreads: number[] = [];
      for (let i = t - lb; i < t; i++) {
        spreads.push(clean[i].closeA - beta * clean[i].closeB);
      }
      const sMean = spreads.reduce((a, b) => a + b, 0) / lb;
      const sVar =
        spreads.reduce((s, v) => s + (v - sMean) ** 2, 0) / Math.max(1, lb - 1);
      const sStd = Math.sqrt(sVar);
      const currSpread = clean[t].closeA - beta * clean[t].closeB;
      zScores[t] = sStd > 1e-8 ? (currSpread - sMean) / sStd : 0;
    }

    for (const zEntry of zEntries) {
      for (const zExit of zExits) {
        let cash = initialCapital;
        let shA = 0;
        let shB = 0;
        let state: -1 | 0 | 1 = 0; // 1 = long spread (Long A, Short beta*B), -1 = short spread
        let trades = 0;
        let totalComm = 0;
        const eqCurve: Array<{ date: string; equity: number }> = [];

        for (let t = lb; t < clean.length; t++) {
          const pA = clean[t].closeA;
          const pB = clean[t].closeB;
          const z = zScores[t];
          const beta = Math.max(0.05, Math.abs(betas[t]));

          if (state === 0) {
            const unitNotional = (cash * 0.45) / Math.max(1, pA + beta * pB);
            const qtyA = Math.max(1, Math.floor(unitNotional));
            const qtyB = Math.max(1, Math.floor(unitNotional * beta));

            if (z <= -zEntry) {
              const comm =
                calculateIBCommission(qtyA) + calculateIBCommission(qtyB);
              cash -= qtyA * pA - qtyB * pB + comm;
              shA = qtyA;
              shB = -qtyB;
              state = 1;
              trades += 1;
              totalComm += comm;
            } else if (z >= zEntry) {
              const comm =
                calculateIBCommission(qtyA) + calculateIBCommission(qtyB);
              cash -= -qtyA * pA + qtyB * pB + comm;
              shA = -qtyA;
              shB = qtyB;
              state = -1;
              trades += 1;
              totalComm += comm;
            }
          } else if (Math.abs(z) <= zExit) {
            const comm =
              calculateIBCommission(Math.abs(shA)) +
              calculateIBCommission(Math.abs(shB));
            cash += shA * pA + shB * pB - comm;
            shA = 0;
            shB = 0;
            state = 0;
            totalComm += comm;
          }

          const totalEq = cash + shA * pA + shB * pB;
          eqCurve.push({
            date: clean[t].date,
            equity: Number(totalEq.toFixed(2)),
          });
        }

        const eqVals = eqCurve.map((e) => e.equity);
        const rets: number[] = [];
        for (let i = 1; i < eqVals.length; i++) {
          const prev = eqVals[i - 1];
          rets.push(prev > 0 ? (eqVals[i] - prev) / prev : 0);
        }
        const sharpe = annualisedSharpe(rets, 252, 0.04);
        const dd = computeDrawdownSeries(eqVals);
        const finalEq = eqVals[eqVals.length - 1] ?? initialCapital;
        const totalRet = ((finalEq - initialCapital) / initialCapital) * 100;

        const cell: PairsGridCell = {
          lookback: lb,
          zEntry,
          zExit,
          sharpe: Number(sharpe.toFixed(2)),
          maxDrawdownPct: Number(dd.maxDrawdownPct.toFixed(2)),
          totalReturnPct: Number(totalRet.toFixed(2)),
          trades,
          totalCommission: Number(totalComm.toFixed(2)),
        };
        cells.push(cell);

        if (!bestCell || cell.sharpe > bestCell.sharpe) {
          bestCell = cell;
          bestEquityCurve = eqCurve;
        }
      }
    }
  }

  return {
    supported: true,
    barsCount: clean.length,
    lookbacks,
    zEntries,
    zExits,
    cells,
    bestCell: bestCell!,
    bestEquityCurve,
  };
}

// ---------- Chapter 9, 11, 15.2 & 16.2.1: Machine Learning Market Direction Forecaster ----------

export type ForecastModelType = 'LR' | 'LDA' | 'QDA' | 'Ensemble';

interface TrainedClassifier {
  predictProbaUp: (x: number[]) => number;
}

function trainLogisticRegression(
  X: number[][],
  y: number[]
): TrainedClassifier {
  const n = X.length;
  const d = X[0]?.length || 1;
  const w = new Array(d + 1).fill(0);
  const lr = 0.25;
  const reg = 0.05;

  for (let epoch = 0; epoch < 140; epoch++) {
    const grad = new Array(d + 1).fill(0);
    for (let i = 0; i < n; i++) {
      let z = w[0];
      for (let j = 0; j < d; j++) z += w[j + 1] * X[i][j];
      const p = 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
      const target = y[i] === 1 ? 1 : 0;
      const err = p - target;
      grad[0] += err;
      for (let j = 0; j < d; j++) grad[j + 1] += err * X[i][j];
    }
    w[0] -= (lr / n) * grad[0];
    for (let j = 0; j < d; j++) {
      w[j + 1] -= lr * (grad[j + 1] / n + (reg / n) * w[j + 1]);
    }
  }

  return {
    predictProbaUp: (x: number[]) => {
      let z = w[0];
      for (let j = 0; j < d; j++) z += w[j + 1] * (x[j] || 0);
      return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
    },
  };
}

function trainLDA(X: number[][], y: number[]): TrainedClassifier {
  const n = X.length;
  const d = X[0]?.length || 1;
  const upIdx: number[] = [];
  const dnIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (y[i] === 1) upIdx.push(i);
    else dnIdx.push(i);
  }
  if (upIdx.length === 0 || dnIdx.length === 0) {
    const prior = upIdx.length / Math.max(1, n);
    return { predictProbaUp: () => prior };
  }

  const muUp = new Array(d).fill(0);
  const muDn = new Array(d).fill(0);
  for (const idx of upIdx) {
    for (let j = 0; j < d; j++) muUp[j] += X[idx][j] / upIdx.length;
  }
  for (const idx of dnIdx) {
    for (let j = 0; j < d; j++) muDn[j] += X[idx][j] / dnIdx.length;
  }

  const sigma = Array.from({ length: d }, () => new Array(d).fill(0));
  const denom = Math.max(1, n - 2);
  for (const idx of upIdx) {
    for (let r = 0; r < d; r++) {
      for (let c = 0; c < d; c++) {
        sigma[r][c] += (X[idx][r] - muUp[r]) * (X[idx][c] - muUp[c]);
      }
    }
  }
  for (const idx of dnIdx) {
    for (let r = 0; r < d; r++) {
      for (let c = 0; c < d; c++) {
        sigma[r][c] += (X[idx][r] - muDn[r]) * (X[idx][c] - muDn[c]);
      }
    }
  }
  for (let r = 0; r < d; r++) {
    for (let c = 0; c < d; c++) sigma[r][c] /= denom;
    sigma[r][r] += 1e-3;
  }

  const diffMu = muUp.map((v, j) => v - muDn[j]);
  const w = solveLinearSystem(sigma, diffMu);
  const invSigmaMuUp = solveLinearSystem(sigma, muUp);
  const invSigmaMuDn = solveLinearSystem(sigma, muDn);

  const qUp = muUp.reduce((s, v, j) => s + v * invSigmaMuUp[j], 0);
  const qDn = muDn.reduce((s, v, j) => s + v * invSigmaMuDn[j], 0);
  const logPriorRatio = Math.log(upIdx.length / dnIdx.length);
  const intercept = -0.5 * (qUp - qDn) + logPriorRatio;

  return {
    predictProbaUp: (x: number[]) => {
      let score = intercept;
      for (let j = 0; j < d; j++) score += w[j] * (x[j] || 0);
      return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, score))));
    },
  };
}

function trainQDA(X: number[][], y: number[]): TrainedClassifier {
  const n = X.length;
  const d = X[0]?.length || 1;
  const upIdx: number[] = [];
  const dnIdx: number[] = [];
  for (let i = 0; i < n; i++) {
    if (y[i] === 1) upIdx.push(i);
    else dnIdx.push(i);
  }
  if (upIdx.length < d + 2 || dnIdx.length < d + 2) {
    return trainLDA(X, y);
  }

  const buildClassParams = (indices: number[]) => {
    const mu = new Array(d).fill(0);
    for (const idx of indices) {
      for (let j = 0; j < d; j++) mu[j] += X[idx][j] / indices.length;
    }
    const cov = Array.from({ length: d }, () => new Array(d).fill(0));
    const denom = Math.max(1, indices.length - 1);
    for (const idx of indices) {
      for (let r = 0; r < d; r++) {
        for (let c = 0; c < d; c++) {
          cov[r][c] += (X[idx][r] - mu[r]) * (X[idx][c] - mu[c]);
        }
      }
    }
    for (let r = 0; r < d; r++) {
      for (let c = 0; c < d; c++) cov[r][c] /= denom;
      cov[r][r] += 0.05; // shrinkage regularization for finite samples
    }
    return {
      mu,
      invCov: invertMatrix(cov),
      logDet: logDeterminant(cov),
      prior: indices.length / n,
    };
  };

  const cUp = buildClassParams(upIdx);
  const cDn = buildClassParams(dnIdx);

  const quadForm = (x: number[], mu: number[], invCov: number[][]) => {
    const delta = x.map((v, j) => (v || 0) - mu[j]);
    let res = 0;
    for (let r = 0; r < d; r++) {
      let rowSum = 0;
      for (let c = 0; c < d; c++) rowSum += invCov[r][c] * delta[c];
      res += delta[r] * rowSum;
    }
    return res;
  };

  return {
    predictProbaUp: (x: number[]) => {
      const scoreUp =
        -0.5 * cUp.logDet -
        0.5 * quadForm(x, cUp.mu, cUp.invCov) +
        Math.log(Math.max(1e-6, cUp.prior));
      const scoreDn =
        -0.5 * cDn.logDet -
        0.5 * quadForm(x, cDn.mu, cDn.invCov) +
        Math.log(Math.max(1e-6, cDn.prior));
      const diff = Math.max(-20, Math.min(20, scoreUp - scoreDn));
      return 1 / (1 + Math.exp(-diff));
    },
  };
}

function standardizeSplit(
  XTrain: number[][],
  XTest: number[][]
): { trainScaled: number[][]; testScaled: number[][]; means: number[]; stds: number[] } {
  const d = XTrain[0]?.length || 1;
  const n = Math.max(1, XTrain.length);
  const means = new Array(d).fill(0);
  const stds = new Array(d).fill(1);

  for (let j = 0; j < d; j++) {
    let sum = 0;
    for (let i = 0; i < n; i++) sum += XTrain[i][j];
    means[j] = sum / n;

    let sq = 0;
    for (let i = 0; i < n; i++) sq += (XTrain[i][j] - means[j]) ** 2;
    stds[j] = Math.max(1e-6, Math.sqrt(sq / Math.max(1, n - 1)));
  }

  const scale = (rows: number[][]) =>
    rows.map((row) => row.map((v, j) => (v - means[j]) / stds[j]));

  return {
    trainScaled: scale(XTrain),
    testScaled: scale(XTest),
    means,
    stds,
  };
}

function trainClassifier(
  model: ForecastModelType,
  XTrainRaw: number[][],
  yTrain: number[]
): TrainedClassifier {
  const { trainScaled, means, stds } = standardizeSplit(XTrainRaw, []);
  const norm = (x: number[]) => x.map((v, j) => ((v || 0) - means[j]) / stds[j]);

  if (model === 'LR') {
    const lr = trainLogisticRegression(trainScaled, yTrain);
    return { predictProbaUp: (x) => lr.predictProbaUp(norm(x)) };
  }
  if (model === 'LDA') {
    const lda = trainLDA(trainScaled, yTrain);
    return { predictProbaUp: (x) => lda.predictProbaUp(norm(x)) };
  }
  if (model === 'QDA') {
    const qda = trainQDA(trainScaled, yTrain);
    return { predictProbaUp: (x) => qda.predictProbaUp(norm(x)) };
  }

  const lr = trainLogisticRegression(trainScaled, yTrain);
  const lda = trainLDA(trainScaled, yTrain);
  const qda = trainQDA(trainScaled, yTrain);
  return {
    predictProbaUp: (x) => {
      const nx = norm(x);
      return (
        (lr.predictProbaUp(nx) +
          lda.predictProbaUp(nx) +
          qda.predictProbaUp(nx)) /
        3
      );
    },
  };
}

export interface DirectionForecastResult {
  supported: true;
  model: ForecastModelType;
  lags: number;
  trainSplit: number;
  totalSamples: number;
  trainSamples: number;
  testSamples: number;
  hitRatePct: number;
  confusionMatrix: {
    ut: number;
    uf: number;
    df: number;
    dt: number;
  };
  upPrecisionPct: number;
  downPrecisionPct: number;
  latestSignal: {
    direction: 1 | -1;
    probabilityUp: number;
    label: 'LONG (+1)' | 'DOWN (-1)';
  };
  kFoldCV: {
    k: number;
    foldScoresPct: number[];
    meanAccuracyPct: number;
    stdDevPct: number;
    overfittingAlert: boolean;
    note: string;
  };
  strategyPerformance: {
    longOnlyReturnPct: number;
    longShortReturnPct: number;
    buyHoldReturnPct: number;
    longOnlySharpe: number;
    longShortSharpe: number;
    totalIBCommissionLongOnly: number;
    totalIBCommissionLongShort: number;
    equityCurve: Array<{
      date: string;
      longOnly: number;
      longShort: number;
      buyHold: number;
    }>;
  };
}

export function runDirectionForecastSuite(
  bars: Array<{ date: string; price?: number; close?: number; volume?: number }>,
  options: {
    model: ForecastModelType;
    lags: number;
    trainSplit: number;
    initialCapital?: number;
  }
): DirectionForecastResult | UnsupportedResult {
  const clean = (bars || [])
    .map((b) => ({
      date: b.date,
      close: b.close ?? b.price ?? 0,
      volume: b.volume ?? 0,
    }))
    .filter((b) => Number.isFinite(b.close) && b.close > 0);

  if (clean.length < 40) {
    return {
      supported: false,
      reason:
        'At least 40 real daily close bars are required to train lag classifiers, run 5-fold cross-validation, and evaluate out-of-sample hit rates.',
    };
  }

  const lags = Math.max(2, Math.min(5, Math.floor(options.lags || 2)));
  const trainSplit = Math.max(0.55, Math.min(0.85, options.trainSplit || 0.7));
  const initialCapital = options.initialCapital || 100000;

  const rets: number[] = new Array(clean.length).fill(0);
  const volDelta: number[] = new Array(clean.length).fill(0);
  for (let i = 1; i < clean.length; i++) {
    rets[i] = (clean[i].close - clean[i - 1].close) / clean[i - 1].close;
    const v0 = clean[i - 1].volume;
    const v1 = clean[i].volume;
    volDelta[i] =
      v0 > 0 && v1 > 0 ? Math.max(-2, Math.min(2, Math.log(v1 / v0))) : 0;
  }

  const X: number[][] = [];
  const y: number[] = [];
  const sampleDates: string[] = [];
  const sampleCloses: number[] = [];

  for (let t = lags + 1; t < clean.length; t++) {
    const feat: number[] = [];
    for (let l = 1; l <= lags; l++) {
      feat.push(rets[t - l]);
    }
    feat.push(volDelta[t - 1]);
    X.push(feat);
    y.push(rets[t] >= 0 ? 1 : -1);
    sampleDates.push(clean[t].date);
    sampleCloses.push(clean[t].close);
  }

  const splitIdx = Math.max(
    15,
    Math.min(X.length - 10, Math.floor(X.length * trainSplit))
  );
  const XTrain = X.slice(0, splitIdx);
  const yTrain = y.slice(0, splitIdx);
  const XTest = X.slice(splitIdx);
  const yTest = y.slice(splitIdx);
  const testDates = sampleDates.slice(splitIdx);
  const testCloses = sampleCloses.slice(splitIdx);

  const clf = trainClassifier(options.model, XTrain, yTrain);

  let ut = 0,
    uf = 0,
    df = 0,
    dt = 0;
  const oosPreds: Array<1 | -1> = [];

  for (let i = 0; i < XTest.length; i++) {
    const pUp = clf.predictProbaUp(XTest[i]);
    const pred: 1 | -1 = pUp >= 0.5 ? 1 : -1;
    oosPreds.push(pred);
    const actual = yTest[i];
    if (actual === 1 && pred === 1) ut++;
    else if (actual === 1 && pred === -1) uf++;
    else if (actual === -1 && pred === 1) df++;
    else dt++;
  }

  const hitRatePct = ((ut + dt) / Math.max(1, XTest.length)) * 100;
  const upPrecisionPct = ut + df > 0 ? (ut / (ut + df)) * 100 : 0;
  const downPrecisionPct = dt + uf > 0 ? (dt / (dt + uf)) * 100 : 0;

  // Full-sample fit for next-bar prediction signal
  const fullClf = trainClassifier(options.model, X, y);
  const lastIdx = clean.length - 1;
  const nextFeat: number[] = [];
  for (let l = 0; l < lags; l++) {
    nextFeat.push(rets[lastIdx - l]);
  }
  nextFeat.push(volDelta[lastIdx]);
  const nextProbUp = fullClf.predictProbaUp(nextFeat);

  // K = 5 Fold Cross-Validation (Ch. 16.2.1)
  const k = 5;
  const foldSize = Math.floor(X.length / k);
  const foldScoresPct: number[] = [];
  for (let f = 0; f < k; f++) {
    const valStart = f * foldSize;
    const valEnd = f === k - 1 ? X.length : (f + 1) * foldSize;
    const fTrainX: number[][] = [];
    const fTrainY: number[] = [];
    const fValX: number[][] = [];
    const fValY: number[] = [];
    for (let i = 0; i < X.length; i++) {
      if (i >= valStart && i < valEnd) {
        fValX.push(X[i]);
        fValY.push(y[i]);
      } else {
        fTrainX.push(X[i]);
        fTrainY.push(y[i]);
      }
    }
    const fClf = trainClassifier(options.model, fTrainX, fTrainY);
    let correct = 0;
    for (let i = 0; i < fValX.length; i++) {
      const pred = fClf.predictProbaUp(fValX[i]) >= 0.5 ? 1 : -1;
      if (pred === fValY[i]) correct++;
    }
    foldScoresPct.push(
      Number(((correct / Math.max(1, fValX.length)) * 100).toFixed(2))
    );
  }

  const meanCv =
    foldScoresPct.reduce((a, b) => a + b, 0) / foldScoresPct.length;
  const stdCv = Math.sqrt(
    foldScoresPct.reduce((s, v) => s + (v - meanCv) ** 2, 0) /
      Math.max(1, foldScoresPct.length - 1)
  );
  const cvRange = Math.max(...foldScoresPct) - Math.min(...foldScoresPct);
  const overfittingAlert = stdCv > 7.5 || cvRange > 18;

  // Ch. 15.2 Out-of-Sample Execution Simulation with IB commissions
  let loCash = initialCapital;
  let loShares = 0;
  let loComm = 0;

  let lsCash = initialCapital;
  let lsShares = 0;
  let lsComm = 0;

  const bhShares = Math.max(
    1,
    Math.floor(initialCapital / Math.max(1e-6, testCloses[0]))
  );
  const bhComm = calculateIBCommission(bhShares);
  const bhCashLeft = initialCapital - bhShares * testCloses[0] - bhComm;

  const equityCurve: DirectionForecastResult['strategyPerformance']['equityCurve'] =
    [];
  const loEq: number[] = [];
  const lsEq: number[] = [];

  for (let i = 0; i < XTest.length; i++) {
    const px = testCloses[i];
    const sig = oosPreds[i];

    // Long-only state transitions
    if (sig === 1 && loShares === 0) {
      const qty = Math.max(
        1,
        Math.floor((loCash * 0.98) / Math.max(1e-6, px))
      );
      const fee = calculateIBCommission(qty);
      loShares = qty;
      loCash -= qty * px + fee;
      loComm += fee;
    } else if (sig === -1 && loShares > 0) {
      const fee = calculateIBCommission(loShares);
      loCash += loShares * px - fee;
      loShares = 0;
      loComm += fee;
    }

    // Long/Short state transitions
    const targetQty = Math.max(
      1,
      Math.floor(
        (Math.max(1000, lsCash + lsShares * px) * 0.95) / Math.max(1e-6, px)
      )
    );
    const desiredPos = sig * targetQty;
    if (
      (desiredPos > 0 && lsShares <= 0) ||
      (desiredPos < 0 && lsShares >= 0)
    ) {
      const tradeDelta = desiredPos - lsShares;
      const fee = calculateIBCommission(Math.abs(tradeDelta));
      lsCash -= tradeDelta * px + fee;
      lsShares = desiredPos;
      lsComm += fee;
    }

    const loVal = loCash + loShares * px;
    const lsVal = lsCash + lsShares * px;
    const bhVal = bhCashLeft + bhShares * px;
    loEq.push(loVal);
    lsEq.push(lsVal);
    equityCurve.push({
      date: testDates[i],
      longOnly: Number(loVal.toFixed(2)),
      longShort: Number(lsVal.toFixed(2)),
      buyHold: Number(bhVal.toFixed(2)),
    });
  }

  const toRets = (vals: number[]) =>
    vals.slice(1).map((v, i) => (vals[i] > 0 ? (v - vals[i]) / vals[i] : 0));

  const finalLO = loEq[loEq.length - 1] || initialCapital;
  const finalLS = lsEq[lsEq.length - 1] || initialCapital;
  const finalBH =
    equityCurve[equityCurve.length - 1]?.buyHold || initialCapital;

  return {
    supported: true,
    model: options.model,
    lags,
    trainSplit,
    totalSamples: X.length,
    trainSamples: XTrain.length,
    testSamples: XTest.length,
    hitRatePct,
    confusionMatrix: { ut, uf, df, dt },
    upPrecisionPct,
    downPrecisionPct,
    latestSignal: {
      direction: nextProbUp >= 0.5 ? 1 : -1,
      probabilityUp: nextProbUp * 100,
      label: nextProbUp >= 0.5 ? 'LONG (+1)' : 'DOWN (-1)',
    },
    kFoldCV: {
      k,
      foldScoresPct,
      meanAccuracyPct: meanCv,
      stdDevPct: stdCv,
      overfittingAlert,
      note: overfittingAlert
        ? `High fold variance (${stdCv.toFixed(1)}% std, ${cvRange.toFixed(1)}pp spread) suggests overfitting on finite history (Ch. 16.2.1).`
        : `Cross-validation fold variance (${stdCv.toFixed(1)}% std) is bounded across all ${k} folds.`,
    },
    strategyPerformance: {
      longOnlyReturnPct: ((finalLO - initialCapital) / initialCapital) * 100,
      longShortReturnPct: ((finalLS - initialCapital) / initialCapital) * 100,
      buyHoldReturnPct: ((finalBH - initialCapital) / initialCapital) * 100,
      longOnlySharpe: annualisedSharpe(toRets(loEq), 252, 0.04),
      longShortSharpe: annualisedSharpe(toRets(lsEq), 252, 0.04),
      totalIBCommissionLongOnly: loComm,
      totalIBCommissionLongShort: lsComm,
      equityCurve,
    },
  };
}

// ---------- Chapter 13.2: Continuous Kelly Criterion & Compounded Growth ----------

export interface KellyAssetAllocation {
  ticker: string;
  annualReturnPct: number;
  annualVolPct: number;
  excessReturnPct: number;
  sharpeRatio: number;
  fullKellyLeverage: number;
  halfKellyLeverage: number;
  expectedGrowthPct: number;
  normalizedWeightPct: number;
}

export interface KellyBasketSummary {
  riskFreeRatePct: number;
  assets: KellyAssetAllocation[];
  totalRawKellyLeverage: number;
  totalHalfKellyLeverage: number;
  basketExpectedGrowthPct: number;
  ruinWarning: boolean;
  warningText: string;
}

export function computeKellyCriterionBasket(
  assetStats: Array<{
    ticker: string;
    annualReturnPct: number;
    annualVolPct: number;
  }>,
  riskFreeRateDec: number
): KellyBasketSummary {
  const rfDec = Number.isFinite(riskFreeRateDec) ? riskFreeRateDec : 0.04;

  const rawRows = (assetStats || []).map((s) => {
    const m = (s.annualReturnPct || 0) / 100;
    const sigma = Math.max(0.0001, (s.annualVolPct || 0) / 100);
    const mu = m - rfDec; // excess return
    const sharpe = mu / sigma;
    const fullKelly = mu / (sigma * sigma); // Eq. 13.1
    const halfKelly = fullKelly / 2; // Ch. 13.2 p. 123
    const growthDec = rfDec + (sharpe * sharpe) / 2; // Eq. 13.2
    return {
      ticker: s.ticker,
      annualReturnPct: s.annualReturnPct,
      annualVolPct: s.annualVolPct,
      excessReturnPct: mu * 100,
      sharpeRatio: sharpe,
      fullKellyLeverage: fullKelly,
      halfKellyLeverage: halfKelly,
      expectedGrowthPct: growthDec * 100,
      normalizedWeightPct: 0,
    };
  });

  const posSum = rawRows.reduce(
    (sum, r) => sum + Math.max(0, r.fullKellyLeverage),
    0
  );
  const assets = rawRows.map((r) => ({
    ...r,
    normalizedWeightPct:
      posSum > 1e-6 ? (Math.max(0, r.fullKellyLeverage) / posSum) * 100 : 0,
  }));

  const totalRawKellyLeverage = assets.reduce(
    (s, a) => s + Math.abs(a.fullKellyLeverage),
    0
  );
  const totalHalfKellyLeverage = totalRawKellyLeverage / 2;

  const weightedGrowth =
    assets.length > 0
      ? assets.reduce(
          (s, a) => s + (a.normalizedWeightPct / 100) * a.expectedGrowthPct,
          0
        )
      : rfDec * 100;

  const ruinWarning = totalRawKellyLeverage > 2.0;

  return {
    riskFreeRatePct: rfDec * 100,
    assets,
    totalRawKellyLeverage,
    totalHalfKellyLeverage,
    basketExpectedGrowthPct: weightedGrowth,
    ruinWarning,
    warningText: ruinWarning
      ? `Aggregate raw Kelly leverage (${totalRawKellyLeverage.toFixed(2)}x) exceeds 2.0x — non-Gaussian fat tails can trigger ruin without Half-Kelly (${totalHalfKellyLeverage.toFixed(2)}x) fractional scaling (Ch. 13.2, p. 123).`
      : `Aggregate Kelly leverage (${totalRawKellyLeverage.toFixed(2)}x) is within moderate margin bounds; Half-Kelly sizing applies ${totalHalfKellyLeverage.toFixed(2)}x gross exposure.`,
  };
}
