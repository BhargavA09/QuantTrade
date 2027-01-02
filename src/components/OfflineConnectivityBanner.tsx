import React, { useEffect, useState } from 'react';
import { Wifi, WifiOff, RefreshCw, AlertTriangle } from 'lucide-react';
import { offlineMarketVaultService, NetworkHealthState } from '../services/offlineMarketVaultService';
import { rateLimitBus, RateLimitState } from '../services/api/rateLimitBus';
import { defaultApiClient } from '../services/api/client';

export const OfflineConnectivityBanner: React.FC = () => {
  const [health, setHealth] = useState<NetworkHealthState>(() => offlineMarketVaultService.getNetworkHealth());
  const [rateLimit, setRateLimit] = useState<RateLimitState>(() => rateLimitBus.getState());
  const [isSyncing, setIsSyncing] = useState(false);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    const unsubNet = offlineMarketVaultService.subscribe((newHealth) => {
      setHealth(newHealth);
      if (!newHealth.isOnline) {
        setDismissed(false);
      }
    });
    const unsubRate = rateLimitBus.subscribe((next) => {
      setRateLimit(next);
      if (next.isRateLimited) {
        setDismissed(false);
      }
    });
    return () => {
      unsubNet();
      unsubRate();
    };
  }, []);

  const handleManualRetry = () => {
    setIsSyncing(true);
    defaultApiClient.resetCircuitBreakers();
    rateLimitBus.triggerUserRetry();
    setTimeout(() => setIsSyncing(false), 600);
  };

  if (dismissed && !rateLimit.isRateLimited && health.isOnline) return null;

  const isRateLimited = rateLimit.isRateLimited;
  const isCompleteOffline = !health.isOnline;

  // If online, good bandwidth, and not rate-limited, stay hidden
  if (!isRateLimited && !isCompleteOffline && !health.isMinimalInternet) {
    return null;
  }

  const toneClass = isRateLimited
    ? 'bg-rose-950/80 border-rose-500/40 text-rose-100'
    : isCompleteOffline
      ? 'bg-amber-950/75 border-amber-500/40 text-amber-100'
      : 'bg-blue-950/75 border-blue-500/40 text-blue-100';

  const heading = isRateLimited
    ? 'Rate Limit Reached (HTTP 429) — Degraded Mode'
    : isCompleteOffline
      ? 'Offline Mode Active'
      : 'Low-Bandwidth Connection';

  const detail = isRateLimited
    ? `${rateLimit.lastMessage || 'Auto-retries are paused.'}${rateLimit.retryAfterSec ? ` Suggested wait: ~${rateLimit.retryAfterSec}s.` : ''} Showing cached or offline workspace.`
    : 'Serving cached quotes & historical candles from your local browser vault when available.';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`w-full px-3 sm:px-6 py-2 border-b text-xs transition-colors ${toneClass}`}
    >
      <div className="max-w-[1440px] mx-auto flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-start sm:items-center gap-2 min-w-0">
          {isRateLimited ? (
            <AlertTriangle className="w-4 h-4 text-rose-400 shrink-0 mt-0.5 sm:mt-0" />
          ) : isCompleteOffline ? (
            <WifiOff className="w-4 h-4 text-amber-400 shrink-0 mt-0.5 sm:mt-0" />
          ) : (
            <Wifi className="w-4 h-4 text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
          )}
          <div className="flex flex-wrap items-center gap-1.5 min-w-0">
            <span className="font-semibold text-white">{heading}</span>
            <span className="text-zinc-300 hidden sm:inline">•</span>
            <span className="text-zinc-200/90 leading-snug">{detail}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 ml-auto shrink-0">
          <button
            type="button"
            onClick={handleManualRetry}
            disabled={isSyncing}
            className="flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-semibold bg-zinc-900/90 hover:bg-zinc-800 text-white border border-zinc-600 transition cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Retrying…' : 'Retry'}</span>
          </button>

          {!isRateLimited && (
            <button
              type="button"
              onClick={() => setDismissed(true)}
              className="px-2 py-1 rounded-md text-[11px] text-zinc-300 hover:text-white hover:bg-zinc-800/60 transition cursor-pointer"
            >
              Dismiss
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
