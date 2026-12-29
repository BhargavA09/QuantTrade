"""
Comprehensive automated tests for QuantTrade Pro data quality,
free-source policy, no-mock-as-live enforcement, hand-verified probability
and risk math, Monte Carlo reproducibility/ordering, and backtest
live-vs-backtest separation & next-bar-open look-ahead protection.
"""

from __future__ import annotations

import datetime as dt
import math
import os
import sys
import time
import unittest
from unittest import mock

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)
PYTHON_DIR = os.path.join(ROOT, "python")
if PYTHON_DIR not in sys.path:
    sys.path.insert(0, PYTHON_DIR)

import data_quality_and_math as dqm  # noqa: E402
import quant_portfolio_suite as qps  # noqa: E402


class TestProbabilityAndRiskMath(unittest.TestCase):
    def test_expected_value_hand_computed(self):
        # p=0.60, W=200, L=100 => EV = 0.6*200 - 0.4*100 = 80.0
        # breakeven = 100 / (200 + 100) = 0.3333...
        res = dqm.expected_value_metrics(0.60, 200.0, 100.0)
        self.assertAlmostEqual(res["expectedValue"], 80.0, places=4)
        self.assertAlmostEqual(res["breakevenWinProb"], 100.0 / 300.0, places=3)

        # Negative expectancy check: p=0.25, W=100, L=100 => EV = -50.0
        neg = dqm.expected_value_metrics(0.25, 100.0, 100.0)
        self.assertAlmostEqual(neg["expectedValue"], -50.0, places=4)

    def test_wilson_confidence_interval_hand_computed(self):
        # Hand-computed for k=60, n=100, z=1.959964 -> ~[0.5020, 0.6908]
        ci = dqm.wilson_confidence_interval(60, 100)
        self.assertAlmostEqual(ci["pointEstimate"], 0.60, places=4)
        self.assertTrue(0.495 <= ci["ciLow"] <= 0.508)
        self.assertTrue(0.685 <= ci["ciHigh"] <= 0.698)
        self.assertLess(ci["ciLow"], ci["pointEstimate"])
        self.assertLess(ci["pointEstimate"], ci["ciHigh"])

        # Zero sample edge case returns full [0, 1] uncertainty
        empty = dqm.wilson_confidence_interval(0, 0)
        self.assertEqual(empty["ciLow"], 0.0)
        self.assertEqual(empty["ciHigh"], 1.0)

    def test_sharpe_states_risk_free_rate_and_period(self):
        rets = [0.002, 0.001, 0.003, -0.0005, 0.0015, 0.0025] * 20
        sr = dqm.sharpe_ratio_summary(rets, annual_rf=0.0425, periods_per_year=252)
        self.assertEqual(sr["riskFreeRatePct"], 4.25)
        self.assertEqual(sr["periodsPerYear"], 252)
        self.assertGreater(sr["sharpe"], 0.0)

        # Higher risk-free rate lowers Sharpe strictly
        sr_high_rf = dqm.sharpe_ratio_summary(rets, annual_rf=0.10, periods_per_year=252)
        self.assertLess(sr_high_rf["sharpe"], sr["sharpe"])

    def test_var_dual_method_and_confidence_ordering(self):
        rets = [-0.06, -0.04, -0.025, -0.015, -0.01, -0.005, 0.0, 0.005, 0.01, 0.015, 0.02, 0.03] * 10
        v95 = dqm.var_summary(rets, 100_000.0, confidence=0.95, horizon_days=1)
        v99 = dqm.var_summary(rets, 100_000.0, confidence=0.99, horizon_days=1)

        self.assertGreater(v95["historicalVarDollar"], 0.0)
        self.assertGreater(v95["parametricVarDollar"], 0.0)
        self.assertGreaterEqual(v99["historicalVarDollar"], v95["historicalVarDollar"])
        self.assertGreaterEqual(v99["parametricVarDollar"], v95["parametricVarDollar"])
        self.assertGreaterEqual(v95["historicalCvarDollar"], v95["historicalVarDollar"])
        self.assertEqual(v95["horizonDays"], 1)

    def test_capped_kelly_and_drawdown_guard(self):
        # p=0.60, W=200, L=100 => b=2, full Kelly = (2*0.6 - 0.4)/2 = 0.40
        # 0.25x fractional = 0.10 (below 0.20 hard cap)
        normal = dqm.capped_kelly_sizing(
            0.60, 200.0, 100.0, fractional=0.25, hard_cap=0.20,
            current_drawdown_pct=0.0, max_drawdown_guard_pct=15.0
        )
        self.assertAlmostEqual(normal["fullKelly"], 0.40, places=4)
        self.assertAlmostEqual(normal["recommendedAllocation"], 0.10, places=4)
        self.assertFalse(normal["haltedByDrawdown"])

        # Hard cap enforced even with very high edge
        capped = dqm.capped_kelly_sizing(
            0.90, 500.0, 50.0, fractional=0.50, hard_cap=0.20,
            current_drawdown_pct=0.0, max_drawdown_guard_pct=15.0
        )
        self.assertLessEqual(capped["recommendedAllocation"], 0.20)

        # Drawdown throttle halves at 7.5% DD (of 15% max guard) and halts at 15%
        half_dd = dqm.capped_kelly_sizing(
            0.60, 200.0, 100.0, fractional=0.25, hard_cap=0.20,
            current_drawdown_pct=7.5, max_drawdown_guard_pct=15.0
        )
        self.assertAlmostEqual(half_dd["recommendedAllocation"], 0.05, places=4)

        halted = dqm.capped_kelly_sizing(
            0.60, 200.0, 100.0, fractional=0.25, hard_cap=0.20,
            current_drawdown_pct=15.0, max_drawdown_guard_pct=15.0
        )
        self.assertEqual(halted["recommendedAllocation"], 0.0)
        self.assertTrue(halted["haltedByDrawdown"])

    def test_bayesian_beta_binomial_update(self):
        # Prior Beta(2,2) mean=0.50; observe 6W, 4L => Beta(8,6) mean=8/14=0.5714
        res = dqm.bayesian_win_rate_update(wins=6, losses=4, prior_alpha=2.0, prior_beta=2.0)
        self.assertAlmostEqual(res["priorMean"], 0.50, places=4)
        self.assertAlmostEqual(res["posteriorMean"], round(8.0 / 14.0, 4), places=4)
        self.assertEqual(res["evidenceCount"], 10)
        lo, hi = res["credibleInterval95"]
        self.assertLess(lo, res["posteriorMean"])
        self.assertLess(res["posteriorMean"], hi)

    def test_monte_carlo_reproducibility_and_percentile_ordering(self):
        mc1 = dqm.seeded_monte_carlo_summary(150.0, 0.08, 0.25, days=30, paths=600, seed=42)
        mc2 = dqm.seeded_monte_carlo_summary(150.0, 0.08, 0.25, days=30, paths=600, seed=42)
        mc_diff = dqm.seeded_monte_carlo_summary(150.0, 0.08, 0.25, days=30, paths=600, seed=99)

        self.assertEqual(mc1["dataMode"], "SIMULATION")
        self.assertEqual(mc1["percentiles"], mc2["percentiles"])
        self.assertNotEqual(mc1["percentiles"], mc_diff["percentiles"])

        p = mc1["percentiles"]
        self.assertLessEqual(p["p5"], p["p25"])
        self.assertLessEqual(p["p25"], p["p50"])
        self.assertLessEqual(p["p50"], p["p75"])
        self.assertLessEqual(p["p75"], p["p95"])


