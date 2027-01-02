import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  Brain,
  CheckCircle2,
  FlaskConical,
  History,
  Layers,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  Send,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  StepForward,
  X,
} from 'lucide-react';
import {
  Area,
  CartesianGrid,
  ComposedChart,
  Line,
  LineChart,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BotBacktestResponse,
  autoScanBotWatchlist,
  BotConfig,
  BotCycleDiagnostic,
  BotHistoryResponse,
  BotStatusResponse,
  closeBotPosition,
  evaluatePredictionLog,
  flattenBotPositions,
  getBotHistory,
  getBotStatus,
  getPredictionLog,
  PredictionLogSummary,
  resetBotKillSwitch,
  resetBotPaperAccount,
  runBotBacktest,
  runBotTick,
  startBot,
  stopBot,
  submitBotOrder,
  updateBotConfig,
} from '../../services/botTraderService';
import { BotSafetyStatusBar } from './bot/BotSafetyStatusBar';

interface BotTraderViewProps {
  selectedTicker?: string;
  onSelectTicker?: (ticker: string) => void;
  onNavigateToBrain?: () => void;
}

type BotSubTab = 'positions' | 'diagnostics' | 'events' | 'trades' | 'backtest' | 'ai_conditions' | 'predictions';
type EventFilter = 'ALL' | 'MARKET' | 'SIGNAL' | 'ORDER' | 'FILL';

const sanitizeTicker = (raw: string): string =>
  raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9.\-^]/g, '')
    .slice(0, 12);

const parseWatchlist = (raw: string): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const token of raw.split(/[\s,;]+/)) {
    const sym = sanitizeTicker(token);
    if (sym && !seen.has(sym)) {
      seen.add(sym);
      out.push(sym);
      if (out.length >= 20) break;
    }
  }
  return out;
};

const fmtNum = (val: number | undefined | null, digits = 2): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return val.toFixed(digits);
};

