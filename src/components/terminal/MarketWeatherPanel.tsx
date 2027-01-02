import React, { useId, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  HelpCircle,
  Minus,
  ShieldCheck,
  TrendingUp,
  Waves,
  Gauge,
  CheckCircle2,
  CircleSlash
} from 'lucide-react';
import type {
  ConditionDial,
  ConditionDialId,
  DialStatus,
  MarketWeatherResult,
  WeatherRegimeId
} from '../../utils/marketWeather';

interface MarketWeatherPanelProps {
  weather: MarketWeatherResult;
}

const REGIME_STYLES: Record<
  WeatherRegimeId,
  {
    border: string;
    surface: string;
    accentText: string;
    scoreText: string;
    glow: string;
    badge: string;
  }
> = {
  SUNNY: {
    border: 'border-emerald-500/35',
    surface: 'from-emerald-950/35 via-zinc-900/75 to-zinc-900/65',
    accentText: 'text-emerald-300',
    scoreText: 'text-emerald-400',
    glow: 'shadow-emerald-950/40',
    badge: 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
  },
  PARTLY_CLOUDY: {
    border: 'border-amber-500/30',
    surface: 'from-amber-950/25 via-zinc-900/75 to-zinc-900/65',
    accentText: 'text-amber-200',
    scoreText: 'text-amber-300',
    glow: 'shadow-amber-950/30',
    badge: 'bg-amber-500/15 border-amber-500/35 text-amber-300'
  },
  OVERCAST: {
    border: 'border-zinc-700',
    surface: 'from-zinc-800/40 via-zinc-900/75 to-zinc-900/65',
    accentText: 'text-zinc-200',
    scoreText: 'text-zinc-200',
    glow: 'shadow-black/30',
    badge: 'bg-zinc-800 border-zinc-600 text-zinc-200'
  },
  STORM_WATCH: {
    border: 'border-rose-500/40',
    surface: 'from-rose-950/35 via-zinc-900/75 to-zinc-900/65',
    accentText: 'text-rose-300',
    scoreText: 'text-rose-400',
    glow: 'shadow-rose-950/40',
    badge: 'bg-rose-500/15 border-rose-500/40 text-rose-300'
  },
  UNAVAILABLE: {
    border: 'border-zinc-800',
    surface: 'from-zinc-900/80 via-zinc-900/70 to-zinc-900/60',
    accentText: 'text-zinc-400',
    scoreText: 'text-zinc-400',
    glow: 'shadow-black/20',
    badge: 'bg-zinc-800/80 border-zinc-700 text-zinc-400'
  }
};

const DIAL_STATUS_STYLE: Record<
  DialStatus,
  { bar: string; badgeText: string; badgeBg: string; border: string }
> = {
  FAVORABLE: {
    bar: 'bg-emerald-400',
    badgeText: 'text-emerald-300',
    badgeBg: 'bg-emerald-500/15 border-emerald-500/30',
    border: 'border-zinc-800 hover:border-emerald-500/35'
  },
  NEUTRAL: {
    bar: 'bg-amber-400',
    badgeText: 'text-amber-300',
    badgeBg: 'bg-amber-500/15 border-amber-500/30',
    border: 'border-zinc-800 hover:border-amber-500/30'
  },
  CAUTION: {
    bar: 'bg-rose-400',
    badgeText: 'text-rose-300',
    badgeBg: 'bg-rose-500/15 border-rose-500/30',
    border: 'border-zinc-800 hover:border-rose-500/35'
  },
  UNAVAILABLE: {
    bar: 'bg-zinc-700',
    badgeText: 'text-zinc-400',
    badgeBg: 'bg-zinc-800/80 border-zinc-700',
    border: 'border-zinc-800/80'
  }
};

const DIAL_ICONS: Record<ConditionDialId, React.ComponentType<{ className?: string }>> = {
  trend: TrendingUp,
  volatility: Waves,
  activity: Activity,
  sentiment: Gauge
};

