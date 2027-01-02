import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  Newspaper,
  RotateCw,
  Globe,
  ExternalLink,
  Search,
  ArrowRight,
  ShieldAlert,
  TrendingUp,
  TrendingDown,
  Minus,
  VolumeX,
  Zap,
  X
} from 'lucide-react';
import {
  fetchGlobalNewsStreamData,
  LiveNewsEvent,
  GlobalNewsNoiseSummary,
  NewsSourceGroup
} from '../../services/api/analysisService';

interface NewsCatalystViewProps {
  onSelectTicker?: (ticker: string) => void;
}

type SourceTab = 'ALL' | NewsSourceGroup;

const SOURCE_TABS: { id: SourceTab; label: string }[] = [
  { id: 'ALL', label: 'All Global' },
  { id: 'BLOOMBERG', label: 'Bloomberg' },
  { id: 'GOV_CENTRAL_BANK', label: 'Gov & Central Banks' },
  { id: 'FINANCIAL_WIRE', label: 'Financial Wires' },
  { id: 'GLOBAL_REGIONAL', label: 'Regional Markets' }
];

const REGION_OPTIONS = ['ALL', 'North America', 'Europe', 'Asia-Pacific', 'Global'];

function formatWireTime(raw?: string): string {
  if (!raw) return 'Live';
  const dt = new Date(raw);
  if (Number.isNaN(dt.getTime())) return 'Live';
  const now = Date.now();
  const diffMin = Math.max(0, Math.round((now - dt.getTime()) / 60000));
  if (diffMin < 1) return 'Just now';
  if (diffMin < 60) return `${diffMin}m ago`;
  if (diffMin < 1440) return `${Math.floor(diffMin / 60)}h ago`;
  return dt.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function formatSafeExternalUrl(raw?: string): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'https:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export const NewsCatalystView: React.FC<NewsCatalystViewProps> = ({ onSelectTicker }) => {
  const [events, setEvents] = useState<LiveNewsEvent[]>([]);
  const [noiseSummary, setNoiseSummary] = useState<GlobalNewsNoiseSummary | null>(null);
  const [activeSourcesCount, setActiveSourcesCount] = useState<number>(0);
  const [isLiveWire, setIsLiveWire] = useState<boolean>(false);
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [isRefreshing, setIsRefreshing] = useState<boolean>(false);
  const [lastSyncTime, setLastSyncTime] = useState<string>('Connecting...');

  // Filters
  const [sourceTab, setSourceTab] = useState<SourceTab>('ALL');
  const [regionFilter, setRegionFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  const loadGlobalStream = useCallback(async (forceRefresh = false) => {
    if (forceRefresh) {
      setIsRefreshing(true);
    } else {
      setIsLoading((prev) => (events.length === 0 ? true : prev));
    }

    try {
      const payload = await fetchGlobalNewsStreamData({ refresh: forceRefresh });
      setEvents(payload.events);
      setNoiseSummary(payload.noise_summary);
      setActiveSourcesCount(payload.sources_active.length);
      setIsLiveWire(payload.is_live_wire);
      setLastSyncTime(
        new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
      );
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  }, [events.length]);

  useEffect(() => {
    loadGlobalStream(false);
    const interval = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      loadGlobalStream(false);
    }, 45000);
    return () => clearInterval(interval);
  }, [loadGlobalStream]);

  // Client-side filtered stream
  const filteredEvents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return events.filter((item) => {
      if (sourceTab !== 'ALL' && item.source_group !== sourceTab) return false;
      if (regionFilter !== 'ALL' && item.region !== regionFilter) return false;
      if (q) {
        const hay = `${item.title} ${item.source} ${item.source_type || ''} ${item.region} ${(item.impacted_tickers || []).join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [events, sourceTab, regionFilter, searchQuery]);

  // Compute live noise-vs-signal ratios for the currently visible stream
  const viewStats = useMemo(() => {
    const total = filteredEvents.length;
    if (total === 0) {
      return {
        total: 0,
        noiseCount: noiseSummary?.noise_count ?? 0,
        catalystCount: noiseSummary?.catalyst_count ?? 0,
        noisePct: noiseSummary?.noise_ratio_pct ?? 80,
        signalPct: noiseSummary?.signal_ratio_pct ?? 20
      };
    }

    const catalystCount = filteredEvents.filter((e) => e.signal_class === 'CATALYST_SIGNAL').length;
    const noiseCount = total - catalystCount;
    const noisePct = Math.round((noiseCount / total) * 100);
    return {
      total,
      noiseCount,
      catalystCount,
      noisePct,
      signalPct: Math.max(0, 100 - noisePct)
    };
  }, [filteredEvents, noiseSummary]);

  // Focused event in Section 2 (defaults to first catalyst or first item in list)
  const selectedEvent = useMemo(() => {
    if (filteredEvents.length === 0) return null;
    if (selectedEventId) {
      const found = filteredEvents.find((e) => e.id === selectedEventId);
      if (found) return found;
    }
    return filteredEvents.find((e) => e.signal_class === 'CATALYST_SIGNAL') || filteredEvents[0];
  }, [filteredEvents, selectedEventId]);

  // Only high-signal catalysts (filters out daily noise)
  const highSignalCatalysts = useMemo(() => {
    return filteredEvents.filter((e) => e.signal_class === 'CATALYST_SIGNAL').slice(0, 5);
  }, [filteredEvents]);

  // Source group counts for tab buttons
  const groupCounts = useMemo(() => {
    const counts: Record<string, number> = {
      ALL: events.length,
      BLOOMBERG: 0,
      GOV_CENTRAL_BANK: 0,
      FINANCIAL_WIRE: 0,
      GLOBAL_REGIONAL: 0
    };
    events.forEach((e) => {
      if (e.source_group && counts[e.source_group] !== undefined) {
        counts[e.source_group] += 1;
      }
    });
    return counts;
  }, [events]);

  const resetFilters = () => {
    setSourceTab('ALL');
    setRegionFilter('ALL');
    setSearchQuery('');
  };

  const selectedNoiseScore = selectedEvent?.noise_score ?? 80;
  const selectedSignalScore = selectedEvent?.signal_score ?? Math.max(0, 100 - selectedNoiseScore);
  const selectedIsCatalyst = selectedEvent?.signal_class === 'CATALYST_SIGNAL';
  const selectedSafeUrl = formatSafeExternalUrl(selectedEvent?.link);

  return (
    <div className="space-y-5">
      {/* Top Workspace Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-5 rounded-xl bg-zinc-900/70 border border-zinc-800">
        <div className="space-y-1">
          <div className="flex items-center gap-2.5">
            <Newspaper className="w-5 h-5 text-emerald-400 shrink-0" />
            <h1 className="text-lg sm:text-xl font-bold text-white tracking-tight">
              Global Live News &amp; Stock Noise Filter
            </h1>
          </div>
          <p className="text-xs text-zinc-400">
            Live feeds from Bloomberg, Government &amp; Central Banks, and Financial Wires — paired with a stock noise filter.
          </p>
        </div>

        <div className="flex items-center gap-3 text-xs font-mono shrink-0">
          <div className="flex items-center gap-2 text-zinc-400 tabular-nums">
            {isLiveWire && <span className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse" />}
            <span className={isLiveWire ? 'text-emerald-400 font-semibold' : 'text-zinc-400'}>
              {isLiveWire ? `${activeSourcesCount || 15}+ Global Feeds Live` : 'Syncing Feeds'}
            </span>
            <span className="text-zinc-600">·</span>
            <span className="text-zinc-400">{lastSyncTime}</span>
          </div>

          <button
            onClick={() => loadGlobalStream(true)}
            disabled={isRefreshing}
            className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 border border-zinc-700 flex items-center gap-1.5 transition-colors disabled:opacity-50 whitespace-nowrap"
          >
            <RotateCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin text-emerald-400' : ''}`} />
            <span>{isRefreshing ? 'Updating...' : 'Refresh'}</span>
          </button>
        </div>
      </div>

      {/* Filter & Search Bar */}
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3 p-3.5 rounded-xl bg-zinc-900/50 border border-zinc-800 w-full min-w-0">
        {/* Source Group Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto no-scrollbar w-full lg:w-auto min-w-0 pb-0.5">
          {SOURCE_TABS.map((tab) => {
            const active = sourceTab === tab.id;
            const count = groupCounts[tab.id] ?? 0;
            return (
              <button
                key={tab.id}
                onClick={() => setSourceTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 flex items-center gap-1.5 ${
                  active
                    ? 'bg-emerald-600 text-white'
                    : 'bg-zinc-950 text-zinc-400 hover:text-zinc-200 border border-zinc-800'
                }`}
              >
                <span>{tab.label}</span>
                <span className={`font-mono text-[11px] tabular-nums ${active ? 'text-emerald-100' : 'text-zinc-500'}`}>
                  {count}
                </span>
              </button>
            );
          })}
        </div>

        {/* Region + Search */}
        <div className="flex flex-wrap sm:flex-nowrap items-center gap-2.5 w-full lg:w-auto min-w-0">
          <select
            value={regionFilter}
            onChange={(e) => setRegionFilter(e.target.value)}
            aria-label="Filter by region"
            className="px-2.5 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-200 focus:outline-none focus:border-emerald-500"
          >
            {REGION_OPTIONS.map((reg) => (
              <option key={reg} value={reg}>
                {reg === 'ALL' ? 'All Regions' : reg}
              </option>
            ))}
          </select>

          <div className="relative flex-1 sm:w-64">
            <Search className="w-3.5 h-3.5 text-zinc-500 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search news, gov agency, ticker..."
              className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-zinc-950 border border-zinc-800 text-xs text-zinc-100 placeholder-zinc-500 focus:outline-none focus:border-emerald-500"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                aria-label="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Main Two-Section Layout */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* SECTION 1: Global Live Financial & Government News Stream */}
        <section className="lg:col-span-7 min-w-0 rounded-xl bg-zinc-900/60 border border-zinc-800 overflow-hidden">
          <div className="px-4 py-3 border-b border-zinc-800 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Globe className="w-4 h-4 text-zinc-400" />
              <h2 className="text-sm font-semibold text-white">
                Section 1 · Global Live News Stream
              </h2>
            </div>
            <span className="text-xs font-mono text-zinc-400 tabular-nums">
              {filteredEvents.length} {filteredEvents.length === 1 ? 'headline' : 'headlines'}
            </span>
          </div>

          {isLoading ? (
            <div className="divide-y divide-zinc-800/70">
              {Array.from({ length: 7 }).map((_, i) => (
                <div key={i} className="p-4 space-y-2 animate-pulse">
                  <div className="flex justify-between">
                    <div className="h-3 w-48 bg-zinc-800 rounded" />
                    <div className="h-3 w-20 bg-zinc-800 rounded" />
                  </div>
                  <div className="h-4 w-full bg-zinc-800 rounded" />
                  <div className="h-3 w-36 bg-zinc-800 rounded" />
                </div>
              ))}
            </div>
          ) : filteredEvents.length === 0 ? (
            <div className="p-12 text-center space-y-3">
              <Newspaper className="w-7 h-7 text-zinc-600 mx-auto" />
              <p className="text-xs text-zinc-400">
                No live headlines match your current source, region, or search filter.
              </p>
              <button
                onClick={resetFilters}
                className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-xs text-zinc-200 border border-zinc-700"
              >
                Reset Filters
              </button>
            </div>
          ) : (
            <div className="divide-y divide-zinc-800/70 max-h-[760px] overflow-y-auto">
              {filteredEvents.map((item) => {
                const isSelected = selectedEvent?.id === item.id;
                const noisePct = item.noise_score ?? 80;
                const signalPct = item.signal_score ?? Math.max(0, 100 - noisePct);
                const isCatalyst = item.signal_class === 'CATALYST_SIGNAL';
                const isSectorNoise = item.signal_class === 'SECTOR_NOISE';
                const safeUrl = formatSafeExternalUrl(item.link);

                return (
                  <div
                    key={item.id}
                    onClick={() => setSelectedEventId(item.id)}
                    className={`p-4 cursor-pointer transition-colors space-y-2 ${
                      isSelected ? 'bg-zinc-800/60' : 'hover:bg-zinc-800/30'
                    }`}
                  >
                    {/* Metadata Row: Inline text separated by middle dot (Zero-Pill) */}
                    <div className="flex items-center justify-between gap-2 text-[11px] font-mono">
                      <div className="text-zinc-400 truncate">
                        <span className="text-zinc-200 font-semibold">{item.source}</span>
                        <span className="mx-1.5 text-zinc-600">·</span>
                        <span>{item.source_type || 'Wire'}</span>
                        <span className="mx-1.5 text-zinc-600">·</span>
                        <span>{item.region}</span>
                        <span className="mx-1.5 text-zinc-600">·</span>
                        <span className="tabular-nums text-zinc-500">{formatWireTime(item.pubDate)}</span>
                      </div>

                      <span
                        className={`shrink-0 font-semibold tabular-nums ${
                          isCatalyst
                            ? item.sentiment_score < -0.15
                              ? 'text-rose-400'
                              : 'text-emerald-400'
                            : isSectorNoise
                              ? 'text-amber-400'
                              : 'text-zinc-500'
                        }`}
                      >
                        {isCatalyst
                          ? `CATALYST · ${signalPct}% SIGNAL`
                          : isSectorNoise
                            ? `DRIFT · ${noisePct}% NOISE`
                            : `NOISE · ${noisePct}%`}
                      </span>
                    </div>

                    {/* Headline */}
                    <h3 className="text-sm font-medium text-zinc-100 leading-snug">
                      {item.title}
                    </h3>

                    {/* Bottom Action Row */}
                    <div className="flex items-center justify-between gap-2 pt-0.5 text-[11px] font-mono">
                      <div className="flex items-center gap-2 flex-wrap text-zinc-400">
                        {(item.impacted_tickers || []).slice(0, 3).map((sym) => (
                          <button
                            key={`${item.id}-${sym}`}
                            onClick={(e) => {
                              e.stopPropagation();
                              if (onSelectTicker) onSelectTicker(sym);
                            }}
                            className="text-zinc-300 hover:text-emerald-400 transition-colors"
                            title={`Open ${sym} in Terminal`}
                          >
                            ${sym}
                          </button>
                        ))}
                      </div>

                      {safeUrl && (
                        <a
                          href={safeUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(e) => e.stopPropagation()}
                          className="text-zinc-500 hover:text-zinc-200 flex items-center gap-1 shrink-0"
                        >
                          <span>Read Wire</span>
                          <ExternalLink className="w-3 h-3" />
                        </a>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        {/* SECTION 2: Impact Assessment — News Is Mostly Noise for Stocks */}
        <section className="lg:col-span-5 min-w-0 space-y-4 lg:sticky lg:top-20">
          {/* 2A. Core Principle & Stream Signal-to-Noise Ratio */}
          <div className="p-5 rounded-xl bg-zinc-900/60 border border-zinc-800 space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-white flex items-center gap-2">
                  <VolumeX className="w-4 h-4 text-amber-400 shrink-0" />
                  <span>Section 2 · Stock Impact (News Is Noise)</span>
                </h2>
                <p className="text-xs text-zinc-400 mt-1 leading-relaxed">
                  Daily financial &amp; political headlines mostly create temporary volatility. Only verified policy, regulatory, or earnings shifts change intrinsic stock value.
                </p>
              </div>
            </div>

            {/* Noise vs True Catalyst Split */}
            <div className="space-y-2 pt-1">
              <div className="flex items-baseline justify-between text-xs font-mono tabular-nums">
                <div>
                  <span className="text-xl font-bold text-zinc-100">{viewStats.noisePct}%</span>
                  <span className="text-zinc-400 ml-1.5">Market Noise ({viewStats.noiseCount})</span>
                </div>
                <div className="text-right">
                  <span className="text-xl font-bold text-emerald-400">{viewStats.signalPct}%</span>
                  <span className="text-zinc-400 ml-1.5">Real Catalysts ({viewStats.catalystCount})</span>
                </div>
              </div>

              <div className="h-2 w-full rounded-sm bg-zinc-800 overflow-hidden flex">
                <div
                  className="bg-zinc-500 transition-all duration-300"
                  style={{ width: `${viewStats.noisePct}%` }}
                />
                <div
                  className="bg-emerald-500 transition-all duration-300"
                  style={{ width: `${viewStats.signalPct}%` }}
                />
              </div>
            </div>
          </div>

          {/* 2B. Focused Headline Noise vs Impact Inspector */}
          {selectedEvent && (
            <div className="p-5 rounded-xl bg-zinc-900/60 border border-zinc-800 space-y-4">
              <div className="flex items-center justify-between gap-2 pb-3 border-b border-zinc-800">
                <div className="flex items-center gap-2">
                  {selectedIsCatalyst ? (
                    <Zap className="w-4 h-4 text-emerald-400 shrink-0" />
                  ) : (
                    <ShieldAlert className="w-4 h-4 text-amber-400 shrink-0" />
                  )}
                  <span
                    className={`text-xs font-mono font-bold uppercase tracking-wider ${
                      selectedIsCatalyst ? 'text-emerald-400' : 'text-amber-400'
                    }`}
                  >
                    {selectedIsCatalyst ? 'Real Stock Catalyst' : 'Routine Headline Noise'}
                  </span>
                </div>
                <span className="text-xs font-mono text-zinc-400 tabular-nums">
                  {selectedEvent.impact_horizon || 'Fades Intraday (Noise)'}
                </span>
              </div>

              <div className="space-y-1.5">
                <div className="text-[11px] font-mono text-zinc-400">
                  {selectedEvent.source} · {selectedEvent.region} · {formatWireTime(selectedEvent.pubDate)}
                </div>
                <h3 className="text-sm font-semibold text-white leading-snug">
                  {selectedEvent.title}
                </h3>
              </div>

              {/* Noise vs Signal Meter */}
              <div className="grid grid-cols-2 gap-3 pt-1 font-mono">
                <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800">
                  <span className="text-[10px] uppercase text-zinc-500 block">Noise Probability</span>
                  <span className="text-lg font-bold text-zinc-100 tabular-nums">
                    {selectedNoiseScore}%
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-zinc-950 border border-zinc-800">
                  <span className="text-[10px] uppercase text-zinc-500 block">Stock Signal</span>
                  <span
                    className={`text-lg font-bold tabular-nums ${
                      selectedIsCatalyst ? 'text-emerald-400' : 'text-zinc-400'
                    }`}
                  >
                    {selectedSignalScore}%
                  </span>
                </div>
              </div>

              {/* Plain-English Verdict */}
              <div className="text-xs text-zinc-300 leading-relaxed pt-1">
                <span className="text-zinc-500 font-mono uppercase text-[10px] block mb-1">
                  Why it is {selectedIsCatalyst ? 'material' : 'noise'} for stocks
                </span>
                {selectedEvent.noise_verdict || selectedEvent.market_thesis}
              </div>

              {/* Affected Tickers Table */}
              <div className="pt-2 border-t border-zinc-800 space-y-2">
                <div className="flex items-center justify-between text-[11px] font-mono text-zinc-500 uppercase">
                  <span>Related Tickers</span>
                  <span>Action</span>
                </div>
                <div className="divide-y divide-zinc-800/70">
                  {(selectedEvent.impacted_tickers || []).slice(0, 4).map((sym) => {
                    const isBull = selectedEvent.sentiment_score > 0.18;
                    const isBear = selectedEvent.sentiment_score < -0.18;
                    return (
                      <div key={sym} className="py-2 flex items-center justify-between text-xs">
                        <div className="flex items-center gap-2 font-mono">
                          <span className="font-bold text-white">{sym}</span>
                          <span className="text-zinc-600">·</span>
                          {!selectedIsCatalyst ? (
                            <span className="text-zinc-400 flex items-center gap-1">
                              <Minus className="w-3 h-3" /> Ignore Noise
                            </span>
                          ) : isBull ? (
                            <span className="text-emerald-400 flex items-center gap-1">
                              <TrendingUp className="w-3 h-3" /> Bullish Catalyst
                            </span>
                          ) : isBear ? (
                            <span className="text-rose-400 flex items-center gap-1">
                              <TrendingDown className="w-3 h-3" /> Bearish Headwind
                            </span>
                          ) : (
                            <span className="text-zinc-300">Watch Price Reaction</span>
                          )}
                        </div>

                        {onSelectTicker && (
                          <button
                            onClick={() => onSelectTicker(sym)}
                            className="text-emerald-400 hover:text-emerald-300 font-mono text-[11px] flex items-center gap-1"
                          >
                            <span>Open</span>
                            <ArrowRight className="w-3 h-3" />
                          </button>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>

              {selectedSafeUrl && (
                <div className="pt-2 border-t border-zinc-800">
                  <a
                    href={selectedSafeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-xs font-mono text-zinc-400 hover:text-white inline-flex items-center gap-1.5"
                  >
                    <span>Open Original Wire Dispatch</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              )}
            </div>
          )}

          {/* 2C. Filtered Catalysts Worth Watching (Noise Removed) */}
          <div className="p-5 rounded-xl bg-zinc-900/60 border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-mono font-semibold uppercase tracking-wider text-zinc-300">
                High-Signal Catalysts Only
              </h3>
              <span className="text-[11px] font-mono text-emerald-400 tabular-nums">
                {highSignalCatalysts.length} passed filter
              </span>
            </div>

            {highSignalCatalysts.length === 0 ? (
              <p className="text-xs text-zinc-500 leading-relaxed">
                No structural policy, regulatory, or earnings catalysts in the current view. Treat incoming headlines as routine market noise.
              </p>
            ) : (
              <div className="divide-y divide-zinc-800/70">
                {highSignalCatalysts.map((cat) => (
                  <button
                    key={cat.id}
                    onClick={() => setSelectedEventId(cat.id)}
                    className="w-full text-left py-2.5 hover:bg-zinc-800/30 transition-colors space-y-1 block"
                  >
                    <div className="flex items-center justify-between text-[11px] font-mono text-zinc-400">
                      <span>{cat.source} · {cat.region}</span>
                      <span className="text-emerald-400 tabular-nums">
                        {cat.signal_score ?? 65}% signal
                      </span>
                    </div>
                    <p className="text-xs text-zinc-100 line-clamp-2 leading-snug">
                      {cat.title}
                    </p>
                  </button>
                ))}
              </div>
            )}
          </div>
        </section>
      </div>
    </div>
  );
};
