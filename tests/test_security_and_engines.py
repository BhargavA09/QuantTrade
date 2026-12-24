import os
import sys
import unittest

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
PYTHON_DIR = os.path.join(ROOT, "python")
if PYTHON_DIR not in sys.path:
    sys.path.insert(0, PYTHON_DIR)

from intelligent_search_engine import (
    clean_natural_query,
    resolve_alias_or_typo,
    detect_theme_intents,
    search_equities_intelligent,
)
from bot_trader_engine import BotTraderEngine
from scan_outcome_tracker import _compute_stats
from quant_brain_diagnostics import _to_stooq_symbol, _parse_stooq_csv


class TestIntelligentSearchEngine(unittest.TestCase):
    def test_noise_word_stripping(self):
        self.assertEqual(clean_natural_query("boeing stock price today"), "boeing")
        self.assertEqual(clean_natural_query("buy apple shares"), "apple")
        self.assertEqual(clean_natural_query("SHOP.TO"), "SHOP.TO")
        self.assertEqual(clean_natural_query("BTC-USD"), "BTC-USD")

    def test_typo_and_alias_correction(self):
        self.assertEqual(resolve_alias_or_typo("boing")[0], "BA")
        self.assertEqual(resolve_alias_or_typo("nvdia")[0], "NVDA")
        self.assertEqual(resolve_alias_or_typo("microsft")[0], "MSFT")
        self.assertEqual(resolve_alias_or_typo("ozempic")[0], "NVO")
        self.assertEqual(resolve_alias_or_typo("rocketlab")[0], "RKLB")

    def test_theme_intent_detection(self):
        ev = detect_theme_intents("electric cars")
        self.assertTrue(any(lbl == "EV & Mobility" for lbl, _ in ev))
        quantum = detect_theme_intents("quantum computing")
        self.assertTrue(any(lbl == "Quantum Computing" for lbl, _ in quantum))
        ca_banks = detect_theme_intents("canadian banks")
        self.assertTrue(any(lbl == "Canadian Banks" for lbl, _ in ca_banks))

    def test_offline_intelligent_search_returns_ranked_results(self):
        res = search_equities_intelligent(
            raw_query="boing stock price",
            enrich_live=False,
            use_yahoo=False,
            limit=8,
        )
        self.assertGreater(len(res["results"]), 0)
        self.assertEqual(res["results"][0]["symbol"], "BA")
        self.assertIsNotNone(res["correctedQuery"])

    def test_direct_passthrough_for_any_ticker(self):
        res = search_equities_intelligent(
            raw_query="XYZQ",
            enrich_live=False,
            use_yahoo=False,
            limit=5,
        )
        syms = [r["symbol"] for r in res["results"]]
        self.assertIn("XYZQ", syms)


class TestBotSafetyRails(unittest.TestCase):
    def setUp(self):
        self.bot = BotTraderEngine()
        # Isolate state from disk persistence during unit checks
        self.bot._save_config = lambda: None  # type: ignore

    def test_kill_switch_blocks_restart_without_explicit_reset(self):
        self.bot._config["killSwitchTriggered"] = True
        self.bot._config["killSwitchReason"] = "Daily drawdown 3.50% reached limit 3.00%"
        res = self.bot.start(reset_kill_switch=False)
        self.assertFalse(res["success"])
        self.assertTrue(res.get("killSwitchLocked"))
        self.assertTrue(self.bot._config["killSwitchTriggered"])

    def test_cooldown_blocks_rapid_reentry(self):
        import time
        self.bot._config["orderCooldownSec"] = 300
        self.bot._last_order_ts_by_symbol["BA"] = time.time()
        in_cd, rem = self.bot._is_in_order_cooldown("BA")
        self.assertTrue(in_cd)
        self.assertGreater(rem, 0)

    def test_spread_guard_blocks_wide_spread(self):
        self.bot._config["maxSpreadPct"] = 0.75
        ok_wide, msg = self.bot.check_spread_guard(bid=100.0, ask=102.0)
        self.assertFalse(ok_wide)
        self.assertIn("Spread", msg)
        ok_tight, _ = self.bot.check_spread_guard(bid=100.0, ask=100.10)
        self.assertTrue(ok_tight)


class TestProfitabilityStats(unittest.TestCase):
    def test_compute_stats_profit_factor_and_best_setup(self):
        sample = [
            {
                "id": "1",
                "setupType": "ORB_BREAKOUT",
                "regimeAtScan": "RISK_ON",
                "capTier": "SMALL_CAP",
                "status": "TP2_HIT",
                "tp1Hit": True,
                "realizedReturnPct": 4.0,
                "predictedEvPct": 1.8,
                "predictedWinProbPct": 62.0,
            },
            {
                "id": "2",
                "setupType": "ORB_BREAKOUT",
                "regimeAtScan": "RISK_ON",
                "capTier": "SMALL_CAP",
                "status": "STOP_HIT",
                "tp1Hit": False,
                "realizedReturnPct": -1.5,
                "predictedEvPct": 1.2,
                "predictedWinProbPct": 55.0,
            },
            {
                "id": "3",
                "setupType": "VWAP_BOUNCE",
                "regimeAtScan": "NEUTRAL",
                "capTier": "MID_CAP",
                "status": "STOP_HIT",
                "tp1Hit": False,
                "realizedReturnPct": -2.0,
                "predictedEvPct": 0.9,
                "predictedWinProbPct": 50.0,
            },
        ]
        stats = _compute_stats(sample)
        self.assertEqual(stats["resolvedCount"], 3)
        self.assertAlmostEqual(stats["overall"]["profitFactor"], round(4.0 / 3.5, 2), places=2)
        self.assertIsNotNone(stats["bestSetup"])
        self.assertEqual(stats["bestSetup"]["setupType"], "ORB_BREAKOUT")
        self.assertIn("RISK_ON", stats["byRegime"])
        self.assertIn("SMALL_CAP", stats["byCapTier"])


class TestQuantDiagnosticsFreeFallbacks(unittest.TestCase):
    def test_stooq_symbol_mapping(self):
        self.assertEqual(_to_stooq_symbol("NVDA"), "nvda.us")
        self.assertEqual(_to_stooq_symbol("BRK.B"), "brk-b.us")
        self.assertEqual(_to_stooq_symbol("VOD.L"), "vod.uk")
        self.assertEqual(_to_stooq_symbol("SAP.DE"), "sap.de")
        self.assertEqual(_to_stooq_symbol("7203.T"), "7203.jp")
        self.assertIsNone(_to_stooq_symbol("^GSPC"))
        self.assertIsNone(_to_stooq_symbol("BTC-USD"))
        self.assertIsNone(_to_stooq_symbol("EURUSD=X"))

    def test_stooq_csv_parser_filters_invalid_and_range(self):
        sample_csv = "\n".join([
            "Date,Open,High,Low,Close,Volume",
            "2024-01-02,100,102,99,101,1000",
            "2025-11-01,120,122,119,121,2000",
            "2025-11-02,0,0,0,0,0",
            "2025-12-01,130,135,129,134,3000",
            "2025-12-10,135,136,133,135.5,2500",
        ])
        bars = _parse_stooq_csv(sample_csv, range_str="3mo")
        dates = [b["date"] for b in bars]
        self.assertEqual(dates, ["2025-11-01", "2025-12-01", "2025-12-10"])
        self.assertEqual(bars[-1]["close"], 135.5)
        self.assertEqual(_parse_stooq_csv("No data", "1y"), [])


if __name__ == "__main__":
    unittest.main()
