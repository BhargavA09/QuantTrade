import React from 'react';
import { ShieldCheck, ShieldAlert, Timer, Activity, TrendingUp, RotateCcw } from 'lucide-react';
import type { BotStatusResponse } from '../../../services/botTraderService';

interface BotSafetyStatusBarProps {
  status: BotStatusResponse | null;
  resettingKillSwitch: boolean;
  onResetKillSwitch: () => void;
}

export const BotSafetyStatusBar: React.FC<BotSafetyStatusBarProps> = ({
  status,
  resettingKillSwitch,
  onResetKillSwitch,
}) => {
  if (!status) return null;

  const rails = status.safetyRails || {
    orderCooldownSec: status.config?.orderCooldownSec ?? 300,
    maxSpreadPct: status.config?.maxSpreadPct ?? 0.75,
    dailyLossLimitPct: (status.config?.dailyLossLimitPct ?? 0.03) * 100,
    killSwitchLocked: Boolean(status.killSwitchTriggered),
  };
  const m = status.metrics;
  const locked = Boolean(status.killSwitchTriggered || rails.killSwitchLocked);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
      <div
        className={`rounded-lg border px-3 py-2.5 flex items-center justify-between gap-2 ${
          locked
            ? 'border-rose-500/50 bg-rose-950/35 text-rose-200'
            : 'border-zinc-800 bg-zinc-900/60 text-zinc-200'
        }`}
      >
        <div className="flex items-center gap-2 min-w-0">
          {locked ? (
            <ShieldAlert className="w-4 h-4 text-rose-400 shrink-0" />
          ) : (
            <ShieldCheck className="w-4 h-4 text-emerald-400 shrink-0" />
          )}
          <div className="min-w-0">
            <div className="text-[10px] uppercase text-zinc-400">Daily Loss Lock</div>
            <div className="font-mono font-semibold truncate">
              {locked ? 'LOCKED' : `Armed (${rails.dailyLossLimitPct.toFixed(1)}%)`}
            </div>
          </div>
        </div>
        {locked && (
          <button
            type="button"
            onClick={onResetKillSwitch}
            disabled={resettingKillSwitch}
            className="px-2 py-1 rounded text-[11px] font-medium bg-rose-600 hover:bg-rose-500 text-white inline-flex items-center gap-1 shrink-0 disabled:opacity-60"
          >
            <RotateCcw className="w-3 h-3" />
            <span>{resettingKillSwitch ? 'Resetting…' : 'Unlock'}</span>
          </button>
        )}
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5 flex items-center gap-2.5">
        <Timer className="w-4 h-4 text-cyan-400 shrink-0" />
        <div className="min-w-0">
          <div className="text-[10px] uppercase text-zinc-400">Order Cooldown</div>
          <div className="font-mono font-semibold text-zinc-100 tabular-nums">
            {rails.orderCooldownSec}s per symbol
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5 flex items-center gap-2.5">
        <Activity className="w-4 h-4 text-amber-400 shrink-0" />
        <div className="min-w-0">
          <div className="text-[10px] uppercase text-zinc-400">Spread Guard</div>
          <div className="font-mono font-semibold text-zinc-100 tabular-nums">
            Max {rails.maxSpreadPct.toFixed(2)}%
          </div>
        </div>
      </div>

      <div className="rounded-lg border border-zinc-800 bg-zinc-900/60 px-3 py-2.5 flex items-center gap-2.5">
        <TrendingUp className="w-4 h-4 text-emerald-400 shrink-0" />
        <div className="min-w-0">
          <div className="text-[10px] uppercase text-zinc-400">Trade Expectancy</div>
          <div className="font-mono font-semibold text-zinc-100 tabular-nums truncate">
            {m.closedTradeCount > 0 ? (
              <>
                <span className={(m.expectancyUsd ?? 0) >= 0 ? 'text-emerald-400' : 'text-rose-400'}>
                  {(m.expectancyUsd ?? 0) >= 0 ? '+' : ''}${(m.expectancyUsd ?? 0).toFixed(2)}
                </span>
                <span className="text-[10px] text-zinc-500 ml-1.5">
                  PF {m.profitFactor.toFixed(2)}
                </span>
              </>
            ) : (
              <span className="text-zinc-500">No closed trades yet</span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