const fmtUsd = (val: number | undefined | null, digits = 2): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return `${val < 0 ? '-' : ''}$${Math.abs(val).toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
};

const fmtSignedUsd = (val: number | undefined | null, digits = 2): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  const sign = val > 0 ? '+' : val < 0 ? '-' : '';
  return `${sign}$${Math.abs(val).toLocaleString(undefined, {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  })}`;
};

const fmtPct = (val: number | undefined | null, digits = 2): string => {
  if (val === undefined || val === null || !Number.isFinite(val)) return '—';
  return `${val >= 0 ? '+' : ''}${val.toFixed(digits)}%`;
};

const fmtTime = (iso?: string | null): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
};

export const BotTraderView: React.FC<BotTraderViewProps> = ({
  selectedTicker,
  onSelectTicker,
  onNavigateToBrain,
}) => {
  const [status, setStatus] = useState<BotStatusResponse | null>(null);
  const [history, setHistory] = useState<BotHistoryResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ kind: 'error' | 'ok' | 'warn'; text: string } | null>(null);

  const [subTab, setSubTab] = useState<BotSubTab>('positions');
  const [eventFilter, setEventFilter] = useState<EventFilter>('ALL');
  const [showConfig, setShowConfig] = useState<boolean>(false);

  // Inline confirmation states (no window.alert/confirm)
  const [confirmFlatten, setConfirmFlatten] = useState<boolean>(false);
  const [confirmReset, setConfirmReset] = useState<boolean>(false);
  const [resetCapitalInput, setResetCapitalInput] = useState<string>('100000');

  // Cycle diagnostics + Test-and-Learn prediction log state
  const [latestDiagnostics, setLatestDiagnostics] = useState<BotCycleDiagnostic[]>([]);
  const [predictionLog, setPredictionLog] = useState<PredictionLogSummary | null>(null);
  const [predLoading, setPredLoading] = useState<boolean>(false);
  const [predError, setPredError] = useState<string | null>(null);

  // Config form state
  const [cfgDirty, setCfgDirty] = useState<boolean>(false);
  const cfgDirtyRef = useRef<boolean>(false);
  const mountedRef = useRef<boolean>(true);
  const statusPollInFlightRef = useRef<boolean>(false);
  const actionInFlightRef = useRef<string | null>(null);
  const btInFlightRef = useRef<boolean>(false);
  const predInFlightRef = useRef<boolean>(false);
  const [watchlistText, setWatchlistText] = useState<string>('');
  const [strategyId, setStrategyId] = useState<string>('composite_brain');
  const [pollIntervalSec, setPollIntervalSec] = useState<number>(60);
  const [maxPositionPct, setMaxPositionPct] = useState<number>(10);
  const [maxOpenPositions, setMaxOpenPositions] = useState<number>(5);
  const [dailyLossLimitPct, setDailyLossLimitPct] = useState<number>(3);
  const [stopAtrMult, setStopAtrMult] = useState<number>(2);
  const [takeProfitAtrMult, setTakeProfitAtrMult] = useState<number>(3);
  const [slippageBps, setSlippageBps] = useState<number>(5);
  const [allowShort, setAllowShort] = useState<boolean>(false);
  const [autoLearningFeedback, setAutoLearningFeedback] = useState<boolean>(true);
  const [autoScanUniverse, setAutoScanUniverse] = useState<boolean>(false);
  const [autoScanExcludePopular, setAutoScanExcludePopular] = useState<boolean>(true);
  const [partialTpEnabled, setPartialTpEnabled] = useState<boolean>(true);
  const [tp1AtrMult, setTp1AtrMult] = useState<number>(1.5);
  const [trailingStopEnabled, setTrailingStopEnabled] = useState<boolean>(true);
  const [sessionGuardEnabled, setSessionGuardEnabled] = useState<boolean>(false);
  const [eodFlattenEnabled, setEodFlattenEnabled] = useState<boolean>(false);
  const [regimeFilterEnabled, setRegimeFilterEnabled] = useState<boolean>(true);
  const [maxPositionsPerSector, setMaxPositionsPerSector] = useState<number>(2);
  const [catalystVetoEnabled, setCatalystVetoEnabled] = useState<boolean>(true);

  // Manual order ticket
  const [orderSymbol, setOrderSymbol] = useState<string>(sanitizeTicker(selectedTicker || 'SPY') || 'SPY');
  const [orderDir, setOrderDir] = useState<'BUY' | 'SELL'>('BUY');
  const [orderQty, setOrderQty] = useState<string>('10');
  const [orderType, setOrderType] = useState<'MKT' | 'LMT'>('MKT');
  const [orderLimit, setOrderLimit] = useState<string>('');

  // Backtest state
  const [btSymbol, setBtSymbol] = useState<string>(sanitizeTicker(selectedTicker || 'SPY') || 'SPY');
  const [btStrategyId, setBtStrategyId] = useState<string>('composite_brain');
  const [btRange, setBtRange] = useState<'6mo' | '1y' | '2y'>('1y');
  const [btCapital, setBtCapital] = useState<string>('100000');
  const [btSlippageBps, setBtSlippageBps] = useState<string>('5');
  const [btLoading, setBtLoading] = useState<boolean>(false);
  const [btResult, setBtResult] = useState<BotBacktestResponse | null>(null);
  const [btError, setBtError] = useState<string | null>(null);

  const syncFormFromConfig = useCallback((cfg: BotConfig) => {
    setWatchlistText((cfg.watchlist || []).join(', '));
    setStrategyId(cfg.strategyId || 'composite_brain');
    setPollIntervalSec(cfg.pollIntervalSec ?? 60);
    // Backend stores maxPositionPct and dailyLossLimitPct as decimals (e.g. 0.15 = 15%, 0.03 = 3%)
    const rawMaxPos = Number(cfg.maxPositionPct ?? 0.15);
    const rawDailyLim = Number(cfg.dailyLossLimitPct ?? 0.03);
    setMaxPositionPct(Number((rawMaxPos <= 1 ? rawMaxPos * 100 : rawMaxPos).toFixed(1)));
    setMaxOpenPositions(cfg.maxOpenPositions ?? 4);
    setDailyLossLimitPct(Number((rawDailyLim <= 1 ? rawDailyLim * 100 : rawDailyLim).toFixed(1)));
    setStopAtrMult(cfg.stopAtrMult ?? 2);
    setTakeProfitAtrMult(cfg.takeProfitAtrMult ?? 3);
    setSlippageBps(cfg.slippageBps ?? 5);
    setAllowShort(Boolean(cfg.allowShort));
    setAutoLearningFeedback(cfg.autoLearningFeedback !== false);
    setAutoScanUniverse(Boolean(cfg.autoScanUniverse));
    setAutoScanExcludePopular(cfg.autoScanExcludePopular !== false);
    setPartialTpEnabled(cfg.partialTpEnabled !== false);
    setTp1AtrMult(cfg.tp1AtrMult ?? 1.5);
    setTrailingStopEnabled(cfg.trailingStopEnabled !== false);
    setSessionGuardEnabled(Boolean(cfg.sessionGuardEnabled));
    setEodFlattenEnabled(Boolean(cfg.eodFlattenEnabled));
    setRegimeFilterEnabled(cfg.regimeFilterEnabled !== false);
    setMaxPositionsPerSector(cfg.maxPositionsPerSector ?? 2);
    setCatalystVetoEnabled(cfg.catalystVetoEnabled !== false);
    setCfgDirty(false);
    cfgDirtyRef.current = false;
  }, []);

  useEffect(() => {
    cfgDirtyRef.current = cfgDirty;
  }, [cfgDirty]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadStatus = useCallback(
    async (opts?: { silent?: boolean; forceSyncCfg?: boolean }) => {
      if (opts?.silent && statusPollInFlightRef.current) return;
      if (opts?.silent) statusPollInFlightRef.current = true;
      else setLoading(true);
      try {
        const res = await getBotStatus();
        if (!mountedRef.current) return;
        setStatus(res);
        if (res.config && (opts?.forceSyncCfg || !cfgDirtyRef.current)) {
          syncFormFromConfig(res.config);
        }
      } catch (err) {
        if (!mountedRef.current) return;
        if (!opts?.silent) {
          setBanner({
            kind: 'error',
            text: err instanceof Error ? err.message : 'Unable to reach Bot Trader backend.',
          });
        }
      } finally {
        if (opts?.silent) statusPollInFlightRef.current = false;
        else if (mountedRef.current) setLoading(false);
      }
    },
    [syncFormFromConfig]
  );

  const loadHistory = useCallback(async (type: EventFilter) => {
    try {
      const res = await getBotHistory(100, type);
      if (!mountedRef.current) return;
      setHistory(res);
    } catch (err) {
      if (!mountedRef.current) return;
      setBanner({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to load event history.',
      });
    }
  }, []);

  const loadPredictions = useCallback(async () => {
    setPredLoading(true);
    setPredError(null);
    try {
      const res = await getPredictionLog();
      if (!mountedRef.current) return;
      setPredictionLog(res);
    } catch (err) {
      if (!mountedRef.current) return;
      setPredError(err instanceof Error ? err.message : 'Failed to load prediction log.');
    } finally {
      if (mountedRef.current) setPredLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStatus({ forceSyncCfg: true });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (status?.lastCycleDiagnostics && status.lastCycleDiagnostics.length > 0) {
      setLatestDiagnostics(status.lastCycleDiagnostics);
    }
  }, [status?.lastCycleDiagnostics]);

  // Poll every 15s ONLY while bot is actively running and tab is visible (no overlap)
  useEffect(() => {
    if (!status?.running) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadStatus({ silent: true });
    }, 15000);
    return () => window.clearInterval(id);
  }, [status?.running, loadStatus]);

  useEffect(() => {
    if (subTab === 'events' || subTab === 'trades') {
      void loadHistory(subTab === 'events' ? eventFilter : 'ALL');
    } else if (subTab === 'predictions') {
      void loadPredictions();
    }
  }, [subTab, eventFilter, loadHistory, loadPredictions]);

  useEffect(() => {
    const clean = sanitizeTicker(selectedTicker || '');
    if (clean) {
      setOrderSymbol(clean);
      setBtSymbol(clean);
    }
  }, [selectedTicker]);

  const handleToggleRun = async () => {
    if (!status || actionInFlightRef.current) return;
    const wasRunning = Boolean(status.running);
    const key = wasRunning ? 'stop' : 'start';
    actionInFlightRef.current = key;
    setBusyAction(key);
    setBanner(null);
    try {
      const res = wasRunning ? await stopBot() : await startBot();
      if (!mountedRef.current) return;
      if (!res.success) {
        setBanner({ kind: 'error', text: res.error || 'Failed to change bot run state.' });
      } else {
        if (res.status) setStatus(res.status);
        else await loadStatus({ silent: true });
        setBanner({
          kind: 'ok',
          text: wasRunning ? 'Bot Trader paused.' : 'Bot Trader started.',
        });
      }
    } catch (err) {
      if (mountedRef.current) {
        setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Action failed.' });
      }
    } finally {
      actionInFlightRef.current = null;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleResetKillSwitch = async () => {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = 'unlock-kill-switch';
    setBusyAction('unlock-kill-switch');
    setBanner(null);
    try {
      const res = await resetBotKillSwitch();
      if (!mountedRef.current) return;
      if (!res.success) {
        setBanner({ kind: 'error', text: res.error || 'Failed to reset daily loss lock.' });
      } else {
        if (res.status) setStatus(res.status);
        else await loadStatus({ silent: true });
        setBanner({ kind: 'ok', text: 'Daily loss kill switch reset. Review risk limits before restarting.' });
      }
    } catch (err) {
      if (mountedRef.current) {
        setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Failed to reset kill switch.' });
      }
    } finally {
      actionInFlightRef.current = null;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleRunTick = async () => {
    if (actionInFlightRef.current) return;
    actionInFlightRef.current = 'tick';
    setBusyAction('tick');
    setBanner(null);
    try {
      const res = await runBotTick(true);
      if (!mountedRef.current) return;
      if (!res.success) {
        setBanner({ kind: 'error', text: res.error || 'Cycle failed.' });
      } else {
        if (res.status) setStatus(res.status);
        else await loadStatus({ silent: true });
        if (Array.isArray(res.cycleDiagnostics)) {
          setLatestDiagnostics(res.cycleDiagnostics);
        }
        const diagCount = Array.isArray(res.cycleDiagnostics) ? res.cycleDiagnostics.length : 0;
        const fills = res.fillsExecuted ?? 0;
        setBanner({
          kind: res.killSwitchTriggered ? 'warn' : 'ok',
          text:
            fills === 0 && diagCount > 0
              ? `Simulated Cycle #${res.tickNumber ?? status?.tickCount ?? 0} complete: ${res.symbolsChecked ?? 0} checked, 0 trades placed — see Decision Diagnostics for exact gate reasons.`
              : `Simulated Cycle #${res.tickNumber ?? status?.tickCount ?? 0} complete: ${res.symbolsChecked ?? 0} symbols, ${res.signalsGenerated ?? 0} signals, ${fills} theoretical fills.`,
        });
        if (subTab === 'events' || subTab === 'trades') {
          void loadHistory(subTab === 'events' ? eventFilter : 'ALL');
        }
      }
    } catch (err) {
      if (mountedRef.current) {
        setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Cycle execution failed.' });
      }
    } finally {
      actionInFlightRef.current = null;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleEvaluatePredictions = async () => {
    if (predInFlightRef.current) return;
    predInFlightRef.current = true;
    setPredLoading(true);
    setPredError(null);
    try {
      const res = await evaluatePredictionLog();
      if (!mountedRef.current) return;
      setPredictionLog(res);
      setBanner({
        kind: 'ok',
        text: `Prediction evaluation complete: ${res.newlyResolvedCount ?? res.updatedCount ?? 0} newly resolved against subsequent real market bars.`,
      });
    } catch (err) {
      if (mountedRef.current) {
        setPredError(err instanceof Error ? err.message : 'Evaluation failed.');
      }
    } finally {
      predInFlightRef.current = false;
      if (mountedRef.current) setPredLoading(false);
    }
  };

  const handleSaveConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (actionInFlightRef.current) return;
    const watchlist = parseWatchlist(watchlistText);
    if (watchlist.length === 0) {
      setBanner({ kind: 'error', text: 'Watchlist must contain at least one valid ticker.' });
      return;
    }
    const validateRange = (raw: number, label: string, min: number, max: number): number | null => {
      if (!Number.isFinite(raw) || raw < min || raw > max) {
        setBanner({ kind: 'error', text: `${label} must be between ${min} and ${max}.` });
        return null;
      }
      return raw;
    };
    const vPoll = validateRange(Number(pollIntervalSec), 'Poll Interval', 15, 300);
    const vMaxPosPct = validateRange(Number(maxPositionPct), 'Max Position (%)', 2, 50);
    const vMaxOpen = validateRange(Number(maxOpenPositions), 'Max Open Positions', 1, 20);
    const vDailyLimPct = validateRange(Number(dailyLossLimitPct), 'Daily Loss Limit (%)', 0.5, 25);
    const vStopAtr = validateRange(Number(stopAtrMult), 'ATR Stop Multiplier', 0.5, 8);
    const vTpAtr = validateRange(Number(takeProfitAtrMult), 'ATR Take-Profit Multiplier', 0.5, 12);
    const vSlippage = validateRange(Number(slippageBps), 'Slippage (bps)', 0, 100);
    const vTp1Atr = validateRange(Number(tp1AtrMult), 'TP1 (ATR×)', 0.5, 6);
    const vMaxSector = validateRange(Number(maxPositionsPerSector), 'Max / Sector', 1, 10);
    if (
      vPoll === null || vMaxPosPct === null || vMaxOpen === null || vDailyLimPct === null ||
      vStopAtr === null || vTpAtr === null || vSlippage === null || vTp1Atr === null || vMaxSector === null
    ) {
      return;
    }
    actionInFlightRef.current = 'config';
    setBusyAction('config');
    setBanner(null);
    try {
      const res = await updateBotConfig({
        watchlist,
        strategyId,
        pollIntervalSec: Math.round(vPoll),
        // Convert percentage inputs (e.g. 15 -> 0.15, 3 -> 0.03) to backend decimals
        maxPositionPct: Number((vMaxPosPct / 100).toFixed(4)),
        maxOpenPositions: Math.round(vMaxOpen),
        dailyLossLimitPct: Number((vDailyLimPct / 100).toFixed(4)),
        stopAtrMult: Number(vStopAtr.toFixed(2)),
        takeProfitAtrMult: Number(vTpAtr.toFixed(2)),
        slippageBps: Number(vSlippage.toFixed(2)),
        allowShort,
        autoLearningFeedback,
        autoScanUniverse,
        autoScanExcludePopular,
        partialTpEnabled,
        tp1AtrMult: Number(vTp1Atr.toFixed(2)),
        trailingStopEnabled,
        sessionGuardEnabled,
        eodFlattenEnabled,
        regimeFilterEnabled,
        maxPositionsPerSector: Math.round(vMaxSector),
        catalystVetoEnabled,
      });
      if (!mountedRef.current) return;
      if (!res.success) {
        setBanner({ kind: 'error', text: res.error || 'Failed to save configuration.' });
      } else {
        if (res.status) {
          setStatus(res.status);
          syncFormFromConfig(res.status.config);
        }
        setBanner({ kind: 'ok', text: 'Bot strategy and risk configuration saved.' });
      }
    } catch (err) {
      if (mountedRef.current) {
        setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Save failed.' });
      }
    } finally {
      actionInFlightRef.current = null;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleManualOrder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (actionInFlightRef.current) return;
    const sym = sanitizeTicker(orderSymbol);
    const qty = Math.floor(Number(orderQty));
    if (!sym || !Number.isFinite(qty) || qty <= 0) {
      setBanner({ kind: 'error', text: 'Enter a valid symbol and positive integer quantity.' });
      return;
    }
    const lmtVal = orderType === 'LMT' ? Number(orderLimit) : undefined;
    if (orderType === 'LMT' && (!lmtVal || !Number.isFinite(lmtVal) || lmtVal <= 0)) {
      setBanner({ kind: 'error', text: 'Enter a valid limit price for LMT orders.' });
      return;
    }
    actionInFlightRef.current = 'order';
    setBusyAction('order');
    setBanner(null);
    try {
      const res = await submitBotOrder({
        symbol: sym,
        direction: orderDir,
        quantity: qty,
        orderType,
        limitPrice: lmtVal,
        strategyId,
      });
      if (!mountedRef.current) return;
      if (!res.success) {
        setBanner({ kind: 'error', text: res.error || 'Order rejected.' });
      } else {
        if (res.status) setStatus(res.status);
        else await loadStatus({ silent: true });
        setBanner({ kind: 'ok', text: `${orderDir} ${qty} ${sym} (${orderType}) submitted.` });
        if (subTab === 'events') void loadHistory(eventFilter);
      }
    } catch (err) {
      if (mountedRef.current) {
        setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Order failed.' });
      }
    } finally {
      actionInFlightRef.current = null;
      if (mountedRef.current) setBusyAction(null);
    }
  };

  const handleClosePosition = async (symbol: string) => {
    setBusyAction(`close:${symbol}`);
    setBanner(null);
    try {
      const res = await closeBotPosition(symbol, 'MANUAL_CLOSE');
      if (!res.success) {
        setBanner({ kind: 'error', text: res.error || `Failed to close ${symbol}.` });
      } else {
        if (res.status) setStatus(res.status);
        setBanner({ kind: 'ok', text: `Closed ${symbol} position.` });
        void loadHistory('ALL');
      }
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Close failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleFlattenAll = async () => {
    setBusyAction('flatten');
    setConfirmFlatten(false);
    setBanner(null);
    try {
      const res = await flattenBotPositions('MANUAL_FLATTEN');
      if (!res.success) {
        setBanner({ kind: 'error', text: res.error || 'Flatten failed.' });
      } else {
        if (res.status) setStatus(res.status);
        setBanner({ kind: 'ok', text: 'All open positions flattened.' });
        void loadHistory('ALL');
      }
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Flatten failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleResetPaper = async () => {
    const cap = Number(resetCapitalInput);
    const safeCap = Number.isFinite(cap) && cap >= 1000 ? cap : 100000;
    setBusyAction('reset');
    setConfirmReset(false);
    setBanner(null);
    try {
      const res = await resetBotPaperAccount(safeCap);
      if (!res.success) {
        setBanner({ kind: 'error', text: res.error || 'Paper reset failed.' });
      } else {
        if (res.status) {
          setStatus(res.status);
          syncFormFromConfig(res.status.config);
        }
        setHistory(null);
        setBanner({ kind: 'ok', text: `Paper account reset to ${fmtUsd(safeCap, 0)}.` });
      }
    } catch (err) {
      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Reset failed.' });
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunBacktest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (btInFlightRef.current) return;
    const sym = sanitizeTicker(btSymbol);
    if (!sym) {
      setBtError('Enter a valid ticker symbol.');
      return;
    }
    const cap = Number(btCapital);
    const slip = Number(btSlippageBps);
    btInFlightRef.current = true;
    setBtLoading(true);
    setBtError(null);
    try {
      const res = await runBotBacktest({
        symbol: sym,
        strategyId: btStrategyId,
        range: btRange,
        initialCapital: Number.isFinite(cap) && cap >= 1000 ? cap : 100000,
        slippageBps: Number.isFinite(slip) && slip >= 0 ? slip : 5,
      });
      if (!mountedRef.current) return;
      if (!res.success || res.error) {
        setBtError(res.error || 'Backtest failed.');
        setBtResult(null);
      } else {
        setBtResult(res);
      }
    } catch (err) {
      if (mountedRef.current) {
        setBtError(err instanceof Error ? err.message : 'Backtest request failed.');
        setBtResult(null);
      }
    } finally {
      btInFlightRef.current = false;
      if (mountedRef.current) setBtLoading(false);
    }
  };

  const equityChartData = useMemo(() => {
    const raw = status?.equityCurve || [];
    return raw.map((p) => ({
      timestamp: p.timestamp,
      label: p.timestamp ? new Date(p.timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) : '',
      equity: p.equity,
      drawdownPct: p.drawdownPct ?? p.drawdown_pct ?? 0,
    }));
  }, [status?.equityCurve]);

  const closedTrades = useMemo(() => {
    if (history?.closedTrades && history.closedTrades.length > 0) return history.closedTrades;
    return status?.recentClosedTrades || [];
  }, [history?.closedTrades, status?.recentClosedTrades]);

  const modeLabel = status?.modeLabel || 'THEORETICAL / SIMULATED — no real money, no orders placed';
  const diagnosticsRows = latestDiagnostics.length > 0 ? latestDiagnostics : status?.lastCycleDiagnostics || [];
  const aiCond = status?.aiConditions;

  if (loading && !status) {
    return (
      <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-10 text-center text-xs font-mono text-zinc-400">
        Connecting to event-driven Bot Trader engine…
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Control Bar */}
      <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4 space-y-3">
        <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-2">
              <Bot className="w-5 h-5 text-emerald-400" />
              <h1 className="text-base font-semibold text-zinc-100">Bot Trader</h1>
            </div>

            <span
              className={`px-2 py-0.5 rounded border text-[11px] font-mono font-medium ${
                status?.killSwitchTriggered
                  ? 'border-rose-500/50 bg-rose-500/10 text-rose-300'
                  : status?.running
                    ? 'border-emerald-500/50 bg-emerald-500/10 text-emerald-300'
                    : 'border-zinc-700 bg-zinc-900 text-zinc-300'
              }`}
            >
              {status?.killSwitchTriggered
                ? 'KILL-SWITCH HALTED'
                : status?.running
                  ? 'RUNNING'
                  : 'PAUSED'}
            </span>

            <span className="px-2.5 py-0.5 rounded border border-amber-500/50 bg-amber-500/15 text-amber-200 text-[11px] font-mono font-semibold">
              SIMULATION ONLY · NO BROKER CONNECTION
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleToggleRun()}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded border text-xs font-medium disabled:opacity-50 ${
                status?.running
                  ? 'border-amber-500/40 bg-amber-500/10 text-amber-300 hover:bg-amber-500/20'
                  : 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20'
              }`}
            >
              {status?.running ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
              <span>{status?.running ? 'Pause Bot' : 'Start Bot'}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleRunTick()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-zinc-700 bg-zinc-900 text-zinc-200 hover:bg-zinc-800 text-xs font-medium disabled:opacity-50"
            >
              <StepForward className="w-3.5 h-3.5" />
              <span>{busyAction === 'tick' ? 'Running…' : 'Run One Cycle'}</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => {
                setConfirmFlatten((v) => !v);
                setConfirmReset(false);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-rose-500/40 bg-rose-500/10 text-rose-300 hover:bg-rose-500/20 text-xs font-medium disabled:opacity-50"
            >
              <Square className="w-3 h-3" />
              <span>Flatten All</span>
            </button>

            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => {
                setConfirmReset((v) => !v);
                setConfirmFlatten(false);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-900 text-xs font-medium disabled:opacity-50"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Reset Paper</span>
            </button>

            <button
              type="button"
              onClick={() => setShowConfig((v) => !v)}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded border text-xs font-medium ${
                showConfig
                  ? 'border-zinc-500 bg-zinc-800 text-zinc-100'
                  : 'border-zinc-700 text-zinc-300 hover:bg-zinc-900'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>Config</span>
            </button>

            {onNavigateToBrain && (
              <button
                type="button"
                onClick={onNavigateToBrain}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-900 text-xs font-medium"
              >
                <Brain className="w-3.5 h-3.5 text-emerald-400" />
                <span>Trader Brain</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => void loadStatus({ silent: false })}
              title="Refresh status"
              className="p-1.5 rounded border border-zinc-700 text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {/* Inline meta row */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-1 text-[11px] font-mono text-zinc-500 tabular-nums pt-2 border-t border-zinc-800/80">
          <span>Strategy: <strong className="text-zinc-300">{status?.config?.strategyId || '—'}</strong></span>
          <span>Ticks: <strong className="text-zinc-300">{status?.tickCount ?? 0}</strong></span>
          <span>Last Cycle: <strong className="text-zinc-300">{fmtTime(status?.lastTickAt)}</strong></span>
          <span>Poll: <strong className="text-zinc-300">{status?.config?.pollIntervalSec ?? 60}s</strong></span>
          <span>Watchlist: <strong className="text-zinc-300">{(status?.config?.watchlist || []).length} symbols</strong></span>
        </div>

        {/* Prominent Paper-Simulation Safety Notice */}
        <div className="rounded border border-amber-500/40 bg-amber-950/25 px-3 py-2 flex items-start gap-2 text-xs text-amber-100">
          <AlertTriangle className="w-4 h-4 shrink-0 text-amber-400 mt-0.5" />
          <span>
            <strong>{modeLabel}.</strong> {status?.noBrokerNotice || 'There is no brokerage connection. All balances, positions, fills, and P&L below are hypothetical internal ledger simulations for educational testing only — not financial advice.'}
          </span>
        </div>

        {/* Inline Confirmation Banners */}

        {confirmFlatten && (
          <div className="border border-rose-500/50 bg-rose-950/30 rounded px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-rose-200">
            <span>Close all {status?.positions?.length ?? 0} open positions at market?</span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleFlattenAll()}
                disabled={busyAction === 'flatten'}
                className="px-2.5 py-1 rounded bg-rose-500/20 border border-rose-400/60 text-rose-200 hover:bg-rose-500/30 font-medium"
              >
                Confirm Flatten
              </button>
              <button
                type="button"
                onClick={() => setConfirmFlatten(false)}
                className="px-2.5 py-1 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-900"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {confirmReset && (
          <div className="border border-zinc-700 bg-zinc-900/80 rounded px-3 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-zinc-200">
            <div className="flex items-center gap-2">
              <span>Reset paper account ledger and starting equity to:</span>
              <input
                type="number"
                min={1000}
                step={1000}
                value={resetCapitalInput}
                onChange={(e) => setResetCapitalInput(e.target.value)}
                className="w-28 bg-zinc-950 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100 tabular-nums"
              />
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleResetPaper()}
                disabled={busyAction === 'reset'}
                className="px-2.5 py-1 rounded bg-rose-500/20 border border-rose-500/50 text-rose-200 hover:bg-rose-500/30 font-medium"
              >
                Confirm Reset
              </button>
              <button
                type="button"
                onClick={() => setConfirmReset(false)}
                className="px-2.5 py-1 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-900"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {status?.killSwitchTriggered && (
          <div className="border border-rose-500/50 bg-rose-950/40 rounded px-3 py-2 text-xs text-rose-200 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <ShieldAlert className="w-4 h-4 shrink-0 text-rose-400" />
              <span>
                <strong>Daily Loss Kill-Switch Locked:</strong> {status.killSwitchReason || 'Trading halted for risk protection.'}
              </span>
            </div>
            <button
              type="button"
              onClick={handleResetKillSwitch}
              disabled={busyAction === 'unlock-kill-switch'}
              className="px-2.5 py-1 rounded text-[11px] font-medium bg-rose-600 hover:bg-rose-500 text-white shrink-0 disabled:opacity-60"
            >
              {busyAction === 'unlock-kill-switch' ? 'Unlocking…' : 'Explicit Reset'}
            </button>
          </div>
        )}

        <BotSafetyStatusBar
          status={status}
          resettingKillSwitch={busyAction === 'unlock-kill-switch'}
          onResetKillSwitch={handleResetKillSwitch}
        />

        {status?.lastError && (
          <div className="border border-amber-500/40 bg-amber-950/20 rounded px-3 py-2 text-xs text-amber-300">
            Last engine error: {status.lastError}
          </div>
        )}

        {banner && (
          <div
            className={`rounded px-3 py-2 text-xs flex items-center justify-between gap-2 border ${
              banner.kind === 'error'
                ? 'border-rose-500/40 bg-rose-950/30 text-rose-300'
                : banner.kind === 'warn'
                  ? 'border-amber-500/40 bg-amber-950/30 text-amber-200'
                  : 'border-emerald-500/40 bg-emerald-950/30 text-emerald-300'
            }`}
          >
            <div className="flex items-center gap-2">
              {banner.kind === 'ok' ? (
                <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
              )}
              <span>{banner.text}</span>
            </div>
            <button type="button" onClick={() => setBanner(null)} className="text-current opacity-70 hover:opacity-100">
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-3">
          <div className="text-[11px] text-amber-300/90 font-medium">Simulated Equity (Theoretical)</div>
          <div className="mt-1 text-lg font-mono font-semibold text-zinc-100 tabular-nums">
            {fmtUsd(status?.portfolio?.equity, 2)}
          </div>
          <div className={`text-[11px] font-mono tabular-nums ${(status?.portfolio?.totalReturnPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {fmtPct(status?.portfolio?.totalReturnPct, 2)} simulated
          </div>
        </div>

        <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-3">
          <div className="text-[11px] text-amber-300/90 font-medium">Sim Cash / Invested</div>
          <div className="mt-1 text-lg font-mono font-semibold text-zinc-100 tabular-nums">
            {fmtUsd(status?.portfolio?.cash, 2)}
          </div>
          <div className="text-[11px] font-mono text-zinc-400 tabular-nums">
            Mkt Val: {fmtUsd(status?.portfolio?.marketValue, 2)}
          </div>
        </div>

        <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-3">
          <div className="text-[11px] text-amber-300/90 font-medium">Theoretical P&amp;L (Realized / Open)</div>
          <div className={`mt-1 text-lg font-mono font-semibold tabular-nums ${(status?.portfolio?.realizedPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            {fmtSignedUsd(status?.portfolio?.realizedPnl, 2)}
          </div>
          <div className={`text-[11px] font-mono tabular-nums ${(status?.portfolio?.unrealizedPnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
            Open: {fmtSignedUsd(status?.portfolio?.unrealizedPnl, 2)}
          </div>
        </div>

        <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-3">
          <div className="text-[11px] text-zinc-500 font-medium">Sharpe / Sortino / Calmar</div>
          <div className="mt-1 text-lg font-mono font-semibold text-zinc-100 tabular-nums">
            {fmtNum(status?.metrics?.sharpe, 2)}
          </div>
          <div className="text-[11px] font-mono text-zinc-400 tabular-nums">
            Srt {fmtNum(status?.metrics?.sortino, 2)} · Clm {fmtNum(status?.metrics?.calmar, 2)}
          </div>
        </div>

        <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-3">
          <div className="text-[11px] text-zinc-500 font-medium">Max DD / Win Rate / VaR95</div>
          <div className="mt-1 text-lg font-mono font-semibold text-rose-400 tabular-nums">
            -{fmtNum(Math.abs(status?.metrics?.maxDrawdownPct ?? 0), 2)}%
            <span className="text-[11px] text-zinc-500 font-normal ml-1.5">
              ({status?.metrics?.maxDrawdownDuration ?? 0} bars)
            </span>
          </div>
          <div className="text-[11px] font-mono text-zinc-400 tabular-nums">
            WR {fmtNum(status?.metrics?.winRatePct, 0)}% · PF {fmtNum(status?.metrics?.profitFactor, 2)} · VaR {fmtUsd(status?.metrics?.dailyVar95, 0)}
          </div>
        </div>
      </div>

      {/* Collapsible Strategy & Risk Configuration */}
      {showConfig && (
        <form onSubmit={handleSaveConfig} className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2 text-sm font-semibold text-zinc-100">
              <SlidersHorizontal className="w-4 h-4 text-emerald-400" />
              <span>Strategy &amp; Risk Configuration</span>
            </div>
            <div className="text-[11px] font-mono text-zinc-500 tabular-nums">
              Commissions: {fmtUsd(status?.portfolio?.totalCommissions, 2)} · Slippage: {fmtUsd(status?.portfolio?.totalSlippage, 2)}
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
            <label className="md:col-span-2 block">
              <div className="flex items-center justify-between gap-2 mb-1">
                <span className="text-zinc-400">Watchlist (comma-separated, max 20)</span>
                <button
                  type="button"
                  disabled={busyAction === 'autoscan'}
                  onClick={async () => {
                    setBusyAction('autoscan');
                    setBanner(null);
                    try {
                      const res = await autoScanBotWatchlist({
                        maxSymbols: Math.max(6, Math.min(12, Number(maxOpenPositions) + 3)),
                        excludePopular: autoScanExcludePopular,
                        forceRefresh: true,
                      });
                      if (!res.success) {
                        setBanner({ kind: 'error', text: res.error || 'Market scan failed.' });
                      } else {
                        if (res.status) {
                          setStatus(res.status);
                          syncFormFromConfig(res.status.config);
                        }
                        const syms = (res.symbols || []).join(', ');
                        setBanner({
                          kind: 'ok',
                          text: `Market-wide scan loaded ${(res.symbols || []).length} high-EV picks: ${syms}`,
                        });
                      }
                    } catch (err) {
                      setBanner({ kind: 'error', text: err instanceof Error ? err.message : 'Market scan failed.' });
                    } finally {
                      setBusyAction(null);
                    }
                  }}
                  className="text-[11px] font-mono px-2 py-0.5 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-300 hover:bg-cyan-500/20 disabled:opacity-50"
                >
                  {busyAction === 'autoscan' ? 'Scanning Market…' : 'Scan Whole Market'}
                </button>
              </div>
              <input
                type="text"
                value={watchlistText}
                onChange={(e) => {
                  setWatchlistText(e.target.value.toUpperCase());
                  setCfgDirty(true);
                }}
                placeholder="SPY, QQQ, AAPL, NVDA, MSFT"
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
              />
            </label>

            <label className="block">
              <span className="text-zinc-400 block mb-1">Strategy</span>
              <select
                value={strategyId}
                onChange={(e) => {
                  setStrategyId(e.target.value);
                  setCfgDirty(true);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 focus:outline-none focus:border-emerald-500"
              >
                {(status?.strategies || [
                  { id: 'composite_brain', name: 'Composite Brain', description: '' },
                  { id: 'ma_cross', name: 'MA Crossover', description: '' },
                  { id: 'mean_reversion_z', name: 'Mean Reversion Z-Score', description: '' },
                  { id: 'lagged_forecast', name: 'Lagged Logistic Forecast', description: '' },
                ]).map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>

            <label className="block">
              <span className="text-zinc-400 block mb-1">Poll Interval (15–300s)</span>
              <input
                type="number"
                min={15}
                max={300}
                value={pollIntervalSec}
                onChange={(e) => {
                  setPollIntervalSec(Number(e.target.value));
                  setCfgDirty(true);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 tabular-nums focus:outline-none focus:border-emerald-500"
              />
            </label>

            <label className="block">
              <span className="text-zinc-400 block mb-1">Max Position (%)</span>
              <input
                type="number"
                min={2}
                max={50}
                step={0.5}
                value={maxPositionPct}
                onChange={(e) => {
                  setMaxPositionPct(Number(e.target.value));
                  setCfgDirty(true);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 tabular-nums"
              />
            </label>

            <label className="block">
              <span className="text-zinc-400 block mb-1">Max Open Positions</span>
              <input
                type="number"
                min={1}
                max={20}
                value={maxOpenPositions}
                onChange={(e) => {
                  setMaxOpenPositions(Number(e.target.value));
                  setCfgDirty(true);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 tabular-nums"
              />
            </label>

            <label className="block">
              <span className="text-zinc-400 block mb-1">Daily Loss Limit (%)</span>
              <input
                type="number"
                min={0.5}
                max={25}
                step={0.5}
                value={dailyLossLimitPct}
                onChange={(e) => {
                  setDailyLossLimitPct(Number(e.target.value));
                  setCfgDirty(true);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 tabular-nums"
              />
            </label>

            <label className="block">
              <span className="text-zinc-400 block mb-1">Slippage (bps)</span>
              <input
                type="number"
                min={0}
                max={100}
                step={1}
                value={slippageBps}
                onChange={(e) => {
                  setSlippageBps(Number(e.target.value));
                  setCfgDirty(true);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 tabular-nums"
              />
            </label>

            <label className="block">
              <span className="text-zinc-400 block mb-1">ATR Stop Multiplier</span>
              <input
                type="number"
                min={0.5}
                max={8}
                step={0.25}
                value={stopAtrMult}
                onChange={(e) => {
                  setStopAtrMult(Number(e.target.value));
                  setCfgDirty(true);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 tabular-nums"
              />
            </label>

            <label className="block">
              <span className="text-zinc-400 block mb-1">ATR Take-Profit Multiplier</span>
              <input
                type="number"
                min={0.5}
                max={12}
                step={0.25}
                value={takeProfitAtrMult}
                onChange={(e) => {
                  setTakeProfitAtrMult(Number(e.target.value));
                  setCfgDirty(true);
                }}
                className="w-full bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1.5 font-mono text-zinc-100 tabular-nums"
              />
            </label>

            <div className="flex flex-col justify-end gap-2 pb-1">
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={allowShort}
                  onChange={(e) => {
                    setAllowShort(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-emerald-500"
                />
                <span>Allow Short Entries</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={autoLearningFeedback}
                  onChange={(e) => {
                    setAutoLearningFeedback(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-emerald-500"
                />
                <span>Feed Closed Trades to Brain</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={autoScanUniverse}
                  onChange={(e) => {
                    setAutoScanUniverse(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-cyan-500"
                />
                <span>Auto-Scan Market-Wide</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={autoScanExcludePopular}
                  onChange={(e) => {
                    setAutoScanExcludePopular(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-cyan-500"
                />
                <span>Exclude Popular Mega-Caps</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={partialTpEnabled}
                  onChange={(e) => {
                    setPartialTpEnabled(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-emerald-500"
                />
                <span>Partial TP1 Trim (50% + BE Stop)</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={trailingStopEnabled}
                  onChange={(e) => {
                    setTrailingStopEnabled(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-emerald-500"
                />
                <span>Trailing ATR Stop</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={regimeFilterEnabled}
                  onChange={(e) => {
                    setRegimeFilterEnabled(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-emerald-500"
                />
                <span>SPY/QQQ Regime Sizing</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={catalystVetoEnabled}
                  onChange={(e) => {
                    setCatalystVetoEnabled(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-amber-500"
                />
                <span>Toxic Catalyst Veto</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={sessionGuardEnabled}
                  onChange={(e) => {
                    setSessionGuardEnabled(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-cyan-500"
                />
                <span>Open-Chop Session Guard</span>
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer text-zinc-300">
                <input
                  type="checkbox"
                  checked={eodFlattenEnabled}
                  onChange={(e) => {
                    setEodFlattenEnabled(e.target.checked);
                    setCfgDirty(true);
                  }}
                  className="accent-amber-500"
                />
                <span>EOD Auto-Flatten (15:45 ET)</span>
              </label>
            </div>

            <div className="flex flex-wrap items-end gap-3 justify-end">
              <label className="block">
                <span className="text-zinc-500 block mb-1 text-[10px]">TP1 (ATR×)</span>
                <input
                  type="number"
                  min={0.5}
                  max={6}
                  step={0.1}
                  value={tp1AtrMult}
                  onChange={(e) => {
                    setTp1AtrMult(Number(e.target.value));
                    setCfgDirty(true);
                  }}
                  className="w-16 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100 tabular-nums"
                />
              </label>
              <label className="block">
                <span className="text-zinc-500 block mb-1 text-[10px]">Max / Sector</span>
                <input
                  type="number"
                  min={1}
                  max={10}
                  step={1}
                  value={maxPositionsPerSector}
                  onChange={(e) => {
                    setMaxPositionsPerSector(Number(e.target.value));
                    setCfgDirty(true);
                  }}
                  className="w-16 bg-zinc-900 border border-zinc-700 rounded px-2 py-1 font-mono text-zinc-100 tabular-nums"
                />
              </label>
              <button
                type="submit"
                disabled={busyAction === 'config'}
                className="px-4 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-medium disabled:opacity-50"
              >
                {busyAction === 'config' ? 'Saving…' : 'Save Config'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Equity Curve & Drawdown Chart */}
      <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
          <div>
            <h2 className="text-sm font-semibold text-zinc-100">Equity Curve &amp; Drawdown</h2>
            <p className="text-xs text-zinc-500 font-mono tabular-nums">
              Commissions: {fmtUsd(status?.portfolio?.totalCommissions, 2)} · Slippage: {fmtUsd(status?.portfolio?.totalSlippage, 2)} · Closed Trades: {status?.metrics?.closedTradeCount ?? 0}
              {status?.marketRegime && (
                <>
                  {' '}· Regime:{' '}
                  <span
                    className={
                      status.marketRegime.regime === 'RISK_ON'
                        ? 'text-emerald-400 font-semibold'
                        : status.marketRegime.regime === 'RISK_OFF'
                          ? 'text-rose-400 font-semibold'
                          : 'text-amber-300 font-semibold'
                    }
                  >
                    {status.marketRegime.regime.replace('_', '-')}
                  </span>{' '}
                  ({status.marketRegime.session?.phase?.replace(/_/g, ' ') || 'US'})
                </>
              )}
            </p>
          </div>
        </div>

        {equityChartData.length > 1 ? (
          <div className="h-60 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={equityChartData} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                <CartesianGrid stroke="#27272a" strokeDasharray="3 3" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'monospace' }}
                  minTickGap={30}
                />
                <YAxis
                  yAxisId="eq"
                  domain={['auto', 'auto']}
                  tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'monospace' }}
                  tickFormatter={(v) => `$${Math.round(Number(v) / 1000)}k`}
                />
                <YAxis
                  yAxisId="dd"
                  orientation="right"
                  reversed
                  domain={[0, 'auto']}
                  tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'monospace' }}
                  tickFormatter={(v) => `-${Number(v).toFixed(1)}%`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#09090b',
                    borderColor: '#27272a',
                    fontSize: '11px',
                    fontFamily: 'monospace',
                  }}
                  formatter={(value: unknown, name: string) =>
                    name === 'equity'
                      ? [fmtUsd(Number(value), 2), 'Equity']
                      : [`-${fmtNum(Math.abs(Number(value)), 2)}%`, 'Drawdown']
                  }
                />
                <ReferenceLine yAxisId="eq" y={status?.portfolio?.initialCapital ?? 100000} stroke="#52525b" strokeDasharray="4 4" />
                <Area
                  yAxisId="dd"
                  type="monotone"
                  dataKey="drawdownPct"
                  stroke="#f43f5e"
                  fill="#f43f5e"
                  fillOpacity={0.14}
                  strokeWidth={1}
                  isAnimationActive={false}
                />
                <Line
                  yAxisId="eq"
                  type="monotone"
                  dataKey="equity"
                  stroke="#10b981"
                  strokeWidth={1.8}
                  dot={false}
                  isAnimationActive={false}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        ) : (
          <div className="border border-zinc-800/80 rounded p-8 text-center text-xs text-zinc-500">
            Run at least two bot cycles (or start the bot) to plot the live equity curve and drawdown profile.
          </div>
        )}
      </div>

      {/* Sub-Tabs */}
      <div className="border border-zinc-800 bg-zinc-950/70 rounded-lg overflow-hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-800 px-3 py-2 bg-zinc-900/40">
          <div className="flex flex-wrap items-center gap-1">
            {(
              [
                { id: 'positions', label: `Sim Positions (${status?.positions?.length ?? 0})`, icon: Layers },
                { id: 'diagnostics', label: `Decision Diagnostics (${diagnosticsRows.length})`, icon: ShieldAlert },
                { id: 'ai_conditions', label: 'AI Trigger Conditions', icon: Brain },
                { id: 'predictions', label: 'Prediction Log & Learning', icon: CheckCircle2 },
                { id: 'backtest', label: 'Historical Backtest', icon: FlaskConical },
                { id: 'events', label: 'Event Log', icon: History },
                { id: 'trades', label: `Closed Sim Trades (${closedTrades.length})`, icon: Layers },
              ] as Array<{ id: BotSubTab; label: string; icon: React.ComponentType<{ className?: string }> }>
            ).map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                  subTab === id
                    ? 'bg-zinc-800 text-zinc-100 border border-zinc-700'
                    : 'text-zinc-400 hover:text-zinc-200 hover:bg-zinc-900 border border-transparent'
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Open Positions + Manual Order Ticket */}
        {subTab === 'positions' && (
          <div className="p-4 space-y-4">
            <form onSubmit={handleManualOrder} className="border border-zinc-800 rounded p-3 bg-zinc-900/30">
              <div className="flex flex-wrap items-end gap-2.5 text-xs">
                <label className="block">
                  <span className="text-zinc-500 block mb-1">Symbol</span>
                  <input
                    type="text"
                    value={orderSymbol}
                    onChange={(e) => setOrderSymbol(e.target.value.toUpperCase())}
                    className="w-24 bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100"
                    placeholder="SPY"
                  />
                </label>
                <label className="block">
                  <span className="text-zinc-500 block mb-1">Side</span>
                  <select
                    value={orderDir}
                    onChange={(e) => setOrderDir(e.target.value as 'BUY' | 'SELL')}
                    className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100"
                  >
                    <option value="BUY">BUY</option>
                    <option value="SELL">SELL</option>
                  </select>
                </label>
                <label className="block">
                  <span className="text-zinc-500 block mb-1">Quantity</span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={orderQty}
                    onChange={(e) => setOrderQty(e.target.value)}
                    className="w-20 bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100 tabular-nums"
                  />
                </label>
                <label className="block">
                  <span className="text-zinc-500 block mb-1">Type</span>
                  <select
                    value={orderType}
                    onChange={(e) => setOrderType(e.target.value as 'MKT' | 'LMT')}
                    className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100"
                  >
                    <option value="MKT">MKT</option>
                    <option value="LMT">LMT</option>
                  </select>
                </label>
                {orderType === 'LMT' && (
                  <label className="block">
                    <span className="text-zinc-500 block mb-1">Limit Price</span>
                    <input
                      type="number"
                      min={0.01}
                      step={0.01}
                      value={orderLimit}
                      onChange={(e) => setOrderLimit(e.target.value)}
                      className="w-24 bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100 tabular-nums"
                      placeholder="0.00"
                    />
                  </label>
                )}
                <button
                  type="submit"
                  disabled={busyAction === 'order'}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-medium disabled:opacity-50"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>{busyAction === 'order' ? 'Simulating…' : 'Submit Simulated Order'}</span>
                </button>
              </div>
            </form>

            <div className="overflow-x-auto border border-zinc-800 rounded">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Symbol</th>
                    <th className="text-left px-3 py-2 font-medium">Side</th>
                    <th className="text-right px-3 py-2 font-medium">Qty</th>
                    <th className="text-right px-3 py-2 font-medium">Entry</th>
                    <th className="text-right px-3 py-2 font-medium">Current</th>
                    <th className="text-right px-3 py-2 font-medium">Stop / TP</th>
                    <th className="text-right px-3 py-2 font-medium">Unrealized P&amp;L</th>
                    <th className="text-left px-3 py-2 font-medium">Strategy</th>
                    <th className="text-right px-3 py-2 font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {!status?.positions?.length ? (
                    <tr>
                      <td colSpan={9} className="px-3 py-6 text-center text-zinc-500 font-sans">
                        No open positions. Run a cycle or submit a manual order above.
                      </td>
                    </tr>
                  ) : (
                    status.positions.map((pos) => (
                      <tr key={pos.symbol} className="hover:bg-zinc-900/40">
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            onClick={() => onSelectTicker?.(pos.symbol)}
                            className="text-zinc-100 font-semibold hover:text-emerald-400"
                          >
                            {pos.symbol}
                          </button>
                        </td>
                        <td className={`px-3 py-2 ${pos.side === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {pos.side}
                        </td>
                        <td className="px-3 py-2 text-right text-zinc-200">{pos.quantity}</td>
                        <td className="px-3 py-2 text-right text-zinc-300">{fmtUsd(pos.entryPrice, 2)}</td>
                        <td className="px-3 py-2 text-right text-zinc-100">{fmtUsd(pos.currentPrice, 2)}</td>
                        <td className="px-3 py-2 text-right text-zinc-400">
                          <div>
                            {pos.stopLoss ? fmtNum(pos.stopLoss, 2) : '—'} / {pos.takeProfit ? fmtNum(pos.takeProfit, 2) : '—'}
                          </div>
                          {pos.tp1Price ? (
                            <div className="text-[10px] text-zinc-500">
                              TP1 {fmtNum(pos.tp1Price, 2)} {pos.tp1Hit ? '✓' : ''}
                            </div>
                          ) : null}
                        </td>
                        <td className={`px-3 py-2 text-right ${pos.unrealizedPnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {fmtSignedUsd(pos.unrealizedPnl, 2)} ({fmtPct(pos.unrealizedPnlPct, 2)})
                        </td>
                        <td className="px-3 py-2 text-zinc-400">
                          <div>{pos.strategyId || '—'}</div>
                          {pos.sector && pos.sector !== 'Equities' ? (
                            <div className="text-[10px] text-zinc-500">{pos.sector}</div>
                          ) : null}
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            disabled={busyAction === `close:${pos.symbol}`}
                            onClick={() => void handleClosePosition(pos.symbol)}
                            className="px-2 py-0.5 rounded border border-rose-500/40 text-rose-300 hover:bg-rose-500/15 disabled:opacity-50"
                          >
                            Close
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>

            {status?.latestSignals && status.latestSignals.length > 0 && (
              <div>
                <div className="text-xs font-medium text-zinc-300 mb-2">Latest Strategy Signals</div>
                <div className="overflow-x-auto border border-zinc-800 rounded">
                  <table className="w-full text-xs font-mono tabular-nums">
                    <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Symbol</th>
                        <th className="text-left px-3 py-2 font-medium">Signal</th>
                        <th className="text-right px-3 py-2 font-medium">Strength</th>
                        <th className="text-right px-3 py-2 font-medium">Price</th>
                        <th className="text-left px-3 py-2 font-medium">Regime</th>
                        <th className="text-left px-3 py-2 font-medium">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {status.latestSignals.slice(0, 12).map((sig, idx) => {
                        const payload = (sig.payload && typeof sig.payload === 'object' ? sig.payload : {}) as Record<string, unknown>;
                        const diag = (payload.diagnostics && typeof payload.diagnostics === 'object' ? payload.diagnostics : {}) as Record<string, unknown>;
                        const signalType = String(sig.signalType ?? payload.signalType ?? sig.direction ?? payload.direction ?? 'HOLD');
                        const rawStrength = sig.strength ?? payload.strength;
                        const rawPrice = sig.price ?? payload.price ?? diag.price;
                        const regime = sig.regime ?? payload.regime ?? diag.regime;
                        const reason = sig.reason ?? payload.reason ?? sig.summary;
                        return (
                          <tr key={`${String(sig.symbol)}-${idx}`} className="hover:bg-zinc-900/40">
                            <td className="px-3 py-1.5 text-zinc-100 font-semibold">{String(sig.symbol || '—')}</td>
                            <td
                              className={`px-3 py-1.5 ${
                                signalType === 'LONG'
                                  ? 'text-emerald-400'
                                  : signalType === 'SHORT'
                                    ? 'text-rose-400'
                                    : 'text-zinc-400'
                              }`}
                            >
                              {signalType}
                            </td>
                            <td className="px-3 py-1.5 text-right text-zinc-300">
                              {rawStrength != null ? fmtNum(Number(rawStrength), 2) : '—'}
                            </td>
                            <td className="px-3 py-1.5 text-right text-zinc-300">
                              {rawPrice != null ? fmtUsd(Number(rawPrice), 2) : '—'}
                            </td>
                            <td className="px-3 py-1.5 text-zinc-400">{regime ? String(regime) : '—'}</td>
                            <td className="px-3 py-1.5 text-zinc-400 font-sans truncate max-w-xs">
                              {reason ? String(reason) : '—'}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Event Queue Log */}
        {subTab === 'events' && (
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1">
                {(['ALL', 'MARKET', 'SIGNAL', 'ORDER', 'FILL'] as EventFilter[]).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setEventFilter(f)}
                    className={`px-2.5 py-1 rounded text-[11px] font-mono border ${
                      eventFilter === f
                        ? 'border-zinc-500 bg-zinc-800 text-zinc-100'
                        : 'border-zinc-800 text-zinc-400 hover:bg-zinc-900'
                    }`}
                  >
                    {f}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => void loadHistory(eventFilter)}
                className="inline-flex items-center gap-1 px-2.5 py-1 rounded border border-zinc-700 text-xs text-zinc-300 hover:bg-zinc-900"
              >
                <RefreshCw className="w-3 h-3" />
                <span>Refresh</span>
              </button>
            </div>

            <div className="overflow-x-auto border border-zinc-800 rounded">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Timestamp</th>
                    <th className="text-left px-3 py-2 font-medium">Type</th>
                    <th className="text-left px-3 py-2 font-medium">Symbol</th>
                    <th className="text-left px-3 py-2 font-medium">Summary</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {!history?.events?.length ? (
                    <tr>
                      <td colSpan={4} className="px-3 py-6 text-center text-zinc-500 font-sans">
                        No {eventFilter === 'ALL' ? '' : `${eventFilter} `}events recorded yet.
                      </td>
                    </tr>
                  ) : (
                    history.events.map((ev) => (
                      <tr key={ev.id} className="hover:bg-zinc-900/40">
                        <td className="px-3 py-1.5 text-zinc-400 whitespace-nowrap">{fmtTime(ev.timestamp)}</td>
                        <td
                          className={`px-3 py-1.5 font-semibold ${
                            ev.type === 'FILL'
                              ? 'text-emerald-400'
                              : ev.type === 'ORDER'
                                ? 'text-amber-300'
                                : ev.type === 'SIGNAL'
                                  ? 'text-sky-400'
                                  : 'text-zinc-300'
                          }`}
                        >
                          {ev.type}
                        </td>
                        <td className="px-3 py-1.5 text-zinc-200">{ev.symbol || '—'}</td>
                        <td className="px-3 py-1.5 text-zinc-300 font-sans">{ev.summary}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Closed Trades & Autopsies */}
        {subTab === 'trades' && (
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-zinc-400">
                Realized round-trip trades persisted in SQLite. When enabled, outcomes feed back into the Trader Brain factor weights.
              </span>
              {onNavigateToBrain && (
                <button
                  type="button"
                  onClick={onNavigateToBrain}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-zinc-700 text-zinc-200 hover:bg-zinc-900"
                >
                  <Brain className="w-3.5 h-3.5 text-emerald-400" />
                  <span>View Brain Autopsies</span>
                </button>
              )}
            </div>

            <div className="overflow-x-auto border border-zinc-800 rounded">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Exit Time</th>
                    <th className="text-left px-3 py-2 font-medium">Symbol</th>
                    <th className="text-left px-3 py-2 font-medium">Side</th>
                    <th className="text-right px-3 py-2 font-medium">Qty</th>
                    <th className="text-right px-3 py-2 font-medium">Entry → Exit</th>
                    <th className="text-right px-3 py-2 font-medium">P&amp;L</th>
                    <th className="text-left px-3 py-2 font-medium">Strategy / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {closedTrades.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-zinc-500 font-sans">
                        No closed trades recorded yet.
                      </td>
                    </tr>
                  ) : (
                    closedTrades.map((t) => (
                      <tr key={t.id} className="hover:bg-zinc-900/40">
                        <td className="px-3 py-2 text-zinc-400 whitespace-nowrap">{fmtTime(t.exitTime)}</td>
                        <td className="px-3 py-2 text-zinc-100 font-semibold">{t.ticker}</td>
                        <td className={`px-3 py-2 ${t.tradeType === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {t.tradeType}
                        </td>
                        <td className="px-3 py-2 text-right text-zinc-300">{t.quantity}</td>
                        <td className="px-3 py-2 text-right text-zinc-300 whitespace-nowrap">
                          {fmtUsd(t.entryPrice, 2)} → {fmtUsd(t.exitPrice, 2)}
                        </td>
                        <td className={`px-3 py-2 text-right whitespace-nowrap ${t.pnl >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {fmtSignedUsd(t.pnl, 2)} ({fmtPct(t.pnlPct, 2)})
                        </td>
                        <td className="px-3 py-2 text-zinc-400 font-sans">
                          <span className="font-mono text-zinc-300">{t.strategyUsed}</span> · {t.exitReason}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Event-Driven Backtest Check */}
        {subTab === 'backtest' && (
          <div className="p-4 space-y-4">
            <form onSubmit={handleRunBacktest} className="flex flex-wrap items-end gap-2.5 text-xs border border-zinc-800 rounded p-3 bg-zinc-900/30">
              <label className="block">
                <span className="text-zinc-500 block mb-1">Symbol</span>
                <input
                  type="text"
                  value={btSymbol}
                  onChange={(e) => setBtSymbol(e.target.value.toUpperCase())}
                  className="w-24 bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100"
                />
              </label>
              <label className="block">
                <span className="text-zinc-500 block mb-1">Strategy</span>
                <select
                  value={btStrategyId}
                  onChange={(e) => setBtStrategyId(e.target.value)}
                  className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100"
                >
                  {(status?.strategies || [
                    { id: 'composite_brain', name: 'Composite Brain', description: '' },
                    { id: 'ma_cross', name: 'MA Crossover', description: '' },
                    { id: 'mean_reversion_z', name: 'Mean Reversion Z-Score', description: '' },
                    { id: 'lagged_forecast', name: 'Lagged Logistic Forecast', description: '' },
                  ]).map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                <span className="text-zinc-500 block mb-1">Range</span>
                <select
                  value={btRange}
                  onChange={(e) => setBtRange(e.target.value as '6mo' | '1y' | '2y')}
                  className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100"
                >
                  <option value="6mo">6M</option>
                  <option value="1y">1Y</option>
                  <option value="2y">2Y</option>
                </select>
              </label>
              <label className="block">
                <span className="text-zinc-500 block mb-1">Initial Capital</span>
                <input
                  type="number"
                  min={1000}
                  step={1000}
                  value={btCapital}
                  onChange={(e) => setBtCapital(e.target.value)}
                  className="w-28 bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100 tabular-nums"
                />
              </label>
              <label className="block">
                <span className="text-zinc-500 block mb-1">Slippage (bps)</span>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={btSlippageBps}
                  onChange={(e) => setBtSlippageBps(e.target.value)}
                  className="w-20 bg-zinc-950 border border-zinc-700 rounded px-2 py-1.5 font-mono text-zinc-100 tabular-nums"
                />
              </label>
              <button
                type="submit"
                disabled={btLoading}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-medium disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${btLoading ? 'animate-spin' : ''}`} />
                <span>{btLoading ? 'Replaying…' : 'Run Replay Backtest'}</span>
              </button>
            </form>

            {btError && (
              <div className="border border-rose-500/40 bg-rose-950/30 text-rose-300 rounded px-3 py-2 text-xs">
                {btError}
              </div>
            )}

            {btResult ? (
              <>
                <div className="rounded border border-zinc-800 bg-zinc-900/40 px-3 py-2.5 text-[11px] font-mono text-zinc-300 space-y-1">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span className="text-amber-300 font-semibold">THEORETICAL / SIMULATED BACKTEST</span>
                    <span>Source: <strong className="text-zinc-100">{btResult.source || '—'}</strong></span>
                    <span>Interval: <strong className="text-zinc-100">{btResult.interval || '1d'}</strong></span>
                    <span>Bars: <strong className="text-zinc-100">{btResult.barsProcessed ?? '—'}</strong></span>
                    <span>Rf: <strong className="text-zinc-100">{btResult.riskFreeRatePct ?? 4.25}% ({btResult.periodsPerYear ?? 252}/yr)</strong></span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-zinc-400">
                    <span>Rule: <span className="text-zinc-200">{btResult.executionRule || 'Signal t-1 executes at bar t open (no look-ahead)'}</span></span>
                    <span>Comm: <span className="text-zinc-200">{btResult.commissionModel || 'IB-style tiered'}</span></span>
                    <span>Slip: <span className="text-zinc-200">{btResult.slippageBps ?? 5} bps/side</span></span>
                    <span>Avg Half-Spread: <span className="text-zinc-200">{btResult.spreadBpsAvg ?? '—'} bps/side</span></span>
                    <span>Total Spread Cost: <span className="text-zinc-200">{fmtUsd(btResult.totalSpreadCost, 2)}</span></span>
                  </div>
                  <div className="text-zinc-500 font-sans">
                    {btResult.adjustedNote || 'Split/dividend adjusted close.'} {btResult.survivorshipNote || ''} {btResult.corporateActionNote || ''}
                    {btResult.buyHoldCostBasis ? ` · Buy & Hold: ${btResult.buyHoldCostBasis}` : ''}
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-8 gap-2 text-xs font-mono tabular-nums border border-zinc-800 rounded p-3 bg-zinc-900/20">
                  <div>
                    <span className="text-zinc-500 block text-[11px]">Final Equity</span>
                    <span className="text-zinc-100">{fmtUsd(btResult.finalEquity, 0)}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block text-[11px]">Total Return</span>
                    <span className={(btResult.totalReturnPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      {fmtPct(btResult.totalReturnPct, 2)}
                    </span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block text-[11px]">Buy &amp; Hold</span>
                    <span className="text-zinc-300">{fmtPct(btResult.buyHoldReturnPct, 2)}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block text-[11px]">Sharpe</span>
                    <span className="text-zinc-100">{fmtNum(btResult.sharpe, 2)}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block text-[11px]">Sortino</span>
                    <span className="text-zinc-100">{fmtNum(btResult.sortino, 2)}</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block text-[11px]">Max DD</span>
                    <span className="text-rose-400">-{fmtNum(Math.abs(btResult.maxDrawdownPct ?? 0), 2)}%</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block text-[11px]">Trades / WR</span>
                    <span className="text-zinc-200">{btResult.tradeCount ?? 0} / {fmtNum(btResult.winRatePct, 0)}%</span>
                  </div>
                  <div>
                    <span className="text-zinc-500 block text-[11px]">Comm + Slip</span>
                    <span className="text-zinc-300">
                      {fmtUsd((btResult.totalCommissions ?? 0) + (btResult.totalSlippage ?? 0), 0)}
                    </span>
                  </div>
                </div>

                {Array.isArray(btResult.equityCurve) && btResult.equityCurve.length > 1 && (
                  <div className="h-60 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart data={btResult.equityCurve} margin={{ top: 8, right: 16, left: 0, bottom: 0 }}>
                        <CartesianGrid stroke="#27272a" strokeDasharray="3 3" vertical={false} />
                        <XAxis
                          dataKey="date"
                          tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'monospace' }}
                          minTickGap={36}
                        />
                        <YAxis
                          domain={['auto', 'auto']}
                          tick={{ fill: '#71717a', fontSize: 10, fontFamily: 'monospace' }}
                          tickFormatter={(v) => `$${Math.round(Number(v) / 1000)}k`}
                        />
                        <Tooltip
                          contentStyle={{
                            backgroundColor: '#09090b',
                            borderColor: '#27272a',
                            fontSize: '11px',
                            fontFamily: 'monospace',
                          }}
                          formatter={(value: unknown, name: string) => [
                            fmtUsd(Number(value), 2),
                            name === 'equity' ? 'Strategy' : 'Buy & Hold',
                          ]}
                        />
                        <Line
                          type="monotone"
                          dataKey="benchmarkEquity"
                          stroke="#71717a"
                          strokeWidth={1.3}
                          strokeDasharray="4 4"
                          dot={false}
                          isAnimationActive={false}
                        />
                        <Line
                          type="monotone"
                          dataKey="equity"
                          stroke="#10b981"
                          strokeWidth={1.8}
                          dot={false}
                          isAnimationActive={false}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                )}

                <div className="overflow-x-auto border border-zinc-800 rounded">
                  <table className="w-full text-xs font-mono tabular-nums">
                    <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                      <tr>
                        <th className="text-left px-3 py-2 font-medium">Entry</th>
                        <th className="text-left px-3 py-2 font-medium">Exit</th>
                        <th className="text-left px-3 py-2 font-medium">Side</th>
                        <th className="text-right px-3 py-2 font-medium">Qty</th>
                        <th className="text-right px-3 py-2 font-medium">Entry → Exit</th>
                        <th className="text-right px-3 py-2 font-medium">P&amp;L</th>
                        <th className="text-left px-3 py-2 font-medium">Reason</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {!btResult.trades?.length ? (
                        <tr>
                          <td colSpan={7} className="px-3 py-5 text-center text-zinc-500 font-sans">
                            Strategy generated zero round-trip trades in this window.
                          </td>
                        </tr>
                      ) : (
                        btResult.trades.slice(-25).reverse().map((tr, i) => (
                          <tr key={i} className="hover:bg-zinc-900/40">
                            <td className="px-3 py-1.5 text-zinc-400 whitespace-nowrap">{tr.entryTime || '—'}</td>
                            <td className="px-3 py-1.5 text-zinc-400 whitespace-nowrap">{tr.exitTime || '—'}</td>
                            <td className={`px-3 py-1.5 ${tr.side === 'LONG' ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {tr.side || '—'}
                            </td>
                            <td className="px-3 py-1.5 text-right text-zinc-300">{tr.quantity ?? '—'}</td>
                            <td className="px-3 py-1.5 text-right text-zinc-300 whitespace-nowrap">
                              {fmtUsd(tr.entryPrice, 2)} → {fmtUsd(tr.exitPrice, 2)}
                            </td>
                            <td className={`px-3 py-1.5 text-right whitespace-nowrap ${(tr.pnl ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                              {fmtSignedUsd(tr.pnl, 2)} ({fmtPct(tr.pnlPct, 2)})
                            </td>
                            <td className="px-3 py-1.5 text-zinc-400 font-sans">{tr.exitReason || '—'}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <div className="border border-zinc-800/80 rounded p-8 text-center text-xs text-zinc-500">
                Run an event-driven historical replay (bar t-1 signal → bar t open fill, zero look-ahead) with commissions, spread, and slippage to compare any strategy against Buy &amp; Hold on the same cost basis.
              </div>
            )}
          </div>
        )}

        {/* Per-Symbol Cycle Decision Diagnostics */}
        {subTab === 'diagnostics' && (
          <div className="p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="text-zinc-400">
                Exact gate-by-gate explanation for every symbol checked in the latest simulated cycle — showing why each trade was taken or blocked.
              </span>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleRunTick()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-zinc-700 text-zinc-200 hover:bg-zinc-900 disabled:opacity-50"
              >
                <StepForward className="w-3.5 h-3.5" />
                <span>Run One Cycle</span>
              </button>
            </div>
            <div className="overflow-x-auto border border-zinc-800 rounded">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                  <tr>
                    <th className="text-left px-3 py-2 font-medium">Symbol</th>
                    <th className="text-right px-3 py-2 font-medium">Price</th>
                    <th className="text-right px-3 py-2 font-medium">Score / Thresh</th>
                    <th className="text-right px-3 py-2 font-medium">P(Up) &amp; Calib</th>
                    <th className="text-left px-3 py-2 font-medium">Decision</th>
                    <th className="text-left px-3 py-2 font-medium">Conditions Fired</th>
                    <th className="text-left px-3 py-2 font-medium">Blocked Gates / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {diagnosticsRows.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="px-3 py-6 text-center text-zinc-500 font-sans">
                        No cycle diagnostics recorded yet. Click &ldquo;Run One Cycle&rdquo; to evaluate every watchlist symbol.
                      </td>
                    </tr>
                  ) : (
                    diagnosticsRows.map((d, i) => (
                      <tr key={`${d.symbol}-${i}`} className="hover:bg-zinc-900/40 align-top">
                        <td className="px-3 py-2 text-zinc-100 font-semibold">{d.symbol}</td>
                        <td className="px-3 py-2 text-right text-zinc-300">{d.price ? fmtUsd(d.price, 2) : '—'}</td>
                        <td className="px-3 py-2 text-right text-zinc-300">
                          {d.score !== null && d.score !== undefined ? fmtNum(d.score, 3) : '—'} / {d.threshold !== null && d.threshold !== undefined ? fmtNum(d.threshold, 2) : '0.28'}
                        </td>
                        <td className="px-3 py-2 text-right text-zinc-300 whitespace-nowrap">
                          {d.probUpNext !== null && d.probUpNext !== undefined ? `${(d.probUpNext * 100).toFixed(1)}%` : '—'}
                          <div className="text-[10px] text-zinc-500">
                            {d.calibrationStatus || 'UNCALIBRATED'} (n={d.sampleCount ?? 0})
                          </div>
                        </td>
                        <td className={`px-3 py-2 font-semibold whitespace-nowrap ${
                          d.action === 'ENTRY'
                            ? 'text-emerald-400'
                            : d.action === 'EXIT'
                              ? 'text-cyan-300'
                              : d.action === 'BLOCKED' || d.action === 'DATA_ERROR'
                                ? 'text-amber-300'
                                : 'text-zinc-400'
                        }`}>
                          {d.action || d.signal || 'HOLD'}
                        </td>
                        <td className="px-3 py-2 text-zinc-300 font-sans max-w-[200px]">
                          {d.conditionsFired && d.conditionsFired.length > 0 ? d.conditionsFired.join('; ') : 'None'}
                        </td>
                        <td className="px-3 py-2 text-zinc-400 font-sans max-w-xs">
                          {d.gatesBlocked && d.gatesBlocked.length > 0 ? d.gatesBlocked.join(' | ') : d.reason || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* AI Use Conditions, Thresholds & Limitations */}
        {subTab === 'ai_conditions' && (
          <div className="p-4 space-y-4 text-xs">
            <div className="rounded border border-amber-500/40 bg-amber-950/20 px-3 py-2.5 text-amber-100 leading-relaxed">
              <strong>Educational Simulation Notice:</strong>{' '}
              {aiCond?.disclaimer || 'All signals, probabilities, and theoretical trades are educational simulations only — NOT financial advice, NOT a recommendation to buy or sell any security, and past or simulated results do not predict future returns.'}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div className="border border-zinc-800 rounded p-3 space-y-2">
                <h3 className="font-semibold text-zinc-100">Exact Trigger Conditions &amp; Active Thresholds</h3>
                {aiCond?.triggers?.length ? (
                  <div className="divide-y divide-zinc-800/70">
                    {aiCond.triggers.map((t, i) => (
                      <div key={i} className="py-2 space-y-0.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-zinc-200">{t.name}</span>
                          <span className="font-mono text-emerald-300">{String(t.activeValue ?? '—')}</span>
                        </div>
                        <div className="text-zinc-400">{t.rule}</div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-zinc-500">Load Bot Trader status to inspect active trigger thresholds.</p>
                )}
              </div>

              <div className="space-y-4">
                <div className="border border-zinc-800 rounded p-3 space-y-2">
                  <h3 className="font-semibold text-zinc-100">Active Brain Factor Weights</h3>
                  {aiCond?.activeWeights ? (
                    <div className="grid grid-cols-2 gap-2 font-mono">
                      {Object.entries(aiCond.activeWeights).map(([k, v]) => (
                        <div key={k} className="flex justify-between border border-zinc-800/80 rounded px-2 py-1 bg-zinc-900/40">
                          <span className="text-zinc-400">{k}</span>
                          <span className="text-emerald-300">{Number(v).toFixed(3)}</span>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-zinc-500">Default composite factor weights active.</p>
                  )}
                </div>

                <div className="border border-zinc-800 rounded p-3 space-y-2">
                  <h3 className="font-semibold text-zinc-100">Data Inputs Used</h3>
                  <ul className="list-disc list-inside text-zinc-400 space-y-1">
                    {(aiCond?.dataUsed || [
                      'Free Yahoo Finance / Stooq historical OHLCV bars',
                      'Lag-strict technical indicators & realized volatility',
                      'Server-persisted resolved simulation outcomes (deduplicated)',
                    ]).map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>

                <div className="border border-rose-500/30 bg-rose-950/15 rounded p-3 space-y-2">
                  <h3 className="font-semibold text-rose-200">What This AI / Model Cannot Do</h3>
                  <ul className="list-disc list-inside text-zinc-300 space-y-1">
                    {(aiCond?.cannotDo || [
                      'Cannot connect to any brokerage or place real/broker-paper orders.',
                      'Cannot guarantee profits, predict black-swan events, or replace independent research.',
                      'Cannot provide personalized investment, tax, or legal advice.',
                    ]).map((line, i) => (
                      <li key={i}>{line}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Append-Only Prediction Log & Test-and-Learn Loop */}
        {subTab === 'predictions' && (
          <div className="p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="text-zinc-400">
                Append-only, deduplicated log of predictions recorded <strong>before</strong> outcomes are known. Only resolved outcomes feed Bayesian &amp; calibration updates.
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={predLoading}
                  onClick={() => void handleEvaluatePredictions()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50"
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${predLoading ? 'animate-spin' : ''}`} />
                  <span>Evaluate Open Predictions</span>
                </button>
                <button
                  type="button"
                  disabled={predLoading}
                  onClick={() => void loadPredictions()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-zinc-700 text-zinc-300 hover:bg-zinc-900"
                >
                  <span>Refresh</span>
                </button>
              </div>
            </div>

            {predError && (
              <div className="border border-rose-500/40 bg-rose-950/30 text-rose-300 rounded px-3 py-2 text-xs">
                {predError}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2 text-xs font-mono tabular-nums">
              <div className="border border-zinc-800 rounded p-2.5 bg-zinc-900/30">
                <span className="text-zinc-500 block text-[10px]">Open (Unresolved)</span>
                <span className="text-zinc-100 text-base font-semibold">{predictionLog?.openCount ?? 0}</span>
              </div>
              <div className="border border-zinc-800 rounded p-2.5 bg-zinc-900/30">
                <span className="text-zinc-500 block text-[10px]">Resolved (Deduped)</span>
                <span className="text-emerald-400 text-base font-semibold">{predictionLog?.resolvedCount ?? 0}</span>
              </div>
              <div className="border border-zinc-800 rounded p-2.5 bg-zinc-900/30">
                <span className="text-zinc-500 block text-[10px]">Brier Score</span>
                <span className="text-zinc-100 text-base font-semibold">{predictionLog?.overall?.brierScore != null ? fmtNum(predictionLog.overall.brierScore, 4) : '—'}</span>
              </div>
              <div className="border border-zinc-800 rounded p-2.5 bg-zinc-900/30">
                <span className="text-zinc-500 block text-[10px]">Log Loss</span>
                <span className="text-zinc-100 text-base font-semibold">{predictionLog?.overall?.logLoss != null ? fmtNum(predictionLog.overall.logLoss, 4) : '—'}</span>
              </div>
              <div className="border border-zinc-800 rounded p-2.5 bg-zinc-900/30">
                <span className="text-zinc-500 block text-[10px]">ECE (Calib Err)</span>
                <span className="text-zinc-100 text-base font-semibold">{predictionLog?.overall?.ece != null ? fmtNum(predictionLog.overall.ece, 4) : '—'}</span>
              </div>
              <div className="border border-zinc-800 rounded p-2.5 bg-zinc-900/30">
                <span className="text-zinc-500 block text-[10px]">Calibration Status</span>
                <span className="text-amber-300 text-[11px] font-semibold">{predictionLog?.overall?.calibrationStatus || 'INSUFFICIENT_DATA'}</span>
              </div>
            </div>

            {predictionLog?.whatModelLearned && (
              <div className="rounded border border-emerald-500/30 bg-emerald-950/15 px-3 py-2 text-xs text-emerald-200">
                <strong>What Changed / Learned:</strong> {predictionLog.whatModelLearned}
              </div>
            )}

            {predictionLog?.calibrationHistory && predictionLog.calibrationHistory.length > 0 && (
              <div className="space-y-1.5">
                <div className="text-xs font-medium text-zinc-300">Calibration Trend Snapshots</div>
                <div className="overflow-x-auto border border-zinc-800 rounded">
                  <table className="w-full text-xs font-mono tabular-nums">
                    <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                      <tr>
                        <th className="text-left px-3 py-1.5">Timestamp</th>
                        <th className="text-right px-3 py-1.5">Resolved n</th>
                        <th className="text-right px-3 py-1.5">Brier</th>
                        <th className="text-right px-3 py-1.5">Log Loss</th>
                        <th className="text-right px-3 py-1.5">ECE</th>
                        <th className="text-right px-3 py-1.5">Hit Rate</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-800/70">
                      {predictionLog.calibrationHistory.slice(-10).reverse().map((h, i) => (
                        <tr key={i}>
                          <td className="px-3 py-1.5 text-zinc-400">{fmtTime(h.timestamp)}</td>
                          <td className="px-3 py-1.5 text-right text-zinc-200">{h.resolvedCount}</td>
                          <td className="px-3 py-1.5 text-right text-zinc-200">{h.brierScore != null ? fmtNum(h.brierScore, 4) : '—'}</td>
                          <td className="px-3 py-1.5 text-right text-zinc-200">{h.logLoss != null ? fmtNum(h.logLoss, 4) : '—'}</td>
                          <td className="px-3 py-1.5 text-right text-zinc-200">{h.ece != null ? fmtNum(h.ece, 4) : '—'}</td>
                          <td className="px-3 py-1.5 text-right text-emerald-300">{h.winRatePct != null ? `${fmtNum(h.winRatePct, 1)}%` : '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}

            <div className="overflow-x-auto border border-zinc-800 rounded">
              <table className="w-full text-xs font-mono tabular-nums">
                <thead className="bg-zinc-900/70 text-zinc-400 border-b border-zinc-800">
                  <tr>
                    <th className="text-left px-3 py-2">Logged</th>
                    <th className="text-left px-3 py-2">Ticker</th>
                    <th className="text-left px-3 py-2">Source / Dir</th>
                    <th className="text-right px-3 py-2">Entry</th>
                    <th className="text-right px-3 py-2">Pred P(Win)</th>
                    <th className="text-left px-3 py-2">Status</th>
                    <th className="text-right px-3 py-2">Realized Net %</th>
                    <th className="text-left px-3 py-2">Setup / Reason</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-800/70">
                  {!predictionLog?.recentOutcomes?.length ? (
                    <tr>
                      <td colSpan={8} className="px-3 py-6 text-center text-zinc-500 font-sans">
                        No predictions logged yet. Run a Bot Trader cycle to append predictions before outcomes are known.
                      </td>
                    </tr>
                  ) : (
                    predictionLog.recentOutcomes.slice(0, 30).map((p, i) => (
                      <tr key={p.id || i} className="hover:bg-zinc-900/40">
                        <td className="px-3 py-1.5 text-zinc-400 whitespace-nowrap">{fmtTime(p.loggedAt)}</td>
                        <td className="px-3 py-1.5 text-zinc-100 font-semibold">{p.ticker}</td>
                        <td className="px-3 py-1.5 text-zinc-300">{p.source || 'SCANNER'} · {p.direction}</td>
                        <td className="px-3 py-1.5 text-right text-zinc-300">{p.entryPrice ? fmtUsd(p.entryPrice, 2) : '—'}</td>
                        <td className="px-3 py-1.5 text-right text-zinc-300">
                          {p.predictedWinProbPct != null ? `${fmtNum(p.predictedWinProbPct, 1)}%` : '—'}
                        </td>
                        <td className={`px-3 py-1.5 ${p.status === 'OPEN' ? 'text-amber-300' : 'text-emerald-300'}`}>{p.status}</td>
                        <td className={`px-3 py-1.5 text-right ${(p.realizedReturnPct ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                          {p.realizedReturnPct != null ? fmtPct(p.realizedReturnPct, 2) : '—'}
                        </td>
                        <td className="px-3 py-1.5 text-zinc-400 font-sans truncate max-w-xs">
                          {p.decisionReason || p.setupType || '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
