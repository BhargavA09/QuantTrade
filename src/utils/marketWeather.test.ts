import { describe, it, expect } from 'vitest';
import {
  computeMarketWeather,
  parseDriftPercent,
  WEATHER_RULE_BANDS,
  type WeatherBarInput
} from './marketWeather';

function makeCalmUptrendBars(count = 25): WeatherBarInput[] {
  const bars: WeatherBarInput[] = [];
  let price = 100;
  for (let i = 0; i < count; i++) {
    // Small steady daily move (~0.3% avg, very low realized vol < 10%)
    price *= i % 2 === 0 ? 1.004 : 1.002;
    bars.push({
      close: Number(price.toFixed(2)),
      volume: i === count - 1 ? 1_650_000 : 1_000_000, // 1.65x RVOL (Active / Favorable)
      ema20: Number((price * 0.99).toFixed(2)),
      ema50: Number((price * 0.94).toFixed(2))
    });
  }
  return bars;
}

function makeStormBars(count = 25): WeatherBarInput[] {
  const bars: WeatherBarInput[] = [];
  let price = 120;
  for (let i = 0; i < count; i++) {
    // Wide alternating drops/rebounds -> high realized volatility > 60% annualized
    price *= i % 2 === 0 ? 0.94 : 1.03;
    bars.push({
      close: Number(price.toFixed(2)),
      volume: i === count - 1 ? 3_200_000 : 1_000_000, // 3.2x RVOL (Spike / Caution)
      ema20: Number((price * 0.92).toFixed(2)),
      ema50: Number((price * 1.06).toFixed(2))
    });
  }
  return bars;
}

function makeBarsWithTargetVol(dailyReturns: number[], lastVolume = 1_000_000): WeatherBarInput[] {
  const bars: WeatherBarInput[] = [{ close: 100, volume: 1_000_000, ema20: 100, ema50: 100 }];
  let price = 100;
  dailyReturns.forEach((r, idx) => {
    price *= Math.exp(r);
    bars.push({
      close: Number(price.toFixed(4)),
      volume: idx === dailyReturns.length - 1 ? lastVolume : 1_000_000,
      ema20: 100,
      ema50: 100
    });
  });
  return bars;
}

describe('parseDriftPercent', () => {
  it('parses signed and unsigned percentage strings', () => {
    expect(parseDriftPercent('+1.2% Drift')).toBe(1.2);
    expect(parseDriftPercent('-0.85%')).toBe(-0.85);
    expect(parseDriftPercent('  2.5 %/d ')).toBe(2.5);
  });

  it('returns null for missing or malformed inputs', () => {
    expect(parseDriftPercent(null)).toBeNull();
    expect(parseDriftPercent(undefined)).toBeNull();
    expect(parseDriftPercent('no percent here')).toBeNull();
    expect(parseDriftPercent('')).toBeNull();
  });
});