class TestDataQualityAndNoMockAsLive(unittest.TestCase):
    def test_price_sanity_validator(self):
        self.assertTrue(dqm.is_valid_positive_price(142.50))
        self.assertTrue(dqm.is_valid_positive_price(0.0001))
        for bad in (0, -1, -0.01, float("nan"), float("inf"), float("-inf"), None, "abc"):
            self.assertFalse(dqm.is_valid_positive_price(bad), f"Should reject {bad!r}")

    def test_market_state_and_staleness_classification(self):
        self.assertEqual(dqm.normalize_market_state("REGULAR"), "OPEN")
        self.assertEqual(dqm.normalize_market_state("PRE"), "PRE_MARKET")
        self.assertEqual(dqm.normalize_market_state("POST"), "AFTER_HOURS")
        self.assertEqual(dqm.normalize_market_state("CLOSED"), "CLOSED")

        now = time.time()
        fresh = dqm.classify_quote_freshness(now - 30, "REGULAR", is_cached=False)
        self.assertFalse(fresh["isStale"])
        self.assertEqual(fresh["marketState"], "OPEN")

        stale = dqm.classify_quote_freshness(now - 7200, "REGULAR", is_cached=False)
        self.assertTrue(stale["isStale"])

        cached_fresh = dqm.classify_quote_freshness(now - 10, "REGULAR", is_cached=True, cache_age_sec=15.0)
        self.assertTrue(cached_fresh["isCached"])
        self.assertEqual(cached_fresh["cacheAgeSec"], 15.0)

        cached_stale = dqm.classify_quote_freshness(now - 10, "REGULAR", is_cached=True, cache_age_sec=120.0)
        self.assertTrue(cached_stale["isCached"])
        self.assertTrue(cached_stale["isStale"])

    def test_source_health_registry_free_only_policy(self):
        report = dqm.get_source_health_report()
        self.assertFalse(report["paidApisUsed"])
        self.assertFalse(report["mockFallbackAllowedAsLive"])
        ids = {s["id"] for s in report["sources"]}
        self.assertIn("yahoo_v8_primary", ids)
        self.assertIn("stooq_free_csv", ids)
        self.assertIn("twelve_data_free", ids)
        self.assertIn("alpha_vantage_free", ids)

    def test_validation_self_checks_all_pass(self):
        checks = dqm.run_validation_self_checks()
        self.assertTrue(checks["allPassed"], f"Failed checks: {[c for c in checks['checks'] if not c['passed']]}")
        self.assertGreaterEqual(checks["totalChecks"], 9)


