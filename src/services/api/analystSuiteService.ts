export interface AiEngineMeta {
  configured: boolean;
  model: string | null;
  status: 'ok' | 'unavailable' | 'error';
  message?: string;
}

export interface SecFilingItem {
  form: string;
  filingDate: string;
  reportDate: string;
  accessionNumber: string;
  primaryDocument: string;
  description: string;
  secUrl: string;
}

export interface EarningsContextResult {
  success: boolean;
  ticker: string;
  spotPrice: number | null;
  companyName: string;
  fundamentals: {
    revenue: number | null;
    revenueGrowthPct: number | null;
    netIncome: number | null;
    eps: number | null;
    grossMargin: number | null;
    operatingMargin: number | null;
    profitMargin: number | null;
    freeCashFlow: number | null;
    filingDate: string | null;
    dataSource: string | null;
  };
  recentFilings: SecFilingItem[];
  recentNews: { title: string; publisher: string; publishedAt: string; link: string }[];
}

export interface LoughranMcDonaldMetrics {
  wordCount: number;
  positiveCount: number;
  negativeCount: number;
  uncertaintyCount: number;
  litigiousCount: number;
  hedgingCount: number;
  convictionCount: number;
  netToneScore: number;
  uncertaintyPer1k: number;
  hedgingToConvictionRatio: number;
}

export interface EarningsAnalysisResult {
  success: boolean;
  error?: string;
  ticker: string;
  quarterLabel: string;
  stance: string;
  hasQaSplit: boolean;
  fullMetrics: LoughranMcDonaldMetrics;
  preparedMetrics: LoughranMcDonaldMetrics;
  qaMetrics: LoughranMcDonaldMetrics | null;
  qaPreparedToneDelta: number | null;
  qaPreparedHedgeDelta: number | null;
  pillars: { pillar: string; positiveHits: number; negativeHits: number; score: number }[];
  sentenceHighlights: { sentenceIndex: number; polarity: string; isGuidance: boolean; salience: number; text: string }[];
  methodology: string;
  aiSynthesis?: {
    executiveVerdict: string;
    toneShiftAssessment: string;
    guidanceShifts: string[];
    bullSignals: string[];
    bearRedFlags: string[];
    qaEvasivenessFlags: string[];
  } | null;
  aiEngine?: AiEngineMeta;
}

export interface PortfolioHoldingInput {
  ticker: string;
  shares?: number;
  marketValue?: number;
}

export interface RebalanceTradeRow {
  ticker: string;
  livePrice: number;
  currentShares: number;
  targetShares: number;
  deltaShares: number;
  currentValue: number;
  targetValue: number;
  deltaNotional: number;
  currentWeightPct: number;
  targetWeightPct: number;
  weightDeltaPct: number;
  action: 'BUY' | 'SELL' | 'HOLD';
  estCostUsd: number;
  assetBeta: number;
  assetVolPct: number;
}

export interface PortfolioRiskSnapshot {
  expectedReturnPct: number;
  annualVolPct: number;
  sharpeRatio: number;
  portfolioBeta: number;
  trackingErrorPct: number;
  effectiveN: number;
  dailyVar95Pct: number;
  dailyVar95Usd: number;
}

export interface PortfolioRebalanceResult {
  success: boolean;
  error?: string;
  isRealMarketData: boolean;
  dataSource: string;
  benchmark: string;
  benchmarkPrice: number;
  totalPortfolioValue: number;
  targetCashUsd: number;
  targetCashPct: number;
  turnoverPct: number;
  estimatedTotalFrictionUsd: number;
  parsedConstraints: {
    maxWeightPct: number;
    minWeightPct: number;
    maxBeta: number | null;
    targetCashPct: number;
    maxTurnoverPct: number;
    objective: string;
    benchmark: string;
    excludeTickers: string[];
    recognizedRules: string[];
  };
  constraintAudit: { rule: string; realized: string; status: string }[];
  preTradeAnalytics: PortfolioRiskSnapshot;
  postTradeAnalytics: PortfolioRiskSnapshot;
  trades: RebalanceTradeRow[];
  aiInterpretation?: string | null;
  aiEngine?: AiEngineMeta;
}

