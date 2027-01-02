#!/usr/bin/env python3
"""
SQLite Quantitative Ledger & Dynamic Portfolio Analytics Store
==============================================================
Thread-safe SQLite store (`backend/quant_ledger.db`) persisting:
  - active_trades
  - closed_trades
  - metadata / equity summary

All database queries strictly use parameterized `?` placeholders and strict
input validation (ticker allowlist regex & finite numeric checks).
Zero random number generation.
"""

import json
import math
import os
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DEFAULT_DB_PATH = os.path.join(BASE_DIR, "backend", "quant_ledger.db")

TICKER_RE = re.compile(r"^[A-Z0-9.\-=^]{1,12}$")

SECTOR_ALLOCATION_COLORS = {
    "Technology": "#10b981",
    "Semiconductors": "#06b6d4",
    "Financials": "#3b82f6",
    "Energy": "#f59e0b",
    "Healthcare": "#ec4899",
    "Consumer": "#8b5cf6",
    "Digital Assets": "#a855f7",
    "Commodities": "#eab308",
    "Index ETF": "#6366f1",
    "Other": "#71717a",
}

DEFAULT_SECTOR_LOOKUP = {
    "NVDA": "Semiconductors",
    "AMD": "Semiconductors",
    "TSM": "Semiconductors",
    "ASML": "Semiconductors",
    "AAPL": "Technology",
    "MSFT": "Technology",
    "GOOGL": "Technology",
    "META": "Technology",
    "PLTR": "Technology",
    "SHOP.TO": "Technology",
    "AMZN": "Consumer",
    "TSLA": "Consumer",
    "RY.TO": "Financials",
    "TD.TO": "Financials",
    "COIN": "Financials",
    "XOM": "Energy",
    "USO": "Energy",
    "ENB.TO": "Energy",
    "GLD": "Commodities",
    "GC=F": "Commodities",
    "SLV": "Commodities",
    "BTC-USD": "Digital Assets",
    "ETH-USD": "Digital Assets",
    "SPY": "Index ETF",
    "QQQ": "Index ETF",
}


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        v = float(val)
        return v if math.isfinite(v) else default
    except Exception:
        return default


def _safe_str(val: Any, max_len: int = 240, default: str = "") -> str:
    s = str(val if val is not None else default).strip()
    return s[:max_len]


def _validate_ticker(ticker: Any) -> str:
    clean = str(ticker or "").strip().upper()
    if not TICKER_RE.match(clean):
        raise ValueError(f"Invalid ticker symbol: {clean}")
    return clean


