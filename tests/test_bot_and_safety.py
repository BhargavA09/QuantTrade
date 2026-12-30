import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from python import bot_trader_engine as bte
from python import scan_outcome_tracker as sot
from python.ledger_store import QuantLedgerStore


def _make_synthetic_bars(n: int = 100, start_price: float = 100.0):
    bars = []
    for i in range(n):
        day = f"2025-{(i // 28) + 1:02d}-{(i % 28) + 1:02d}"
        p = start_price + (i * 0.05)
        bars.append(
            {
                "date": day,
                "open": p,
                "high": p + 0.5,
                "low": p - 0.5,
                "close": p,
                "adj_close": p,
                "volume": 5_000_000,
            }
        )
    return bars


class _DeterministicScriptStrategy(bte.Strategy):
    """Emits LONG at bar index `entry_idx` close and EXIT at `exit_idx` close."""

    strategy_id = "composite_brain"

    def __init__(self, entry_date: str, exit_date: str):
        self.entry_date = entry_date
        self.exit_date = exit_date

    def calculate_signals(self, event, current_qty=0):
        dt = str(event.bar_date)
        if dt == self.entry_date and current_qty == 0:
            return bte.SignalEvent(
                "composite_brain", event.symbol, dt, "LONG", strength=0.9, reason="test_entry"
            )
        if dt == self.exit_date and current_qty > 0:
            return bte.SignalEvent(
                "composite_brain", event.symbol, dt, "EXIT", strength=0.9, reason="test_exit"
            )
        return None


class TestNoBrokerExecutionProof(unittest.TestCase):
    """Prove no active Alpaca / brokerage execution references remain."""

    FORBIDDEN_PATTERNS = [
        r"\bAPCA_",
        r"\bALPACA_",
        r"BrokerExecutionHandler",
        r"paper-api\.alpaca\.markets",
        r"api\.alpaca\.markets",
        r"/api/broker/",
        r"\bbrokerService\b",
        r"\bsubmitBrokerOrder\b",
        r"\bBrokerageWorkspace\b",
        r"\bonNavigateToBroker\b",
    ]

    def test_no_forbidden_broker_references(self):
        rx = re.compile("|".join(self.FORBIDDEN_PATTERNS), re.IGNORECASE)
        hits = []
        scan_targets = [ROOT / "backend", ROOT / "python", ROOT / "src", ROOT / ".env.example"]
        for target in scan_targets:
            if target.is_file():
                files = [target]
            else:
                files = [
                    p
                    for p in target.rglob("*")
                    if p.is_file()
                    and "__pycache__" not in p.parts
                    and p.suffix in {".py", ".ts", ".tsx", ".js", ".jsx", ".json", ".example"}
                ]
            for f in files:
                text = f.read_text(encoding="utf-8", errors="ignore")
                for lineno, line in enumerate(text.splitlines(), 1):
                    if rx.search(line):
                        hits.append(f"{f.relative_to(ROOT)}:{lineno}: {line.strip()[:120]}")
        self.assertEqual(hits, [], f"Forbidden broker/Alpaca references found:\n" + "\n".join(hits))


