import { describe, it, expect } from 'vitest';
import {
  calibrateTVMFromHistory,
  priceTVMOption,
  generateTVMDteCurve,
  generateTVMSurfaceMatrix,
  generateTVMStrikeChain,
  TVMOptionInputs,
} from './tvmOptionsEngine';

const BASE_INPUTS: TVMOptionInputs = {
  spot: 150,
  strike: 150,
  dte: 30,
  riskFreeRate: 0.045,
  baseVol: 0.30,
  ewmaVol: 0.30,
  longRunVol: 0.30,
  momentumScore: 0,
  momentumHalfLifeDays: 21,
  momentumWeight: 1.0,
  volMeanReversionSpeed: 3.0,
  skewBeta: 0,
  volConvexity: 0,
  optionType: 'call',
};

describe('Time-Volatility-Momentum Options Pricing Engine', () => {
  it('converges identically to Black-Scholes-Merton when momentum=0 and skew=0 and flat vol', () => {
    const val = priceTVMOption(BASE_INPUTS);
    expect(Math.abs(val.tvmPrice - val.bsmPrice)).toBeLessThan(1e-6);
    expect(Math.abs(val.totalEdgeDollar)).toBeLessThan(1e-6);
    expect(Math.abs(val.greeks.delta - val.bsmGreeks.delta)).toBeLessThan(1e-3);
  });

  it('prices positive momentum higher for calls and lower for puts with additive attribution', () => {
    const bullCall = priceTVMOption({
      ...BASE_INPUTS,
      momentumScore: 0.75,
      ewmaVol: 0.36,
      skewBeta: -0.12,
      volConvexity: 0.25,
      optionType: 'call',
    });

    const bullPut = priceTVMOption({
      ...BASE_INPUTS,
      momentumScore: 0.75,
      ewmaVol: 0.36,
      skewBeta: -0.12,
      volConvexity: 0.25,
      optionType: 'put',
    });

    expect(bullCall.tvmPrice).toBeGreaterThan(bullCall.bsmPrice);
    expect(bullCall.greeks.momo).toBeGreaterThan(0);
    expect(bullCall.probItmTVM).toBeGreaterThan(bullCall.probItmBSM);

    expect(bullPut.momentumContribution).toBeLessThan(0);
    expect(bullPut.greeks.momo).toBeLessThan(0);

    // Exact additive attribution bridge
    expect(
      Math.abs(
        bullCall.bsmPrice +
          bullCall.volTermSkewContribution +
          bullCall.momentumContribution -
          bullCall.tvmPrice
      )
    ).toBeLessThan(1e-6);
  });

  it('decays momentum impact monotonically as time to expiration increases', () => {
    const curve = generateTVMDteCurve({
      ...BASE_INPUTS,
      momentumScore: 0.8,
      momentumHalfLifeDays: 21,
    });
    expect(curve.length).toBeGreaterThan(5);
    expect(curve[0].decayFactorPct).toBeGreaterThan(curve[curve.length - 1].decayFactorPct);
    expect(curve[0].tvmPrice).toBeLessThan(curve[curve.length - 1].tvmPrice);
  });

  it('calibrates bull vs bear momentum accurately from price series', () => {
    const bullSeries = Array.from({ length: 65 }, (_, i) => 100 * Math.exp(0.004 * i));
    const bearSeries = Array.from({ length: 65 }, (_, i) => 150 * Math.exp(-0.004 * i));

    const bullCal = calibrateTVMFromHistory(bullSeries);
    const bearCal = calibrateTVMFromHistory(bearSeries);

    expect(bullCal.momentumScore).toBeGreaterThan(0.5);
    expect(bullCal.rsi14).toBeGreaterThan(70);
    expect(bearCal.momentumScore).toBeLessThan(-0.5);
    expect(bearCal.rsi14).toBeLessThan(30);
  });

  it('generates full 2D matrix surfaces and strike chains without NaNs or negative prices', () => {
    const surface = generateTVMSurfaceMatrix(
      { ...BASE_INPUTS, momentumScore: 0.4, skewBeta: -0.14 },
      'time_momentum'
    );
    expect(surface.cells.length).toBe(surface.rows.length * surface.cols.length);
    surface.cells.forEach((cell) => {
      expect(Number.isFinite(cell.tvmPrice)).toBe(true);
      expect(cell.tvmPrice).toBeGreaterThanOrEqual(0);
    });

    const chain = generateTVMStrikeChain({ ...BASE_INPUTS, momentumScore: 0.4 });
    expect(chain.length).toBeGreaterThanOrEqual(7);
    expect(chain.some((r) => r.isATM)).toBe(true);
  });
});