class QuantLedgerStore:
    def __init__(self, db_path: str = DEFAULT_DB_PATH):
        self.db_path = db_path
        self._lock = threading.Lock()
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        conn = sqlite3.connect(self.db_path, check_same_thread=False)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS active_trades (
                        id TEXT PRIMARY KEY,
                        ticker TEXT NOT NULL,
                        trade_type TEXT NOT NULL,
                        entry_price REAL NOT NULL,
                        current_price REAL NOT NULL,
                        quantity REAL NOT NULL,
                        stop_loss REAL NOT NULL,
                        take_profit1 REAL NOT NULL,
                        take_profit2 REAL NOT NULL,
                        entry_time TEXT NOT NULL,
                        strategy_used TEXT NOT NULL,
                        confidence REAL NOT NULL,
                        unrealized_pnl REAL NOT NULL,
                        unrealized_pnl_pct REAL NOT NULL,
                        status TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    )
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS closed_trades (
                        id TEXT PRIMARY KEY,
                        ticker TEXT NOT NULL,
                        trade_type TEXT NOT NULL,
                        entry_price REAL NOT NULL,
                        exit_price REAL NOT NULL,
                        quantity REAL NOT NULL,
                        entry_time TEXT NOT NULL,
                        exit_time TEXT NOT NULL,
                        pnl REAL NOT NULL,
                        pnl_pct REAL NOT NULL,
                        is_win INTEGER NOT NULL,
                        strategy_used TEXT NOT NULL,
                        exit_reason TEXT NOT NULL,
                        mistake_analyzed INTEGER NOT NULL,
                        mistake_note TEXT NOT NULL,
                        raw_json TEXT
                    )
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS ledger_meta (
                        key TEXT PRIMARY KEY,
                        value TEXT NOT NULL
                    )
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS bot_config (
                        key TEXT PRIMARY KEY,
                        value_json TEXT NOT NULL,
                        updated_at TEXT NOT NULL
                    )
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS bot_positions (
                        symbol TEXT PRIMARY KEY,
                        id TEXT NOT NULL,
                        side TEXT NOT NULL,
                        quantity INTEGER NOT NULL,
                        entry_price REAL NOT NULL,
                        current_price REAL NOT NULL,
                        entry_time TEXT NOT NULL,
                        strategy_id TEXT NOT NULL,
                        stop_loss REAL,
                        take_profit REAL,
                        commission_paid REAL NOT NULL DEFAULT 0.0,
                        mode TEXT NOT NULL DEFAULT 'PAPER',
                        tp1_price REAL,
                        tp1_hit INTEGER NOT NULL DEFAULT 0,
                        high_water_mark REAL,
                        entry_atr REAL,
                        sector TEXT NOT NULL DEFAULT 'Equities',
                        updated_at TEXT NOT NULL
                    )
                    """
                )
                # Non-destructive migration for pre-existing bot_positions tables
                cur.execute("PRAGMA table_info(bot_positions)")
                existing_cols = {str(row[1]) for row in cur.fetchall()}
                for col_name, col_def in (
                    ("tp1_price", "REAL"),
                    ("tp1_hit", "INTEGER NOT NULL DEFAULT 0"),
                    ("high_water_mark", "REAL"),
                    ("entry_atr", "REAL"),
                    ("sector", "TEXT NOT NULL DEFAULT 'Equities'"),
                ):
                    if col_name not in existing_cols:
                        cur.execute(f"ALTER TABLE bot_positions ADD COLUMN {col_name} {col_def}")
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS bot_orders (
                        id TEXT PRIMARY KEY,
                        timestamp TEXT NOT NULL,
                        symbol TEXT NOT NULL,
                        summary TEXT NOT NULL,
                        payload_json TEXT NOT NULL
                    )
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS bot_fills (
                        id TEXT PRIMARY KEY,
                        timestamp TEXT NOT NULL,
                        symbol TEXT NOT NULL,
                        summary TEXT NOT NULL,
                        payload_json TEXT NOT NULL
                    )
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS bot_events (
                        id TEXT PRIMARY KEY,
                        type TEXT NOT NULL,
                        timestamp TEXT NOT NULL,
                        symbol TEXT NOT NULL,
                        summary TEXT NOT NULL,
                        payload_json TEXT NOT NULL
                    )
                    """
                )
                cur.execute(
                    """
                    CREATE TABLE IF NOT EXISTS bot_equity_curve (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        timestamp TEXT NOT NULL,
                        equity REAL NOT NULL,
                        cash REAL NOT NULL,
                        drawdown_pct REAL NOT NULL DEFAULT 0.0
                    )
                    """
                )
                cur.execute(
                    "CREATE INDEX IF NOT EXISTS idx_bot_events_ts ON bot_events (timestamp DESC)"
                )
                cur.execute(
                    "CREATE INDEX IF NOT EXISTS idx_bot_events_type ON bot_events (type)"
                )
                conn.commit()
            finally:
                conn.close()

    def _normalize_active_trade(self, item: Dict[str, Any]) -> Dict[str, Any]:
        ticker = _validate_ticker(item.get("ticker"))
        t_id = _safe_str(item.get("id") or f"trade_{ticker}_{int(time.time() * 1000)}", 80)
        t_type = "SHORT" if str(item.get("tradeType", "LONG")).upper() == "SHORT" else "LONG"
        entry = max(0.0001, _safe_float(item.get("entryPrice"), 0.0))
        curr = max(0.0001, _safe_float(item.get("currentPrice"), entry))
        qty = max(0.0001, _safe_float(item.get("quantity"), 1.0))
        mult = 1.0 if t_type == "LONG" else -1.0
        unr_pnl = _safe_float(item.get("unrealizedPnl"), (curr - entry) * qty * mult)
        unr_pct = _safe_float(item.get("unrealizedPnlPct"), ((curr - entry) / entry) * 100.0 * mult)
        return {
            "id": t_id,
            "ticker": ticker,
            "tradeType": t_type,
            "entryPrice": round(entry, 4),
            "currentPrice": round(curr, 4),
            "quantity": round(qty, 4),
            "stopLoss": round(_safe_float(item.get("stopLoss"), entry * (0.97 if t_type == "LONG" else 1.03)), 4),
            "takeProfit1": round(_safe_float(item.get("takeProfit1"), entry * (1.03 if t_type == "LONG" else 0.97)), 4),
            "takeProfit2": round(_safe_float(item.get("takeProfit2"), entry * (1.06 if t_type == "LONG" else 0.94)), 4),
            "entryTime": _safe_str(item.get("entryTime") or datetime.now(timezone.utc).isoformat(), 64),
            "strategyUsed": _safe_str(item.get("strategyUsed") or "Quantitative Spot", 140),
            "confidence": round(min(100.0, max(0.0, _safe_float(item.get("confidence"), 75.0))), 2),
            "unrealizedPnl": round(unr_pnl, 2),
            "unrealizedPnlPct": round(unr_pct, 2),
            "status": "OPEN",
        }

    def _normalize_closed_trade(self, item: Dict[str, Any]) -> Dict[str, Any]:
        ticker = _validate_ticker(item.get("ticker"))
        t_id = _safe_str(item.get("id") or f"closed_{ticker}_{int(time.time() * 1000)}", 80)
        t_type = "SHORT" if str(item.get("tradeType", "LONG")).upper() == "SHORT" else "LONG"
        entry = max(0.0001, _safe_float(item.get("entryPrice"), 0.0))
        exit_p = max(0.0001, _safe_float(item.get("exitPrice"), entry))
        qty = max(0.0001, _safe_float(item.get("quantity"), 1.0))
        mult = 1.0 if t_type == "LONG" else -1.0
        pnl = _safe_float(item.get("pnl"), (exit_p - entry) * qty * mult)
        pnl_pct = _safe_float(item.get("pnlPct"), ((exit_p - entry) / entry) * 100.0 * mult)
        is_win = bool(item.get("isWin")) if "isWin" in item else bool(pnl >= 0)
        return {
            "id": t_id,
            "ticker": ticker,
            "tradeType": t_type,
            "entryPrice": round(entry, 4),
            "exitPrice": round(exit_p, 4),
            "quantity": round(qty, 4),
            "entryTime": _safe_str(item.get("entryTime") or datetime.now(timezone.utc).isoformat(), 64),
            "exitTime": _safe_str(item.get("exitTime") or datetime.now(timezone.utc).isoformat(), 64),
            "pnl": round(pnl, 2),
            "pnlPct": round(pnl_pct, 2),
            "isWin": is_win,
            "strategyUsed": _safe_str(item.get("strategyUsed") or "Quantitative Execution", 140),
            "exitReason": _safe_str(item.get("exitReason") or "Manual Exit", 140),
            "mistakeAnalyzed": bool(item.get("mistakeAnalyzed", not is_win)),
            "mistakeNote": _safe_str(item.get("mistakeNote") or "", 400),
            "reflectionSummary": item.get("reflectionSummary"),
        }

    def get_full_ledger(self) -> Dict[str, Any]:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute("SELECT * FROM active_trades ORDER BY entry_time DESC")
                active = [
                    {
                        "id": row["id"],
                        "ticker": row["ticker"],
                        "tradeType": row["trade_type"],
                        "entryPrice": row["entry_price"],
                        "currentPrice": row["current_price"],
                        "quantity": row["quantity"],
                        "stopLoss": row["stop_loss"],
                        "takeProfit1": row["take_profit1"],
                        "takeProfit2": row["take_profit2"],
                        "entryTime": row["entry_time"],
                        "strategyUsed": row["strategy_used"],
                        "confidence": row["confidence"],
                        "unrealizedPnl": row["unrealized_pnl"],
                        "unrealizedPnlPct": row["unrealized_pnl_pct"],
                        "status": row["status"],
                    }
                    for row in cur.fetchall()
                ]

                cur.execute("SELECT * FROM closed_trades ORDER BY exit_time DESC LIMIT 200")
                closed = []
                for row in cur.fetchall():
                    obj = {
                        "id": row["id"],
                        "ticker": row["ticker"],
                        "tradeType": row["trade_type"],
                        "entryPrice": row["entry_price"],
                        "exitPrice": row["exit_price"],
                        "quantity": row["quantity"],
                        "entryTime": row["entry_time"],
                        "exitTime": row["exit_time"],
                        "pnl": row["pnl"],
                        "pnlPct": row["pnl_pct"],
                        "isWin": bool(row["is_win"]),
                        "strategyUsed": row["strategy_used"],
                        "exitReason": row["exit_reason"],
                        "mistakeAnalyzed": bool(row["mistake_analyzed"]),
                        "mistakeNote": row["mistake_note"],
                    }
                    if row["raw_json"]:
                        try:
                            raw = json.loads(row["raw_json"])
                            if raw.get("reflectionSummary"):
                                obj["reflectionSummary"] = raw["reflectionSummary"]
                        except Exception:
                            pass
                    closed.append(obj)

                cur.execute("SELECT value FROM ledger_meta WHERE key = ?", ("virtualEquity",))
                eq_row = cur.fetchone()
                equity = _safe_float(eq_row["value"], 100000.0) if eq_row else 100000.0
            finally:
                conn.close()

        return {
            "success": True,
            "virtualEquity": round(equity, 2),
            "activeTrades": active,
            "closedTrades": closed,
            "storage": "SQLite (backend/quant_ledger.db)",
        }

    def upsert_active_trade(self, raw_trade: Dict[str, Any]) -> Dict[str, Any]:
        norm = self._normalize_active_trade(raw_trade)
        now = datetime.now(timezone.utc).isoformat()
        with self._lock:
            conn = self._connect()
            try:
                conn.execute(
                    """
                    INSERT INTO active_trades (
                        id, ticker, trade_type, entry_price, current_price, quantity,
                        stop_loss, take_profit1, take_profit2, entry_time, strategy_used,
                        confidence, unrealized_pnl, unrealized_pnl_pct, status, updated_at
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        current_price = excluded.current_price,
                        unrealized_pnl = excluded.unrealized_pnl,
                        unrealized_pnl_pct = excluded.unrealized_pnl_pct,
                        stop_loss = excluded.stop_loss,
                        take_profit1 = excluded.take_profit1,
                        take_profit2 = excluded.take_profit2,
                        updated_at = excluded.updated_at
                    """,
                    (
                        norm["id"], norm["ticker"], norm["tradeType"], norm["entryPrice"],
                        norm["currentPrice"], norm["quantity"], norm["stopLoss"],
                        norm["takeProfit1"], norm["takeProfit2"], norm["entryTime"],
                        norm["strategyUsed"], norm["confidence"], norm["unrealizedPnl"],
                        norm["unrealizedPnlPct"], norm["status"], now,
                    ),
                )
                conn.commit()
            finally:
                conn.close()
        return {"success": True, "trade": norm}

    def record_closed_trade(self, raw_trade: Dict[str, Any]) -> Dict[str, Any]:
        norm = self._normalize_closed_trade(raw_trade)
        raw_blob = json.dumps({"reflectionSummary": norm.get("reflectionSummary")})
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("DELETE FROM active_trades WHERE id = ?", (norm["id"],))
                conn.execute(
                    """
                    INSERT INTO closed_trades (
                        id, ticker, trade_type, entry_price, exit_price, quantity,
                        entry_time, exit_time, pnl, pnl_pct, is_win, strategy_used,
                        exit_reason, mistake_analyzed, mistake_note, raw_json
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(id) DO UPDATE SET
                        exit_price = excluded.exit_price,
                        exit_time = excluded.exit_time,
                        pnl = excluded.pnl,
                        pnl_pct = excluded.pnl_pct,
                        is_win = excluded.is_win,
                        exit_reason = excluded.exit_reason,
                        mistake_note = excluded.mistake_note,
                        raw_json = excluded.raw_json
                    """,
                    (
                        norm["id"], norm["ticker"], norm["tradeType"], norm["entryPrice"],
                        norm["exitPrice"], norm["quantity"], norm["entryTime"], norm["exitTime"],
                        norm["pnl"], norm["pnlPct"], 1 if norm["isWin"] else 0,
                        norm["strategyUsed"], norm["exitReason"],
                        1 if norm["mistakeAnalyzed"] else 0, norm["mistakeNote"], raw_blob,
                    ),
                )
                conn.commit()
            finally:
                conn.close()
        return {"success": True, "trade": norm}

    def delete_trade(self, trade_id: str) -> Dict[str, Any]:
        clean_id = _safe_str(trade_id, 80)
        if not clean_id:
            return {"success": False, "error": "Missing trade ID"}
        with self._lock:
            conn = self._connect()
            try:
                conn.execute("DELETE FROM active_trades WHERE id = ?", (clean_id,))
                conn.execute("DELETE FROM closed_trades WHERE id = ?", (clean_id,))
                conn.commit()
            finally:
                conn.close()
        return {"success": True, "deletedId": clean_id}

    def sync_ledger(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        active_list = payload.get("activeTrades") or []
        closed_list = payload.get("closedTrades") or []
        equity = _safe_float(payload.get("virtualEquity"), 100000.0)
        now = datetime.now(timezone.utc).isoformat()

        norm_active: List[Dict[str, Any]] = []
        for item in active_list[:100]:
            try:
                norm_active.append(self._normalize_active_trade(item))
            except ValueError:
                continue

        norm_closed: List[Dict[str, Any]] = []
        for item in closed_list[:200]:
            try:
                norm_closed.append(self._normalize_closed_trade(item))
            except ValueError:
                continue

        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    INSERT INTO ledger_meta (key, value) VALUES (?, ?)
                    ON CONFLICT(key) DO UPDATE SET value = excluded.value
                    """,
                    ("virtualEquity", str(round(equity, 2))),
                )
                # Merge Strategy: Replace active snapshot atomically & upsert closed history
                cur.execute("DELETE FROM active_trades")
                for a in norm_active:
                    cur.execute(
                        """
                        INSERT INTO active_trades (
                            id, ticker, trade_type, entry_price, current_price, quantity,
                            stop_loss, take_profit1, take_profit2, entry_time, strategy_used,
                            confidence, unrealized_pnl, unrealized_pnl_pct, status, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            a["id"], a["ticker"], a["tradeType"], a["entryPrice"],
                            a["currentPrice"], a["quantity"], a["stopLoss"],
                            a["takeProfit1"], a["takeProfit2"], a["entryTime"],
                            a["strategyUsed"], a["confidence"], a["unrealizedPnl"],
                            a["unrealizedPnlPct"], a["status"], now,
                        ),
                    )
                for c in norm_closed:
                    raw_blob = json.dumps({"reflectionSummary": c.get("reflectionSummary")})
                    cur.execute(
                        """
                        INSERT INTO closed_trades (
                            id, ticker, trade_type, entry_price, exit_price, quantity,
                            entry_time, exit_time, pnl, pnl_pct, is_win, strategy_used,
                            exit_reason, mistake_analyzed, mistake_note, raw_json
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                        ON CONFLICT(id) DO UPDATE SET
                            exit_price = excluded.exit_price,
                            exit_time = excluded.exit_time,
                            pnl = excluded.pnl,
                            pnl_pct = excluded.pnl_pct,
                            is_win = excluded.is_win,
                            exit_reason = excluded.exit_reason,
                            mistake_note = excluded.mistake_note,
                            raw_json = excluded.raw_json
                        """,
                        (
                            c["id"], c["ticker"], c["tradeType"], c["entryPrice"],
                            c["exitPrice"], c["quantity"], c["entryTime"], c["exitTime"],
                            c["pnl"], c["pnlPct"], 1 if c["isWin"] else 0,
                            c["strategyUsed"], c["exitReason"],
                            1 if c["mistakeAnalyzed"] else 0, c["mistakeNote"], raw_blob,
                        ),
                    )
                conn.commit()
            finally:
                conn.close()

        return self.get_full_ledger()

    def compute_dynamic_portfolio_analytics(
        self, live_quote_lookup: Optional[Callable[[str], Dict[str, Any]]] = None
    ) -> Dict[str, Any]:
        ledger = self.get_full_ledger()
        active = ledger["activeTrades"]
        closed = ledger["closedTrades"]

        # Refresh active marks from live quote lookup if available
        sector_totals: Dict[str, float] = {}
        strategy_pnl: Dict[str, float] = {}
        total_exposure = 0.0

        for tr in active:
            sym = tr["ticker"]
            spot = tr["currentPrice"]
            if live_quote_lookup:
                try:
                    q = live_quote_lookup(sym)
                    live_p = float(q.get("currentPrice") or q.get("price") or 0)
                    if live_p > 0:
                        spot = live_p
                except Exception:
                    pass
            pos_val = abs(spot * tr["quantity"])
            total_exposure += pos_val
            sector = DEFAULT_SECTOR_LOOKUP.get(sym, "Technology" if "." not in sym else "Other")
            sector_totals[sector] = sector_totals.get(sector, 0.0) + pos_val

            mult = 1.0 if tr["tradeType"] == "LONG" else -1.0
            live_unr = (spot - tr["entryPrice"]) * tr["quantity"] * mult
            strategy_pnl[tr["strategyUsed"]] = strategy_pnl.get(tr["strategyUsed"], 0.0) + live_unr

        allocation = []
        if total_exposure > 0:
            for sec, val in sorted(sector_totals.items(), key=lambda x: x[1], reverse=True):
                allocation.append({
                    "name": sec,
                    "value": round((val / total_exposure) * 100.0, 1),
                    "notional": round(val, 2),
                    "color": SECTOR_ALLOCATION_COLORS.get(sec, "#71717a"),
                })

        for c in closed:
            strat = c.get("strategyUsed") or "Quantitative Execution"
            strategy_pnl[strat] = strategy_pnl.get(strat, 0.0) + c.get("pnl", 0.0)

        attribution = [
            {"name": strat[:28], "value": round(val, 2)}
            for strat, val in sorted(strategy_pnl.items(), key=lambda x: abs(x[1]), reverse=True)[:6]
        ]

        # Real return distribution from persisted closed trades
        rets = [float(c.get("pnlPct", 0.0)) for c in reversed(closed)]
        if rets:
            n = len(rets)
            mean_r = sum(rets) / n
            var = sum((r - mean_r) ** 2 for r in rets) / max(1, n - 1) if n > 1 else 0.0
            std_r = math.sqrt(var)
            downside_var = sum(min(0.0, r) ** 2 for r in rets) / max(1, n)
            downside_std = math.sqrt(downside_var)

            sharpe = round((mean_r / std_r) * math.sqrt(252), 2) if std_r > 1e-6 else 0.0
            sortino = round((mean_r / downside_std) * math.sqrt(252), 2) if downside_std > 1e-6 else sharpe

            eq = ledger["virtualEquity"] or 100000.0
            peak = eq
            max_dd = 0.0
            for r in rets:
                eq *= (1.0 + r / 100.0)
                if eq > peak:
                    peak = eq
                dd = ((eq - peak) / peak) * 100.0
                if dd < max_dd:
                    max_dd = dd

            wins = [c["pnl"] for c in closed if c["pnl"] > 0]
            losses = [abs(c["pnl"]) for c in closed if c["pnl"] < 0]
            win_rate = round((len(wins) / len(closed)) * 100.0, 1)
            profit_factor = round(sum(wins) / sum(losses), 2) if losses and sum(losses) > 0 else (2.5 if wins else 0.0)
            total_realized = round(sum(c["pnl"] for c in closed), 2)
        else:
            sharpe = 0.0
            sortino = 0.0
            max_dd = 0.0
            win_rate = 0.0
            profit_factor = 0.0
            total_realized = 0.0

        return {
            "hasPositions": len(active) > 0 or len(closed) > 0,
            "isPersisted": True,
            "storage": "SQLite (backend/quant_ledger.db)",
            "virtualEquity": ledger["virtualEquity"],
            "activePositionsCount": len(active),
            "closedTradesCount": len(closed),
            "totalRealizedPnl": total_realized,
            "winRatePct": win_rate,
            "profitFactor": profit_factor,
            "allocation": allocation,
            "attribution": attribution,
            "riskMetrics": {
                "sharpeRatio": sharpe,
                "sortinoRatio": sortino,
                "maxDrawdown": round(max_dd, 2),
                "totalExposure": round(total_exposure, 2),
                "winRatePct": win_rate,
                "profitFactor": profit_factor,
            },
        }

    # ── Event-Driven Bot Trader Persistence ─────────────────────────────────

    def _now_iso(self) -> str:
        from datetime import datetime, timezone
        return datetime.now(timezone.utc).isoformat()

    def get_bot_config(self) -> Optional[Dict[str, Any]]:
        import json as _json
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    "SELECT value_json FROM bot_config WHERE key = ?",
                    ("default",),
                )
                row = cur.fetchone()
                if not row:
                    return None
                data = _json.loads(row[0])
                return data if isinstance(data, dict) else None
            except Exception:
                return None
            finally:
                conn.close()

    def save_bot_config(self, config: Dict[str, Any]) -> None:
        import json as _json
        now_ts = self._now_iso()
        serialized = _json.dumps(config or {})
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    INSERT INTO bot_config (key, value_json, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        value_json = excluded.value_json,
                        updated_at = excluded.updated_at
                    """,
                    ("default", serialized, now_ts),
                )
                conn.commit()
            finally:
                conn.close()

    def list_bot_positions(self) -> List[Dict[str, Any]]:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    SELECT id, symbol, side, quantity, entry_price, current_price,
                           entry_time, strategy_id, stop_loss, take_profit,
                           commission_paid, mode, tp1_price, tp1_hit,
                           high_water_mark, entry_atr, sector
                    FROM bot_positions
                    ORDER BY symbol ASC
                    """
                )
                rows = cur.fetchall()
                out: List[Dict[str, Any]] = []
                for r in rows:
                    out.append({
                        "id": str(r[0]),
                        "symbol": str(r[1]),
                        "side": str(r[2]),
                        "quantity": int(r[3]),
                        "entryPrice": float(r[4]),
                        "currentPrice": float(r[5]),
                        "entryTime": str(r[6]),
                        "strategyId": str(r[7]),
                        "stopLoss": float(r[8]) if r[8] is not None else None,
                        "takeProfit": float(r[9]) if r[9] is not None else None,
                        "commissionPaid": float(r[10]),
                        "mode": str(r[11]),
                        "tp1Price": float(r[12]) if r[12] is not None else 0.0,
                        "tp1Hit": bool(r[13]),
                        "highWaterMark": float(r[14]) if r[14] is not None else float(r[4]),
                        "entryAtr": float(r[15]) if r[15] is not None else 0.0,
                        "sector": str(r[16] or "Equities"),
                    })
                return out
            finally:
                conn.close()

    def upsert_bot_position(self, pos: Dict[str, Any]) -> None:
        symbol = _validate_ticker(pos.get("symbol", ""))
        if not symbol:
            return
        now_ts = self._now_iso()
        stop_loss = pos.get("stopLoss")
        take_profit = pos.get("takeProfit")
        tp1_price = pos.get("tp1Price")
        high_water_mark = pos.get("highWaterMark")
        entry_atr = pos.get("entryAtr")
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    INSERT INTO bot_positions (
                        symbol, id, side, quantity, entry_price, current_price,
                        entry_time, strategy_id, stop_loss, take_profit,
                        commission_paid, mode, tp1_price, tp1_hit,
                        high_water_mark, entry_atr, sector, updated_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(symbol) DO UPDATE SET
                        id = excluded.id,
                        side = excluded.side,
                        quantity = excluded.quantity,
                        entry_price = excluded.entry_price,
                        current_price = excluded.current_price,
                        entry_time = excluded.entry_time,
                        strategy_id = excluded.strategy_id,
                        stop_loss = excluded.stop_loss,
                        take_profit = excluded.take_profit,
                        commission_paid = excluded.commission_paid,
                        mode = excluded.mode,
                        tp1_price = excluded.tp1_price,
                        tp1_hit = excluded.tp1_hit,
                        high_water_mark = excluded.high_water_mark,
                        entry_atr = excluded.entry_atr,
                        sector = excluded.sector,
                        updated_at = excluded.updated_at
                    """,
                    (
                        symbol,
                        _safe_str(pos.get("id", f"pos-{symbol}"), 64),
                        _safe_str(pos.get("side", "LONG"), 16).upper(),
                        int(_safe_float(pos.get("quantity", 0), 0)),
                        _safe_float(pos.get("entryPrice", 0.0), 0.0),
                        _safe_float(pos.get("currentPrice", 0.0), 0.0),
                        _safe_str(pos.get("entryTime", now_ts), 64),
                        _safe_str(pos.get("strategyId", "composite_brain"), 64),
                        _safe_float(stop_loss, 0.0) if stop_loss is not None else None,
                        _safe_float(take_profit, 0.0) if take_profit is not None else None,
                        _safe_float(pos.get("commissionPaid", 0.0), 0.0),
                        _safe_str(pos.get("mode", "PAPER"), 16).upper(),
                        _safe_float(tp1_price, 0.0) if tp1_price is not None else None,
                        1 if bool(pos.get("tp1Hit", False)) else 0,
                        _safe_float(high_water_mark, 0.0) if high_water_mark is not None else None,
                        _safe_float(entry_atr, 0.0) if entry_atr is not None else None,
                        _safe_str(pos.get("sector", "Equities"), 64) or "Equities",
                        now_ts,
                    ),
                )
                conn.commit()
            finally:
                conn.close()

    def delete_bot_position(self, symbol: str) -> None:
        sym = _validate_ticker(symbol)
        if not sym:
            return
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute("DELETE FROM bot_positions WHERE symbol = ?", (sym,))
                conn.commit()
            finally:
                conn.close()

    def record_bot_order(self, order_dict: Dict[str, Any]) -> None:
        import json as _json
        order_id = _safe_str(order_dict.get("id", ""), 80)
        if not order_id:
            return
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    INSERT OR REPLACE INTO bot_orders (id, timestamp, symbol, summary, payload_json)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        order_id,
                        _safe_str(order_dict.get("timestamp", self._now_iso()), 64),
                        _safe_str(order_dict.get("symbol", ""), 20).upper(),
                        _safe_str(order_dict.get("summary", ""), 400),
                        _json.dumps(order_dict.get("payload", {})),
                    ),
                )
                conn.commit()
            finally:
                conn.close()

    def list_bot_orders(self, limit: int = 100) -> List[Dict[str, Any]]:
        import json as _json
        lim = max(1, min(int(limit or 100), 500))
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    SELECT id, timestamp, symbol, summary, payload_json
                    FROM bot_orders
                    ORDER BY timestamp DESC, rowid DESC
                    LIMIT ?
                    """,
                    (lim,),
                )
                rows = cur.fetchall()
                out: List[Dict[str, Any]] = []
                for r in rows:
                    try:
                        payload = _json.loads(r[4])
                    except Exception:
                        payload = {}
                    out.append({
                        "id": str(r[0]),
                        "type": "ORDER",
                        "timestamp": str(r[1]),
                        "symbol": str(r[2]),
                        "summary": str(r[3]),
                        "payload": payload,
                    })
                return out
            finally:
                conn.close()

    def record_bot_fill(self, fill_dict: Dict[str, Any]) -> None:
        import json as _json
        fill_id = _safe_str(fill_dict.get("id", ""), 80)
        if not fill_id:
            return
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    INSERT OR REPLACE INTO bot_fills (id, timestamp, symbol, summary, payload_json)
                    VALUES (?, ?, ?, ?, ?)
                    """,
                    (
                        fill_id,
                        _safe_str(fill_dict.get("timestamp", self._now_iso()), 64),
                        _safe_str(fill_dict.get("symbol", ""), 20).upper(),
                        _safe_str(fill_dict.get("summary", ""), 400),
                        _json.dumps(fill_dict.get("payload", {})),
                    ),
                )
                conn.commit()
            finally:
                conn.close()

    def list_bot_fills(self, limit: int = 100) -> List[Dict[str, Any]]:
        import json as _json
        lim = max(1, min(int(limit or 100), 500))
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    SELECT id, timestamp, symbol, summary, payload_json
                    FROM bot_fills
                    ORDER BY timestamp DESC, rowid DESC
                    LIMIT ?
                    """,
                    (lim,),
                )
                rows = cur.fetchall()
                out: List[Dict[str, Any]] = []
                for r in rows:
                    try:
                        payload = _json.loads(r[4])
                    except Exception:
                        payload = {}
                    out.append({
                        "id": str(r[0]),
                        "type": "FILL",
                        "timestamp": str(r[1]),
                        "symbol": str(r[2]),
                        "summary": str(r[3]),
                        "payload": payload,
                    })
                return out
            finally:
                conn.close()

    def record_bot_event(self, event_dict: Dict[str, Any]) -> None:
        import json as _json
        ev_id = _safe_str(event_dict.get("id", ""), 80)
        if not ev_id:
            return
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    INSERT OR REPLACE INTO bot_events (id, type, timestamp, symbol, summary, payload_json)
                    VALUES (?, ?, ?, ?, ?, ?)
                    """,
                    (
                        ev_id,
                        _safe_str(event_dict.get("type", "MARKET"), 24).upper(),
                        _safe_str(event_dict.get("timestamp", self._now_iso()), 64),
                        _safe_str(event_dict.get("symbol", ""), 20).upper(),
                        _safe_str(event_dict.get("summary", ""), 400),
                        _json.dumps(event_dict.get("payload", {})),
                    ),
                )
                conn.commit()
            finally:
                conn.close()

    def list_bot_events(self, limit: int = 100, event_type: Optional[str] = None) -> List[Dict[str, Any]]:
        import json as _json
        lim = max(1, min(int(limit or 100), 500))
        ev_type = _safe_str(event_type or "", 24).upper()
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                if ev_type and ev_type != "ALL":
                    cur.execute(
                        """
                        SELECT id, type, timestamp, symbol, summary, payload_json
                        FROM bot_events
                        WHERE type = ?
                        ORDER BY timestamp DESC, rowid DESC
                        LIMIT ?
                        """,
                        (ev_type, lim),
                    )
                else:
                    cur.execute(
                        """
                        SELECT id, type, timestamp, symbol, summary, payload_json
                        FROM bot_events
                        ORDER BY timestamp DESC, rowid DESC
                        LIMIT ?
                        """,
                        (lim,),
                    )
                rows = cur.fetchall()
                out: List[Dict[str, Any]] = []
                for r in rows:
                    try:
                        payload = _json.loads(r[5])
                    except Exception:
                        payload = {}
                    out.append({
                        "id": str(r[0]),
                        "type": str(r[1]),
                        "timestamp": str(r[2]),
                        "symbol": str(r[3]),
                        "summary": str(r[4]),
                        "payload": payload,
                    })
                return out
            finally:
                conn.close()

    def record_bot_equity_point(self, point: Dict[str, Any]) -> None:
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    INSERT INTO bot_equity_curve (timestamp, equity, cash, drawdown_pct)
                    VALUES (?, ?, ?, ?)
                    """,
                    (
                        _safe_str(point.get("timestamp", self._now_iso()), 64),
                        _safe_float(point.get("equity", 0.0), 0.0),
                        _safe_float(point.get("cash", 0.0), 0.0),
                        _safe_float(point.get("drawdownPct", 0.0), 0.0),
                    ),
                )
                conn.commit()
            finally:
                conn.close()

    def get_bot_equity_curve(self, limit: int = 500) -> List[Dict[str, Any]]:
        lim = max(1, min(int(limit or 500), 2000))
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    SELECT timestamp, equity, cash, drawdown_pct
                    FROM (
                        SELECT id, timestamp, equity, cash, drawdown_pct
                        FROM bot_equity_curve
                        ORDER BY id DESC
                        LIMIT ?
                    )
                    ORDER BY id ASC
                    """,
                    (lim,),
                )
                rows = cur.fetchall()
                return [
                    {
                        "timestamp": str(r[0]),
                        "equity": float(r[1]),
                        "cash": float(r[2]),
                        "drawdownPct": float(r[3]),
                    }
                    for r in rows
                ]
            finally:
                conn.close()

    def reset_bot_paper_account(self, config: Dict[str, Any]) -> None:
        import json as _json
        now_ts = self._now_iso()
        serialized = _json.dumps(config or {})
        with self._lock:
            conn = self._connect()
            try:
                cur = conn.cursor()
                cur.execute("DELETE FROM bot_positions")
                cur.execute("DELETE FROM bot_orders")
                cur.execute("DELETE FROM bot_fills")
                cur.execute("DELETE FROM bot_events")
                cur.execute("DELETE FROM bot_equity_curve")
                cur.execute(
                    """
                    INSERT INTO bot_config (key, value_json, updated_at)
                    VALUES (?, ?, ?)
                    ON CONFLICT(key) DO UPDATE SET
                        value_json = excluded.value_json,
                        updated_at = excluded.updated_at
                    """,
                    ("default", serialized, now_ts),
                )
                conn.commit()
            finally:
                conn.close()


ledger_store = QuantLedgerStore()
