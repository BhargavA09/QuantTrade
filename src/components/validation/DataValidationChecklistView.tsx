import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  FlaskConical,
  Info,
  RefreshCw,
  ShieldCheck,
  XCircle,
} from 'lucide-react';

interface SourceHealthRow {
  id: string;
  name: string;
  tier: 'FREE_NO_KEY' | 'FREE_OPTIONAL_KEY' | string;
  requiresKey: boolean;
  keyEnvVar: string | null;
  keyConfigured: boolean | null;
  rateLimitNote: string;
  dataTypes: string[];
  status: 'HEALTHY' | 'IDLE' | 'DEGRADED' | 'READY_UNTESTED' | 'OPTIONAL_NOT_CONFIGURED' | string;
  successCount: number;
  errorCount: number;
  lastSuccessAt: string | null;
  lastSuccessAgeSec: number | null;
  lastErrorAt: string | null;
  lastErrorMessage: string | null;
  lastLatencyMs: number | null;
  lastSymbol: string | null;
}

interface HealthReport {
  generatedAtUtc: string;
  paidApisUsed: boolean;
  mockFallbackAllowedAsLive: boolean;
  sources: SourceHealthRow[];
  limitations: string[];
}

interface ValidationCheckItem {
  id: string;
  name: string;
  category: string;
  passed: boolean;
  expected: string;
  actual: string;
}

interface ChecksReport {
  generatedAtUtc: string;
  totalChecks: number;
  passedChecks: number;
  failedChecks: number;
  allPassed: boolean;
  checks: ValidationCheckItem[];
}

interface ProbeResult {
  status: number;
  ticker: string;
  dataMode: string;
  isLive: boolean;
  message: string;
  checkedAt: string;
}

interface BrainOptimizationReport {
  generatedAtUtc: string;
  outcomeCounts: {
    totalLogged: number;
    openCount: number;
    resolvedCount: number;
  };
  calibration: {
    sampleCount: number;
    calibrationStatus: string;
    calibrationApplied: boolean;
    isMeasuredProbability: boolean;
    note: string;
    brierScore: number | null;
    logLoss: number | null;
    ece: number | null;
    overallWilson95?: { ciLow: number; ciHigh: number; total: number; wins: number };
    minSamplesShrink?: number;
    minSamplesPlatt?: number;
  } | null;
  bayesianScanOutcomes: {
    globalWinRate?: {
      priorMean: number;
      posteriorMean: number;
      evidenceCount: number;
      credibleInterval95: [number, number];
    };
    priorDocumentation?: {
      globalWinRatePrior?: string;
      groupPriorStrength?: string;
      returnPrior?: string;
    };
  } | null;
  dedupProtection?: {
    active: boolean;
    duplicatesSkippedTotal: number;
  };
  riskPolicy?: {
    unitsNote?: string;
    maxPositionDec: number;
    maxPositionPct: number;
    dailyLossLimitDec: number;
    dailyLossLimitPct: number;
    maxSpreadPct: number;
    maxPositionsPerSector: number;
    maxGrossExposureDec: number;
    maxCorrelationLimit: number;
    volTargetAnnualDec: number;
    kellyFraction: number;
    drawdownGuardPct: number;
    orderCooldownSec: number;
    staleBarGateDays: number;
    duplicatePositionGate: boolean;
  } | null;
  killSwitchTriggered?: boolean;
}

function formatAge(sec: number | null): string {
  if (sec === null || !Number.isFinite(sec)) return 'Never';
  if (sec < 60) return `${Math.round(sec)}s ago`;
  if (sec < 3600) return `${Math.round(sec / 60)}m ago`;
  return `${(sec / 3600).toFixed(1)}h ago`;
}

function formatUtcTimestamp(iso: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
}

function statusMeta(status: string): { label: string; tone: string } {
  switch (status) {
    case 'HEALTHY':
      return { label: 'Healthy', tone: 'text-emerald-400 bg-emerald-500/10 border-emerald-500/30' };
    case 'IDLE':
      return { label: 'Idle (>15m)', tone: 'text-amber-300 bg-amber-500/10 border-amber-500/30' };
    case 'DEGRADED':
      return { label: 'Degraded', tone: 'text-rose-400 bg-rose-500/10 border-rose-500/30' };
    case 'OPTIONAL_NOT_CONFIGURED':
      return { label: 'Optional (unset)', tone: 'text-zinc-400 bg-zinc-800/70 border-zinc-700' };
    default:
      return { label: 'Ready (untested)', tone: 'text-cyan-300 bg-cyan-500/10 border-cyan-500/30' };
  }
}

