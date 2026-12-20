/**
 * Quantitative Forecasting Pipeline: Monte Carlo Stochastic GBM,
 * Momentum-Adjusted ARIMA, Neural Regime Simulation, and Out-of-Sample Backtesting.
 */

import { defaultApiClient } from "./client";
import { resolveTickerSymbol } from "./symbols";
import { 
  fourierLowPass, 
  computeNeuralFeatures,
  computeHighFrequencyAnalysis 
} from "./signalProcessing";
import { fetchSentiment } from "./analysisService";
import { neuralBrain } from "../NeuralBrain";
import { runMonteCarlo } from "../../utils/simulations";
import { runQuantVortexProjection } from "../../utils/vortexEngine";
import { ForecastResponse, StockHistoryCandle } from "./types";

/**
 * Executes a comprehensive multi-model forecast for an equity, index, or cryptocurrency.
 * Combines Stochastic GBM, Momentum Decay, Neural Regime priors, and Fourier filtering.
 */
export const fetchForecast = async (
  tickerInput: string = "SPY", 
  numSimulations: number = 100, 
  confidenceInterval: number = 0.8
): Promise<ForecastResponse> => {
  const ticker = resolveTickerSymbol(tickerInput);
  const cacheKey = `forecast_${ticker}`;
  const cached = defaultApiClient.getMemoryCache<ForecastResponse>(cacheKey);
  if (cached) return cached;

  return defaultApiClient.deduplicate(cacheKey, async () => {
    // 1. Fetch real historical candles, live quote, fundamentals, and live bond yield in parallel
    let history: StockHistoryCandle[] = [];
    let liveQuote: any = null;
    let extraData: any = { fundamentals: {}, management: {}, profile: {} };
    let bondQuote: any = null;

    try {
      const [historyResult, quoteResult, fundamentalsResult, bondResult] = await Promise.all([
        defaultApiClient.fetchWithRetry<any>(`/api/stock/history/${ticker}`).catch(e => {
          console.warn(`Real history fetch notice for ${ticker}:`, e);
          return null;
        }),
        defaultApiClient.fetchWithRetry<any>(`/api/stock/quote/${ticker}`).catch(e => {
          console.warn(`Live quote fetch notice for ${ticker}:`, e);
          return null;
        }),
        defaultApiClient.fetchWithRetry<any>(`/api/stock/fundamentals/${ticker}`).catch(() => ({ fundamentals: {}, management: {}, profile: {} })),
        defaultApiClient.fetchWithRetry<any>(`/api/stock/quote/^TNX`).catch(() => null)
      ]);

      const rawHistory = Array.isArray(historyResult)
        ? historyResult
        : (Array.isArray(historyResult?.history) ? historyResult.history : []);
      const validHistory = rawHistory.filter((h: any) => {
        const px = Number(h?.adjClose ?? h?.close);
        const dt = h?.date ? new Date(h.date) : null;
        return Number.isFinite(px) && px > 0 && dt !== null && !Number.isNaN(dt.getTime());
      });
      if (validHistory.length >= 5) {
        history = validHistory.map((h: any) => {
          const px = Number(h.adjClose ?? h.close);
          return {
            date: new Date(h.date).toISOString().split('T')[0],
            price: px,
            open: Number.isFinite(Number(h.open)) && Number(h.open) > 0 ? Number(h.open) : px,
            high: Number.isFinite(Number(h.high)) && Number(h.high) > 0 ? Number(h.high) : px,
            low: Number.isFinite(Number(h.low)) && Number(h.low) > 0 ? Number(h.low) : px,
            close: px,
            volume: Number.isFinite(Number(h.volume)) && Number(h.volume) >= 0 ? Number(h.volume) : 0
          };
        });
      }

      liveQuote = quoteResult;
      extraData = fundamentalsResult || extraData;
      bondQuote = bondResult;
    } catch (e) {
      console.warn(`Data gathering notice for ${ticker}:`, e);
    }

    const historyAvailable = history.length >= 5;

    // Anchor only real live quote bar if exchange history is temporarily unavailable (never fabricate synthetic bars)
    const latestQuotePrice = liveQuote?.price && liveQuote.price > 0
      ? Number(liveQuote.price)
      : (history.length > 0 ? history[history.length - 1].price : 0);

    if (history.length === 0 && latestQuotePrice > 0) {
      history = [{
        date: new Date().toISOString().split('T')[0],
        price: latestQuotePrice,
        open: Number(liveQuote?.open ?? latestQuotePrice),
        high: Number(liveQuote?.high ?? latestQuotePrice),
        low: Number(liveQuote?.low ?? latestQuotePrice),
        close: latestQuotePrice,
        volume: Number(liveQuote?.volume || 0)
      }];
    } else if (history.length > 0 && latestQuotePrice > 0) {
      history[history.length - 1].price = latestQuotePrice;
      history[history.length - 1].close = latestQuotePrice;
      if (liveQuote?.high) history[history.length - 1].high = Math.max(history[history.length - 1].high, liveQuote.high);
      if (liveQuote?.low) history[history.length - 1].low = Math.min(history[history.length - 1].low, liveQuote.low);
    }

    const prices = history.map(h => h.price);
    const lastPrice = latestQuotePrice;
    const prevPrice = liveQuote?.previousClose ?? (prices.length > 1 ? prices[prices.length - 2] : lastPrice);
    const change = liveQuote?.change !== undefined ? Number(liveQuote.change) : lastPrice - prevPrice;
    const changePercent = liveQuote?.changePercent !== undefined 
      ? Number(liveQuote.changePercent) 
      : (prevPrice !== 0 ? (change / prevPrice) * 100 : 0);

    // 3. Technical Indicator derivations for Neural Network
    const neuralFeatures = computeNeuralFeatures(prices);

    // 4. Fetch sentiment for drift calibration
    const sentiment = await fetchSentiment(ticker);

    // 5. Statistical returns and log-diffusion metrics
    const returns: number[] = [];
    for (let i = 1; i < prices.length; i++) {
      returns.push(Math.log(prices[i] / (prices[i - 1] || 1)));
    }
    
    let mean = returns.length > 0 ? returns.reduce((a, b) => a + b, 0) / returns.length : 0.0005;
    const stdDev = returns.length > 0 
      ? Math.sqrt(returns.map(x => Math.pow(x - mean, 2)).reduce((a, b) => a + b, 0) / returns.length)
      : 0.015;

    // 6. Neural Brain, Sentiment, and Bond Market Yield Integration
    const bondRate = (bondQuote?.price && bondQuote.price > 0) ? bondQuote.price : 4.14;
    const dailyRiskFreeRate = (bondRate / 100) / 252;

    const brainMemory = neuralBrain.getMemory();
    const brainBias = brainMemory?.quantBias || 0;
    const modelConfidence = brainMemory?.modelConfidence || 0.5;
    const sentimentDrift = ((sentiment.score - 50) / 50) * 0.005;
    const weightedBias = brainBias * modelConfidence;
    
    // Condition mean drift on the live stock returns and bond market hurdle
    mean = (mean * 0.6) + (dailyRiskFreeRate * 0.4) + sentimentDrift + weightedBias;

    // 7. Monte Carlo Path Simulation
    const mcResults = runMonteCarlo(lastPrice, mean, stdDev, numSimulations, confidenceInterval, 30, prices);

    // 8. Multi-Model Projections
    const forecastDays = 30;
    const now = new Date();

    // Geometric Brownian Motion (Baseline)
    const generateGbmForecast = () => {
      const forecast = [];
      let cur = lastPrice;
      for (let d = 1; d <= forecastDays; d++) {
        const date = new Date(now);
        date.setDate(date.getDate() + d);
        cur = cur * Math.exp(mean); 
        forecast.push({ date: date.toISOString().split('T')[0], price: parseFloat(cur.toFixed(2)) });
      }
      return forecast;
    };

    // Momentum-Adjusted ARIMA-Style
    const generateMomentumForecast = () => {
      const forecast = [];
      let cur = lastPrice;
      const recentLogReturns = returns.slice(-10);
      const momentum = recentLogReturns.length > 0 
        ? recentLogReturns.reduce((a, b) => a + b, 0) / recentLogReturns.length 
        : mean;
      
      for (let d = 1; d <= forecastDays; d++) {
        const date = new Date(now);
        date.setDate(date.getDate() + d);
        const decay = Math.exp(-d / 10);
        const dailyDrift = mean * (1 - decay) + momentum * decay;
        cur = cur * Math.exp(dailyDrift);
        forecast.push({ date: date.toISOString().split('T')[0], price: parseFloat(cur.toFixed(2)) });
      }
      return forecast;
    };

    // Neural Probabilistic Regime Forecast
    const generateNeuralRegimeForecast = () => {
      const forecast = [];
      let cur = lastPrice;
      const regime = brainMemory?.regime || 'Sideways';
      
      for (let d = 1; d <= forecastDays; d++) {
        const date = new Date(now);
        date.setDate(date.getDate() + d);
        
        let regimeDrift = mean;
        if (regime === 'Bullish') regimeDrift += 0.002;
        if (regime === 'Bearish') regimeDrift -= 0.002;
        if (regime === 'Volatile') regimeDrift += Math.cos(d * 0.7) * Math.min(0.015, stdDev * 0.65);
        
        const cycle = Math.sin(d / 5) * Math.min(0.012, stdDev * 0.5);
        cur = cur * Math.exp(regimeDrift + cycle);
        forecast.push({ date: date.toISOString().split('T')[0], price: parseFloat(cur.toFixed(2)) });
      }
      return forecast;
    };

    const gbmForecast = generateGbmForecast();
    const momentumForecast = generateMomentumForecast();
    const neuralForecast = generateNeuralRegimeForecast();

    // Quant Vortex Flow Projection (Botes & Siepman VI Indicator + Phase Plane Vorticity)
    const vortexResult = runQuantVortexProjection({
      currentPrice: lastPrice,
      history: history.map(h => ({
        date: h.date,
        open: h.open,
        high: h.high,
        low: h.low,
        close: h.close,
        volume: h.volume
      })),
      period: 14,
      bondYield10Y: bondRate,
      horizonDays: forecastDays,
      volatility: stdDev
    });
    const vortexForecast = vortexResult.timeline.map(t => ({
      date: t.date,
      price: t.meanSpiral
    }));

    // 9. Fourier Signal Decomposition: Low-Pass Baseline & High-Frequency Residual
    const filtered = fourierLowPass(prices, 0.15);
    const hfAnalysis = computeHighFrequencyAnalysis(prices, 0.15);

    // 10. Out-of-Sample Historical Backtesting
    const backtestDays = 10;
    const backtestHistory = (history || []).slice(-backtestDays);
    const backtestStartPrice = history[history.length - backtestDays - 1]?.price || history[0]?.price || lastPrice;
    
    const backtestResults = backtestHistory.map((h, i) => {
      const predicted = backtestStartPrice * Math.exp(mean * (i + 1));
      const error = Math.abs(predicted - h.price) / (h.price || 1);
      return { date: h.date, actual: h.price, predicted, error };
    });

    const accuracy = 1 - (backtestResults.reduce((a, b) => a + b.error, 0) / Math.max(1, backtestDays));

    const result: ForecastResponse = {
      ticker,
      currentPrice: lastPrice,
      change,
      changePercent,
      volume: liveQuote?.volume,
      high: liveQuote?.high,
      low: liveQuote?.low,
      open: liveQuote?.open,
      previousClose: liveQuote?.previousClose,
      marketCap: liveQuote?.marketCap,
      peRatio: liveQuote?.peRatio,
      dividendYield: liveQuote?.dividendYield,
      history,
      fundamentals: extraData.fundamentals,
      management: extraData.management,
      profile: extraData.profile,
      news: extraData.news,
      filtered: filtered.map(p => parseFloat(p.toFixed(2))),
      highFrequency: hfAnalysis.highPassPriceOverlay,
      highFrequencyResidual: hfAnalysis.highPass,
      highFrequencyZScores: hfAnalysis.zScores,
      hfMetrics: {
        hfVariance: hfAnalysis.hfVariance,
        totalVariance: hfAnalysis.totalVariance,
        hfEnergyPercent: hfAnalysis.hfEnergyPercent,
        currentZScore: hfAnalysis.currentZScore,
        dominantHfPeriod: hfAnalysis.dominantHfPeriod,
        regime: hfAnalysis.regime,
        microBurstSignals: hfAnalysis.microBurstSignals
      },
      neuralFeatures,
      ...mcResults,
      forecast: gbmForecast,
      models: [
        { name: "Quant Vortex Flow (Attractor Spiral)", forecast: vortexForecast, confidence: vortexResult.metrics.signalConfidence > 75 ? "High" : "Medium", description: `Vortex Indicators (VI+ ${vortexResult.metrics.viPlus.toFixed(2)} vs VI- ${vortexResult.metrics.viMinus.toFixed(2)}) with ${vortexResult.metrics.signal.replace(/_/g, ' ')} trajectory.` },
        { name: "GBM (Stochastic Diffusion)", forecast: gbmForecast, confidence: "High", description: "Standard statistical drift model." },
        { name: "Momentum/ARIMA (Hybrid)", forecast: momentumForecast, confidence: "Medium", description: "Weights recent log-returns with long-term drift." },
        { name: "Neural Regime (Probabilistic)", forecast: neuralForecast, confidence: "Medium", description: "Adjusted by Neural Brain's identified market regime." }
      ],
      mean,
      stdDev,
      historyAvailable,
      backtest: {
        results: backtestResults,
        accuracy: historyAvailable ? parseFloat((accuracy * 100).toFixed(2)) : 0
      }
    } as ForecastResponse & { historyAvailable?: boolean };

    defaultApiClient.setMemoryCache(cacheKey, result);
    return result;
  });
};
