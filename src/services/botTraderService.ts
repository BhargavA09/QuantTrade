import { defaultApiClient } from './api/client';
import type { MarketRegimeSnapshot } from './api/marketWideScannerService';

export interface BrainHurstResult {
  hurst: number | null;
  regime: 'MEAN_REVERTING' | 'TRENDING' | 'RANDOM_WALK' | 'INSUFFICIENT_DATA' | string;
  interpretation: string;
  lags_used: number;
}

export interface BrainAdfResult {
  test_statistic: number | null;
  critical_values: Record<string, number>;
  sample_size: number;
  lags: number;
  gamma?: number;
  se_gamma?: number;
  is_stationary_5pct: boolean;
  is_stationary_10pct: boolean;
  verdict: string;
  approx_p_bucket: string;
}

export interface BrainForecasterResult {
  model: string;
  status: string;
  split_method?: string;
  sample_count: number;
  train_size: number;
  test_size: number;
  test_start_date?: string;
  test_end_date?: string;
  hit_rate: number | null;
  baseline_up_rate: number | null;
  confusion_matrix: {
    ut: number;
    uf: number;
    df: number;
    dt: number;
  };
  prob_up_next: number | null;
  prob_down_next?: number | null;
  predicted_direction: 'UP' | 'DOWN' | 'NEUTRAL' | string;
  feature_names: string[];
  coefficients: Record<string, number> | number[];
  intercept?: number;
}

export interface BrainRiskMetrics {
  annualized_return_pct: number;
  annualized_vol_pct: number;
  sharpe: number;
  sortino: number;
  calmar: number;
  kelly_fraction: number;
  half_kelly_fraction: number;
  var_95_dollar: number;
  var_99_dollar: number;
  var_95_pct: number;
  var_99_pct: number;
  max_drawdown_pct: number;
  max_drawdown_duration: number;
  current_drawdown_pct: number;
}

export interface BrainDiagnosticsResponse {
  symbol: string;
  exchange?: string;
  currency?: string;
  latest_price: number;
  last_bar_close?: number;
  as_of: string;
  bar_count: number;
  cleaned_count: number;
  cached?: boolean;
  source: string;
  indicators: {
    sma20: number | null;
    sma50: number | null;
    zscore20: number | null;
    atr14: number | null;
    atr14_pct: number | null;
  };
  hurst: BrainHurstResult;
  adf: BrainAdfResult;
  forecaster: BrainForecasterResult;
  risk: BrainRiskMetrics;
  recommended_strategy: string;
  error?: string;
}

export interface PairsTestPoint {
  date: string;
  priceA: number;
  priceB: number;
  spread: number;
  zScore: number;
}

export interface PairsTestResponse {
  symbolA: string;
  symbolB: string;
  common_observations: number;
  hedge_ratio: number;
  intercept: number;
  correlation: number;
  r_squared: number;
  spread_mean: number;
  spread_std: number;
  latest_spread: number;
  latest_zscore: number;
  half_life_days: number | null;
  cointegrated_5pct: boolean;
  signal_hint: string;
  adf: BrainAdfResult;
  hurst: BrainHurstResult;
  series: PairsTestPoint[];
  source: string;
  error?: string;
}

export interface BrainFactorPerf {
  trades?: number;
  wins?: number;
  losses?: number;
  total_pnl?: number;
  win_rate?: number;
  sharpe?: number;
  alpha_contribution?: number;
}

export interface BrainTradeAutopsy {
  id: string;
  timestamp: string;
  ticker: string;
  direction: string;
  strategy: string;
  factor: string;
  is_win: boolean;
  pnl: number;
  pnl_pct: number;
  r_multiple: number;
  exit_reason: string;
  weight_before: number;
  weight_after: number;
  weight_delta: number;
  lesson: string;
}

export interface BrainProfileResponse {
  weights: Record<string, number>;
  core_weights: Record<string, number>;
  factor_performance: Record<string, BrainFactorPerf>;
  trade_autopsies: BrainTradeAutopsy[];
  cumulative_accuracy: number;
  current_loss: number;
  total_epochs_trained: number;
  auto_learning_enabled: boolean;
  engine_status: string;
  last_learning_time: string;
  last_trade_win_rate: number;
}

export interface BotStrategyInfo {
  id: string;
  name: string;
  description: string;
}