function StatusGlyph({ status }: { status: DialStatus }) {
  if (status === 'FAVORABLE') return <CheckCircle2 className="w-3 h-3 shrink-0" aria-hidden="true" />;
  if (status === 'CAUTION') return <AlertTriangle className="w-3 h-3 shrink-0" aria-hidden="true" />;
  if (status === 'UNAVAILABLE') return <CircleSlash className="w-3 h-3 shrink-0" aria-hidden="true" />;
  return <Minus className="w-3 h-3 shrink-0" aria-hidden="true" />;
}

function WeatherEmblem({ regime }: { regime: WeatherRegimeId }) {
  if (regime === 'SUNNY') {
    return (
      <svg
        viewBox="0 0 64 64"
        className="w-12 h-12 shrink-0"
        aria-hidden="true"
        focusable="false"
      >
        <g className="origin-center motion-safe:animate-[spin_22s_linear_infinite]">
          {[0, 45, 90, 135, 180, 225, 270, 315].map((deg) => (
            <line
              key={deg}
              x1="32"
              y1="6"
              x2="32"
              y2="13"
              stroke="#fbbf24"
              strokeWidth="3"
              strokeLinecap="round"
              transform={`rotate(${deg} 32 32)`}
              opacity="0.85"
            />
          ))}
        </g>
        <circle cx="32" cy="32" r="13" fill="#34d399" opacity="0.22" className="animate-pulse-subtle motion-reduce:animate-none" />
        <circle cx="32" cy="32" r="10.5" fill="#fbbf24" />
      </svg>
    );
  }

  if (regime === 'PARTLY_CLOUDY') {
    return (
      <svg
        viewBox="0 0 64 64"
        className="w-12 h-12 shrink-0"
        aria-hidden="true"
        focusable="false"
      >
        <circle cx="25" cy="24" r="9.5" fill="#fbbf24" className="animate-pulse-subtle motion-reduce:animate-none" />
        <g className="animate-float motion-reduce:animate-none">
          <path
            d="M21 44h23a9 9 0 0 0 1-17.9A12 12 0 0 0 22.3 29 7.5 7.5 0 0 0 21 44Z"
            fill="#cbd5e1"
            opacity="0.92"
          />
        </g>
      </svg>
    );
  }

  if (regime === 'OVERCAST') {
    return (
      <svg
        viewBox="0 0 64 64"
        className="w-12 h-12 shrink-0"
        aria-hidden="true"
        focusable="false"
      >
        <path
          d="M16 34h26a7 7 0 0 0 .8-13.9A9.5 9.5 0 0 0 25 22.5a6 6 0 0 0-9 11.5Z"
          fill="#64748b"
          opacity="0.7"
        />
        <g className="animate-float motion-reduce:animate-none">
          <path
            d="M19 46h25a8.5 8.5 0 0 0 .9-16.9A11 11 0 0 0 24.4 31a7 7 0 0 0-5.4 15Z"
            fill="#94a3b8"
            opacity="0.95"
          />
        </g>
      </svg>
    );
  }

  if (regime === 'STORM_WATCH') {
    return (
      <svg
        viewBox="0 0 64 64"
        className="w-12 h-12 shrink-0"
        aria-hidden="true"
        focusable="false"
      >
        <g className="animate-float motion-reduce:animate-none">
          <path
            d="M17 37h29a8.5 8.5 0 0 0 1-16.9A11.5 11.5 0 0 0 24.6 22 7 7 0 0 0 17 37Z"
            fill="#475569"
          />
        </g>
        <path
          d="M34 36l-7 12h6l-3 10 11-14h-6l4-8h-5Z"
          fill="#fb7185"
          className="animate-pulse-subtle motion-reduce:animate-none"
        />
      </svg>
    );
  }

  return (
    <svg
      viewBox="0 0 64 64"
      className="w-12 h-12 shrink-0"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M18 42h27a8 8 0 0 0 .8-15.9A10.5 10.5 0 0 0 26 28a6.5 6.5 0 0 0-8 14Z"
        fill="none"
        stroke="#71717a"
        strokeWidth="2.5"
        strokeDasharray="4 3"
      />
      <line x1="16" y1="48" x2="48" y2="16" stroke="#71717a" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

function ConditionDialCard({ dial }: { dial: ConditionDial }) {
  const st = DIAL_STATUS_STYLE[dial.status];
  const Icon = DIAL_ICONS[dial.id];
  const pct = dial.score === null ? 0 : Math.max(0, Math.min(100, dial.score));
  const valueText =
    dial.score === null
      ? `${dial.label}: Unavailable (${dial.source})`
      : `${dial.label}: ${dial.statusLabel}, score ${dial.score} out of 100, ${dial.displayValue}`;

  return (
    <div
      className={`rounded-xl bg-zinc-950/70 border p-3.5 flex flex-col gap-2 transition-colors duration-300 motion-reduce:transition-none min-w-0 ${st.border}`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-bold uppercase tracking-wider text-zinc-300 flex items-center gap-1.5 min-w-0 truncate">
          <Icon className="w-3.5 h-3.5 text-zinc-400 shrink-0" aria-hidden="true" />
          <span className="truncate">{dial.label}</span>
        </span>
        <span
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold shrink-0 ${st.badgeBg} ${st.badgeText}`}
        >
          <StatusGlyph status={dial.status} />
          <span>{dial.statusLabel}</span>
        </span>
      </div>

      <div className="flex items-start justify-between gap-2 font-mono tabular-nums">
        <span
          className={`leading-snug break-words min-w-0 ${dial.displayValue.length > 22 ? 'text-xs' : 'text-sm'} font-bold ${dial.score === null ? 'text-zinc-500' : 'text-white'}`}
          title={dial.displayValue}
        >
          {dial.displayValue}
        </span>
        <span className="text-[11px] text-zinc-500 shrink-0 pt-0.5">
          {dial.score === null ? '—/100' : `${dial.score}/100`}
        </span>
      </div>

      <div
        role="meter"
        aria-label={`${dial.label} condition score`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={dial.score ?? undefined}
        aria-valuetext={valueText}
        className="w-full h-2 rounded-full bg-zinc-800/90 overflow-hidden"
      >
        <div
          className={`h-full rounded-full transition-[width,background-color] duration-500 ease-out motion-reduce:transition-none ${st.bar}`}
          style={{ width: `${dial.score === null ? 0 : Math.max(4, pct)}%` }}
        />
      </div>

      <div className="text-[10px] font-mono text-zinc-500 truncate" title={dial.source}>
        Source: {dial.source}
      </div>

      <p className="text-[11px] leading-snug text-zinc-400">
        {dial.whyItMatters}
      </p>
    </div>
  );
}

export const MarketWeatherPanel: React.FC<MarketWeatherPanelProps> = ({ weather }) => {
  const [showRules, setShowRules] = useState(false);
  const rulesPanelId = useId();
  const theme = REGIME_STYLES[weather.regime];

  const dataModeClass =
    weather.dataMode === 'LIVE'
      ? 'text-emerald-300 border-emerald-500/35 bg-emerald-500/10'
      : weather.dataMode === 'CACHED' || weather.dataMode === 'STALE'
        ? 'text-amber-300 border-amber-500/35 bg-amber-500/10'
        : 'text-zinc-400 border-zinc-700 bg-zinc-800/80';

  return (
    <section
      aria-label={`Market Weather and Regime for ${weather.ticker}`}
      className={`rounded-2xl bg-gradient-to-br border p-4 sm:p-5 shadow-xl space-y-4 transition-colors duration-300 motion-reduce:transition-none ${theme.surface} ${theme.border} ${theme.glow}`}
    >
      {/* Top Row: Weather Emblem + Headline + Regime Score */}
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div className="flex items-start sm:items-center gap-3.5 min-w-0">
          <WeatherEmblem regime={weather.regime} />
          <div className="min-w-0 space-y-1">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] font-mono uppercase tracking-widest text-zinc-400">
                Market Weather · {weather.ticker}
              </span>
              <span className={`px-2 py-0.5 rounded border text-[10px] font-mono font-bold uppercase ${theme.badge}`}>
                {weather.regimeLabel}
              </span>
              <span className={`px-1.5 py-0.5 rounded border text-[10px] font-mono uppercase ${dataModeClass}`}>
                {weather.dataMode}
              </span>
              {weather.isPartial && (
                <span className="px-1.5 py-0.5 rounded border border-amber-500/30 bg-amber-500/10 text-amber-300 text-[10px] font-mono">
                  Partial {weather.availableCount}/{weather.totalDials}
                </span>
              )}
            </div>
            <h3 className={`text-sm sm:text-base font-bold leading-snug ${theme.accentText}`}>
              {weather.headline}
            </h3>
          </div>
        </div>

        <div className="flex items-center gap-3 shrink-0 self-start md:self-center">
          <div className="rounded-xl bg-zinc-950/75 border border-zinc-800 px-3.5 py-2 text-right font-mono tabular-nums">
            <span className="text-[9px] uppercase tracking-wider text-zinc-500 block">
              Regime Score
            </span>
            <span className={`text-xl font-extrabold leading-tight ${theme.scoreText}`}>
              {weather.score === null ? '—' : weather.score}
              <span className="text-xs text-zinc-500 font-semibold">/100</span>
            </span>
          </div>
        </div>
      </div>

      {/* Four Condition Dials */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-3">
        {weather.dials.map((dial) => (
          <ConditionDialCard key={dial.id} dial={dial} />
        ))}
      </div>

      {/* Bottom Row: Test-and-Learn Flip Line + Transparent Calculation Toggle */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 pt-2 border-t border-zinc-800/80 text-xs">
        <p className="text-zinc-300 leading-snug">
          <span className="font-semibold text-white">What would change the weather? </span>
          <span className="text-zinc-400">{weather.whatWouldChange}</span>
        </p>

        <button
          type="button"
          onClick={() => setShowRules((prev) => !prev)}
          aria-expanded={showRules}
          aria-controls={rulesPanelId}
          className="inline-flex items-center gap-1.5 text-[11px] font-mono text-zinc-300 hover:text-white bg-zinc-950/70 hover:bg-zinc-800/80 border border-zinc-700/80 rounded-lg px-2.5 py-1.5 shrink-0 self-start sm:self-auto transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-400"
        >
          <HelpCircle className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
          <span>How this is calculated</span>
          {showRules ? (
            <ChevronUp className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          ) : (
            <ChevronDown className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
          )}
        </button>
      </div>

      {/* Expandable Transparent Scoring Rules */}
      {showRules && (
        <div
          id={rulesPanelId}
          role="region"
          aria-label="Market Weather calculation rules"
          className="rounded-xl bg-zinc-950/80 border border-zinc-800 p-3.5 space-y-3 text-xs"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-[11px] text-zinc-400">
            <span className="flex items-center gap-1.5 text-zinc-200 font-semibold">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-400 shrink-0" aria-hidden="true" />
              Transparent scoring rules ({weather.scoringNote})
            </span>
            <span className="font-mono text-[10px] text-zinc-500">
              SIMULATION / RESEARCH ONLY — no brokerage orders
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
            {weather.rules.map((band) => {
              const isCurrent = band.id === weather.regime;
              return (
                <div
                  key={band.id}
                  className={`rounded-lg border p-2.5 space-y-1 ${
                    isCurrent
                      ? 'bg-zinc-900 border-emerald-500/40'
                      : 'bg-zinc-900/40 border-zinc-800/80'
                  }`}
                >
                  <div className="flex items-center justify-between font-mono text-[11px]">
                    <span className={`font-bold ${isCurrent ? 'text-emerald-300' : 'text-zinc-200'}`}>
                      {band.label}
                    </span>
                    <span className="text-zinc-400">{band.range}</span>
                  </div>
                  <p className="text-[11px] leading-snug text-zinc-400">{band.meaning}</p>
                </div>
              );
            })}
          </div>

          <p className="text-[10px] font-mono text-zinc-500 leading-relaxed">
            Inputs reused strictly from existing terminal state: Trend (adaptive Kalman drift + EMA20/50 spread),
            Volatility (realized annualized log-return vol from ≥6 daily bars), Volume/Activity (20D RVOL vs ≥6 positive-volume bars),
            and Sentiment/Confidence (directional adaptive confidence + loaded news sentiment + detected chart pattern bias).
            Unavailable inputs are excluded from the average rather than filled in.
          </p>
        </div>
      )}
    </section>
  );
};
