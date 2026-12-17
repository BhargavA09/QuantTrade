import React, { useState, useEffect, useCallback } from 'react';
import {
  FileSearch,
  MessageSquareText,
  Scale,
  Search,
  RefreshCw,
  Plus,
  Trash2,
  Download,
  AlertTriangle,
  CheckCircle2,
  FileText,
  ArrowRight,
  ExternalLink,
} from 'lucide-react';
import {
  ResponsiveContainer,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  Cell,
} from 'recharts';
import {
  AiEngineMeta,
  EarningsAnalysisResult,
  EarningsContextResult,
  FraudAnalysisResult,
  PortfolioHoldingInput,
  PortfolioRebalanceResult,
  SecFilingsListResult,
  analyzeEarningsCall,
  analyzeMdaFraud,
  fetchAnalystStatus,
  fetchEarningsContext,
  fetchSecFilingMdaText,
  fetchSecFilingsList,
  rebalancePortfolio,
} from '../../services/api/analystSuiteService';
import { quantTraderBrain } from '../../services/QuantTraderBrain';
import { cn } from '../../utils/cn';

interface AnalystSuiteWorkspaceProps {
  selectedTicker: string;
  onSelectTicker: (ticker: string) => void;
  onNavigateToQuant?: () => void;
}

type AnalystModuleTab = 'earnings' | 'rebalancer' | 'fraud';

const DEFAULT_REBALANCE_HOLDINGS: PortfolioHoldingInput[] = [
  { ticker: 'NVDA', marketValue: 38000 },
  { ticker: 'AAPL', marketValue: 22000 },
  { ticker: 'MSFT', marketValue: 20000 },
  { ticker: 'TSLA', marketValue: 12000 },
  { ticker: 'SPY', marketValue: 8000 },
];

const REBALANCE_PRESETS = [
  {
    label: 'Cap Single Stock 20% + Beta <= 1.05',
    prompt: 'Cap any single position at 20%, keep portfolio beta under 1.05, keep 10% cash, and minimize tracking error vs SPY.',
  },
  {
    label: 'Defensive Macro + 15% TLT / 10% GLD',
    prompt: 'Reduce NVDA by half, exclude TSLA, hold at least 15% in TLT and 10% in GLD, and minimize portfolio variance.',
  },
  {
    label: 'Institutional Risk Parity',
    prompt: 'Rebalance to risk parity with 25% max single position cap and keep turnover under 45%.',
  },
];

// Historical educational benchmark case study (Wirecard 2019/2020 forensic audit pattern) for testing MD&A short-seller heuristics
const WIRECARD_FORENSIC_CASE_EXCERPT = `Management Discussion and Analysis — Illustrative Forensic Benchmark (Wirecard Case Pattern):
During the fiscal year, consolidated revenues expanded materially through third-party acquiring partners in Asia-Pacific where gross processing volumes are settled into dedicated escrow and trustee accounts managed by independent escrow agents across Singapore and the Philippines. Because cash balances held in fiduciary trustee accounts represent third-party acquiring settlement reserves, management classified EUR 1.9 billion as cash and cash equivalents on the consolidated balance sheet.
In the fourth quarter, the external auditor raised a scope limitation pending confirmation of certain trustee account balances and third-party acquirer side letters, leading to a delayed filing of the annual financial statements. Certain intangible assets and capitalized software development expenditures had their useful lives extended following a change in accounting estimate, while Adjusted EBITDA excluded recurring integration and legal inquiry expenses. Management continues to evaluate inquiries from regulatory authorities and short-seller allegations regarding round-trip merchant cash advances and related-party affiliate receivables.`;

const SAMPLE_EARNINGS_CALL_BENCHMARK = `Prepared Remarks:
Good afternoon and thank you for joining our quarterly earnings call. We delivered record revenue driven by accelerating enterprise adoption, disciplined operating leverage, and strong free cash flow conversion. Gross margin expanded 180 basis points year over year on favorable product mix and supply-chain efficiency. We are raising our full-year capital return authorization and remain confident in our multi-year demand pipeline and backlog visibility.

Question-and-Answer Session:
Operator: Our first question comes from Equity Research regarding next quarter margin cadence and macro uncertainty.
CEO: Well, while customer demand remains constructive, lead times may vary and gross margins could face modest near-term pressure as new capacity ramps. We anticipate some variability depending on customer timing and regulatory approvals, so we are maintaining a cautious, preliminary view on second-half pricing.`;