export interface XbrlForensicRatios {
  ticker: string;
  beneishMScore: number | null;
  beneishThreshold: number;
  sloanAccrualPct: number | null;
  altmanZScore: number | null;
  cashConversionPct: number | null;
  components: {
    dsri: number | null;
    gmi: number | null;
    aqi: number | null;
    sgi: number | null;
    depi: number | null;
    sgai: number | null;
    lvgi: number | null;
    tata: number | null;
  };
  xbrlRiskFlags: string[];
  dataSource: string;
}

export interface SecFilingsListResult {
  success: boolean;
  ticker: string;
  hasSecFilings: boolean;
  cik: string | null;
  entityName: string;
  sicDescription?: string | null;
  filings: SecFilingItem[];
  xbrlForensics: XbrlForensicRatios | null;
  message?: string;
}

export interface FraudAnalysisResult {
  success: boolean;
  error?: string;
  ticker: string;
  filingLabel: string;
  forensicRiskScore: number;
  riskTier: string;
  readabilityFogIndex: number;
  loughranMcDonald: LoughranMcDonaldMetrics;
  categoryBreakdown: { category: string; matches: number }[];
  flaggedFindings: {
    category: string;
    severity: 'HIGH' | 'MEDIUM' | 'WATCH';
    excerpt: string;
    rationale: string;
  }[];
  xbrlForensics: XbrlForensicRatios | null;
  methodology: string;
  aiAudit?: {
    forensicAssessment: string;
    earningsQualityVerdict: string;
    topRedFlags: {
      title: string;
      severity: string;
      accountingMechanism: string;
      evidenceQuote: string;
    }[];
    shortSellerDiligenceQuestions: string[];
  } | null;
  aiEngine?: AiEngineMeta;
}

async function apiGet<T>(url: string, params?: Record<string, string>): Promise<T> {
  const qs = params ? `?${new URLSearchParams(params).toString()}` : '';
  const res = await fetch(`${url}${qs}`);
  const payload = await res.json();
  if (!res.ok) {
    throw new Error(payload?.error || `Request failed (${res.status})`);
  }
  return payload as T;
}

async function apiPost<T>(url: string, body: unknown): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const payload = await res.json();
  if (!res.ok) {
    throw new Error(payload?.error || `Request failed (${res.status})`);
  }
  return payload as T;
}

export async function fetchAnalystStatus(): Promise<{ success: boolean; gemini: AiEngineMeta }> {
  return apiGet('/api/analyst/status');
}

export async function fetchEarningsContext(ticker: string): Promise<EarningsContextResult> {
  return apiGet('/api/analyst/earnings-context', { ticker });
}

export async function analyzeEarningsCall(params: {
  ticker: string;
  transcriptText: string;
  quarterLabel: string;
}): Promise<EarningsAnalysisResult> {
  return apiPost('/api/analyst/earnings-analyze', params);
}

export async function rebalancePortfolio(params: {
  holdings: PortfolioHoldingInput[];
  constraintsText: string;
  benchmark: string;
}): Promise<PortfolioRebalanceResult> {
  return apiPost('/api/analyst/portfolio-rebalance', params);
}

export async function fetchSecFilingsList(ticker: string): Promise<SecFilingsListResult> {
  return apiGet('/api/analyst/sec-filings', { ticker });
}

export async function fetchSecFilingMdaText(params: {
  ticker: string;
  accession: string;
  doc: string;
}): Promise<{
  success: boolean;
  ticker: string;
  sectionExtracted: string;
  charCount: number;
  secUrl: string;
  text: string;
}> {
  return apiGet('/api/analyst/fetch-filing-text', {
    ticker: params.ticker,
    accession: params.accession,
    doc: params.doc,
  });
}

export async function analyzeMdaFraud(params: {
  ticker: string;
  mdaText: string;
  filingLabel: string;
}): Promise<FraudAnalysisResult> {
  return apiPost('/api/analyst/fraud-analyze', params);
}