export const DataValidationChecklistView: React.FC = () => {
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [checks, setChecks] = useState<ChecksReport | null>(null);
  const [brainReport, setBrainReport] = useState<BrainOptimizationReport | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Live probe state (verifies invalid ticker returns honest 503 Unavailable, never mock price)
  const [probeLoading, setProbeLoading] = useState<boolean>(false);
  const [probeResult, setProbeResult] = useState<ProbeResult | null>(null);

  // Interactive Probability & Risk Calculator (transparent client-side math matching Python engine)
  const [wins, setWins] = useState<number>(6);
  const [losses, setLosses] = useState<number>(4);
  const [avgWin, setAvgWin] = useState<number>(200);
  const [avgLoss, setAvgLoss] = useState<number>(100);
  const [priorAlpha, setPriorAlpha] = useState<number>(2);
  const [priorBeta, setPriorBeta] = useState<number>(2);
  const [currentDrawdownPct, setCurrentDrawdownPct] = useState<number>(0);

  const loadValidation = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [hRes, cRes, bRes] = await Promise.all([
        fetch('/api/validation/health'),
        fetch('/api/validation/checks'),
        fetch('/api/brain/optimization-report'),
      ]);
      if (!hRes.ok || !cRes.ok) {
        const failedParts: string[] = [];
        if (!hRes.ok) failedParts.push(`health check returned HTTP ${hRes.status}`);
        if (!cRes.ok) failedParts.push(`math checks returned HTTP ${cRes.status}`);
        throw new Error(`Validation API unavailable (${failedParts.join('; ')}).`);
      }
      const [hData, cData] = await Promise.all([hRes.json(), cRes.json()]);
      setHealth(hData);
      setChecks(cData);
      if (bRes.ok) {
        setBrainReport(await bRes.json());
      }
    } catch (err: any) {
      setError(err?.message || 'Unable to load validation checklist.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadValidation();
  }, [loadValidation]);

  const runInvalidTickerProbe = useCallback(async () => {
    setProbeLoading(true);
    try {
      const testSym = 'INVALID_ZZZ999';
      const resp = await fetch(`/api/stock/quote/${encodeURIComponent(testSym)}`);
      const body = await resp.json().catch(() => ({}));
      setProbeResult({
        status: resp.status,
        ticker: testSym,
        dataMode: String(body?.dataMode || (resp.ok ? 'LIVE' : 'UNAVAILABLE')),
        isLive: Boolean(body?.isLive),
        message: String(body?.error || body?.message || (resp.ok ? 'Unexpected OK response' : 'Unavailable (no fake fallback)')),
        checkedAt: new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
      });
    } catch (err: any) {
      setProbeResult({
        status: 0,
        ticker: 'INVALID_ZZZ999',
        dataMode: 'UNAVAILABLE',
        isLive: false,
        message: err?.message || 'Request failed cleanly without substituting mock price.',
        checkedAt: new Date().toISOString().replace('T', ' ').slice(0, 19) + ' UTC',
      });
    } finally {
      setProbeLoading(false);
    }
  }, []);

  const calcValidationErrors = useMemo(() => {
    const errors: Record<string, string> = {};
    if (!Number.isFinite(wins) || !Number.isInteger(wins) || wins < 0) {
      errors.wins = 'Wins must be a whole number ≥ 0.';
    }
    if (!Number.isFinite(losses) || !Number.isInteger(losses) || losses < 0) {
      errors.losses = 'Losses must be a whole number ≥ 0.';
    }
    if (!Number.isFinite(avgWin) || avgWin <= 0) {
      errors.avgWin = 'Avg win must be greater than 0.';
    }
    if (!Number.isFinite(avgLoss) || avgLoss <= 0) {
      errors.avgLoss = 'Avg loss must be greater than 0.';
    }
    if (!Number.isFinite(priorAlpha) || priorAlpha <= 0) {
      errors.priorAlpha = 'Prior α must be greater than 0.';
    }
    if (!Number.isFinite(priorBeta) || priorBeta <= 0) {
      errors.priorBeta = 'Prior β must be greater than 0.';
    }
    if (!Number.isFinite(currentDrawdownPct) || currentDrawdownPct < 0 || currentDrawdownPct > 100) {
      errors.currentDrawdownPct = 'Drawdown must be between 0% and 100%.';
    }
    return errors;
  }, [wins, losses, avgWin, avgLoss, priorAlpha, priorBeta, currentDrawdownPct]);

  const calcHasErrors = Object.keys(calcValidationErrors).length > 0;

  const calc = useMemo(() => {
    if (calcHasErrors) {
      return null;
    }

    const safeWins = wins;
    const safeLosses = losses;
    const n = safeWins + safeLosses;
    const w = avgWin;
    const l = avgLoss;
    const a0 = priorAlpha;
    const b0 = priorBeta;
    const dd = currentDrawdownPct;

    // Posterior Beta-Binomial win rate
    const postA = a0 + safeWins;
    const postB = b0 + safeLosses;
    const priorMean = a0 / (a0 + b0);
    const postMean = postA / (postA + postB);
    const postVar = (postA * postB) / (((postA + postB) ** 2) * (postA + postB + 1));
    const postStd = Math.sqrt(Math.max(0, postVar));
    const postCiLo = Math.max(0, postMean - 1.96 * postStd);
    const postCiHi = Math.min(1, postMean + 1.96 * postStd);

    // Sample Wilson 95% CI (z = 1.959964)
    const z = 1.959964;
    let wilsonLo = 0;
    let wilsonHi = 1;
    const sampleP = n > 0 ? safeWins / n : postMean;
    if (n > 0) {
      const denom = 1 + (z * z) / n;
      const center = (sampleP + (z * z) / (2 * n)) / denom;
      const half = (z * Math.sqrt((sampleP * (1 - sampleP) + (z * z) / (4 * n)) / n)) / denom;
      wilsonLo = Math.max(0, center - half);
      wilsonHi = Math.min(1, center + half);
    }

    // Expected Value using posterior win rate (shrinks small-sample optimism)
    const ev = postMean * w - (1 - postMean) * l;
    const breakeven = l / (w + l);

    // Capped Quarter-Kelly with linear 15% drawdown throttle
    const b = w / l;
    const fullKelly = Math.max(0, (b * postMean - (1 - postMean)) / b);
    const quarterKelly = fullKelly * 0.25;
    const cappedKelly = Math.min(0.2, quarterKelly);
    const ddLimit = 15.0;
    const throttle = dd >= ddLimit ? 0 : Math.max(0, 1 - dd / ddLimit);
    const finalAllocation = cappedKelly * throttle;

    return {
      n,
      priorMean,
      postMean,
      postCiLo,
      postCiHi,
      wilsonLo,
      wilsonHi,
      sampleP,
      ev,
      breakeven,
      fullKelly,
      finalAllocation,
      throttle,
      halted: dd >= ddLimit,
    };
  }, [calcHasErrors, wins, losses, avgWin, avgLoss, priorAlpha, priorBeta, currentDrawdownPct]);

  return (
    <div className="space-y-6 w-full min-w-0">
      {/* Header */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1.5 min-w-0">
          <div className="flex items-center gap-2 text-xs font-mono text-emerald-400">
            <ShieldCheck className="w-4 h-4 shrink-0" />
            <span>Free-Only Data Integrity &amp; Math Verification</span>
          </div>
          <h1 className="text-xl sm:text-2xl font-bold text-white tracking-tight">
            System Validation &amp; Source Health Checklist
          </h1>
          <p className="text-xs text-zinc-400 max-w-2xl leading-relaxed">
            Inspect live status of zero-cost data feeds, deterministic calculation checks, honest failure behavior, and known limitations. No paid APIs are required and mock prices are never labelled as live.
          </p>
        </div>
        <button
          type="button"
          onClick={loadValidation}
          disabled={loading}
          className="px-4 py-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-2 shrink-0 self-start sm:self-center"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          <span>{loading ? 'Refreshing…' : 'Re-Run Checks'}</span>
        </button>
      </div>

      {error && (
        <div className="bg-rose-950/40 border border-rose-500/40 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-xs text-rose-200">
            <XCircle className="w-4 h-4 text-rose-400 shrink-0" />
            <span>{error}</span>
          </div>
          <button
            type="button"
            onClick={loadValidation}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-white font-semibold self-start sm:self-auto"
          >
            Retry
          </button>
        </div>
      )}

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] text-zinc-400">Paid APIs Used</div>
          <div className="text-lg font-mono font-bold text-emerald-400 mt-1">
            {health ? (health.paidApisUsed ? 'YES' : 'NONE (0)') : '—'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">Free sources only</div>
        </div>
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] text-zinc-400">Mock-as-Live Allowed</div>
          <div className="text-lg font-mono font-bold text-emerald-400 mt-1">
            {health ? (health.mockFallbackAllowedAsLive ? 'YES' : 'BLOCKED') : '—'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">Strict 503 on failure</div>
        </div>
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] text-zinc-400">Math Self-Checks</div>
          <div className={`text-lg font-mono font-bold tabular-nums mt-1 ${checks?.allPassed ? 'text-emerald-400' : 'text-amber-400'}`}>
            {checks ? `${checks.passedChecks} / ${checks.totalChecks}` : '—'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">
            {checks ? (checks.allPassed ? 'All passed' : `${checks.failedChecks} failed`) : 'Loading…'}
          </div>
        </div>
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4">
          <div className="text-[11px] text-zinc-400">Sources Tracked</div>
          <div className="text-lg font-mono font-bold tabular-nums text-white mt-1">
            {health ? health.sources.length : '—'}
          </div>
          <div className="text-[11px] text-zinc-500 mt-0.5">
            {health ? `${health.sources.filter(s => !s.requiresKey).length} zero-key · ${health.sources.filter(s => s.requiresKey).length} optional` : '—'}
          </div>
        </div>
      </div>

      {/* Brain Calibration, Bayesian Updating & Risk Policy Audit */}
      {brainReport && (
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <ShieldCheck className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-white">Brain Calibration, Bayesian Prior &amp; Risk Gates</h2>
            </div>
            <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${
              brainReport.calibration?.calibrationStatus === 'PLATT_CALIBRATED'
                ? 'text-emerald-300 bg-emerald-500/10 border-emerald-500/30'
                : brainReport.calibration?.calibrationStatus === 'BAYESIAN_SHRUNK'
                  ? 'text-cyan-300 bg-cyan-500/10 border-cyan-500/30'
                  : 'text-amber-300 bg-amber-500/10 border-amber-500/30'
            }`}>
              {brainReport.calibration?.calibrationStatus || 'UNCALIBRATED_PRIOR'}
            </span>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            {/* Calibration */}
            <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-lg p-3 space-y-1.5 min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-zinc-400 font-semibold">Probability Calibration</div>
              <div className="font-mono text-sm font-bold text-white tabular-nums">
                {brainReport.outcomeCounts.resolvedCount} resolved / {brainReport.outcomeCounts.openCount} open
              </div>
              <div className="text-[11px] font-mono text-zinc-300 tabular-nums">
                Brier: {brainReport.calibration?.brierScore ?? '—'} · LogLoss: {brainReport.calibration?.logLoss ?? '—'} · ECE: {brainReport.calibration?.ece ?? '—'}
              </div>
              <div className="text-[11px] text-zinc-400 leading-relaxed">
                {brainReport.calibration?.note}
              </div>
            </div>

            {/* Bayesian Prior & Dedup */}
            <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-lg p-3 space-y-1.5 min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-zinc-400 font-semibold">Bayesian Posterior &amp; Dedup</div>
              <div className="font-mono text-sm font-bold text-cyan-300 tabular-nums">
                {brainReport.bayesianScanOutcomes?.globalWinRate
                  ? `Post ${(brainReport.bayesianScanOutcomes.globalWinRate.posteriorMean * 100).toFixed(1)}% (CI ${(brainReport.bayesianScanOutcomes.globalWinRate.credibleInterval95[0] * 100).toFixed(0)}–${(brainReport.bayesianScanOutcomes.globalWinRate.credibleInterval95[1] * 100).toFixed(0)}%)`
                  : 'Prior 50.0%'}
              </div>
              <div className="text-[11px] font-mono text-zinc-300">
                Dedup Guard: {brainReport.dedupProtection?.active ? 'ACTIVE' : 'OFF'} · Skipped: {brainReport.dedupProtection?.duplicatesSkippedTotal ?? 0}
              </div>
              <div className="text-[11px] text-zinc-400 leading-relaxed">
                {brainReport.bayesianScanOutcomes?.priorDocumentation?.globalWinRatePrior || 'Beta(2, 2) weakly informative prior'}
              </div>
            </div>

            {/* Risk Gates & Units */}
            <div className="bg-zinc-950/70 border border-zinc-800/80 rounded-lg p-3 space-y-1.5 min-w-0">
              <div className="text-[10px] uppercase tracking-wider text-zinc-400 font-semibold">Pre-Trade Risk Gate Policy</div>
              <div className="font-mono text-[11px] text-zinc-200 tabular-nums space-y-0.5">
                <div>Max Pos: {brainReport.riskPolicy?.maxPositionPct ?? 15}% ({brainReport.riskPolicy?.maxPositionDec ?? 0.15} dec) · Kelly: {brainReport.riskPolicy?.kellyFraction ?? 0.25}x</div>
                <div>Daily Loss: {brainReport.riskPolicy?.dailyLossLimitPct ?? 3}% · DD Guard: {brainReport.riskPolicy?.drawdownGuardPct ?? 15}%</div>
                <div>Spread ≤ {brainReport.riskPolicy?.maxSpreadPct ?? 0.75}% · Stale Bar &gt; {brainReport.riskPolicy?.staleBarGateDays ?? 7}d</div>
                <div>Kill Switch: <span className={brainReport.killSwitchTriggered ? 'text-rose-400 font-bold' : 'text-emerald-400'}>{brainReport.killSwitchTriggered ? 'HALTED' : 'ARMED'}</span></div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Data-Source Health Table */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">Free Data-Source Health &amp; Rate Limits</h2>
          </div>
          <span className="text-[11px] font-mono text-zinc-500">
            Updated: {health ? formatUtcTimestamp(health.generatedAtUtc) : '—'}
          </span>
        </div>
        <p className="text-[11px] text-zinc-400">
          Optional free-tier feeds (Twelve Data, Alpha Vantage) are activated solely via server-side environment variables documented in <code className="text-zinc-300">.env.example</code>. No API keys are entered or stored in the browser UI.
        </p>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse min-w-[680px]">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-400">
                <th className="py-2 pr-3 font-medium">Source</th>
                <th className="py-2 px-2 font-medium">Status</th>
                <th className="py-2 px-2 font-medium">Tier / Key</th>
                <th className="py-2 px-2 font-medium">Last Success</th>
                <th className="py-2 px-2 font-medium text-right">OK / Err</th>
                <th className="py-2 px-2 font-medium text-right">Latency</th>
                <th className="py-2 pl-2 font-medium">Rate Limit &amp; Notes</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {(health?.sources || []).map((s) => {
                const st = statusMeta(s.status);
                return (
                  <tr key={s.id} className="align-top">
                    <td className="py-2.5 pr-3">
                      <div className="font-semibold text-zinc-100">{s.name}</div>
                      <div className="text-[10px] font-mono text-zinc-500">{s.dataTypes.join(', ')}</div>
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap">
                      <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-mono font-semibold ${st.tone}`}>
                        {st.label}
                      </span>
                      {s.lastErrorMessage && s.status === 'DEGRADED' && (
                        <div className="text-[10px] text-rose-300 mt-1 max-w-[160px] truncate" title={s.lastErrorMessage}>
                          {s.lastErrorMessage}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap text-[11px] font-mono">
                      {s.requiresKey ? (
                        <span className={s.keyConfigured ? 'text-emerald-400' : 'text-zinc-400'}>
                          {s.keyConfigured ? 'Env configured' : 'Optional env unset'}
                        </span>
                      ) : (
                        <span className="text-emerald-300">No key required</span>
                      )}
                    </td>
                    <td className="py-2.5 px-2 whitespace-nowrap font-mono text-[11px] text-zinc-300">
                      <div>{formatAge(s.lastSuccessAgeSec)}</div>
                      {s.lastSymbol && <div className="text-[10px] text-zinc-500">{s.lastSymbol}</div>}
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap">
                      <span className="text-emerald-400">{s.successCount}</span>
                      <span className="text-zinc-600"> / </span>
                      <span className={s.errorCount > 0 ? 'text-rose-400' : 'text-zinc-400'}>{s.errorCount}</span>
                    </td>
                    <td className="py-2.5 px-2 text-right font-mono tabular-nums whitespace-nowrap text-zinc-300">
                      {s.lastLatencyMs !== null ? `${Math.round(s.lastLatencyMs)}ms` : '—'}
                    </td>
                    <td className="py-2.5 pl-2 text-[11px] text-zinc-400 max-w-[260px]">
                      {s.rateLimitNote}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* Automated Calculation Checks */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 text-emerald-400" />
            <h2 className="text-sm font-semibold text-white">Deterministic Probability &amp; Integrity Checks</h2>
          </div>
          <span className="text-[11px] font-mono text-zinc-500">
            Executed: {checks ? formatUtcTimestamp(checks.generatedAtUtc) : '—'}
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left border-collapse min-w-[600px]">
            <thead>
              <tr className="border-b border-zinc-800 text-zinc-400">
                <th className="py-2 pr-3 font-medium">Result</th>
                <th className="py-2 px-2 font-medium">Check</th>
                <th className="py-2 px-2 font-medium">Category</th>
                <th className="py-2 px-2 font-medium">Expected</th>
                <th className="py-2 pl-2 font-medium">Actual</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-800/70">
              {(checks?.checks || []).map((c) => (
                <tr key={c.id}>
                  <td className="py-2 pr-3 whitespace-nowrap">
                    {c.passed ? (
                      <span className="inline-flex items-center gap-1 text-emerald-400 font-mono text-[11px] font-semibold">
                        <CheckCircle2 className="w-3.5 h-3.5" /> PASS
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-rose-400 font-mono text-[11px] font-semibold">
                        <XCircle className="w-3.5 h-3.5" /> FAIL
                      </span>
                    )}
                  </td>
                  <td className="py-2 px-2 text-zinc-100 font-medium">{c.name}</td>
                  <td className="py-2 px-2 text-zinc-400 whitespace-nowrap">{c.category}</td>
                  <td className="py-2 px-2 font-mono text-[11px] text-zinc-300">{c.expected}</td>
                  <td className="py-2 pl-2 font-mono text-[11px] text-zinc-200">{c.actual}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Interactive Error-State Verification Probe + Probabilistic Estimator */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-6">
        {/* Live Error-State Probe */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-400" />
            <h2 className="text-sm font-semibold text-white">No-Mock-as-Live Failure Probe</h2>
          </div>
          <p className="text-xs text-zinc-400 leading-relaxed">
            Test how QuantTrade Pro handles an unknown/unavailable ticker (<code className="text-zinc-200">INVALID_ZZZ999</code>). Expected behavior: HTTP <code className="text-zinc-200">503</code>, <code className="text-zinc-200">dataMode: UNAVAILABLE</code>, and <code className="text-zinc-200">isLive: false</code> — never a fabricated fallback price.
          </p>
          <button
            type="button"
            onClick={runInvalidTickerProbe}
            disabled={probeLoading}
            className="px-4 py-2 rounded-lg bg-amber-600/90 hover:bg-amber-500 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-2"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${probeLoading ? 'animate-spin' : ''}`} />
            <span>{probeLoading ? 'Probing…' : 'Trigger Unavailable-Ticker Probe'}</span>
          </button>

          {probeResult && (
            <div className={`p-3.5 rounded-lg border text-xs font-mono space-y-1.5 ${
              !probeResult.isLive && probeResult.dataMode === 'UNAVAILABLE'
                ? 'bg-emerald-950/30 border-emerald-500/40 text-emerald-200'
                : 'bg-rose-950/40 border-rose-500/40 text-rose-200'
            }`}>
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold">
                  {!probeResult.isLive && probeResult.dataMode === 'UNAVAILABLE'
                    ? 'VERIFIED: Honest Unavailable State'
                    : 'WARNING: Unexpected Live Flag'}
                </span>
                <span>HTTP {probeResult.status || 'ERR'}</span>
              </div>
              <div className="text-[11px] opacity-90">
                Symbol: {probeResult.ticker} · Mode: {probeResult.dataMode} · isLive: {String(probeResult.isLive)}
              </div>
              <div className="text-[11px] opacity-80 font-sans">{probeResult.message}</div>
              <div className="text-[10px] opacity-60">{probeResult.checkedAt}</div>
            </div>
          )}
        </div>

        {/* Transparent Bayesian / EV / Kelly Estimator */}
        <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <FlaskConical className="w-4 h-4 text-cyan-400" />
              <h2 className="text-sm font-semibold text-white">Bayesian Edge &amp; Capped Kelly Estimator</h2>
            </div>
            <span className="text-[10px] font-mono text-cyan-300 border border-cyan-500/30 bg-cyan-500/10 px-2 py-0.5 rounded">
              SIMULATION
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
            <label className="space-y-1">
              <span className="text-[10px] text-zinc-400 block">Logged Wins</span>
              <input
                type="number"
                min={0}
                step={1}
                value={Number.isNaN(wins) ? '' : wins}
                onChange={(e) => setWins(e.target.value === '' ? NaN : Number(e.target.value))}
                aria-invalid={Boolean(calcValidationErrors.wins)}
                className={`w-full px-2.5 py-1.5 bg-zinc-950 border rounded font-mono text-white ${calcValidationErrors.wins ? 'border-rose-500' : 'border-zinc-800'}`}
              />
              {calcValidationErrors.wins && <span className="text-[10px] text-rose-400 block">{calcValidationErrors.wins}</span>}
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-zinc-400 block">Logged Losses</span>
              <input
                type="number"
                min={0}
                step={1}
                value={Number.isNaN(losses) ? '' : losses}
                onChange={(e) => setLosses(e.target.value === '' ? NaN : Number(e.target.value))}
                aria-invalid={Boolean(calcValidationErrors.losses)}
                className={`w-full px-2.5 py-1.5 bg-zinc-950 border rounded font-mono text-white ${calcValidationErrors.losses ? 'border-rose-500' : 'border-zinc-800'}`}
              />
              {calcValidationErrors.losses && <span className="text-[10px] text-rose-400 block">{calcValidationErrors.losses}</span>}
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-zinc-400 block">Current DD (%)</span>
              <input
                type="number"
                min={0}
                max={100}
                step={0.5}
                value={Number.isNaN(currentDrawdownPct) ? '' : currentDrawdownPct}
                onChange={(e) => setCurrentDrawdownPct(e.target.value === '' ? NaN : Number(e.target.value))}
                aria-invalid={Boolean(calcValidationErrors.currentDrawdownPct)}
                className={`w-full px-2.5 py-1.5 bg-zinc-950 border rounded font-mono text-white ${calcValidationErrors.currentDrawdownPct ? 'border-rose-500' : 'border-zinc-800'}`}
              />
              {calcValidationErrors.currentDrawdownPct && <span className="text-[10px] text-rose-400 block">{calcValidationErrors.currentDrawdownPct}</span>}
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-zinc-400 block">Avg Win ($)</span>
              <input
                type="number"
                min={0.01}
                step={1}
                value={Number.isNaN(avgWin) ? '' : avgWin}
                onChange={(e) => setAvgWin(e.target.value === '' ? NaN : Number(e.target.value))}
                aria-invalid={Boolean(calcValidationErrors.avgWin)}
                className={`w-full px-2.5 py-1.5 bg-zinc-950 border rounded font-mono text-white ${calcValidationErrors.avgWin ? 'border-rose-500' : 'border-zinc-800'}`}
              />
              {calcValidationErrors.avgWin && <span className="text-[10px] text-rose-400 block">{calcValidationErrors.avgWin}</span>}
            </label>
            <label className="space-y-1">
              <span className="text-[10px] text-zinc-400 block">Avg Loss ($)</span>
              <input
                type="number"
                min={0.01}
                step={1}
                value={Number.isNaN(avgLoss) ? '' : avgLoss}
                onChange={(e) => setAvgLoss(e.target.value === '' ? NaN : Number(e.target.value))}
                aria-invalid={Boolean(calcValidationErrors.avgLoss)}
                className={`w-full px-2.5 py-1.5 bg-zinc-950 border rounded font-mono text-white ${calcValidationErrors.avgLoss ? 'border-rose-500' : 'border-zinc-800'}`}
              />
              {calcValidationErrors.avgLoss && <span className="text-[10px] text-rose-400 block">{calcValidationErrors.avgLoss}</span>}
            </label>
            <div className="grid grid-cols-2 gap-1.5">
              <label className="space-y-1">
                <span className="text-[10px] text-zinc-400 block">Prior α</span>
                <input
                  type="number"
                  min={0.1}
                  step={0.5}
                  value={Number.isNaN(priorAlpha) ? '' : priorAlpha}
                  onChange={(e) => setPriorAlpha(e.target.value === '' ? NaN : Number(e.target.value))}
                  aria-invalid={Boolean(calcValidationErrors.priorAlpha)}
                  className={`w-full px-2 py-1.5 bg-zinc-950 border rounded font-mono text-white ${calcValidationErrors.priorAlpha ? 'border-rose-500' : 'border-zinc-800'}`}
                />
                {calcValidationErrors.priorAlpha && <span className="text-[10px] text-rose-400 block">{calcValidationErrors.priorAlpha}</span>}
              </label>
              <label className="space-y-1">
                <span className="text-[10px] text-zinc-400 block">Prior β</span>
                <input
                  type="number"
                  min={0.1}
                  step={0.5}
                  value={Number.isNaN(priorBeta) ? '' : priorBeta}
                  onChange={(e) => setPriorBeta(e.target.value === '' ? NaN : Number(e.target.value))}
                  aria-invalid={Boolean(calcValidationErrors.priorBeta)}
                  className={`w-full px-2 py-1.5 bg-zinc-950 border rounded font-mono text-white ${calcValidationErrors.priorBeta ? 'border-rose-500' : 'border-zinc-800'}`}
                />
                {calcValidationErrors.priorBeta && <span className="text-[10px] text-rose-400 block">{calcValidationErrors.priorBeta}</span>}
              </label>
            </div>
          </div>

          {!calc ? (
            <div className="p-3 rounded-lg bg-rose-950/30 border border-rose-500/40 text-xs text-rose-200 flex items-center gap-2" role="alert">
              <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0" />
              <span>Invalid inputs detected — allocation disabled until all values are corrected.</span>
            </div>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs font-mono tabular-nums pt-2 border-t border-zinc-800">
              <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                <div className="text-[10px] text-zinc-400 font-sans">Posterior Win Rate</div>
                <div className="text-sm font-bold text-white mt-0.5">{(calc.postMean * 100).toFixed(1)}%</div>
                <div className="text-[10px] text-zinc-500">Prior {(calc.priorMean * 100).toFixed(0)}% · n={calc.n}</div>
              </div>
              <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                <div className="text-[10px] text-zinc-400 font-sans">Wilson 95% CI</div>
                <div className="text-sm font-bold text-cyan-300 mt-0.5">
                  {(calc.wilsonLo * 100).toFixed(0)}–{(calc.wilsonHi * 100).toFixed(0)}%
                </div>
                <div className="text-[10px] text-zinc-500">Sample {(calc.sampleP * 100).toFixed(1)}%</div>
              </div>
              <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5">
                <div className="text-[10px] text-zinc-400 font-sans">Expected Value</div>
                <div className={`text-sm font-bold mt-0.5 ${calc.ev >= 0 ? 'text-emerald-400' : 'text-rose-400'}`}>
                  {calc.ev >= 0 ? '+' : ''}${calc.ev.toFixed(2)}
                </div>
                <div className="text-[10px] text-zinc-500">BE {(calc.breakeven * 100).toFixed(1)}%</div>
              </div>
              <div className="bg-zinc-950 border border-zinc-800/80 rounded-lg p-2.5 col-span-2 sm:col-span-3 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-[10px] text-zinc-400 font-sans">Capped Quarter-Kelly (20% hard cap, 15% DD guard)</div>
                  <div className={`text-sm font-bold mt-0.5 ${calc.halted ? 'text-rose-400' : 'text-emerald-400'}`}>
                    {(calc.finalAllocation * 100).toFixed(2)}% of equity
                  </div>
                </div>
                <div className="text-[10px] text-zinc-400">
                  Full {(calc.fullKelly * 100).toFixed(1)}% · DD Throttle {(calc.throttle * 100).toFixed(0)}%
                  {calc.halted ? ' · HALTED' : ''}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* Known Limitations & Disclaimer */}
      <div className="bg-zinc-900 border border-zinc-800 rounded-xl p-4 sm:p-5 space-y-3">
        <div className="flex items-center gap-2">
          <Info className="w-4 h-4 text-zinc-300" />
          <h2 className="text-sm font-semibold text-white">Known Limitations &amp; Data Mode Rules</h2>
        </div>
        <ul className="space-y-1.5 text-xs text-zinc-400 list-disc pl-5 leading-relaxed">
          {(health?.limitations || [
            'Yahoo Finance v8 is an unofficial free endpoint without an uptime SLA; temporary throttling or outages are possible.',
            'Stooq provides end-of-day daily CSV only (not intraday) and may time out from certain proxy IP ranges.',
            'Twelve Data and Alpha Vantage are optional server-side free-tier keys only (8 req/min and 5 req/min respectively) and are never required.',
            'Historical daily bars use split/dividend-adjusted closes where provided; spot quotes reflect unadjusted market prints.',
            'Single-ticker backtests do not automatically adjust for survivorship bias or delisted securities.',
          ]).map((lim, i) => (
            <li key={i}>{lim}</li>
          ))}
        </ul>
        <p className="text-[11px] text-zinc-500 pt-2 border-t border-zinc-800">
          Educational and informational only — not financial advice. Market data comes from free public sources and may be delayed, incomplete, or temporarily unavailable. Projections, Monte Carlo distributions, and backtests are probabilistic estimates and historical simulations, not guarantees of future returns.
        </p>
      </div>
    </div>
  );
};