export const AnalystSuiteWorkspace: React.FC<AnalystSuiteWorkspaceProps> = ({
  selectedTicker,
  onSelectTicker,
  onNavigateToQuant,
}) => {
  const [activeModule, setActiveModule] = useState<AnalystModuleTab>('earnings');
  const [tickerInput, setTickerInput] = useState<string>(selectedTicker);
  const [aiMeta, setAiMeta] = useState<AiEngineMeta | null>(null);

  // --------------------------------------------------------------------------
  // MODULE 1: EARNINGS CALL ANALYZER STATE
  // --------------------------------------------------------------------------
  const [earningsCtx, setEarningsCtx] = useState<EarningsContextResult | null>(null);
  const [ctxLoading, setCtxLoading] = useState<boolean>(false);
  const [quarterLabel, setQuarterLabel] = useState<string>('Latest Quarter');
  const [transcriptText, setTranscriptText] = useState<string>('');
  const [earningsResult, setEarningsResult] = useState<EarningsAnalysisResult | null>(null);
  const [earningsLoading, setEarningsLoading] = useState<boolean>(false);
  const [earningsError, setEarningsError] = useState<string | null>(null);

  // --------------------------------------------------------------------------
  // MODULE 2: PORTFOLIO REBALANCER STATE
  // --------------------------------------------------------------------------
  const [holdings, setHoldings] = useState<PortfolioHoldingInput[]>(DEFAULT_REBALANCE_HOLDINGS);
  const [newTicker, setNewTicker] = useState<string>('');
  const [newValue, setNewValue] = useState<string>('10000');
  const [benchmark, setBenchmark] = useState<string>('SPY');
  const [constraintsText, setConstraintsText] = useState<string>(REBALANCE_PRESETS[0].prompt);
  const [rebalanceResult, setRebalanceResult] = useState<PortfolioRebalanceResult | null>(null);
  const [rebalanceLoading, setRebalanceLoading] = useState<boolean>(false);
  const [rebalanceError, setRebalanceError] = useState<string | null>(null);

  // --------------------------------------------------------------------------
  // MODULE 3: MD&A FRAUD DETECTOR STATE
  // --------------------------------------------------------------------------
  const [secFilings, setSecFilings] = useState<SecFilingsListResult | null>(null);
  const [filingsLoading, setFilingsLoading] = useState<boolean>(false);
  const [mdaTicker, setMdaTicker] = useState<string>(selectedTicker);
  const [filingLabel, setFilingLabel] = useState<string>('SEC EDGAR 10-K / 10-Q MD&A');
  const [mdaText, setMdaText] = useState<string>('');
  const [fetchingFilingText, setFetchingFilingText] = useState<boolean>(false);
  const [fraudResult, setFraudResult] = useState<FraudAnalysisResult | null>(null);
  const [fraudLoading, setFraudLoading] = useState<boolean>(false);
  const [fraudError, setFraudError] = useState<string | null>(null);

  useEffect(() => {
    setTickerInput(selectedTicker);
    setMdaTicker(selectedTicker);
  }, [selectedTicker]);

  useEffect(() => {
    fetchAnalystStatus()
      .then((res) => setAiMeta(res.gemini))
      .catch(() => setAiMeta(null));
  }, []);

  const loadEarningsCtx = useCallback(async () => {
    setCtxLoading(true);
    try {
      const ctx = await fetchEarningsContext(selectedTicker);
      setEarningsCtx(ctx);
    } catch {
      setEarningsCtx(null);
    } finally {
      setCtxLoading(false);
    }
  }, [selectedTicker]);

  const loadSecFilings = useCallback(async () => {
    setFilingsLoading(true);
    try {
      const res = await fetchSecFilingsList(selectedTicker);
      setSecFilings(res);
    } catch {
      setSecFilings(null);
    } finally {
      setFilingsLoading(false);
    }
  }, [selectedTicker]);

  useEffect(() => {
    if (activeModule === 'earnings') loadEarningsCtx();
    if (activeModule === 'fraud') loadSecFilings();
  }, [activeModule, loadEarningsCtx, loadSecFilings]);

  const handleTickerSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const clean = tickerInput.trim().toUpperCase();
    if (clean) onSelectTicker(clean);
  };

  // Module 1 Handlers
  const handleLoadFilingIntoEarnings = async (accession: string, doc: string, form: string, date: string) => {
    setEarningsError(null);
    setEarningsLoading(true);
    try {
      const res = await fetchSecFilingMdaText({ ticker: selectedTicker, accession, doc });
      setTranscriptText(res.text);
      setQuarterLabel(`${form} (${date})`);
      const analyzed = await analyzeEarningsCall({
        ticker: selectedTicker,
        transcriptText: res.text,
        quarterLabel: `${form} (${date})`,
      });
      setEarningsResult(analyzed);
      if (analyzed.aiEngine) setAiMeta(analyzed.aiEngine);
    } catch (e: any) {
      setEarningsError(e?.response?.data?.error || e?.message || 'Unable to load SEC filing text.');
    } finally {
      setEarningsLoading(false);
    }
  };

  const handleRunEarningsAnalysis = async () => {
    setEarningsError(null);
    setEarningsLoading(true);
    try {
      const res = await analyzeEarningsCall({
        ticker: selectedTicker,
        transcriptText,
        quarterLabel,
      });
      setEarningsResult(res);
      if (res.aiEngine) setAiMeta(res.aiEngine);
    } catch (e: any) {
      setEarningsError(e?.response?.data?.error || e?.message || 'Earnings sentiment scoring failed.');
    } finally {
      setEarningsLoading(false);
    }
  };

  // Module 2 Handlers
  const handleImportActiveLedger = () => {
    const active = quantTraderBrain.getState().activeTrades;
    if (!active || active.length < 2) {
      setRebalanceError('Active SQLite trade ledger currently has fewer than 2 open positions; edit holdings directly below.');
      return;
    }
    const grouped = new Map<string, number>();
    active.forEach((t) => {
      const val = Math.abs((t.quantity || 0) * (t.currentPrice || t.entryPrice || 0));
      if (val > 0) {
        grouped.set(t.ticker, (grouped.get(t.ticker) || 0) + val);
      }
    });
    const imported: PortfolioHoldingInput[] = Array.from(grouped.entries()).map(([ticker, marketValue]) => ({
      ticker,
      marketValue: Math.round(marketValue),
    }));
    if (imported.length >= 2) {
      setHoldings(imported);
      setRebalanceError(null);
    }
  };

  const handleAddHolding = (e: React.FormEvent) => {
    e.preventDefault();
    const sym = newTicker.trim().toUpperCase();
    const val = Number(newValue);
    if (!sym || !Number.isFinite(val) || val <= 0) return;
    if (holdings.some((h) => h.ticker === sym)) {
      setHoldings(holdings.map((h) => (h.ticker === sym ? { ...h, marketValue: val } : h)));
    } else {
      setHoldings([...holdings, { ticker: sym, marketValue: val }]);
    }
    setNewTicker('');
  };

  const handleRunRebalance = async () => {
    setRebalanceError(null);
    setRebalanceLoading(true);
    try {
      const res = await rebalancePortfolio({
        holdings,
        constraintsText,
        benchmark,
      });
      setRebalanceResult(res);
      if (res.aiEngine) setAiMeta(res.aiEngine);
    } catch (e: any) {
      setRebalanceError(e?.response?.data?.error || e?.message || 'Portfolio rebalance computation failed.');
    } finally {
      setRebalanceLoading(false);
    }
  };

  // Module 3 Handlers
  const handleFetchMdaAndScan = async (accession: string, doc: string, form: string, date: string) => {
    setFraudError(null);
    setFetchingFilingText(true);
    try {
      const fetched = await fetchSecFilingMdaText({ ticker: selectedTicker, accession, doc });
      const label = `${selectedTicker} ${form} (${date}) · ${fetched.sectionExtracted}`;
      setMdaTicker(selectedTicker);
      setFilingLabel(label);
      setMdaText(fetched.text);
      setFetchingFilingText(false);

      setFraudLoading(true);
      const scan = await analyzeMdaFraud({
        ticker: selectedTicker,
        mdaText: fetched.text,
        filingLabel: label,
      });
      setFraudResult(scan);
      if (scan.aiEngine) setAiMeta(scan.aiEngine);
    } catch (e: any) {
      setFraudError(e?.response?.data?.error || e?.message || 'Failed to extract SEC MD&A filing.');
    } finally {
      setFetchingFilingText(false);
      setFraudLoading(false);
    }
  };

  const handleRunFraudScan = async () => {
    setFraudError(null);
    setFraudLoading(true);
    try {
      const res = await analyzeMdaFraud({
        ticker: mdaTicker || selectedTicker,
        mdaText,
        filingLabel,
      });
      setFraudResult(res);
      if (res.aiEngine) setAiMeta(res.aiEngine);
    } catch (e: any) {
      setFraudError(e?.response?.data?.error || e?.message || 'MD&A forensic scan failed.');
    } finally {
      setFraudLoading(false);
    }
  };

  const handleLoadWirecardBenchmark = async () => {
    setMdaText(WIRECARD_FORENSIC_CASE_EXCERPT);
    setFilingLabel('Historical Forensic Benchmark (Wirecard Pattern Test)');
    setFraudError(null);
    setFraudLoading(true);
    try {
      const res = await analyzeMdaFraud({
        ticker: selectedTicker,
        mdaText: WIRECARD_FORENSIC_CASE_EXCERPT,
        filingLabel: 'Historical Forensic Benchmark (Wirecard Pattern Test)',
      });
      setFraudResult(res);
      if (res.aiEngine) setAiMeta(res.aiEngine);
    } catch (e: any) {
      setFraudError(e?.message || 'Failed to run benchmark scan.');
    } finally {
      setFraudLoading(false);
    }
  };

  const fmtBigUsd = (v: number | null | undefined) => {
    if (v === null || v === undefined || !Number.isFinite(v)) return '--';
    if (Math.abs(v) >= 1e9) return `$${(v / 1e9).toFixed(2)}B`;
    if (Math.abs(v) >= 1e6) return `$${(v / 1e6).toFixed(1)}M`;
    return `$${v.toLocaleString()}`;
  };

  return (
    <div className="space-y-6">
      {/* Unified Institutional Header Card */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
              Institutional AI Analyst Suite
            </h1>
            <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-400 font-mono tabular-nums">
              <span className="text-zinc-200 font-semibold">{selectedTicker}</span>
              <span aria-hidden="true">·</span>
              <span>SEC EDGAR XBRL &amp; Filings</span>
              <span aria-hidden="true">·</span>
              <span>Loughran-McDonald NLP</span>
              <span aria-hidden="true">·</span>
              <span className={aiMeta?.configured ? 'text-emerald-400' : 'text-amber-400'}>
                {aiMeta?.configured ? `Gemini (${aiMeta.model})` : 'Deterministic Quant Mode (Configure GEMINI_API_KEY in Settings > Secrets for LLM synthesis)'}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <form onSubmit={handleTickerSubmit} className="flex items-center gap-2">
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
              <button
                type="submit"
                className="px-3 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold transition-colors whitespace-nowrap shrink-0"
              >
                Load Ticker
              </button>
            </form>
            {onNavigateToQuant && (
              <button
                onClick={onNavigateToQuant}
                className="px-3 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 font-medium inline-flex items-center gap-1.5 whitespace-nowrap shrink-0"
              >
                <span>Quant Workbench</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* 3 Project Selector Tabs */}
        <div className="grid grid-cols-1 sm:inline-grid sm:grid-cols-3 gap-1 p-1 bg-zinc-950 border border-zinc-800 rounded-lg w-full sm:w-auto min-w-0">
          {[
            { id: 'earnings', label: '01. Earnings Call Analyzer', icon: MessageSquareText },
            { id: 'rebalancer', label: '02. Portfolio Rebalancer', icon: Scale },
            { id: 'fraud', label: '03. MD&A Fraud Detector', icon: FileSearch },
          ].map((tab) => {
            const Icon = tab.icon;
            return (
              <button
                key={tab.id}
                onClick={() => setActiveModule(tab.id as AnalystModuleTab)}
                className={cn(
                  'min-h-[38px] sm:min-h-0 px-3.5 py-2 rounded-md text-xs font-medium flex items-center justify-center sm:justify-start gap-2 transition-colors whitespace-nowrap',
                  activeModule === tab.id
                    ? 'bg-emerald-600 text-white'
                    : 'text-zinc-400 hover:text-zinc-200'
                )}
              >
                <Icon className="w-3.5 h-3.5 shrink-0" />
                <span className="truncate">{tab.label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* ====================================================================
          PROJECT 1: EARNINGS CALL ANALYZER
          ==================================================================== */}
      {activeModule === 'earnings' && (
        <div className="space-y-6">
          {/* SEC Quarterly Snapshot Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              { label: 'Company', value: earningsCtx?.companyName || selectedTicker, sub: earningsCtx?.spotPrice ? `Spot $${earningsCtx.spotPrice.toFixed(2)}` : 'Live quote' },
              { label: 'SEC Revenue', value: fmtBigUsd(earningsCtx?.fundamentals?.revenue), sub: earningsCtx?.fundamentals?.revenueGrowthPct != null ? `YoY ${earningsCtx.fundamentals.revenueGrowthPct.toFixed(1)}%` : 'Annual/TTM' },
              { label: 'Net Income', value: fmtBigUsd(earningsCtx?.fundamentals?.netIncome), sub: earningsCtx?.fundamentals?.eps != null ? `EPS $${earningsCtx.fundamentals.eps.toFixed(2)}` : 'GAAP' },
              { label: 'Gross Margin', value: earningsCtx?.fundamentals?.grossMargin != null ? `${earningsCtx.fundamentals.grossMargin.toFixed(1)}%` : '--', sub: `Op Margin ${earningsCtx?.fundamentals?.operatingMargin != null ? earningsCtx.fundamentals.operatingMargin.toFixed(1) + '%' : '--'}` },
              { label: 'Free Cash Flow', value: fmtBigUsd(earningsCtx?.fundamentals?.freeCashFlow), sub: earningsCtx?.fundamentals?.filingDate || 'SEC XBRL' },
              { label: 'Recent Filings', value: String(earningsCtx?.recentFilings?.length ?? 0), sub: ctxLoading ? 'Syncing EDGAR...' : '10-K / 10-Q / 8-K' },
            ].map((item) => (
              <div key={item.label} className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                <div className="text-[11px] text-zinc-400">{item.label}</div>
                <div className="text-sm font-mono font-bold tabular-nums text-white truncate mt-1">{item.value}</div>
                <div className="text-[11px] font-mono tabular-nums text-zinc-500 truncate mt-0.5">{item.sub}</div>
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left Input & SEC Loader (5 cols) */}
            <div className="lg:col-span-5 min-w-0 bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Transcript &amp; Filing Input</h2>
                  <p className="text-xs text-zinc-400">Paste any quarterly call transcript or pull official SEC 8-K / 10-Q releases</p>
                </div>
              </div>

              {/* Official SEC 8-K / 10-Q Quick Loaders */}
              {earningsCtx?.recentFilings && earningsCtx.recentFilings.length > 0 && (
                <div className="space-y-1.5">
                  <div className="text-[11px] text-zinc-400 font-medium">Load Official SEC Filing Text ({selectedTicker})</div>
                  <div className="grid grid-cols-1 gap-1.5 max-h-36 overflow-y-auto pr-1">
                    {earningsCtx.recentFilings.slice(0, 4).map((f) => (
                      <button
                        key={f.accessionNumber}
                        onClick={() => handleLoadFilingIntoEarnings(f.accessionNumber, f.primaryDocument, f.form, f.filingDate)}
                        disabled={earningsLoading}
                        className="flex items-center justify-between px-3 py-2 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-left text-xs transition-colors"
                      >
                        <span className="font-mono text-zinc-200 truncate">
                          {f.form} · {f.filingDate} · {f.description || f.primaryDocument}
                        </span>
                        <span className="text-emerald-400 font-medium shrink-0 ml-2">Load</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-[11px] text-zinc-400 mb-1">Quarter / Filing Label</label>
                  <input
                    type="text"
                    value={quarterLabel}
                    onChange={(e) => setQuarterLabel(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-white"
                  />
                </div>
                <div className="flex items-end">
                  <button
                    type="button"
                    onClick={() => {
                      setTranscriptText(SAMPLE_EARNINGS_CALL_BENCHMARK);
                      setQuarterLabel('Sample Call Transcript');
                    }}
                    className="w-full px-2.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-xs text-zinc-300 whitespace-nowrap"
                  >
                    Load Sample Call
                  </button>
                </div>
              </div>

              <textarea
                rows={10}
                value={transcriptText}
                onChange={(e) => setTranscriptText(e.target.value)}
                placeholder="Paste Prepared Remarks and Q&A transcript here (minimum 80 characters), or click an SEC filing above..."
                className="w-full p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500 resize-y"
              />

              {earningsError && (
                <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                  {earningsError}
                </div>
              )}

              <button
                onClick={handleRunEarningsAnalysis}
                disabled={earningsLoading || transcriptText.trim().length < 80}
                className="w-full py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold transition-colors flex items-center justify-center gap-2"
              >
                {earningsLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <MessageSquareText className="w-3.5 h-3.5" />}
                {earningsLoading ? 'Scoring Transcript...' : 'Score Buy-Side Sentiment'}
              </button>
            </div>

            {/* Right Results Panel (7 cols) */}
            <div className="lg:col-span-7 min-w-0 space-y-6">
              {!earningsResult ? (
                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-8 text-center space-y-3">
                  <MessageSquareText className="w-8 h-8 text-zinc-500 mx-auto" />
                  <h3 className="text-sm font-semibold text-white">Ready for Buy-Side Transcript Scoring</h3>
                  <p className="text-xs text-zinc-400 max-w-md mx-auto">
                    Load an official SEC 8-K/10-Q release on the left or paste a quarterly earnings call transcript to compute Loughran-McDonald tone polarity, Prepared vs. Q&amp;A divergence, and guidance shifts.
                  </p>
                </div>
              ) : (
                <>
                  {/* Score Summary Row */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                      <div className="text-[11px] text-zinc-400">Net Tone Score</div>
                      <div className={cn('text-xl font-mono font-bold tabular-nums mt-1', earningsResult.fullMetrics.netToneScore >= 0 ? 'text-emerald-400' : 'text-rose-400')}>
                        {earningsResult.fullMetrics.netToneScore >= 0 ? '+' : ''}{earningsResult.fullMetrics.netToneScore}
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono mt-0.5">{earningsResult.stance}</div>
                    </div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                      <div className="text-[11px] text-zinc-400">Q&amp;A vs Prepared Delta</div>
                      <div className={cn('text-xl font-mono font-bold tabular-nums mt-1', (earningsResult.qaPreparedToneDelta ?? 0) >= 0 ? 'text-emerald-400' : 'text-amber-400')}>
                        {earningsResult.qaPreparedToneDelta !== null ? `${earningsResult.qaPreparedToneDelta >= 0 ? '+' : ''}${earningsResult.qaPreparedToneDelta}` : 'N/A'}
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                        {earningsResult.hasQaSplit ? 'Prepared vs Q&A split' : 'Single block'}
                      </div>
                    </div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                      <div className="text-[11px] text-zinc-400">Uncertainty / 1k Words</div>
                      <div className="text-xl font-mono font-bold tabular-nums text-white mt-1">
                        {earningsResult.fullMetrics.uncertaintyPer1k.toFixed(1)}
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                        Hedge Ratio {earningsResult.fullMetrics.hedgingToConvictionRatio.toFixed(2)}x
                      </div>
                    </div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                      <div className="text-[11px] text-zinc-400">Lexicon Hits (Pos / Neg)</div>
                      <div className="text-xl font-mono font-bold tabular-nums text-white mt-1">
                        {earningsResult.fullMetrics.positiveCount} / {earningsResult.fullMetrics.negativeCount}
                      </div>
                      <div className="text-[11px] text-zinc-500 font-mono mt-0.5">
                        {earningsResult.fullMetrics.wordCount.toLocaleString()} words scanned
                      </div>
                    </div>
                  </div>

                  {/* Pillar Chart */}
                  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
                    <h3 className="text-sm font-semibold text-white mb-3">Buy-Side Pillar Sentiment Breakdown</h3>
                    <div className="h-48 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={earningsResult.pillars} layout="vertical">
                          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                          <XAxis type="number" domain={[-100, 100]} tick={{ fill: '#71717a', fontSize: 10 }} />
                          <YAxis type="category" dataKey="pillar" width={140} tick={{ fill: '#d4d4d8', fontSize: 11 }} />
                          <Tooltip contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }} />
                          <Bar dataKey="score" name="Net Pillar Tone" radius={[0, 3, 3, 0]}>
                            {earningsResult.pillars.map((entry, idx) => (
                              <Cell key={idx} fill={entry.score >= 0 ? '#10b981' : '#f43f5e'} />
                            ))}
                          </Bar>
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Gemini Synthesis (if configured) */}
                  {earningsResult.aiSynthesis ? (
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-white">Gemini Executive Research Synthesis</h3>
                        <span className="text-[11px] font-mono text-emerald-400">{earningsResult.aiEngine?.model}</span>
                      </div>
                      <p className="text-xs text-zinc-200 leading-relaxed">{earningsResult.aiSynthesis.executiveVerdict}</p>
                      <p className="text-xs text-zinc-400 leading-relaxed">{earningsResult.aiSynthesis.toneShiftAssessment}</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-zinc-800 text-xs">
                        <div>
                          <div className="text-emerald-400 font-semibold mb-1.5">Constructive Signals</div>
                          <ul className="space-y-1 text-zinc-300 list-disc pl-4">
                            {earningsResult.aiSynthesis.bullSignals.map((s, i) => <li key={i}>{s}</li>)}
                          </ul>
                        </div>
                        <div>
                          <div className="text-amber-400 font-semibold mb-1.5">Cautions &amp; Q&amp;A Evasiveness</div>
                          <ul className="space-y-1 text-zinc-300 list-disc pl-4">
                            {[...earningsResult.aiSynthesis.bearRedFlags, ...earningsResult.aiSynthesis.qaEvasivenessFlags].map((s, i) => (
                              <li key={i}>{s}</li>
                            ))}
                          </ul>
                        </div>
                      </div>
                    </div>
                  ) : (
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-xs text-zinc-400">
                      {earningsResult.aiEngine?.message || 'Loughran-McDonald deterministic sentiment scoring active. Configure GEMINI_API_KEY in Settings > Secrets to enable Gemini narrative synthesis.'}
                    </div>
                  )}

                  {/* Highlighted Transcript Evidence Table */}
                  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5">
                    <h3 className="text-sm font-semibold text-white mb-3">Material Sentence Attribution</h3>
                    <div className="divide-y divide-zinc-800/80">
                      {earningsResult.sentenceHighlights.map((h, i) => (
                        <div key={i} className="py-2.5 flex items-start justify-between gap-3 text-xs">
                          <div className="space-y-1">
                            <div className="flex items-center gap-2 font-mono text-[11px]">
                              <span className={h.polarity === 'BULLISH' ? 'text-emerald-400 font-semibold' : h.polarity === 'CAUTIOUS' ? 'text-rose-400 font-semibold' : 'text-amber-400 font-semibold'}>
                                {h.polarity}
                              </span>
                              {h.isGuidance && (
                                <>
                                  <span className="text-zinc-600">·</span>
                                  <span className="text-cyan-400">Guidance Mention</span>
                                </>
                              )}
                              <span className="text-zinc-600">·</span>
                              <span className="text-zinc-500">Sentence #{h.sentenceIndex}</span>
                            </div>
                            <p className="text-zinc-300 leading-relaxed">{h.text}</p>
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          PROJECT 2: NATURAL-LANGUAGE PORTFOLIO REBALANCER
          ==================================================================== */}
      {activeModule === 'rebalancer' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Holdings & Plain English Mandate Builder (5 cols) */}
            <div className="lg:col-span-5 min-w-0 bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between gap-2">
                <div>
                  <h2 className="text-sm font-semibold text-white">Holdings &amp; English Mandate</h2>
                  <p className="text-xs text-zinc-400">Calibrated against 252D live Yahoo OHLCV covariance</p>
                </div>
                <button
                  type="button"
                  onClick={handleImportActiveLedger}
                  className="px-2.5 py-1 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] font-medium text-cyan-400 whitespace-nowrap shrink-0 flex items-center gap-1"
                >
                  <Download className="w-3 h-3" />
                  Import Ledger
                </button>
              </div>

              {/* Editable Holdings Table */}
              <div className="border border-zinc-800 rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead className="bg-zinc-950 text-zinc-400 border-b border-zinc-800">
                    <tr>
                      <th className="py-2 px-3 text-left font-medium">Ticker</th>
                      <th className="py-2 px-3 text-right font-medium">Position Value ($)</th>
                      <th className="py-2 px-2 text-right font-medium"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-800/80 font-mono tabular-nums">
                    {holdings.map((h, idx) => (
                      <tr key={h.ticker} className="h-9">
                        <td className="px-3 text-white font-semibold">{h.ticker}</td>
                        <td className="px-3 text-right">
                          <input
                            type="number"
                            min={100}
                            step={500}
                            value={h.marketValue ?? 0}
                            onChange={(e) => {
                              const val = Math.max(0, Number(e.target.value));
                              setHoldings(holdings.map((item, i) => (i === idx ? { ...item, marketValue: val } : item)));
                            }}
                            className="w-28 text-right bg-zinc-950 border border-zinc-800 rounded px-2 py-0.5 text-xs text-zinc-100"
                          />
                        </td>
                        <td className="px-2 text-right">
                          <button
                            type="button"
                            onClick={() => holdings.length > 2 && setHoldings(holdings.filter((_, i) => i !== idx))}
                            disabled={holdings.length <= 2}
                            className="p-1 text-zinc-500 hover:text-rose-400 disabled:opacity-30"
                            title="Remove holding"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <form onSubmit={handleAddHolding} className="flex items-center gap-2">
                <input
                  type="text"
                  value={newTicker}
                  onChange={(e) => setNewTicker(e.target.value.toUpperCase())}
                  placeholder="Add ticker (e.g. AMD)"
                  className="flex-1 px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-white"
                />
                <input
                  type="number"
                  value={newValue}
                  onChange={(e) => setNewValue(e.target.value)}
                  placeholder="$ Value"
                  className="w-24 px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono tabular-nums text-white"
                />
                <button
                  type="submit"
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs font-semibold text-white inline-flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add
                </button>
              </form>

              <div className="space-y-2 pt-2 border-t border-zinc-800">
                <div className="flex items-center justify-between">
                  <label className="text-[11px] text-zinc-400 font-medium">Plain-English Constraints</label>
                  <select
                    value={benchmark}
                    onChange={(e) => setBenchmark(e.target.value)}
                    className="px-2 py-1 bg-zinc-950 border border-zinc-800 rounded text-[11px] font-mono text-zinc-200"
                    aria-label="Benchmark index"
                  >
                    <option value="SPY">Benchmark: SPY</option>
                    <option value="QQQ">Benchmark: QQQ</option>
                  </select>
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {REBALANCE_PRESETS.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      onClick={() => setConstraintsText(p.prompt)}
                      className="px-2 py-1 rounded bg-zinc-950 hover:bg-zinc-800 border border-zinc-800 text-[11px] text-zinc-300"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>

                <textarea
                  rows={4}
                  value={constraintsText}
                  onChange={(e) => setConstraintsText(e.target.value)}
                  placeholder="Describe portfolio constraints in plain English (e.g., Cap single position at 20%, keep beta under 1.05, hold 10% cash, minimize tracking error vs SPY)..."
                  className="w-full p-2.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs text-zinc-200 focus:outline-none focus:border-emerald-500"
                />
              </div>

              {rebalanceError && (
                <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                  {rebalanceError}
                </div>
              )}

              <button
                onClick={handleRunRebalance}
                disabled={rebalanceLoading}
                className="w-full py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2"
              >
                {rebalanceLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Scale className="w-3.5 h-3.5" />}
                {rebalanceLoading ? 'Optimizing Covariance & Trades...' : 'Compute Rebalance & Pre-Trade Risk'}
              </button>
            </div>

            {/* Pre-Trade Analytics & Exact Trade Slate (7 cols) */}
            <div className="lg:col-span-7 min-w-0 space-y-6">
              {!rebalanceResult ? (
                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-8 text-center space-y-3">
                  <Scale className="w-8 h-8 text-zinc-500 mx-auto" />
                  <h3 className="text-sm font-semibold text-white">Pre-Trade Risk &amp; Execution Slate</h3>
                  <p className="text-xs text-zinc-400 max-w-md mx-auto">
                    Translate plain-English portfolio constraints into exact live-price share trades, ex-ante tracking error vs. benchmark, turnover, and constraint audits.
                  </p>
                </div>
              ) : (
                <>
                  {/* Pre vs Post Trade KPI Comparison Grid */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    {[
                      {
                        label: 'Ex-Ante Tracking Error',
                        value: `${rebalanceResult.postTradeAnalytics.trackingErrorPct.toFixed(2)}%`,
                        sub: `Pre ${rebalanceResult.preTradeAnalytics.trackingErrorPct.toFixed(2)}% vs ${rebalanceResult.benchmark}`,
                        tone: 'text-cyan-400',
                      },
                      {
                        label: 'Portfolio Beta',
                        value: rebalanceResult.postTradeAnalytics.portfolioBeta.toFixed(2),
                        sub: `Pre ${rebalanceResult.preTradeAnalytics.portfolioBeta.toFixed(2)}`,
                        tone: 'text-white',
                      },
                      {
                        label: 'Sharpe (Post vs Pre)',
                        value: rebalanceResult.postTradeAnalytics.sharpeRatio.toFixed(2),
                        sub: `Pre ${rebalanceResult.preTradeAnalytics.sharpeRatio.toFixed(2)} · Vol ${rebalanceResult.postTradeAnalytics.annualVolPct.toFixed(1)}%`,
                        tone: rebalanceResult.postTradeAnalytics.sharpeRatio >= rebalanceResult.preTradeAnalytics.sharpeRatio ? 'text-emerald-400' : 'text-amber-400',
                      },
                      {
                        label: 'Turnover & 95% Daily VaR',
                        value: `${rebalanceResult.turnoverPct.toFixed(1)}%`,
                        sub: `VaR -$${rebalanceResult.postTradeAnalytics.dailyVar95Usd.toLocaleString()} · Fee $${rebalanceResult.estimatedTotalFrictionUsd.toFixed(0)}`,
                        tone: 'text-white',
                      },
                    ].map((stat) => (
                      <div key={stat.label} className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                        <div className="text-[11px] text-zinc-400">{stat.label}</div>
                        <div className={cn('text-lg font-mono font-bold tabular-nums mt-1', stat.tone)}>{stat.value}</div>
                        <div className="text-[11px] font-mono tabular-nums text-zinc-500 mt-0.5">{stat.sub}</div>
                      </div>
                    ))}
                  </div>

                  {/* Constraint Satisfaction Audit */}
                  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold text-white">Constraint Audit &amp; Weight Shift</h3>
                      <span className="text-[11px] font-mono text-zinc-400">{rebalanceResult.dataSource}</span>
                    </div>

                    {rebalanceResult.aiInterpretation && (
                      <p className="text-xs text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 rounded-lg px-3 py-2">
                        {rebalanceResult.aiInterpretation}
                      </p>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {rebalanceResult.constraintAudit.map((c, idx) => (
                        <div key={idx} className="flex items-center justify-between px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800">
                          <div>
                            <div className="text-zinc-200 font-medium">{c.rule}</div>
                            <div className="text-[11px] font-mono text-zinc-400">{c.realized}</div>
                          </div>
                          <span className={cn('font-mono text-[11px] font-semibold', c.status === 'PASS' ? 'text-emerald-400' : 'text-amber-400')}>
                            {c.status}
                          </span>
                        </div>
                      ))}
                    </div>

                    {/* Pre vs Post Weight Bar Chart */}
                    <div className="h-44 w-full pt-2">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={rebalanceResult.trades}>
                          <CartesianGrid strokeDasharray="3 3" stroke="#27272a" />
                          <XAxis dataKey="ticker" tick={{ fill: '#d4d4d8', fontSize: 11 }} />
                          <YAxis tick={{ fill: '#71717a', fontSize: 10 }} unit="%" />
                          <Tooltip contentStyle={{ backgroundColor: '#09090b', borderColor: '#27272a', fontSize: '11px' }} />
                          <Legend wrapperStyle={{ fontSize: '11px' }} />
                          <Bar dataKey="currentWeightPct" name="Current Weight (%)" fill="#52525b" radius={[2, 2, 0, 0]} />
                          <Bar dataKey="targetWeightPct" name="Target Weight (%)" fill="#10b981" radius={[2, 2, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Exact Share Trade Order Slate */}
                  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 overflow-x-auto">
                    <div className="flex items-center justify-between mb-3">
                      <h3 className="text-sm font-semibold text-white">Exact Execution Trade Slate</h3>
                      <span className="text-xs font-mono tabular-nums text-zinc-400">
                        Total Value: ${rebalanceResult.totalPortfolioValue.toLocaleString()} · Cash Reserve: ${rebalanceResult.targetCashUsd.toLocaleString()} ({rebalanceResult.targetCashPct.toFixed(1)}%)
                      </span>
                    </div>
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="border-b border-zinc-800 text-zinc-400 text-left">
                          <th className="py-2 pr-3 font-medium">Ticker</th>
                          <th className="py-2 pr-3 font-medium">Action</th>
                          <th className="py-2 pr-3 font-medium text-right">Live Price</th>
                          <th className="py-2 pr-3 font-medium text-right">Cur %</th>
                          <th className="py-2 pr-3 font-medium text-right">Tgt %</th>
                          <th className="py-2 pr-3 font-medium text-right">Share Delta</th>
                          <th className="py-2 pr-3 font-medium text-right">Notional ($)</th>
                          <th className="py-2 font-medium text-right">Beta</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-800/80 font-mono tabular-nums">
                        {rebalanceResult.trades.map((tr) => (
                          <tr key={tr.ticker} className="h-10 hover:bg-zinc-950/60">
                            <td className="pr-3 font-semibold text-white">{tr.ticker}</td>
                            <td className={cn('pr-3 font-semibold', tr.action === 'BUY' ? 'text-emerald-400' : tr.action === 'SELL' ? 'text-rose-400' : 'text-zinc-500')}>
                              {tr.action}
                            </td>
                            <td className="pr-3 text-right text-zinc-200">${tr.livePrice.toFixed(2)}</td>
                            <td className="pr-3 text-right text-zinc-400">{tr.currentWeightPct.toFixed(1)}%</td>
                            <td className="pr-3 text-right text-white font-semibold">{tr.targetWeightPct.toFixed(1)}%</td>
                            <td className={cn('pr-3 text-right font-semibold', tr.deltaShares > 0 ? 'text-emerald-400' : tr.deltaShares < 0 ? 'text-rose-400' : 'text-zinc-500')}>
                              {tr.deltaShares >= 0 ? '+' : ''}{tr.deltaShares.toFixed(2)}
                            </td>
                            <td className="pr-3 text-right text-zinc-200">
                              {tr.deltaNotional >= 0 ? '+' : ''}${tr.deltaNotional.toLocaleString()}
                            </td>
                            <td className="text-right text-zinc-400">{tr.assetBeta.toFixed(2)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          PROJECT 3: SHORT-SELLER MD&A FRAUD DETECTOR
          ==================================================================== */}
      {activeModule === 'fraud' && (
        <div className="space-y-6">
          {/* SEC EDGAR Quantitative Accounting Forensics Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
              <div className="text-[11px] text-zinc-400">Beneish M-Score</div>
              <div className={cn('text-xl font-mono font-bold tabular-nums mt-1', secFilings?.xbrlForensics?.beneishMScore != null && secFilings.xbrlForensics.beneishMScore > -1.78 ? 'text-rose-400' : 'text-emerald-400')}>
                {secFilings?.xbrlForensics?.beneishMScore != null ? secFilings.xbrlForensics.beneishMScore.toFixed(2) : '--'}
              </div>
              <div className="text-[11px] font-mono text-zinc-500 mt-0.5">Manipulation cutoff &gt; -1.78</div>
            </div>
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
              <div className="text-[11px] text-zinc-400">Sloan Accrual Ratio</div>
              <div className={cn('text-xl font-mono font-bold tabular-nums mt-1', (secFilings?.xbrlForensics?.sloanAccrualPct ?? 0) > 10 ? 'text-rose-400' : 'text-white')}>
                {secFilings?.xbrlForensics?.sloanAccrualPct != null ? `${secFilings.xbrlForensics.sloanAccrualPct.toFixed(2)}%` : '--'}
              </div>
              <div className="text-[11px] font-mono text-zinc-500 mt-0.5">(NI - OCF) / Total Assets</div>
            </div>
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
              <div className="text-[11px] text-zinc-400">Altman Z-Score</div>
              <div className={cn('text-xl font-mono font-bold tabular-nums mt-1', (secFilings?.xbrlForensics?.altmanZScore ?? 3) < 1.81 ? 'text-rose-400' : 'text-emerald-400')}>
                {secFilings?.xbrlForensics?.altmanZScore != null ? secFilings.xbrlForensics.altmanZScore.toFixed(2) : '--'}
              </div>
              <div className="text-[11px] font-mono text-zinc-500 mt-0.5">Distress &lt; 1.81 · Safe &gt; 2.99</div>
            </div>
            <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
              <div className="text-[11px] text-zinc-400">Cash Conversion (OCF / NI)</div>
              <div className={cn('text-xl font-mono font-bold tabular-nums mt-1', (secFilings?.xbrlForensics?.cashConversionPct ?? 100) < 70 ? 'text-amber-400' : 'text-emerald-400')}>
                {secFilings?.xbrlForensics?.cashConversionPct != null ? `${secFilings.xbrlForensics.cashConversionPct.toFixed(1)}%` : '--'}
              </div>
              <div className="text-[11px] font-mono text-zinc-500 mt-0.5">SEC EDGAR XBRL</div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            {/* Left SEC Filing Picker & MD&A Text Input (5 cols) */}
            <div className="lg:col-span-5 min-w-0 bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-sm font-semibold text-white">SEC EDGAR Filing &amp; MD&amp;A Scanner</h2>
                  <p className="text-xs text-zinc-400">Pull Item 7 / Item 2 MD&amp;A straight from SEC EDGAR or test custom filings</p>
                </div>
              </div>

              {filingsLoading ? (
                <div className="h-28 bg-zinc-950 rounded-lg animate-pulse" />
              ) : secFilings?.filings && secFilings.filings.length > 0 ? (
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {secFilings.filings.slice(0, 6).map((f) => (
                    <div
                      key={f.accessionNumber}
                      className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-zinc-950 border border-zinc-800 text-xs"
                    >
                      <div className="min-w-0">
                        <div className="font-mono text-zinc-100 font-semibold truncate">
                          {f.form} · Filed {f.filingDate}
                        </div>
                        <div className="text-[11px] text-zinc-500 truncate">{f.description || f.primaryDocument}</div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        <a
                          href={f.secUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="text-zinc-500 hover:text-zinc-300"
                          title="Open original SEC filing"
                        >
                          <ExternalLink className="w-3.5 h-3.5" />
                        </a>
                        <button
                          onClick={() => handleFetchMdaAndScan(f.accessionNumber, f.primaryDocument, f.form, f.filingDate)}
                          disabled={fetchingFilingText || fraudLoading}
                          className="px-2.5 py-1 rounded bg-emerald-600 hover:bg-emerald-500 text-white text-[11px] font-semibold whitespace-nowrap"
                        >
                          {fetchingFilingText ? 'Loading...' : 'Extract & Scan'}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-400">
                  {secFilings?.message || `No SEC EDGAR 10-K/10-Q filings matched for ${selectedTicker}. Paste MD&A text or run the Wirecard pattern test below.`}
                </div>
              )}

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-zinc-800">
                <input
                  type="text"
                  value={filingLabel}
                  onChange={(e) => setFilingLabel(e.target.value)}
                  className="flex-1 px-2.5 py-1.5 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-white"
                />
                <button
                  type="button"
                  onClick={handleLoadWirecardBenchmark}
                  disabled={fraudLoading}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-950 hover:bg-zinc-800 border border-amber-500/40 text-amber-300 text-xs font-medium whitespace-nowrap shrink-0"
                >
                  Test Wirecard Case
                </button>
              </div>

              <textarea
                rows={9}
                value={mdaText}
                onChange={(e) => setMdaText(e.target.value)}
                placeholder="Click 'Extract & Scan' on a 10-K/10-Q above, paste MD&A footnote text, or click 'Test Wirecard Case'..."
                className="w-full p-3 bg-zinc-950 border border-zinc-800 rounded-lg text-xs font-mono text-zinc-200 focus:outline-none focus:border-emerald-500 resize-y"
              />

              {fraudError && (
                <div className="p-3 rounded-lg bg-rose-500/10 border border-rose-500/30 text-xs text-rose-300">
                  {fraudError}
                </div>
              )}

              <button
                onClick={handleRunFraudScan}
                disabled={fraudLoading || mdaText.trim().length < 80}
                className="w-full py-2 px-4 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold flex items-center justify-center gap-2"
              >
                {fraudLoading ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <FileSearch className="w-3.5 h-3.5" />}
                {fraudLoading ? 'Scanning Forensic Red Flags...' : 'Run Short-Seller Forensic Scan'}
              </button>
            </div>

            {/* Right Forensic Report Panel (7 cols) */}
            <div className="lg:col-span-7 min-w-0 space-y-6">
              {!fraudResult ? (
                <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-8 text-center space-y-3">
                  <FileText className="w-8 h-8 text-zinc-500 mx-auto" />
                  <h3 className="text-sm font-semibold text-white">Forensic MD&amp;A Audit Ready</h3>
                  <p className="text-xs text-zinc-400 max-w-md mx-auto">
                    Select any recent 10-K/10-Q filing on the left or run the historical Wirecard forensic pattern test to inspect accounting red flags, off-balance-sheet triggers, and Beneish M-Score checks.
                  </p>
                </div>
              ) : (
                <>
                  {/* Forensic Score Header */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                      <div className="text-[11px] text-zinc-400">Forensic Alert Score</div>
                      <div className={cn('text-xl font-mono font-bold tabular-nums mt-1', fraudResult.forensicRiskScore >= 55 ? 'text-rose-400' : fraudResult.forensicRiskScore >= 25 ? 'text-amber-400' : 'text-emerald-400')}>
                        {fraudResult.forensicRiskScore} / 100
                      </div>
                      <div className="text-[11px] font-mono text-zinc-400 mt-0.5">{fraudResult.riskTier}</div>
                    </div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                      <div className="text-[11px] text-zinc-400">Flagged Excerpts</div>
                      <div className="text-xl font-mono font-bold tabular-nums text-white mt-1">
                        {fraudResult.flaggedFindings.length}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 mt-0.5">
                        {fraudResult.categoryBreakdown.length} categories hit
                      </div>
                    </div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                      <div className="text-[11px] text-zinc-400">Gunning Fog Index</div>
                      <div className={cn('text-xl font-mono font-bold tabular-nums mt-1', fraudResult.readabilityFogIndex >= 21 ? 'text-amber-400' : 'text-white')}>
                        {fraudResult.readabilityFogIndex.toFixed(1)}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 mt-0.5">
                        {fraudResult.readabilityFogIndex >= 21 ? 'Dense / Obfuscated' : 'Standard Disclosure'}
                      </div>
                    </div>
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-3.5">
                      <div className="text-[11px] text-zinc-400">Litigious / Uncertainty</div>
                      <div className="text-xl font-mono font-bold tabular-nums text-white mt-1">
                        {fraudResult.loughranMcDonald.litigiousCount} / {fraudResult.loughranMcDonald.uncertaintyCount}
                      </div>
                      <div className="text-[11px] font-mono text-zinc-500 mt-0.5">
                        {fraudResult.loughranMcDonald.wordCount.toLocaleString()} words
                      </div>
                    </div>
                  </div>

                  {/* Gemini AI Short-Seller Audit (if configured) */}
                  {fraudResult.aiAudit ? (
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3">
                      <div className="flex items-center justify-between">
                        <h3 className="text-sm font-semibold text-white">Gemini Short-Seller Forensic Thesis</h3>
                        <span className="text-[11px] font-mono text-emerald-400">{fraudResult.aiEngine?.model}</span>
                      </div>
                      <p className="text-xs text-zinc-200 leading-relaxed">{fraudResult.aiAudit.forensicAssessment}</p>
                      <p className="text-xs text-zinc-400 leading-relaxed">{fraudResult.aiAudit.earningsQualityVerdict}</p>
                      {fraudResult.aiAudit.shortSellerDiligenceQuestions.length > 0 && (
                        <div className="pt-2 border-t border-zinc-800">
                          <div className="text-xs font-semibold text-amber-400 mb-1.5">Forensic Diligence Questions for Management</div>
                          <ul className="space-y-1 text-xs text-zinc-300 list-disc pl-4">
                            {fraudResult.aiAudit.shortSellerDiligenceQuestions.map((q, idx) => <li key={idx}>{q}</li>)}
                          </ul>
                        </div>
                      )}
                    </div>
                  ) : (
                    <div className="bg-zinc-900 border border-zinc-800 rounded-xl px-4 py-3 text-xs text-zinc-400">
                      {fraudResult.aiEngine?.message || 'Deterministic forensic scanner and SEC XBRL ratios active.'}
                    </div>
                  )}

                  {/* Flagged Verbatim Findings */}
                  <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3">
                    <h3 className="text-sm font-semibold text-white">Flagged Accounting &amp; Disclosure Triggers</h3>
                    {fraudResult.flaggedFindings.length === 0 ? (
                      <div className="flex items-center gap-2 text-xs text-emerald-400 py-2">
                        <CheckCircle2 className="w-4 h-4" />
                        No severe accounting manipulation or off-balance-sheet triggers detected in the scanned excerpt.
                      </div>
                    ) : (
                      <div className="divide-y divide-zinc-800/80">
                        {fraudResult.flaggedFindings.map((finding, idx) => (
                          <div key={idx} className="py-3 space-y-1.5 text-xs">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-semibold text-white flex items-center gap-1.5">
                                <AlertTriangle className={cn('w-3.5 h-3.5', finding.severity === 'HIGH' ? 'text-rose-400' : finding.severity === 'MEDIUM' ? 'text-amber-400' : 'text-cyan-400')} />
                                {finding.category}
                              </span>
                              <span className={cn('font-mono text-[11px] font-semibold', finding.severity === 'HIGH' ? 'text-rose-400' : finding.severity === 'MEDIUM' ? 'text-amber-400' : 'text-zinc-400')}>
                                {finding.severity}
                              </span>
                            </div>
                            <p className="text-zinc-200 bg-zinc-950 border border-zinc-800 rounded-lg p-2.5 font-mono leading-relaxed">
                              &ldquo;{finding.excerpt}&rdquo;
                            </p>
                            <p className="text-zinc-400">{finding.rationale}</p>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