describe('computeMarketWeather', () => {
  it('scores a constructive, calm, active setup as SUNNY across all 4 dials', () => {
    const result = computeMarketWeather({
      ticker: 'aapl',
      currentPrice: 185.5,
      bars: makeCalmUptrendBars(25),
      hasHistoricalCandles: true,
      kalmanTrendDrift: '+2.4% Drift',
      signalConfidence: 88,
      signalIsBullish: true,
      detectedPatternBias: 'bullish',
      detectedPatternConfidence: 90,
      newsSentimentScores: [0.65, 0.45, 0.55],
      dataMode: 'LIVE'
    });

    expect(result.ticker).toBe('AAPL');
    expect(result.regime).toBe('SUNNY');
    expect(result.regimeLabel).toBe('Sunny');
    expect(result.score).not.toBeNull();
    expect(result.score!).toBeGreaterThanOrEqual(68);
    expect(result.availableCount).toBe(4);
    expect(result.isPartial).toBe(false);
    expect(result.dataMode).toBe('LIVE');
    expect(result.rules).toEqual(WEATHER_RULE_BANDS);
    expect(result.dials.every((d) => d.score !== null && d.status === 'FAVORABLE')).toBe(true);
    expect(result.whatWouldChange).toContain('68');
  });

  it('scores high volatility, bearish drift, spike volume, and bearish sentiment as STORM_WATCH', () => {
    const result = computeMarketWeather({
      ticker: 'NVDA',
      currentPrice: 92.1,
      bars: makeStormBars(25),
      hasHistoricalCandles: true,
      kalmanTrendDrift: '-3.1% Drift',
      signalConfidence: 85,
      signalIsBullish: false,
      detectedPatternBias: 'bearish',
      detectedPatternConfidence: 88,
      newsSentimentScores: [-0.8, -0.6],
      dataMode: 'LIVE'
    });

    expect(result.regime).toBe('STORM_WATCH');
    expect(result.regimeLabel).toBe('Storm Watch');
    expect(result.score).not.toBeNull();
    expect(result.score!).toBeLessThan(38);
    expect(result.availableCount).toBe(4);
    expect(result.isPartial).toBe(false);
    expect(result.dials.every((d) => d.status === 'CAUTION')).toBe(true);
    const volDial = result.dials.find((d) => d.id === 'volatility')!;
    expect(volDial.statusLabel).toBe('Stormy');
    const actDial = result.dials.find((d) => d.id === 'activity')!;
    expect(actDial.statusLabel).toBe('Spike');
    expect(result.whatWouldChange).toContain('38+');
  });

  it('classifies PARTLY_CLOUDY (52-67) and OVERCAST (38-51) regime thresholds accurately', () => {
    // Mixed positive drift + moderate vol (~27% ann) + steady volume (1.0x) -> PARTLY_CLOUDY
    const partlyBars = makeBarsWithTargetVol(
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 0.017 : -0.017)),
      1_000_000
    );
    const partly = computeMarketWeather({
      ticker: 'MSFT',
      currentPrice: 410,
      bars: partlyBars,
      hasHistoricalCandles: true,
      kalmanTrendDrift: '+0.4% Drift',
      signalConfidence: 55,
      signalIsBullish: true,
      dataMode: 'CACHED'
    });
    expect(partly.dataMode).toBe('CACHED');
    expect(partly.score!).toBeGreaterThanOrEqual(52);
    expect(partly.score!).toBeLessThan(68);
    expect(partly.regime).toBe('PARTLY_CLOUDY');
    expect(partly.regimeLabel).toBe('Partly Cloudy');

    // Mildly negative drift + elevated-moderate vol + thin volume (0.6x) -> OVERCAST
    const overcastBars = makeBarsWithTargetVol(
      Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? 0.022 : -0.022)),
      600_000
    );
    const overcast = computeMarketWeather({
      ticker: 'TSLA',
      currentPrice: 220,
      bars: overcastBars,
      hasHistoricalCandles: true,
      kalmanTrendDrift: '-0.6% Drift',
      signalConfidence: 55,
      signalIsBullish: false,
      dataMode: 'STALE'
    });
    expect(overcast.dataMode).toBe('STALE');
    expect(overcast.score!).toBeGreaterThanOrEqual(38);
    expect(overcast.score!).toBeLessThan(52);
    expect(overcast.regime).toBe('OVERCAST');
    expect(overcast.regimeLabel).toBe('Overcast');
  });

  it('returns UNAVAILABLE with zero fabricated values when price or all inputs are missing', () => {
    const noPrice = computeMarketWeather({
      ticker: 'ZZZZ',
      currentPrice: 0,
      bars: makeCalmUptrendBars(25),
      hasHistoricalCandles: true,
      kalmanTrendDrift: '+2.0% Drift',
      garchVolatilityRisk: 'LOW',
      signalConfidence: 80,
      signalIsBullish: true,
      newsSentimentScores: [0.5],
      dataMode: 'LIVE'
    });

    expect(noPrice.regime).toBe('UNAVAILABLE');
    expect(noPrice.regimeLabel).toBe('Unavailable');
    expect(noPrice.score).toBeNull();
    expect(noPrice.availableCount).toBe(0);
    expect(noPrice.isPartial).toBe(false);
    expect(noPrice.dataMode).toBe('UNAVAILABLE');
    expect(noPrice.dials.every((d) => d.status === 'UNAVAILABLE' && d.score === null && d.displayValue === 'Unavailable')).toBe(true);

    const emptyInputs = computeMarketWeather({
      ticker: '',
      currentPrice: 100,
      bars: [],
      hasHistoricalCandles: false,
      quoteVolume: 250_000,
      dataMode: 'LIVE'
    });

    expect(emptyInputs.ticker).toBe('—');
    expect(emptyInputs.regime).toBe('UNAVAILABLE');
    expect(emptyInputs.score).toBeNull();
    expect(emptyInputs.availableCount).toBe(0);
    const activity = emptyInputs.dials.find((d) => d.id === 'activity')!;
    expect(activity.status).toBe('UNAVAILABLE');
    expect(activity.whyItMatters).toContain('250,000');
  });

  it('excludes unavailable dials from the composite average and flags partial coverage', () => {
    const result = computeMarketWeather({
      ticker: 'SPY',
      currentPrice: 520,
      bars: [],
      hasHistoricalCandles: false,
      kalmanTrendDrift: '+2.0% Drift', // 50 + 2*14 = 78
      signalConfidence: 70, // bullish: 50 + 20*0.85 = 67
      signalIsBullish: true,
      dataMode: 'LIVE'
    });

    expect(result.availableCount).toBe(2);
    expect(result.isPartial).toBe(true);
    // Trend: 50 + 2*14 = 78; Sentiment: 50 + 0.70*42 = 79.4 -> mean 78.7 -> 79 (NOT dragged toward 50)
    expect(result.score).toBe(79);
    expect(result.regime).toBe('SUNNY');
    expect(result.scoringNote).toContain('2/4');
    expect(result.dials.find((d) => d.id === 'volatility')?.status).toBe('UNAVAILABLE');
    expect(result.dials.find((d) => d.id === 'activity')?.status).toBe('UNAVAILABLE');
  });

  it('prefers realized OHLCV volatility over garchVolatilityRisk and ignores malformed numbers', () => {
    const withRealBars = computeMarketWeather({
      ticker: 'AMD',
      currentPrice: 150,
      bars: makeStormBars(20),
      hasHistoricalCandles: true,
      garchVolatilityRisk: 'LOW', // must be ignored when >=6 real bars exist
      newsSentimentScores: [Number.NaN, Number.POSITIVE_INFINITY, undefined, null],
      dataMode: 'LIVE'
    });

    const volFromBars = withRealBars.dials.find((d) => d.id === 'volatility')!;
    expect(volFromBars.source).toContain('Realized Vol');
    expect(volFromBars.status).toBe('CAUTION');
    expect(withRealBars.dials.find((d) => d.id === 'sentiment')?.status).toBe('UNAVAILABLE');

    const withGarchFallback = computeMarketWeather({
      ticker: 'AMD',
      currentPrice: 150,
      bars: [{ close: 150, volume: 1000 }],
      hasHistoricalCandles: true,
      garchVolatilityRisk: 'ELEVATED',
      dataMode: 'LIVE'
    });

    const volFromGarch = withGarchFallback.dials.find((d) => d.id === 'volatility')!;
    expect(volFromGarch.source).toBe('Adaptive GARCH Tier');
    expect(volFromGarch.displayValue).toBe('ELEVATED Risk');
    expect(volFromGarch.score).toBe(20);
  });

  it('lowers the sentiment dial on bearish confidence and labels bearish-signal vs bullish-pattern conflicts honestly', () => {
    // High-confidence bearish signal alone must score well below 50 (Caution)
    const bearOnly72 = computeMarketWeather({
      ticker: 'NVDA',
      currentPrice: 135,
      signalConfidence: 72,
      signalIsBullish: false,
      dataMode: 'LIVE'
    });
    const bearOnly90 = computeMarketWeather({
      ticker: 'NVDA',
      currentPrice: 135,
      signalConfidence: 90,
      signalIsBullish: false,
      dataMode: 'LIVE'
    });
    const d72 = bearOnly72.dials.find((d) => d.id === 'sentiment')!;
    const d90 = bearOnly90.dials.find((d) => d.id === 'sentiment')!;
    expect(d72.score!).toBeLessThan(30);
    expect(d72.status).toBe('CAUTION');
    expect(d90.score!).toBeLessThan(d72.score!);
    expect(d72.displayValue).toBe('72% bearish signal');

    // Conflicting 72% bearish signal + Bull Flag pattern must NOT read Favorable or claim agreement
    const conflict = computeMarketWeather({
      ticker: 'NVDA',
      currentPrice: 135,
      signalConfidence: 72,
      signalIsBullish: false,
      detectedPatternBias: 'bullish',
      detectedPatternName: 'Bull Flag',
      detectedPatternConfidence: 82,
      dataMode: 'LIVE'
    });
    const sent = conflict.dials.find((d) => d.id === 'sentiment')!;
    expect(sent.displayValue).toBe('72% bearish signal · Bull Flag pattern');
    expect(sent.status).toBe('NEUTRAL');
    expect(sent.statusLabel).toBe('Mixed');
    expect(sent.score!).toBeGreaterThanOrEqual(40);
    expect(sent.score!).toBeLessThan(60);
    expect(sent.whyItMatters.toLowerCase()).toContain('mixed');
    expect(sent.whyItMatters.toLowerCase()).toContain('conflicts');
    expect(sent.whyItMatters.toLowerCase()).not.toContain('agree on constructive conviction');

    // Even when multiple bullish inputs pull the mean >= 62, conflict with a bearish signal must stay Mixed (never Favorable)
    const conflictSkewedBullish = computeMarketWeather({
      ticker: 'NVDA',
      currentPrice: 135,
      signalConfidence: 52,
      signalIsBullish: false,
      detectedPatternBias: 'bullish',
      detectedPatternName: 'Ascending Triangle',
      detectedPatternConfidence: 95,
      newsSentimentScores: [0.95, 0.9],
      dataMode: 'LIVE'
    });
    const skewedSent = conflictSkewedBullish.dials.find((d) => d.id === 'sentiment')!;
    expect(skewedSent.score!).toBeGreaterThanOrEqual(62);
    expect(skewedSent.status).toBe('NEUTRAL');
    expect(skewedSent.statusLabel).toBe('Mixed');
    expect(skewedSent.whyItMatters.toLowerCase()).toContain('mixed');
  });
});