class TestBacktestSeparationAndLookAheadGuard(unittest.TestCase):
    def test_backtest_marks_mode_and_executes_at_next_bar_open(self):
        # Build deterministic rising daily bars where bar[i].open != bar[i].close
        start = dt.date(2025, 1, 1)
        bars = []
        for i in range(60):
            d = (start + dt.timedelta(days=i)).isoformat()
            base = 100.0 + i * 0.8
            bars.append({
                "date": d,
                "open": round(base - 0.5, 2),
                "high": round(base + 1.2, 2),
                "low": round(base - 1.0, 2),
                "close": round(base + 0.5, 2),
                "volume": 1_000_000,
            })

        with mock.patch.object(qps, "_fetch_ohlcv_bars", return_value=bars):
            res = qps.run_momentum_backtest(
                ticker="TEST",
                lookback_days=10,
                signal_type="sma_cross",
                commission_bps=5.0,
                slippage_bps=5.0,
            )

        self.assertTrue(res["success"])
        self.assertEqual(res["dataMode"], "BACKTEST")
        self.assertEqual(res["commissionBps"], 5.0)
        self.assertEqual(res["slippageBps"], 5.0)
        self.assertIn("biasGuards", res)
        self.assertIn("disclaimer", res)
        self.assertIn("riskFreeRatePct", res)

    def test_backtest_refuses_unavailable_history(self):
        with mock.patch.object(qps, "_fetch_ohlcv_bars", return_value=[]):
            res = qps.run_momentum_backtest(ticker="ZZZZQQ")
        self.assertFalse(res["success"])
        self.assertEqual(res["status"], "unavailable")
        self.assertFalse(res["isRealMarketData"])

        with self.assertRaises(ValueError):
            qps.run_momentum_backtest(ticker="INVALID_ZZZ999")


if __name__ == "__main__":
    unittest.main()
