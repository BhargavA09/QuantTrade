import type { IntradayScanMode, MarketWideIntradayPick } from '../../../services/api/marketWideScannerService';

export const INTRADAY_MODE_TABS: Array<{ id: IntradayScanMode; label: string }> = [
  { id: 'ALL', label: 'All Market EV' },
  { id: 'HIDDEN_GEMS', label: 'Hidden Gems' },
  { id: 'MOMENTUM', label: 'Momentum' },
  { id: 'BREAKOUT', label: 'Gap & Go' },
  { id: 'MEAN_REVERSION', label: 'Oversold Bounce' },
  { id: 'SHORT', label: 'Short Setups' },
  { id: 'PENNY', label: 'Penny (<$5)' },
];

export function fmtMoneyShort(val: number): string {
  if (!Number.isFinite(val) || val <= 0) return '—';
  if (val >= 1e9) return `$${(val / 1e9).toFixed(1)}B`;
  if (val >= 1e6) return `$${(val / 1e6).toFixed(1)}M`;
  if (val >= 1e3) return `$${(val / 1e3).toFixed(0)}K`;
  return `$${val.toFixed(0)}`;
}

export function fmtCapTier(tier: string): string {
  switch (tier) {
    case 'PENNY_RUNNER':
      return 'PENNY';
    case 'MICRO_CAP':
      return 'MICRO';
    case 'SMALL_CAP':
      return 'SMALL CAP';
    case 'MID_CAP':
      return 'MID CAP';
    case 'LARGE_CAP':
      return 'LARGE CAP';
    case 'MEGA_CAP':
      return 'MEGA CAP';
    default:
      return tier.replace(/_/g, ' ');
  }
}

export function currencySymbolForTicker(ticker: string): string {
  if (ticker.endsWith('.TO') || ticker.endsWith('.V')) return 'C$';
  if (ticker.endsWith('.L')) return '£';
  if (ticker.endsWith('.AS') || ticker.endsWith('.PA') || ticker.endsWith('.DE')) return '€';
  return '$';
}

export function priceDecimalsFor(price: number): number {
  if (price > 0 && price < 1) return 4;
  if (price > 0 && price < 5) return 3;
  return 2;
}

export function buildCopyPlanText(pick: MarketWideIntradayPick): string {
  const symCurr = currencySymbolForTicker(pick.ticker);
  const dec = priceDecimalsFor(pick.currentPrice);
  return [
    `INTRADAY PICK · ${pick.ticker} (${pick.name}) [${fmtCapTier(pick.capTier)} · ${pick.exchange}]`,
    `Direction: ${pick.direction} · Setup: ${pick.setupType.replace(/_/g, ' ')} · ${pick.recommendation.replace(/_/g, ' ')} · Score ${pick.recommendationScore}% · Net EV ${pick.expectedValuePct >= 0 ? '+' : ''}${pick.expectedValuePct.toFixed(2)}%`,
    `Spot: ${symCurr}${pick.currentPrice.toFixed(dec)} · VWAP: ${symCurr}${pick.vwap.toFixed(dec)} · RVol: ${pick.relativeVolume.toFixed(1)}x`,
    `Entry: ${symCurr}${pick.suggestedBuyEntry.toFixed(dec)} (Zone ${symCurr}${pick.suggestedBuyZone.min.toFixed(dec)} - ${symCurr}${pick.suggestedBuyZone.max.toFixed(dec)})`,
    `TP1 Scalp Trim (50%): ${symCurr}${pick.scalpTrimCap.toFixed(dec)} (${pick.direction === 'SHORT' ? '-' : '+'}${pick.scalpTrimGainPct.toFixed(1)}%)`,
    `TP2 Out Price Cap: ${symCurr}${pick.outPriceCap.toFixed(dec)} (${pick.direction === 'SHORT' ? '-' : '+'}${pick.outPriceCapGainPct.toFixed(1)}%)`,
    `Hard Stop-Loss: ${symCurr}${pick.hardStopLoss.toFixed(dec)} (-${pick.stopRiskPct.toFixed(1)}%) · R:R ${pick.riskRewardRatio}`,
    `Suggested Allocation (Half-Kelly): ${pick.recommendedAllocPct.toFixed(1)}% of equity`,
    `Window: ${pick.suggestiveTimeWindow} · Flat by ${pick.capOutTimeLimit}`,
    `Thesis: ${pick.thesis}`,
  ].join('\n');
}