export interface BotConfig {
  watchlist: string[];
  strategyId: string;
  executionMode: 'SIMULATION_PAPER_ONLY' | string;
  pollIntervalSec: number;
  initialCapital: number;
  cash: number;
  maxPositionPct: number;
  maxOpenPositions: number;
  dailyLossLimitPct: number;
  stopAtrMult: number;
  takeProfitAtrMult: number;
  slippageBps: number;
  allowShort: boolean;
  totalCommissions: number;
  totalSlippage: number;
  realizedPnl: number;
  killSwitchTriggered: boolean;
  killSwitchReason: string;
  dayStartDate: string;
  dayStartEquity: number;
  autoLearningFeedback: boolean;
  autoScanUniverse?: boolean;
  autoScanExcludePopular?: boolean;
  partialTpEnabled?: boolean;
  tp1AtrMult?: number;
  trailingStopEnabled?: boolean;
  sessionGuardEnabled?: boolean;
  eodFlattenEnabled?: boolean;
  regimeFilterEnabled?: boolean;
  maxPositionsPerSector?: number;
  catalystVetoEnabled?: boolean;
}

export interface BotCycleDiagnostic {
  symbol: string;
  price: number | null;
  currentQty?: number;
  signal: string;
  score: number | null;
  threshold: number | null;
  probUpNext: number | null;
  calibrationStatus: string;
  sampleCount: number;
  conditionsFired: string[];
  gatesBlocked: string[];
  action: 'ENTRY' | 'EXIT' | 'HOLD' | 'BLOCKED' | 'DATA_ERROR' | string;
  reason: string;
}

export interface BotAiConditions {
  title: string;
  dataMode: string;
  disclaimer: string;
  triggers: Array<{ name: string; rule: string; activeValue: string }>;
  activeWeights: Record<string, number>;
  dataUsed: string[];
  cannotDo: string[];
}

export interface BotPortfolioTotals {
  initialCapital: number;
  cash: number;
  marketValue: number;
  equity: number;
  unrealizedPnl: number;
  realizedPnl: number;
  totalReturnPct: number;
  totalCommissions: number;
  totalSlippage: number;
}

export interface BotMetrics {
  sharpe: number;
  sortino: number;
  calmar: number;
  maxDrawdownPct: number;
  maxDrawdownDuration: number;
  dailyVar95: number;
  closedTradeCount: number;
  winRatePct: number;
  profitFactor: number;
}

export interface BotPosition {
  symbol: string;
  side: 'LONG' | 'SHORT' | string;
  quantity: number;
  entryPrice: number;
  currentPrice: number;
  stopLoss: number | null;
  takeProfit: number | null;
  tp1Price?: number | null;
  tp1Hit?: boolean;
  highWaterMark?: number | null;
  sector?: string;
  strategyId: string;
  entryTime: string;
  commissionPaid: number;
  unrealizedPnl: number;
  unrealizedPnlPct: number;
}

export interface BotEventRecord {
  id: string;
  type: 'MARKET' | 'SIGNAL' | 'ORDER' | 'FILL' | string;
  timestamp: string;
  symbol: string;
  summary: string;
  signalType?: string;
  direction?: string;
  strength?: number;
  price?: number;
  regime?: string;
  reason?: string;
  payload?: Record<string, unknown>;
}

export interface BotEquityPoint {
  timestamp: string;
  equity: number;
  cash: number;
  drawdownPct?: number;
  drawdown_pct?: number;
}

export interface BotClosedTrade {
  id: string;
  ticker: string;
  tradeType: string;
  entryPrice: number;
  exitPrice: number;
  quantity: number;
  entryTime: string;
  exitTime: string;
  pnl: number;
  pnlPct: number;
  isWin: boolean;
  strategyUsed: string;
  exitReason: string;
  mistakeAnalyzed?: boolean;
  mistakeNote?: string;
}

export interface BotStatusResponse {
  success: boolean;
  error?: string;
  running: boolean;
  executionMode: 'SIMULATION_PAPER_ONLY' | string;
  modeLabel?: string;
  brokerConnected?: boolean;
  noBrokerNotice?: string;
  killSwitchTriggered: boolean;
  killSwitchLocked?: boolean;
  killSwitchReason: string;
  tickCount: number;
  lastTickAt: string | null;
  lastError: string | null;
  dataErrors: Record<string, string>;
  config: BotConfig & { orderCooldownSec?: number; maxSpreadPct?: number };
  strategies: BotStrategyInfo[];
  portfolio: BotPortfolioTotals;
  metrics: BotMetrics & { avgWinUsd?: number; avgLossUsd?: number; expectancyUsd?: number };
  safetyRails?: {
    orderCooldownSec: number;
    maxSpreadPct: number;
    dailyLossLimitPct: number;
    killSwitchLocked: boolean;
  };
  aiConditions?: BotAiConditions;
  lastCycleDiagnostics?: BotCycleDiagnostic[];
  positions: BotPosition[];
  latestSignals: BotEventRecord[];
  equityCurve: BotEquityPoint[];
  recentClosedTrades: BotClosedTrade[];
  marketRegime?: MarketRegimeSnapshot;
}

export interface BotHistoryResponse {
  success: boolean;
  events: BotEventRecord[];
  orders: Array<Record<string, unknown>>;
  fills: Array<Record<string, unknown>>;
  closedTrades: BotClosedTrade[];
}

