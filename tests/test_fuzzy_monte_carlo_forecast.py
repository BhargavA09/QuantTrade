#!/usr/bin/env python3
"""
Unit & regression tests for the global Fuzzy Logic + Monte Carlo forecasting engine.
"""

import math
import os
import random
import sys
import unittest

ROOT_DIR = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PYTHON_DIR = os.path.join(ROOT_DIR, "python")
if PYTHON_DIR not in sys.path:
    sys.path.insert(0, PYTHON_DIR)

from projection_engine import (  # noqa: E402
    FuzzyLogicController,
    MonteCarloProjectionEngine,
    calibrate_from_bars,
    sanitize_global_ticker,
)


def _make_bars(n: int = 90, start: float = 100.0, daily_ret: float = 0.002, vol: float = 0.015):
    rng = random.Random(1337)
    bars = []
    px = start
    for i in range(n):
        shock = rng.gauss(daily_ret, vol)
        if i in (25, 55):
            shock -= 0.055  # Inject occasional empirical jumps
        px = max(1.0, px * math.exp(shock))
        bars.append({
            "date": f"2026-01-{(i % 28) + 1:02d}",
            "open": round(px * 0.996, 2),
            "high": round(px * 1.012, 2),
            "low": round(px * 0.988, 2),
            "close": round(px, 2),
            "volume": 1_000_000 + (800_000 if i == n - 1 else rng.randint(0, 300_000)),
        })
    return bars