class TestBotTraderLifecycleAndDiagnostics(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = str(Path(self.tmp.name) / "test_ledger.db")
        self.outcomes_path = str(Path(self.tmp.name) / "test_outcomes.json")
        self.orig_store = bte.ledger_store
        self.orig_outcomes = sot.OUTCOMES_FILE
        bte.ledger_store = QuantLedgerStore(self.db_path)
        sot.OUTCOMES_FILE = self.outcomes_path

    def tearDown(self):
        bte.ledger_store = self.orig_store
        sot.OUTCOMES_FILE = self.orig_outcomes
        self.tmp.cleanup()

    def _new_engine(self):
        return bte.BotTraderEngine()

    def test_start_stop_mode_safety_and_reset(self):
        eng = self._new_engine()
        status = eng.get_status()
        self.assertEqual(status["executionMode"], "SIMULATION_PAPER_ONLY")
        self.assertFalse(status["brokerConnected"])
        self.assertIn("THEORETICAL / SIMULATED", status["modeLabel"])
        self.assertIn("aiConditions", status)
        self.assertTrue(len(status["aiConditions"]["triggers"]) >= 1)

        # Reject attempting to switch to LIVE mode
        rej = eng.update_config({"executionMode": "LIVE"})
        self.assertFalse(rej["success"])
        self.assertEqual(eng.get_status()["executionMode"], "SIMULATION_PAPER_ONLY")

        # Start and stop lifecycle
        res_start = eng.start()
        self.assertTrue(res_start["success"])
        self.assertTrue(eng.get_status()["running"])
        res_stop = eng.stop()
        self.assertTrue(res_stop["success"])
        self.assertFalse(eng.get_status()["running"])

    def test_tick_diagnostics_explain_why_no_trade_and_persist_across_restart(self):
        eng = self._new_engine()
        eng.update_config({"watchlist": ["SPY"], "sessionGuardEnabled": False, "regimeFilterEnabled": False})

        flat_bars = _make_synthetic_bars(90, start_price=500.0)
        for b in flat_bars:
            b["open"] = 500.0
            b["high"] = 500.2
            b["low"] = 499.8
            b["close"] = 500.0
            b["adj_close"] = 500.0

        with mock.patch.object(
            bte.qbd,
            "fetch_ohlcv_bars",
            return_value={"bars": flat_bars, "source": "TEST_MOCK_BARS"},
        ):
            tick = eng.run_tick(force_refresh=True)

        self.assertTrue(tick["success"])
        self.assertEqual(tick["tickNumber"], 1)
        self.assertIn("cycleDiagnostics", tick)
        self.assertEqual(len(tick["cycleDiagnostics"]), 1)
        diag = tick["cycleDiagnostics"][0]
        self.assertEqual(diag["symbol"], "SPY")
        self.assertTrue(
            bool(diag["gatesBlocked"]) or bool(diag["reason"]),
            f"Expected explicit blocked gate/reason in diagnostic: {diag}",
        )

        # Restart simulation: create fresh engine pointing at same SQLite file
        eng2 = self._new_engine()
        st2 = eng2.get_status()
        self.assertEqual(st2["tickCount"], 1)
        self.assertIsNotNone(st2["lastTickAt"])
        self.assertEqual(len(st2["lastCycleDiagnostics"]), 1)

        # Reset clears persisted tickCount and diagnostics
        reset_res = eng2.reset_paper_account(100000.0)
        self.assertTrue(reset_res["success"])
        st3 = eng2.get_status()
        self.assertEqual(st3["tickCount"], 0)
        self.assertEqual(st3["lastCycleDiagnostics"], [])
        self.assertAlmostEqual(st3["portfolio"]["cash"], 100000.0, places=2)

    def test_manual_buy_and_close_round_trip_pnl_and_costs(self):
        eng = self._new_engine()
        eng.update_config({"slippageBps": 10.0})

        buy_bars = _make_synthetic_bars(30, 100.0)
        for b in buy_bars:
            b["open"] = b["close"] = b["adj_close"] = 100.0
            b["high"] = 100.5
            b["low"] = 99.5

        with mock.patch.object(
            bte.qbd,
            "fetch_ohlcv_bars",
            return_value={"bars": buy_bars, "source": "TEST_MOCK_BARS"},
        ):
            buy = eng.submit_manual_order(
                {"symbol": "AAPL", "direction": "BUY", "quantity": 10, "orderType": "MKT"}
            )
            self.assertTrue(buy["success"], buy)
            st_open = eng.get_status()
            self.assertEqual(len(st_open["positions"]), 1)
            self.assertEqual(st_open["positions"][0]["quantity"], 10)
            self.assertGreater(st_open["portfolio"]["totalCommissions"], 0.0)
            self.assertGreater(st_open["portfolio"]["totalSlippage"], 0.0)

        sell_bars = _make_synthetic_bars(30, 110.0)
        for b in sell_bars:
            b["open"] = b["close"] = b["adj_close"] = 110.0
            b["high"] = 110.5
            b["low"] = 109.5

        with mock.patch.object(
            bte.qbd,
            "fetch_ohlcv_bars",
            return_value={"bars": sell_bars, "source": "TEST_MOCK_BARS"},
        ):
            close = eng.close_position("AAPL", "TEST_EXIT")
            self.assertTrue(close["success"], close)
            st_closed = eng.get_status()
            self.assertEqual(len(st_closed["positions"]), 0)
            self.assertGreater(st_closed["portfolio"]["realizedPnl"], 0.0)
            self.assertGreater(st_closed["portfolio"]["cash"], 100000.0)


class TestBacktestNoLookAheadAndCosts(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db_path = str(Path(self.tmp.name) / "bt_test.db")
        self.orig_store = bte.ledger_store
        bte.ledger_store = QuantLedgerStore(self.db_path)
        self.eng = bte.BotTraderEngine()

    def tearDown(self):
        bte.ledger_store = self.orig_store
        self.tmp.cleanup()

    def test_zero_look_ahead_executes_t_minus_1_signal_at_bar_t_open(self):
        bars = _make_synthetic_bars(100, start_price=100.0)
        for b in bars:
            b["open"] = b["close"] = b["adj_close"] = 100.0
            b["high"] = 100.5
            b["low"] = 99.5
        # Bar 81 opens at 100.0 and closes at 102.2 (stays inside 3*ATR TP so exit waits for bar 91)
        bars[81] = {
            "date": bars[81]["date"],
            "open": 100.0,
            "high": 102.3,
            "low": 99.6,
            "close": 102.2,
            "adj_close": 102.2,
            "volume": 10_000_000,
        }
        # Bar 91 opens at 101.5 and closes sharply lower at 99.5 (still above 2*ATR SL)
        bars[91] = {
            "date": bars[91]["date"],
            "open": 101.5,
            "high": 101.8,
            "low": 99.4,
            "close": 99.5,
            "adj_close": 99.5,
            "volume": 10_000_000,
        }
        strat = _DeterministicScriptStrategy(entry_date=bars[80]["date"], exit_date=bars[90]["date"])
        res = self.eng.run_backtest_validation(
            symbol="TEST",
            range_str="1y",
            initial_capital=100000.0,
            slippage_bps=10.0,
            bars_override=bars,
            source_override="SYNTHETIC_UNIT_TEST",
            strategy_override=strat,
            spread_bps_override=5.0,
        )
        self.assertTrue(res["success"], res)
        self.assertEqual(res["tradeCount"], 1)
        tr = res["trades"][0]
        # Entry fill must be based on bar 81 OPEN ($100), NOT bar 81 CLOSE ($102.2)
        # Exit fill must be based on bar 91 OPEN ($101.5), NOT bar 91 CLOSE ($99.5)
        # Half bid-ask spread (2.5 bps) + slippage (10.0 bps) applied on entry AND exit
        expected_entry = 100.0 * (1.0 + (10.0 + 5.0 / 2.0) / 10000.0)
        expected_exit = 101.5 * (1.0 - (10.0 + 5.0 / 2.0) / 10000.0)
        self.assertAlmostEqual(tr["entryPrice"], expected_entry, places=4)
        self.assertAlmostEqual(tr["exitPrice"], expected_exit, places=4)
        self.assertEqual(tr["entryDate"], bars[81]["date"])
        self.assertEqual(tr["exitDate"], bars[91]["date"])
        self.assertEqual(tr["exitReason"], "SIGNAL_EXIT_NEXT_OPEN")

        # Hand-verify commissions + net P&L
        qty = tr["quantity"]
        entry_comm = bte.calculate_ib_commission(qty)
        exit_comm = bte.calculate_ib_commission(qty)
        expected_net_pnl = (expected_exit - expected_entry) * qty - entry_comm - exit_comm
        self.assertAlmostEqual(tr["pnl"], expected_net_pnl, places=2)
        self.assertGreater(res["totalSpreadCost"], 0.0)
        self.assertGreater(res["totalSlippage"], 0.0)
        self.assertIn("benchmarkEquity", res["equityCurve"][0])
        self.assertIn("buyHoldCostBasis", res)
        self.assertEqual(res["riskFreeRatePct"], bte.RISK_FREE_RATE_PCT)

    def test_unavailable_history_fails_honestly(self):
        # Invalid ticker syntax returns structured error instead of raising
        res_bad = self.eng.run_backtest_validation("INVALID_ZZZ999", range_str="1y")
        self.assertFalse(res_bad["success"])
        self.assertEqual(res_bad["dataMode"], "UNAVAILABLE")

        # Valid-syntax ticker with empty history fails honestly
        with mock.patch.object(
            bte.qbd, "fetch_ohlcv_bars", return_value={"bars": [], "error": "not found"}
        ):
            res = self.eng.run_backtest_validation("NOHISTXYZ", range_str="1y")
        self.assertFalse(res["success"])
        self.assertEqual(res["dataMode"], "UNAVAILABLE")


class TestPredictionLogAndTestLearnLoop(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.outcomes_path = str(Path(self.tmp.name) / "outcomes.json")
        self.orig_file = sot.OUTCOMES_FILE
        sot.OUTCOMES_FILE = self.outcomes_path

    def tearDown(self):
        sot.OUTCOMES_FILE = self.orig_file
        self.tmp.cleanup()

    def test_append_only_dedup_unresolved_exclusion_and_subsequent_resolution(self):
        t0 = 1_700_000_000
        # 1. Log first prediction
        r1 = sot.log_prediction(
            ticker="SPY",
            direction="LONG",
            setup_type="COMPOSITE_BRAIN",
            regime="BULLISH",
            entry_price=100.0,
            stop_price=96.0,
            tp1_price=106.0,
            predicted_win_prob_pct=65.0,
            predicted_ev_pct=1.2,
            source="BOT_SIM",
            horizon_sec=86400,
            date_override="2025-01-10",
            logged_ts_override=t0,
        )
        self.assertTrue(r1["added"])
        self.assertFalse(r1.get("duplicate", False))

        # 2. Duplicate prediction with same key must be rejected/deduplicated
        r2 = sot.log_prediction(
            ticker="SPY",
            direction="LONG",
            setup_type="COMPOSITE_BRAIN",
            regime="BULLISH",
            entry_price=100.0,
            stop_price=96.0,
            tp1_price=106.0,
            predicted_win_prob_pct=65.0,
            predicted_ev_pct=1.2,
            source="BOT_SIM",
            horizon_sec=86400,
            date_override="2025-01-10",
            logged_ts_override=t0 + 60,
        )
        self.assertTrue(r2.get("duplicate", False))

        summary0 = sot.get_outcomes_summary()
        self.assertEqual(summary0["totalLogged"], 1)
        self.assertEqual(summary0["openCount"], 1)
        self.assertEqual(summary0["resolvedCount"], 0)
        self.assertIsNone(summary0["overall"]["brierScore"])

        # 3. Same-or-earlier bar MUST NOT resolve the prediction (no look-ahead)
        early_bars = {
            "SPY": {
                "ok": True,
                "bars": [
                    {"ts": t0 - 60, "open": 100.0, "high": 110.0, "low": 99.0, "close": 108.0}
                ],
            }
        }
        ev_early = sot.evaluate_open_outcomes(
            bar_map_override=early_bars, now_ts_override=t0 + 100_000
        )
        self.assertEqual(ev_early["resolvedCount"], 0)
        self.assertEqual(ev_early["openCount"], 1)

        # 4. Strictly subsequent bar hitting TP1 resolves it and appends calibrationHistory
        later_bars = {
            "SPY": {
                "ok": True,
                "bars": [
                    {"ts": t0 + 3600, "open": 101.0, "high": 107.0, "low": 100.5, "close": 106.5}
                ],
            }
        }
        ev_later = sot.evaluate_open_outcomes(
            bar_map_override=later_bars, now_ts_override=t0 + 100_000
        )
        self.assertEqual(ev_later["resolvedCount"], 1)
        self.assertEqual(ev_later["openCount"], 0)
        self.assertEqual(ev_later["newlyResolvedCount"], 1)
        self.assertIsNotNone(ev_later["overall"]["brierScore"])
        self.assertEqual(len(ev_later["calibrationHistory"]), 1)

        # 5. Re-evaluating does NOT double-count or append duplicate snapshot
        ev_again = sot.evaluate_open_outcomes(
            bar_map_override=later_bars, now_ts_override=t0 + 120_000
        )
        self.assertEqual(ev_again["resolvedCount"], 1)
        self.assertEqual(ev_again["newlyResolvedCount"], 0)
        self.assertEqual(len(ev_again["calibrationHistory"]), 1)


if __name__ == "__main__":
    unittest.main()