export interface BotTickResponse {
  success: boolean;
  modeLabel?: string;
  tickNumber?: number;
  timestamp?: string;
  symbolsChecked?: number;
  signalsGenerated?: number;
  ordersSubmitted?: number;
  fillsExecuted?: number;
  closedTrades?: BotClosedTrade[] | number;
  cycleDiagnostics?: BotCycleDiagnostic[];
  killSwitchTriggered?: boolean;
  dataErrors?: Record<string, string>;
  error?: string;
  status?: BotStatusResponse;
}

export interface BotBacktestResponse {
  success: boolean;
  dataMode?: string;
  modeLabel?: string;
  executionRule?: string;
  source?: string;
  interval?: string;
  dateFrom?: string;
  dateTo?: string;
  adjustedNote?: string;
  survivorshipNote?: string;
  corporateActionNote?: string;
  riskFreeRatePct?: number;
  periodsPerYear?: number;
  commissionModel?: string;
  slippageBps?: number;
  spreadBpsAvg?: number;
  buyHoldCostBasis?: string;
  buyHoldFinalEquity?: number;
  totalSpreadCost?: number;
  dataQualityWarnings?: string[];
  error?: string;
  symbol?: string;
  strategyId?: string;
  range?: string;
  barsProcessed?: number;
  initialCapital?: number;
  finalEquity?: number;
  totalReturnPct?: number;
  buyHoldReturnPct?: number;
  sharpe?: number;
  sortino?: number;
  calmar?: number;
  maxDrawdownPct?: number;
  maxDrawdownDurationBars?: number;
  tradeCount?: number;
  winRatePct?: number;
  profitFactor?: number;
  totalCommissions?: number;
  totalSlippage?: number;
  equityCurve?: Array<{ date: string; equity: number; drawdownPct?: number; benchmarkEquity?: number }>;
  trades?: Array<{
    entryTime?: string;
    exitTime?: string;
    entryDate?: string;
    exitDate?: string;
    side?: string;
    quantity?: number;
    entryPrice?: number;
    exitPrice?: number;
    pnl?: number;
    pnlPct?: number;
    exitReason?: string;
    reason?: string;
  }>;
}

export interface PredictionLogSummary {
  success?: boolean;
  disclaimer?: string;
  totalLogged: number;
  openCount: number;
  resolvedCount: number;
  updatedCount?: number;
  newlyResolvedCount?: number;
  whatModelLearned?: string;
  overall?: {
    samples: number;
    wins: number;
    losses: number;
    winRatePct: number | null;
    avgReturnPct: number | null;
    brierScore: number | null;
    logLoss?: number | null;
    ece?: number | null;
    calibrationStatus?: string;
  };
  calibrationHistory?: Array<{
    timestamp: string;
    resolvedCount: number;
    openCount: number;
    brierScore: number | null;
    ece: number | null;
    logLoss: number | null;
    winRatePct: number | null;
    calibrationStatus: string;
  }>;
  recentOutcomes?: Array<{
    id: string;
    source?: string;
    ticker: string;
    direction: string;
    setupType: string;
    status: string;
    entryPrice: number;
    stopPrice: number;
    tp1Price: number;
    predictedWinProbPct: number;
    realizedReturnPct: number | null;
    decisionAction?: string;
    decisionReason?: string;
    loggedAt?: string;
  }>;
}

export async function getBrainProfile(): Promise<BrainProfileResponse> {
  return defaultApiClient.fetchWithRetry<BrainProfileResponse>('/api/brain/profile', {
    maxRetries: 1,
    timeoutMs: 12000,
  });
}

export async function getBrainDiagnostics(
  ticker: string,
  range = '1y',
  portfolioValue = 100000
): Promise<BrainDiagnosticsResponse> {
  const params = new URLSearchParams({
    ticker: ticker.trim().toUpperCase(),
    range,
    portfolioValue: String(portfolioValue),
  });
  return defaultApiClient.fetchWithRetry<BrainDiagnosticsResponse>(
    `/api/brain/diagnostics?${params.toString()}`,
    { maxRetries: 1, timeoutMs: 18000 }
  );
}

export async function runPairsTest(payload: {
  symbolA: string;
  symbolB: string;
  range?: string;
  zWindow?: number;
}): Promise<PairsTestResponse> {
  return defaultApiClient.post<PairsTestResponse>('/api/brain/pairs-test', payload, {
    maxRetries: 1,
    timeoutMs: 18000,
  });
}

export async function recordBrainAutopsy(trade: Record<string, unknown>) {
  return defaultApiClient.post<{
    success: boolean;
    autopsy?: BrainTradeAutopsy;
    weights?: Record<string, number>;
    factor_performance?: Record<string, BrainFactorPerf>;
  }>('/api/brain/autopsy', trade, { maxRetries: 1, timeoutMs: 12000 });
}

