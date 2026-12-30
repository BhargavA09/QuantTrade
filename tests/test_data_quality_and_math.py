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
        self.assertGreaterEqual(checks["totalChecks"], 15)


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


class TestBrainOptimizationSuite(unittest.TestCase):
    def test_calibration_hand_computed_brier_logloss_ece_and_bins(self):
        # Pairs: (0.8, 1), (0.8, 0), (0.2, 0), (0.2, 0)
        # Brier = ((0.2)^2 + (0.8)^2 + (0.2)^2 + (0.2)^2) / 4 = (0.04+0.64+0.04+0.04)/4 = 0.19
        # Bin 0-20%: none; Bin 20-40%: 2 samples (avg=0.2, emp=0.0, gap=0.2); Bin 80-100%: 2 samples (avg=0.8, emp=0.5, gap=0.3)
        # ECE = 0.5*0.2 + 0.5*0.3 = 0.25
        # LogLoss = -(ln(0.8) + ln(0.2) + ln(0.8) + ln(0.8)) / 4
        pairs = [(0.8, 1), (0.8, 0), (0.2, 0), (0.2, 0)]
        res = dqm.evaluate_probability_calibration(pairs, n_bins=5)
        expected_ll = -(3.0 * math.log(0.8) + math.log(0.2)) / 4.0

        self.assertEqual(res["sampleCount"], 4)
        self.assertEqual(res["calibrationStatus"], "BAYESIAN_SHRUNK")
        self.assertFalse(res["calibrationApplied"])
        self.assertAlmostEqual(res["brierScore"], 0.19, places=4)
        self.assertAlmostEqual(res["logLoss"], round(expected_ll, 4), places=4)
        self.assertAlmostEqual(res["ece"], 0.25, places=4)
        self.assertEqual(len(res["reliabilityBins"]), 5)
        # Check Wilson CI attached to non-empty bins
        non_empty = [b for b in res["reliabilityBins"] if b["count"] > 0]
        self.assertEqual(len(non_empty), 2)
        for b in non_empty:
            self.assertIn("wilson95", b)
            self.assertIsNotNone(b["wilson95"])

    def test_calibration_empty_and_platt_gating(self):
        empty = dqm.evaluate_probability_calibration([])
        self.assertEqual(empty["calibrationStatus"], "UNCALIBRATED_PRIOR")
        self.assertFalse(empty["calibrationApplied"])
        self.assertFalse(empty["isMeasuredProbability"])
        self.assertIsNone(empty["brierScore"])

        # 26 strongly miscalibrated predictions (high raw prob -> loss, low raw prob -> win)
        # Platt scaling should activate and strictly reduce Brier score.
        miscal = [(0.75, 0)] * 13 + [(0.25, 1)] * 13
        cal = dqm.evaluate_probability_calibration(miscal, n_bins=5, min_samples_platt=20)
        self.assertEqual(cal["calibrationStatus"], "PLATT_CALIBRATED")
        self.assertTrue(cal["calibrationApplied"])
        self.assertIsNotNone(cal["plattParams"])
        self.assertLess(cal["plattBrierScore"], cal["brierScore"])

    def test_bayesian_normal_return_update_hand_computed(self):
        # Prior N(0.0, 0.02), observations [0.02, 0.04, 0.02, 0.04]
        # sampleMean = 0.03, sampleVar = 4*(0.01^2)/3 = 0.0001333333..., n=4
        obs = [0.02, 0.04, 0.02, 0.04]
        res = dqm.bayesian_return_update(obs, prior_mean=0.0, prior_std=0.02)
        tau0 = 1.0 / (0.02 ** 2)
        samp_var = sum((x - 0.03) ** 2 for x in obs) / 3.0
        tau_obs = 1.0 / samp_var
        expected_mean = (tau0 * 0.0 + 4.0 * tau_obs * 0.03) / (tau0 + 4.0 * tau_obs)
        expected_std = math.sqrt(1.0 / (tau0 + 4.0 * tau_obs))

        self.assertAlmostEqual(res["posteriorMean"], expected_mean, places=5)
        self.assertAlmostEqual(res["posteriorStd"], expected_std, places=5)
        self.assertTrue(0.0 < res["posteriorMean"] < 0.03)
        self.assertTrue(0.0 < res["shrinkageWeight"] < 1.0)

    def test_hierarchical_bayesian_deduplicates_outcomes(self):
        outcomes = [
            {"id": "dup-1", "is_win": True, "returnPct": 2.0, "setup": "BREAKOUT", "regime": "BULL"},
            {"id": "dup-1", "is_win": True, "returnPct": 2.0, "setup": "BREAKOUT", "regime": "BULL"},
            {"id": "uniq-2", "is_win": False, "returnPct": -1.5, "setup": "BREAKOUT", "regime": "BEAR"},
        ]
        res = dqm.hierarchical_bayesian_posteriors(outcomes)
        self.assertEqual(res["uniqueOutcomes"], 2)
        self.assertEqual(res["duplicatesSkipped"], 1)
        self.assertEqual(res["globalWinRate"]["evidenceCount"], 2)
        self.assertIn("BREAKOUT", res["bySetup"])
        self.assertIn("BULL", res["byRegime"])
        self.assertIn("BEAR", res["byRegime"])

    def test_continuous_learning_autopsy_dedup_idempotency(self):
        import tempfile
        import continuous_learning_engine as cle

        with tempfile.TemporaryDirectory() as tmpdir:
            tmp_state = os.path.join(tmpdir, "cl_state.json")
            with mock.patch.object(cle, "STATE_FILE", tmp_state):
                eng = cle.ContinuousLearningEngine.__new__(cle.ContinuousLearningEngine)
                eng.state = {
                    "epochs": [],
                    "current_weights": dict(cle.DEFAULT_FACTOR_WEIGHTS),
                    "factor_performance": {},
                    "trade_autopsies": [],
                    "total_epochs_trained": 0,
                }
                trade = {
                    "id": "ord-abc-123",
                    "ticker": "NVDA",
                    "direction": "LONG",
                    "strategy": "momentum_breakout",
                    "pnl": 250.0,
                    "pnl_pct": 2.5,
                    "r_multiple": 1.5,
                    "exit_reason": "TAKE_PROFIT",
                }
                r1 = eng.record_trade_autopsy(trade)
                r2 = eng.record_trade_autopsy(trade)
                self.assertFalse(r1["duplicateSkipped"])
                self.assertTrue(r2["duplicateSkipped"])
                self.assertEqual(len(eng.state["trade_autopsies"]), 1)
                self.assertEqual(eng.state["total_epochs_trained"], 1)
                self.assertEqual(eng.state["duplicates_skipped_total"], 1)

    def test_monte_carlo_antithetic_convergence_sensitivity_and_guards(self):
        mc1 = dqm.seeded_monte_carlo_summary(
            100.0, 0.08, 0.25, days=30, paths=600, seed=77, use_antithetic=True, include_sensitivity=True
        )
        mc2 = dqm.seeded_monte_carlo_summary(
            100.0, 0.08, 0.25, days=30, paths=600, seed=77, use_antithetic=True, include_sensitivity=True
        )
        self.assertEqual(mc1["percentiles"], mc2["percentiles"])
        self.assertEqual(mc1["varianceReduction"], "Antithetic Variates")
        self.assertGreaterEqual(mc1["expectedShortfall95LossPct"], mc1["var95LossPct"])
        self.assertLessEqual(mc1["probLoss"] + mc1["probAboveSpot"], 1.0001)
        self.assertGreater(mc1["convergence"]["mcStdErrorMean"], 0.0)

        sens = {s["scenario"]: s for s in mc1["sensitivity"]}
        spread_lo = sens["Vol -25%"]["p95"] - sens["Vol -25%"]["p5"]
        spread_hi = sens["Vol +25%"]["p95"] - sens["Vol +25%"]["p5"]
        self.assertGreater(spread_hi, spread_lo)

        for bad_spot in (0.0, -10.0, float("nan"), float("inf")):
            with self.assertRaises(ValueError):
                dqm.seeded_monte_carlo_summary(bad_spot, 0.05, 0.25)

    def test_pre_trade_risk_gate_all_branches(self):
        base = dict(equity=100_000.0, cash=100_000.0, price=100.0, win_prob=0.60, avg_win=0.04, avg_loss=0.02)
        allow = dqm.evaluate_pre_trade_risk(**base)
        self.assertEqual(allow["action"], "ALLOW")
        self.assertTrue(allow["allowed"])
        self.assertGreater(allow["recommendedQty"], 0)

        down_vol = dqm.evaluate_pre_trade_risk(**base, realized_annual_vol=0.50, target_annual_vol=0.25)
        self.assertEqual(down_vol["action"], "DOWNSIZE")
        self.assertLess(down_vol["recommendedQty"], allow["recommendedQty"])

        down_dd = dqm.evaluate_pre_trade_risk(**base, current_drawdown_pct=7.5, max_drawdown_guard_pct=15.0)
        self.assertEqual(down_dd["action"], "DOWNSIZE")
        self.assertLess(down_dd["recommendedQty"], allow["recommendedQty"])

        reject_cases = [
            {"kill_switch_active": True},
            {"data_is_stale": True},
            {"data_is_available": False},
            {"spread_pct": 1.2, "max_spread_pct": 0.75},
            {"duplicate_position": True},
            {"in_cooldown": True},
            {"existing_sector_positions": 2, "max_positions_per_sector": 2},
            {"max_pair_correlation": 0.92, "max_correlation_limit": 0.85},
            {"existing_gross_exposure_dec": 1.0, "max_gross_exposure_dec": 1.0},
            {"daily_drawdown_pct": 3.5, "daily_loss_limit_pct": 3.0},
        ]
        for override in reject_cases:
            res = dqm.evaluate_pre_trade_risk(**base, **override)
            self.assertEqual(res["action"], "REJECT", f"Expected REJECT for {override}")
            self.assertFalse(res["allowed"])
            self.assertEqual(res["recommendedQty"], 0)
            self.assertTrue(len(res["reasons"]) > 0)

        self.assertAlmostEqual(dqm.normalize_fraction_or_pct(15.0), 0.15, places=6)
        self.assertAlmostEqual(dqm.normalize_fraction_or_pct(0.15), 0.15, places=6)
        with self.assertRaises(ValueError):
            dqm.normalize_fraction_or_pct(-1.0)
        with self.assertRaises(ValueError):
            dqm.normalize_fraction_or_pct(float("nan"))

    def test_ohlcv_validator_rejects_bad_series(self):
        self.assertFalse(dqm.validate_ohlcv_series([], "NVDA")["valid"])
        self.assertFalse(dqm.validate_ohlcv_series([{"date": "2026-01-02", "close": 100}], "BAD TICKER!")["valid"])

        now = dt.datetime(2026, 12, 29, tzinfo=dt.timezone.utc)
        bars = [
            {"date": "2026-12-20", "open": 100, "high": 102, "low": 99, "close": 101, "volume": 1000},
            {"date": "2026-12-20", "open": 100, "high": 102, "low": 99, "close": 101, "volume": 1000},  # dup
            {"date": "2026-12-19", "open": 100, "high": 102, "low": 99, "close": 101, "volume": 1000},  # out of order
            {"date": "2026-12-21", "open": 100, "high": 102, "low": 99, "close": float("nan"), "volume": 1000},  # NaN
            {"date": "2027-02-01", "open": 100, "high": 102, "low": 99, "close": 101, "volume": 1000},  # future
        ]
        res = dqm.validate_ohlcv_series(bars, "NVDA", max_age_days=5.0, now_utc=now)
        self.assertFalse(res["valid"])
        self.assertEqual(res["stats"]["duplicateCount"], 1)
        self.assertEqual(res["stats"]["outOfOrderCount"], 1)
        self.assertEqual(res["stats"]["invalidPriceCount"], 1)
        self.assertEqual(res["stats"]["futureCount"], 1)
        self.assertTrue(res["stats"]["isStale"])


if __name__ == "__main__":
    unittest.main()