class TestFuzzyMonteCarloForecastEngine(unittest.TestCase):
    def test_sanitize_global_ticker_accepts_worldwide_and_rejects_invalid(self):
        valid = [
            "AAPL",
            "RELIANCE.NS",
            "TATAMOTORS.NS",
            "BAJAJFINSV.NS",
            "TCS.BO",
            "7203.T",
            "0700.HK",
            "005930.KS",
            "AZN.L",
            "SAP.DE",
            "NESN.SW",
            "SHOP.TO",
            "BTC-USD",
            "EURUSD=X",
            "^NSEI",
            "^GSPC",
            "GC=F",
        ]
        for sym in valid:
            self.assertEqual(sanitize_global_ticker(sym.lower()), sym)

        invalid = [
            "",
            "   ",
            "<script>alert(1)</script>",
            "AAPL;DROP TABLE",
            "../etc/passwd",
            "A" * 21,
            "AAPL NVDA",
            "M&M.NS",
        ]
        for bad in invalid:
            with self.assertRaises(ValueError, msg=f"Should reject {bad!r}"):
                sanitize_global_ticker(bad)

    def test_fuzzy_controller_regime_and_parameter_modulation(self):
        ctrl = FuzzyLogicController()
        bull = ctrl.evaluate(rsi=56.0, volatility_pct=16.0, trend_slope=5.0, rel_volume=1.9, catalyst_bias=0.6)
        bear_stress = ctrl.evaluate(rsi=68.0, volatility_pct=65.0, trend_slope=-7.5, rel_volume=1.4, catalyst_bias=-0.6)

        self.assertGreater(bull["drift_adjustment"], 0.0)
        self.assertLess(bear_stress["drift_adjustment"], 0.0)
        self.assertLess(bull["volatility_multiplier"], bear_stress["volatility_multiplier"])
        self.assertLess(bull["jump_intensity_multiplier"], bear_stress["jump_intensity_multiplier"])
        self.assertEqual(bull["confidence_label"], "HEURISTIC_FUZZY_CONVICTION")
        self.assertTrue(len(bull["active_rules"]) >= 2)
        self.assertGreaterEqual(bear_stress["volatility_multiplier"], 0.75)
        self.assertLessEqual(bear_stress["volatility_multiplier"], 1.45)

    def test_monte_carlo_reproducible_isolated_rng_and_ordering(self):
        random.seed(999)
        global_before = random.random()

        random.seed(999)
        eng = MonteCarloProjectionEngine()
        res_a = eng.run_simulation(
            current_price=150.0,
            annual_drift=0.06,
            annual_volatility=0.25,
            days_ahead=30,
            num_simulations=1000,
            rsi=55.0,
            trend_slope=3.2,
            rel_volume=1.3,
            seed=20261231,
        )
        global_after = random.random()
        self.assertEqual(global_before, global_after, "Simulation must not mutate global random state")

        res_b = eng.run_simulation(
            current_price=150.0,
            annual_drift=0.06,
            annual_volatility=0.25,
            days_ahead=30,
            num_simulations=1000,
            rsi=55.0,
            trend_slope=3.2,
            rel_volume=1.3,
            seed=20261231,
        )
        self.assertEqual(res_a["projections"], res_b["projections"])
        self.assertEqual(res_a["percentile_fan"], res_b["percentile_fan"])
        self.assertEqual(len(res_a["percentile_fan"]), 31)

        for pt in res_a["percentile_fan"]:
            self.assertLessEqual(pt["p5"], pt["p25"])
            self.assertLessEqual(pt["p25"], pt["p50"])
            self.assertLessEqual(pt["p50"], pt["p75"])
            self.assertLessEqual(pt["p75"], pt["p95"])

        proj = res_a["projections"]
        self.assertLessEqual(proj["var_95_pct"], proj["cvar_95_pct"])
        self.assertTrue(res_a["convergence"]["converged"])
        self.assertEqual(res_a["dataMode"], "SIMULATION")

    def test_calibrate_from_bars_handles_malformed_and_short_series(self):
        short_cal = calibrate_from_bars([{"close": 100.0}, {"close": float("nan")}, {"close": -5.0}], 100.0)
        self.assertTrue(short_cal["insufficient_history"])
        self.assertEqual(short_cal["bar_count"], 1)

        bars = _make_bars(90, start=250.0, daily_ret=0.0015, vol=0.018)
        cal = calibrate_from_bars(bars, bars[-1]["close"])
        self.assertFalse(cal["insufficient_history"])
        self.assertEqual(cal["bar_count"], 90)
        self.assertGreater(cal["ewma_vol_annual"], 0.08)
        self.assertGreater(cal["rel_volume_20d"], 1.0)
        self.assertGreaterEqual(cal["jump_intensity"], 0.25)
        self.assertTrue(0.0 <= cal["rsi_14"] <= 100.0)
        self.assertTrue(len(cal["dominant_cycles"]) > 0)

    def test_forecast_ticker_end_to_end_global_and_guards(self):
        bars = _make_bars(90, start=2950.0, daily_ret=0.001, vol=0.014)
        eng = MonteCarloProjectionEngine()
        fc = eng.forecast_ticker(
            ticker="reliance.ns",
            spot=bars[-1]["close"],
            bars=bars,
            days_ahead=60,
            num_simulations=1000,
            news_sentiment=0.25,
            currency="INR",
            exchange="NSI",
            source="yahoo_finance_v8",
            seed=777,
        )
        self.assertTrue(fc["success"])
        self.assertEqual(fc["ticker"], "RELIANCE.NS")
        self.assertEqual(fc["currency"], "INR")
        self.assertEqual(fc["dataMode"], "SIMULATION")
        self.assertEqual(fc["daysAhead"], 60)
        self.assertEqual(len(fc["monteCarloProjection"]["percentileFan"]), 61)
        self.assertIsNotNone(fc["monteCarloProjection"]["baselineComparison"])
        self.assertGreaterEqual(len(fc["monteCarloProjection"]["sensitivity"]), 5)
        self.assertIn("activeRules", fc["fuzzyLogic"])

        with self.assertRaises(ValueError):
            eng.forecast_ticker(ticker="AAPL", spot=0.0, bars=bars)
        with self.assertRaises(ValueError):
            eng.forecast_ticker(ticker="AAPL", spot=float("nan"), bars=bars)
        with self.assertRaises(ValueError):
            eng.forecast_ticker(ticker="<BAD>", spot=100.0, bars=bars)

    def test_server_wiring_global_ticker_length_and_forecast_routes(self):
        server_path = os.path.join(ROOT_DIR, "backend", "server.py")
        with open(server_path, "r", encoding="utf-8") as f:
            src = f.read()
        self.assertIn('"/api/forecast/"', src)
        self.assertIn('"/api/forecast/compute"', src)
        self.assertIn('"/api/forecast"', src)
        self.assertIn(r"^[A-Z0-9.\-=^]{1,20}$", src)
        self.assertIn('".NS"', src)
        self.assertIn('".KS"', src)
        self.assertIn('".SW"', src)


if __name__ == "__main__":
    unittest.main()