export async function getBotStatus(): Promise<BotStatusResponse> {
  return defaultApiClient.fetchWithRetry<BotStatusResponse>('/api/bot/status', {
    maxRetries: 1,
    timeoutMs: 12000,
    skipCache: true,
  });
}

export async function getBotHistory(limit = 100, type = 'ALL'): Promise<BotHistoryResponse> {
  const params = new URLSearchParams({ limit: String(limit), type });
  return defaultApiClient.fetchWithRetry<BotHistoryResponse>(
    `/api/bot/history?${params.toString()}`,
    { maxRetries: 1, timeoutMs: 12000, skipCache: true }
  );
}

export async function startBot(
  resetKillSwitch = false
): Promise<{ success: boolean; error?: string; killSwitchLocked?: boolean; status?: BotStatusResponse }> {
  return defaultApiClient.post('/api/bot/start', { resetKillSwitch }, { maxRetries: 1, timeoutMs: 12000 });
}

export async function resetBotKillSwitch(): Promise<{ success: boolean; error?: string; status?: BotStatusResponse }> {
  return defaultApiClient.post('/api/bot/reset-kill-switch', {}, { maxRetries: 1, timeoutMs: 12000 });
}

export async function stopBot(): Promise<{ success: boolean; error?: string; status?: BotStatusResponse }> {
  return defaultApiClient.post('/api/bot/stop', {}, { maxRetries: 1, timeoutMs: 12000 });
}

export async function runBotTick(forceRefresh = true): Promise<BotTickResponse> {
  return defaultApiClient.post<BotTickResponse>(
    '/api/bot/tick',
    { forceRefresh },
    { maxRetries: 1, timeoutMs: 18000 }
  );
}

export async function updateBotConfig(
  patch: Partial<BotConfig>
): Promise<{ success: boolean; error?: string; status?: BotStatusResponse }> {
  return defaultApiClient.post('/api/bot/config', patch, { maxRetries: 1, timeoutMs: 12000 });
}

export async function submitBotOrder(payload: {
  symbol: string;
  direction: 'BUY' | 'SELL';
  quantity: number;
  orderType?: 'MKT' | 'LMT';
  limitPrice?: number;
  strategyId?: string;
}): Promise<{ success: boolean; error?: string; status?: BotStatusResponse }> {
  return defaultApiClient.post('/api/bot/order', payload, { maxRetries: 1, timeoutMs: 15000 });
}

export async function closeBotPosition(
  symbol: string,
  reason = 'MANUAL_CLOSE'
): Promise<{ success: boolean; error?: string; status?: BotStatusResponse }> {
  return defaultApiClient.post('/api/bot/close', { symbol, reason }, { maxRetries: 1, timeoutMs: 15000 });
}

export async function flattenBotPositions(
  reason = 'MANUAL_FLATTEN'
): Promise<{ success: boolean; error?: string; status?: BotStatusResponse }> {
  return defaultApiClient.post('/api/bot/flatten', { reason }, { maxRetries: 1, timeoutMs: 15000 });
}

export async function resetBotPaperAccount(
  initialCapital = 100000
): Promise<{ success: boolean; error?: string; status?: BotStatusResponse }> {
  return defaultApiClient.post('/api/bot/reset', { initialCapital }, { maxRetries: 1, timeoutMs: 15000 });
}

export async function runBotBacktest(payload: {
  symbol: string;
  strategyId: string;
  range?: string;
  initialCapital?: number;
  slippageBps?: number;
}): Promise<BotBacktestResponse> {
  return defaultApiClient.post<BotBacktestResponse>('/api/bot/backtest', payload, {
    maxRetries: 1,
    timeoutMs: 18000,
  });
}

export async function autoScanBotWatchlist(payload?: {
  maxSymbols?: number;
  excludePopular?: boolean;
  forceRefresh?: boolean;
  symbols?: string[];
}): Promise<{
  success: boolean;
  symbols?: string[];
  scanMeta?: Record<string, unknown>;
  error?: string;
  status?: BotStatusResponse;
}> {
  return defaultApiClient.post('/api/bot/auto-scan-watchlist', payload || {}, {
    maxRetries: 1,
    timeoutMs: 22000,
  });
}

export async function getPredictionLog(): Promise<PredictionLogSummary> {
  return defaultApiClient.fetchWithRetry<PredictionLogSummary>('/api/predictions/log', {
    maxRetries: 1,
    timeoutMs: 12000,
    skipCache: true,
  });
}

export async function evaluatePredictionLog(maxSymbols = 20): Promise<PredictionLogSummary> {
  return defaultApiClient.post<PredictionLogSummary>(
    '/api/predictions/evaluate',
    { maxSymbols },
    { maxRetries: 1, timeoutMs: 25000 }
  );
}

