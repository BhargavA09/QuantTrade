"""
Event-Driven Algorithmic Bot Trader Engine (Pure Python 3 Stdlib)
================================================================
Implements the event-driven trading architecture from:
  "Successful Algorithmic Trading" by Michael L. Halls-Moore
    - Ch. 14: Event, MarketEvent, SignalEvent, OrderEvent, FillEvent,
              DataHandler ABC, Strategy ABC, Portfolio OMS, ExecutionHandler ABC
              with Interactive Brokers US API commission model
    - Ch. 15: MovingAverageCrossStrategy, LaggedForecastStrategy,
              MeanReversionZScoreStrategy, plus CompositeBrainStrategy weighted
              dynamically by the live continuous learning brain
    - Ch. 12-13: Sharpe/Sortino/Calmar, HWM drawdown duration, Half-Kelly
                 position sizing, VaR, ATR stop-loss/take-profit, daily kill switch
    - Ch. 16: Zero-look-ahead chronological event-driven backtest validation

Safety & Legal Guarantees:
  - Background loop starts PAUSED/IDLE by default (zero HTTP traffic on boot).
  - Poll interval clamped to [15s, 300s] (default 60s).
  - Reuses 120s TTL OHLCV bar caching from quant_brain_diagnostics.
  - THEORETICAL / SIMULATED PAPER ONLY: No brokerage connection exists, no
    brokerage credentials are requested or stored, and no real orders are placed.
"""

from __future__ import annotations

import json
import math
import os
import queue
import threading
import time
import uuid
from abc import ABC, abstractmethod
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

try:
    import quant_brain_diagnostics as qbd
    import data_quality_and_math as dqm
    from continuous_learning_engine import continuous_learning_engine
    from ledger_store import ledger_store
    import intraday_microstructure as micro
    import scan_outcome_tracker
except ImportError:
    from python import quant_brain_diagnostics as qbd  # type: ignore
    from python import data_quality_and_math as dqm  # type: ignore
    from python.continuous_learning_engine import continuous_learning_engine  # type: ignore
    from python.ledger_store import ledger_store  # type: ignore
    from python import intraday_microstructure as micro  # type: ignore
    from python import scan_outcome_tracker  # type: ignore


DEFAULT_WATCHLIST = ["SPY", "AAPL", "MSFT", "NVDA"]
SUPPORTED_STRATEGIES = {
    "composite_brain": {
        "id": "composite_brain",
        "name": "Composite Quant Brain",
        "description": "Combines trend crossover, Hurst-gated Z-score reversion, and lagged logistic forecast weighted by live Brain factor weights.",
    },
    "ma_cross": {
        "id": "ma_cross",
        "name": "Moving Average Crossover",
        "description": "Ch. 15.1 dual SMA crossover (20/50) generating systematic trend-following entries and exits.",
    },
    "mean_reversion_z": {
        "id": "mean_reversion_z",
        "name": "Hurst-Gated Mean Reversion",
        "description": "Ch. 10 & 15.3 rolling Z-score reversion gated by Hurst exponent (H < 0.55) to avoid fighting strong trends.",
    },
    "lagged_forecast": {
        "id": "lagged_forecast",
        "name": "Lagged Logistic Forecast",
        "description": "Ch. 11 & 15.2 chronological L2 logistic regression on lagged returns and volume ratio.",
    },
}

SIMULATION_MODE_LABEL = "THEORETICAL / SIMULATED — no real money, no orders placed"
NO_BROKER_NOTICE = "No brokerage connection — internal theoretical simulation only."
RISK_FREE_RATE_PCT = 4.25

DEFAULT_BOT_CONFIG: Dict[str, Any] = {
    "watchlist": list(DEFAULT_WATCHLIST),
    "strategyId": "composite_brain",
    "executionMode": "SIMULATION_PAPER_ONLY",
    "pollIntervalSec": 60,
    "initialCapital": 100000.0,
    "cash": 100000.0,
    "maxPositionPct": 0.15,
    "maxOpenPositions": 4,
    "dailyLossLimitPct": 0.03,
    "stopAtrMult": 2.0,
    "takeProfitAtrMult": 3.0,
    "slippageBps": 5.0,
    "allowShort": False,
    "totalCommissions": 0.0,
    "totalSlippage": 0.0,
    "realizedPnl": 0.0,
    "killSwitchTriggered": False,
    "killSwitchReason": "",
    "dayStartDate": "",
    "dayStartEquity": 100000.0,
    "autoLearningFeedback": True,
    "autoScanUniverse": False,
    "autoScanExcludePopular": True,
    "partialTpEnabled": True,
    "tp1AtrMult": 1.5,
    "trailingStopEnabled": True,
    "sessionGuardEnabled": False,
    "eodFlattenEnabled": False,
    "regimeFilterEnabled": True,
    "maxPositionsPerSector": 2,
    "catalystVetoEnabled": True,
    "orderCooldownSec": 300,
    "maxSpreadPct": 0.75,
    "persistedTickCount": 0,
    "persistedLastTickAt": None,
    "persistedLastCycleDiagnostics": [],
}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _utc_date_str() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        num = float(val)
        return num if math.isfinite(num) else default
    except (TypeError, ValueError):
        return default


def _safe_int(val: Any, default: int = 0) -> int:
    try:
        f = float(val)
        return int(f) if math.isfinite(f) else default
    except (TypeError, ValueError, OverflowError):
        return default


def _try_sanitize_ticker(val: Any) -> str:
    try:
        return qbd.sanitize_ticker(val)
    except (ValueError, TypeError):
        return ""


def _mean(vals: List[float]) -> float:
    return sum(vals) / len(vals) if vals else 0.0


def _std(vals: List[float]) -> float:
    if len(vals) < 2:
        return 0.0
    m = _mean(vals)
    return math.sqrt(sum((x - m) ** 2 for x in vals) / (len(vals) - 1))


def calculate_ib_commission(quantity: int) -> float:
    """
    Interactive Brokers US API Directed Orders fee model (Ch. 14.2.1, p. 134):
      - <= 500 shares: max($1.30, $0.013 * shares)
      - > 500 shares:  max($1.30, $0.008 * shares)
    """
    qty = abs(int(quantity))
    if qty <= 0:
        return 0.0
    if qty <= 500:
        return round(max(1.30, 0.013 * qty), 2)
    return round(max(1.30, 0.008 * qty), 2)


# ---------------------------------------------------------------------------
# Ch. 14.2.1 Events
# ---------------------------------------------------------------------------

class Event:
    type: str = "EVENT"


class MarketEvent(Event):
    def __init__(self, symbol: str, price: float, bar_date: str, volume: float = 0.0, atr: float = 0.0):
        self.type = "MARKET"
        self.id = f"mkt_{uuid.uuid4().hex[:10]}"
        self.timestamp = _utc_now_iso()
        self.symbol = symbol
        self.price = float(price)
        self.bar_date = str(bar_date)
        self.volume = float(volume)
        self.atr = float(atr)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type,
            "timestamp": self.timestamp,
            "symbol": self.symbol,
            "summary": f"{self.symbol} bar {self.bar_date} close ${self.price:.2f} (ATR ${self.atr:.2f})",
            "payload": {
                "price": round(self.price, 4),
                "barDate": self.bar_date,
                "volume": round(self.volume, 0),
                "atr": round(self.atr, 4),
            },
        }


class SignalEvent(Event):
    def __init__(
        self,
        strategy_id: str,
        symbol: str,
        dt: str,
        signal_type: str,  # "LONG" | "SHORT" | "EXIT"
        strength: float = 1.0,
        reason: str = "",
        diagnostics: Optional[Dict[str, Any]] = None,
    ):
        self.type = "SIGNAL"
        self.id = f"sig_{uuid.uuid4().hex[:10]}"
        self.strategy_id = strategy_id
        self.symbol = symbol
        self.datetime = dt
        self.signal_type = signal_type.upper()
        self.strength = _clamp(float(strength), 0.0, 1.0)
        self.reason = reason
        self.diagnostics = diagnostics or {}

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type,
            "timestamp": self.datetime,
            "symbol": self.symbol,
            "summary": f"{self.signal_type} {self.symbol} ({self.strategy_id}, str={self.strength:.2f}): {self.reason}",
            "payload": {
                "strategyId": self.strategy_id,
                "signalType": self.signal_type,
                "strength": round(self.strength, 4),
                "reason": self.reason,
                "diagnostics": self.diagnostics,
            },
        }


class OrderEvent(Event):
    def __init__(
        self,
        symbol: str,
        order_type: str,
        quantity: int,
        direction: str,  # "BUY" | "SELL"
        strategy_id: str = "manual",
        reason: str = "",
        ref_price: float = 0.0,
        limit_price: Optional[float] = None,
        stop_loss: float = 0.0,
        take_profit: float = 0.0,
        is_exit: bool = False,
    ):
        self.type = "ORDER"
        self.id = f"ord_{uuid.uuid4().hex[:10]}"
        self.timestamp = _utc_now_iso()
        self.symbol = symbol
        self.order_type = order_type.upper()
        self.quantity = max(1, int(quantity))
        self.direction = direction.upper()
        self.strategy_id = strategy_id
        self.reason = reason
        self.ref_price = float(ref_price)
        self.limit_price = float(limit_price) if limit_price else None
        self.stop_loss = float(stop_loss)
        self.take_profit = float(take_profit)
        self.is_exit = bool(is_exit)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type,
            "timestamp": self.timestamp,
            "symbol": self.symbol,
            "summary": f"{self.direction} {self.quantity} {self.symbol} {self.order_type} @ ~${self.ref_price:.2f} ({self.reason})",
            "payload": {
                "orderId": self.id,
                "orderType": self.order_type,
                "quantity": self.quantity,
                "direction": self.direction,
                "strategyId": self.strategy_id,
                "reason": self.reason,
                "refPrice": round(self.ref_price, 4),
                "limitPrice": round(self.limit_price, 4) if self.limit_price else None,
                "isExit": self.is_exit,
            },
        }


class FillEvent(Event):
    def __init__(
        self,
        timeindex: str,
        symbol: str,
        exchange: str,
        quantity: int,
        direction: str,
        fill_price: float,
        commission: Optional[float] = None,
        slippage_cost: float = 0.0,
        strategy_id: str = "",
        order_id: str = "",
        reason: str = "",
        stop_loss: float = 0.0,
        take_profit: float = 0.0,
        is_exit: bool = False,
        mode: str = "SIMULATION_PAPER_ONLY",
    ):
        self.type = "FILL"
        self.id = f"fil_{uuid.uuid4().hex[:10]}"
        self.timeindex = timeindex
        self.symbol = symbol
        self.exchange = exchange
        self.quantity = max(1, int(quantity))
        self.direction = direction.upper()
        self.fill_price = float(fill_price)
        self.fill_cost = round(self.fill_price * self.quantity, 2)
        self.commission = (
            calculate_ib_commission(self.quantity)
            if commission is None
            else round(float(commission), 2)
        )
        self.slippage_cost = round(float(slippage_cost), 2)
        self.strategy_id = strategy_id
        self.order_id = order_id
        self.reason = reason
        self.stop_loss = float(stop_loss)
        self.take_profit = float(take_profit)
        self.is_exit = bool(is_exit)
        self.mode = mode

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "type": self.type,
            "timestamp": self.timeindex,
            "symbol": self.symbol,
            "summary": (
                f"[SIMULATED] FILLED {self.direction} {self.quantity} {self.symbol} "
                f"@ ${self.fill_price:.2f} (fee ${self.commission:.2f}, slip ${self.slippage_cost:.2f})"
            ),
            "payload": {
                "fillId": self.id,
                "orderId": self.order_id,
                "exchange": self.exchange,
                "direction": self.direction,
                "quantity": self.quantity,
                "fillPrice": round(self.fill_price, 4),
                "fillCost": self.fill_cost,
                "commission": self.commission,
                "slippageCost": self.slippage_cost,
                "strategyId": self.strategy_id,
                "reason": self.reason,
                "mode": self.mode,
                "label": SIMULATION_MODE_LABEL,
            },
        }


# ---------------------------------------------------------------------------
# Ch. 14.2.2 DataHandler ABC + Live & Historical Replay Implementations
# ---------------------------------------------------------------------------

class DataHandler(ABC):
    @abstractmethod
    def get_latest_bar(self, symbol: str) -> Optional[Dict[str, Any]]:
        raise NotImplementedError

    @abstractmethod
    def get_latest_bars(self, symbol: str, n: int = 1) -> List[Dict[str, Any]]:
        raise NotImplementedError

    @abstractmethod
    def get_latest_bar_datetime(self, symbol: str) -> Optional[str]:
        raise NotImplementedError

    @abstractmethod
    def get_latest_bar_value(self, symbol: str, val_type: str) -> Optional[float]:
        raise NotImplementedError

    @abstractmethod
    def get_latest_bars_values(self, symbol: str, val_type: str, n: int = 1) -> List[float]:
        raise NotImplementedError

    @abstractmethod
    def update_bars(self) -> List[MarketEvent]:
        raise NotImplementedError


class LiveMarketDataHandler(DataHandler):
    """Fetches real cleaned OHLCV bars via quant_brain_diagnostics (120s TTL cache)."""

    def __init__(self, symbol_list: List[str], range_str: str = "1y", force_refresh: bool = False):
        self.symbol_list = [s for s in (_try_sanitize_ticker(x) for x in symbol_list) if s]
        self.range_str = range_str
        self.force_refresh = force_refresh
        self.latest_symbol_data: Dict[str, List[Dict[str, Any]]] = {}
        self.data_errors: Dict[str, str] = {}

    def get_latest_bar(self, symbol: str) -> Optional[Dict[str, Any]]:
        bars = self.latest_symbol_data.get(symbol)
        return bars[-1] if bars else None

    def get_latest_bars(self, symbol: str, n: int = 1) -> List[Dict[str, Any]]:
        bars = self.latest_symbol_data.get(symbol, [])
        return bars[-n:] if n > 0 else []

    def get_latest_bar_datetime(self, symbol: str) -> Optional[str]:
        bar = self.get_latest_bar(symbol)
        return str(bar.get("date")) if bar else None

    def get_latest_bar_value(self, symbol: str, val_type: str) -> Optional[float]:
        bar = self.get_latest_bar(symbol)
        if not bar:
            return None
        val = bar.get(val_type)
        return _safe_float(val) if val is not None else None

    def get_latest_bars_values(self, symbol: str, val_type: str, n: int = 1) -> List[float]:
        return [_safe_float(b.get(val_type)) for b in self.get_latest_bars(symbol, n)]

    def update_bars(self) -> List[MarketEvent]:
        events: List[MarketEvent] = []
        self.data_errors = {}
        for sym in self.symbol_list:
            res = qbd.fetch_ohlcv_bars(sym, range_str=self.range_str, cache_ttl=120.0, force_refresh=self.force_refresh)
            bars = res.get("bars") or []
            if not bars:
                self.data_errors[sym] = res.get("error") or "No bar data returned"
                continue
            valid_bars = [b for b in bars if _safe_float(b.get("close"), 0.0) > 0]
            if not valid_bars:
                self.data_errors[sym] = "Malformed bar data (non-positive or non-finite close price)"
                continue
            self.latest_symbol_data[sym] = valid_bars
            last = valid_bars[-1]
            last_close = _safe_float(last.get("close"), 0.0)
            atr_val = qbd.compute_atr(valid_bars, period=14)
            events.append(
                MarketEvent(
                    symbol=sym,
                    price=last_close,
                    bar_date=str(last.get("date") or ""),
                    volume=_safe_float(last.get("volume")),
                    atr=atr_val,
                )
            )
        return events


class HistoricalBarReplayHandler(DataHandler):
    """Strict chronological bar-by-bar replay handler (zero look-ahead bias)."""

    def __init__(self, symbol: str, bars: List[Dict[str, Any]]):
        self.symbol = symbol
        self.symbol_list = [symbol]
        self._all_bars = bars
        self._cursor = 0
        self.latest_symbol_data: Dict[str, List[Dict[str, Any]]] = {symbol: []}
        self.continue_backtest = len(bars) > 0

    def get_latest_bar(self, symbol: str) -> Optional[Dict[str, Any]]:
        bars = self.latest_symbol_data.get(symbol, [])
        return bars[-1] if bars else None

    def get_latest_bars(self, symbol: str, n: int = 1) -> List[Dict[str, Any]]:
        bars = self.latest_symbol_data.get(symbol, [])
        return bars[-n:] if n > 0 else []

    def get_latest_bar_datetime(self, symbol: str) -> Optional[str]:
        bar = self.get_latest_bar(symbol)
        return str(bar.get("date")) if bar else None

    def get_latest_bar_value(self, symbol: str, val_type: str) -> Optional[float]:
        bar = self.get_latest_bar(symbol)
        return _safe_float(bar.get(val_type)) if bar and bar.get(val_type) is not None else None

    def get_latest_bars_values(self, symbol: str, val_type: str, n: int = 1) -> List[float]:
        return [_safe_float(b.get(val_type)) for b in self.get_latest_bars(symbol, n)]

    def update_bars(self) -> List[MarketEvent]:
        if self._cursor >= len(self._all_bars):
            self.continue_backtest = False
            return []
        bar = self._all_bars[self._cursor]
        self._cursor += 1
        self.latest_symbol_data[self.symbol].append(bar)
        if self._cursor >= len(self._all_bars):
            self.continue_backtest = False
        window = self.latest_symbol_data[self.symbol][-30:]
        atr_val = qbd.compute_atr(window, period=14)
        return [
            MarketEvent(
                symbol=self.symbol,
                price=_safe_float(bar.get("close")),
                bar_date=str(bar.get("date")),
                volume=_safe_float(bar.get("volume")),
                atr=atr_val,
            )
        ]


# ---------------------------------------------------------------------------
# Ch. 14.2.3 & Ch. 15 Strategies
# ---------------------------------------------------------------------------

class Strategy(ABC):
    strategy_id: str = "base"

    @abstractmethod
    def calculate_signals(self, event: MarketEvent, current_qty: int = 0) -> Optional[SignalEvent]:
        raise NotImplementedError


def _compute_rsi(closes: List[float], period: int = 14) -> float:
    if len(closes) < period + 1:
        return 50.0
    gains = 0.0
    losses = 0.0
    for i in range(-period, 0):
        diff = closes[i] - closes[i - 1]
        if diff >= 0:
            gains += diff
        else:
            losses += -diff
    if losses == 0:
        return 100.0
    rs = (gains / period) / (losses / period)
    return 100.0 - (100.0 / (1.0 + rs))


class MovingAverageCrossStrategy(Strategy):
    strategy_id = "ma_cross"

    def __init__(self, bars: DataHandler, short_window: int = 20, long_window: int = 50, allow_short: bool = False):
        self.bars = bars
        self.short_window = short_window
        self.long_window = long_window
        self.allow_short = allow_short

    def calculate_signals(self, event: MarketEvent, current_qty: int = 0) -> Optional[SignalEvent]:
        closes = self.bars.get_latest_bars_values(event.symbol, "close", n=self.long_window + 5)
        if len(closes) < self.long_window:
            return None
        short_sma = _mean(closes[-self.short_window:])
        long_sma = _mean(closes[-self.long_window:])
        spread_pct = (short_sma - long_sma) / long_sma if long_sma > 0 else 0.0
        strength = _clamp(abs(spread_pct) / 0.04, 0.25, 1.0)
        diag = {"shortSma": round(short_sma, 2), "longSma": round(long_sma, 2), "spreadPct": round(spread_pct * 100, 2)}

        if short_sma > long_sma and current_qty <= 0:
            if current_qty < 0:
                return SignalEvent(self.strategy_id, event.symbol, event.timestamp, "EXIT", 1.0, "SMA bullish cross exit short", diag)
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "LONG",
                strength,
                f"SMA{self.short_window} ({short_sma:.2f}) > SMA{self.long_window} ({long_sma:.2f})",
                diag,
            )
        if short_sma < long_sma and current_qty > 0:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "EXIT",
                1.0,
                f"SMA{self.short_window} ({short_sma:.2f}) < SMA{self.long_window} ({long_sma:.2f})",
                diag,
            )
        if short_sma < long_sma and current_qty == 0 and self.allow_short:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "SHORT",
                strength,
                f"SMA{self.short_window} ({short_sma:.2f}) < SMA{self.long_window} ({long_sma:.2f})",
                diag,
            )
        return None


class MeanReversionZScoreStrategy(Strategy):
    strategy_id = "mean_reversion_z"

    def __init__(
        self,
        bars: DataHandler,
        window: int = 20,
        entry_z: float = 1.8,
        exit_z: float = 0.4,
        max_hurst: float = 0.56,
        allow_short: bool = False,
    ):
        self.bars = bars
        self.window = window
        self.entry_z = entry_z
        self.exit_z = exit_z
        self.max_hurst = max_hurst
        self.allow_short = allow_short

    def calculate_signals(self, event: MarketEvent, current_qty: int = 0) -> Optional[SignalEvent]:
        closes = self.bars.get_latest_bars_values(event.symbol, "close", n=140)
        if len(closes) < self.window + 5:
            return None
        slice_w = closes[-self.window:]
        mu = _mean(slice_w)
        sd = _std(slice_w)
        if sd <= 1e-8:
            return None
        z = (closes[-1] - mu) / sd
        hurst_res = qbd.compute_hurst_exponent(closes) if len(closes) >= 60 else {"hurst": 0.5, "regime": "RANDOM_WALK"}
        h_val = _safe_float(hurst_res.get("hurst"), 0.5)
        diag = {"zScore": round(z, 3), "rollingMean": round(mu, 2), "hurst": round(h_val, 3), "regime": hurst_res.get("regime")}

        if current_qty > 0 and z >= -self.exit_z:
            return SignalEvent(self.strategy_id, event.symbol, event.timestamp, "EXIT", 1.0, f"Z-score reverted to {z:+.2f}", diag)
        if current_qty < 0 and z <= self.exit_z:
            return SignalEvent(self.strategy_id, event.symbol, event.timestamp, "EXIT", 1.0, f"Z-score reverted to {z:+.2f}", diag)

        if h_val > self.max_hurst:
            return None

        if current_qty == 0 and z <= -self.entry_z:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "LONG",
                _clamp(abs(z) / 3.0, 0.35, 1.0),
                f"Oversold Z={z:+.2f} with H={h_val:.2f}",
                diag,
            )
        if current_qty == 0 and self.allow_short and z >= self.entry_z:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "SHORT",
                _clamp(abs(z) / 3.0, 0.35, 1.0),
                f"Overbought Z={z:+.2f} with H={h_val:.2f}",
                diag,
            )
        return None


class LaggedForecastStrategy(Strategy):
    strategy_id = "lagged_forecast"

    def __init__(self, bars: DataHandler, up_thresh: float = 0.54, down_thresh: float = 0.46, retrain_every: int = 20, allow_short: bool = False):
        self.bars = bars
        self.up_thresh = up_thresh
        self.down_thresh = down_thresh
        self.retrain_every = retrain_every
        self.allow_short = allow_short
        self._call_count: Dict[str, int] = {}
        self._cache: Dict[str, Dict[str, Any]] = {}

    def calculate_signals(self, event: MarketEvent, current_qty: int = 0) -> Optional[SignalEvent]:
        all_bars = self.bars.get_latest_bars(event.symbol, n=260)
        if len(all_bars) < 80:
            return None
        cnt = self._call_count.get(event.symbol, 0) + 1
        self._call_count[event.symbol] = cnt

        if event.symbol not in self._cache or (cnt % self.retrain_every == 1):
            fc = qbd.evaluate_lagged_forecaster(all_bars, epochs=220)
            self._cache[event.symbol] = fc
        else:
            fc = self._cache[event.symbol]

        prob_up = _safe_float(fc.get("prob_up_next"), 0.5)
        hit_rate = _safe_float(fc.get("hit_rate"), 0.5)
        diag = {
            "probUpNext": round(prob_up, 4),
            "hitRate": round(hit_rate, 4),
            "predictedDirection": fc.get("predicted_direction"),
        }

        if current_qty == 0 and prob_up >= self.up_thresh and hit_rate >= 0.48:
            strength = _clamp((prob_up - 0.5) * 4.0, 0.25, 1.0)
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "LONG",
                strength,
                f"LR forecast P(UP)={prob_up * 100:.1f}% (OOS hit {hit_rate * 100:.1f}%)",
                diag,
            )
        if current_qty > 0 and prob_up <= self.down_thresh:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "EXIT",
                1.0,
                f"LR forecast weakened P(UP)={prob_up * 100:.1f}%",
                diag,
            )
        if current_qty == 0 and self.allow_short and prob_up <= (1.0 - self.up_thresh) and hit_rate >= 0.48:
            strength = _clamp((0.5 - prob_up) * 4.0, 0.25, 1.0)
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "SHORT",
                strength,
                f"LR forecast P(DOWN)={(1 - prob_up) * 100:.1f}% (OOS hit {hit_rate * 100:.1f}%)",
                diag,
            )
        return None


class CompositeBrainStrategy(Strategy):
    """Blends quantitative components using live factor weights from continuous_learning_engine."""

    strategy_id = "composite_brain"

    def __init__(self, bars: DataHandler, allow_short: bool = False, retrain_every: int = 20):
        self.bars = bars
        self.allow_short = allow_short
        self.retrain_every = retrain_every
        self._call_count: Dict[str, int] = {}
        self._fc_cache: Dict[str, Dict[str, Any]] = {}

    def calculate_signals(self, event: MarketEvent, current_qty: int = 0) -> Optional[SignalEvent]:
        all_bars = self.bars.get_latest_bars(event.symbol, n=260)
        if len(all_bars) < 60:
            return None
        closes = [_safe_float(b.get("close")) for b in all_bars]
        volumes = [_safe_float(b.get("volume")) for b in all_bars]

        # Factor 1: Trend / SMA Crossover (technical_momentum)
        sma20 = _mean(closes[-20:])
        sma50 = _mean(closes[-50:])
        trend_score = _clamp(((sma20 - sma50) / sma50) / 0.05, -1.0, 1.0) if sma50 > 0 else 0.0

        # Factor 2: Mean Reversion Z-score & RSI (regime-aware)
        win = closes[-20:]
        sd = _std(win)
        z = (closes[-1] - _mean(win)) / sd if sd > 1e-8 else 0.0
        rsi = _compute_rsi(closes, 14)
        hurst = _safe_float(qbd.compute_hurst_exponent(closes).get("hurst"), 0.5) if len(closes) >= 60 else 0.5
        if hurst < 0.53:
            reversion_score = _clamp(-z / 2.2, -1.0, 1.0)
        else:
            reversion_score = _clamp((50.0 - rsi) / 35.0, -0.6, 0.6)

        # Factor 3: Volume surge confirmation (volume_orderflow)
        avg_vol = _mean(volumes[-21:-1]) if len(volumes) >= 21 else _mean(volumes)
        vol_ratio = (volumes[-1] / avg_vol) if avg_vol > 0 else 1.0
        ret1 = (closes[-1] / closes[-2] - 1.0) if len(closes) >= 2 and closes[-2] > 0 else 0.0
        vol_score = _clamp((vol_ratio - 1.0) * (1.0 if ret1 >= 0 else -1.0), -1.0, 1.0)

        # Factor 4: Lagged Logistic Regression Forecast (macro_volatility / statistical edge)
        cnt = self._call_count.get(event.symbol, 0) + 1
        self._call_count[event.symbol] = cnt
        if event.symbol not in self._fc_cache or (cnt % self.retrain_every == 1):
            self._fc_cache[event.symbol] = qbd.evaluate_lagged_forecaster(all_bars, epochs=180)
        fc = self._fc_cache[event.symbol]
        prob_up = _safe_float(fc.get("prob_up_next"), 0.5)
        forecast_score = _clamp((prob_up - 0.5) * 4.0, -1.0, 1.0)

        # Read live Brain weights using continuous_learning_engine's actual schema keys
        try:
            profile = continuous_learning_engine.get_brain_profile()
            w = profile.get("weights") or {}
        except Exception:
            w = {}

        # Fallback to legacy aliases only if present, otherwise use actual DEFAULT_FACTOR_WEIGHTS keys
        w_mom = _safe_float(w.get("momentum", w.get("technical_momentum")), 0.28)
        w_rev = _safe_float(w.get("mean_reversion", w.get("pattern_breakout")), 0.22)
        w_vol = _safe_float(w.get("order_flow", w.get("volume_orderflow")), 0.14)
        w_stat = _safe_float(w.get("volatility_penalty", w.get("macro_volatility")), 0.18)
        w_tot = w_mom + w_rev + w_vol + w_stat
        if w_tot <= 0:
            w_mom, w_rev, w_vol, w_stat, w_tot = 0.28, 0.22, 0.14, 0.18, 0.82

        composite = (
            (w_mom * trend_score)
            + (w_rev * reversion_score)
            + (w_vol * vol_score)
            + (w_stat * forecast_score)
        ) / w_tot

        diag = {
            "compositeScore": round(composite, 4),
            "thresholdLong": 0.28,
            "thresholdExit": -0.18,
            "thresholdShort": -0.32,
            "trendScore": round(trend_score, 3),
            "reversionScore": round(reversion_score, 3),
            "volumeScore": round(vol_score, 3),
            "forecastScore": round(forecast_score, 3),
            "probUpNext": round(prob_up, 4),
            "hurst": round(hurst, 3),
            "rsi14": round(rsi, 1),
            "zScore": round(z, 2),
            "weightsUsed": {
                "momentum": round(w_mom, 3),
                "mean_reversion": round(w_rev, 3),
                "order_flow": round(w_vol, 3),
                "stat_forecast": round(w_stat, 3),
            },
        }
        if not hasattr(self, "last_diagnostics"):
            self.last_diagnostics: Dict[str, Dict[str, Any]] = {}
        self.last_diagnostics[event.symbol] = diag

        if current_qty == 0 and composite >= 0.28:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "LONG",
                _clamp(composite, 0.3, 1.0),
                f"Brain score {composite:+.2f} >= 0.28 (trend {trend_score:+.2f}, rev {reversion_score:+.2f}, P(up) {prob_up*100:.0f}%)",
                diag,
            )
        if current_qty > 0 and composite <= -0.18:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "EXIT",
                1.0,
                f"Brain score turned {composite:+.2f} <= -0.18",
                diag,
            )
        if current_qty == 0 and self.allow_short and composite <= -0.32:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "SHORT",
                _clamp(abs(composite), 0.3, 1.0),
                f"Brain short score {composite:+.2f} <= -0.32",
                diag,
            )
        if current_qty < 0 and composite >= 0.18:
            return SignalEvent(
                self.strategy_id,
                event.symbol,
                event.timestamp,
                "EXIT",
                1.0,
                f"Brain score recovered {composite:+.2f} >= 0.18",
                diag,
            )
        return None


def _build_strategy(strategy_id: str, bars: DataHandler, allow_short: bool = False) -> Strategy:
    if strategy_id == "ma_cross":
        return MovingAverageCrossStrategy(bars, allow_short=allow_short)
    if strategy_id == "mean_reversion_z":
        return MeanReversionZScoreStrategy(bars, allow_short=allow_short)
    if strategy_id == "lagged_forecast":
        return LaggedForecastStrategy(bars, allow_short=allow_short)
    return CompositeBrainStrategy(bars, allow_short=allow_short)


# ---------------------------------------------------------------------------
# Ch. 14.2.5 ExecutionHandler ABC — Theoretical Paper Simulation Only
# ---------------------------------------------------------------------------

class ExecutionHandler(ABC):
    @abstractmethod
    def execute_order(self, order: OrderEvent, market_price: float) -> Tuple[Optional[FillEvent], Optional[str]]:
        raise NotImplementedError


class PaperExecutionHandler(ExecutionHandler):
    """Internal theoretical fill engine applying slippage bps and IB US API commission. No orders leave this process."""

    def __init__(self, slippage_bps: float = 5.0):
        self.slippage_bps = max(0.0, float(slippage_bps))

    def execute_order(self, order: OrderEvent, market_price: float) -> Tuple[Optional[FillEvent], Optional[str]]:
        if market_price <= 0 or not math.isfinite(market_price):
            return None, f"Invalid market price for {order.symbol}"
        slip_frac = self.slippage_bps / 10000.0
        if order.direction == "BUY":
            fill_price = market_price * (1.0 + slip_frac)
        else:
            fill_price = market_price * (1.0 - slip_frac)
        slippage_cost = abs(fill_price - market_price) * order.quantity
        commission = calculate_ib_commission(order.quantity)
        fill = FillEvent(
            timeindex=_utc_now_iso(),
            symbol=order.symbol,
            exchange="THEORETICAL_SIM",
            quantity=order.quantity,
            direction=order.direction,
            fill_price=round(fill_price, 4),
            commission=commission,
            slippage_cost=round(slippage_cost, 2),
            strategy_id=order.strategy_id,
            order_id=order.id,
            reason=order.reason,
            stop_loss=order.stop_loss,
            take_profit=order.take_profit,
            is_exit=order.is_exit,
            mode="SIMULATION_PAPER_ONLY",
        )
        return fill, None


# ---------------------------------------------------------------------------
# Ch. 14.2.4 BotTraderEngine Singleton (Event Queue + Portfolio OMS + Thread)
# ---------------------------------------------------------------------------

class BotTraderEngine:
    """Thread-safe event-driven theoretical paper simulator persisted to SQLite."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._stop_event = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._running = False
        self._last_error: Optional[str] = None
        self._last_auto_scan_ts = 0.0
        self._symbol_sectors: Dict[str, str] = {}
        self._pending_entry_meta: Dict[str, Dict[str, Any]] = {}
        self._last_regime: Optional[Dict[str, Any]] = None
        self._latest_signals: Dict[str, Dict[str, Any]] = {}
        self._data_errors: Dict[str, str] = {}
        self._last_order_ts_by_symbol: Dict[str, float] = {}
        self._seen_client_order_ids: set = set()
        self._config = self._load_config()
        # Restore persisted runtime counters across restarts
        self._tick_count = int(_safe_int(self._config.get("persistedTickCount"), 0))
        self._last_tick_at: Optional[str] = self._config.get("persistedLastTickAt") or None
        saved_diags = self._config.get("persistedLastCycleDiagnostics")
        self._last_cycle_diagnostics: List[Dict[str, Any]] = list(saved_diags) if isinstance(saved_diags, list) else []
        self._positions: Dict[str, Dict[str, Any]] = self._load_positions()

    def _load_config(self) -> Dict[str, Any]:
        saved = ledger_store.get_bot_config() or {}
        cfg = dict(DEFAULT_BOT_CONFIG)
        cfg.update(saved)
        # Ensure clean types & bounds; strictly enforce simulation-only mode
        wl = cfg.get("watchlist")
        if not isinstance(wl, list) or not wl:
            wl = list(DEFAULT_WATCHLIST)
        cfg["watchlist"] = [s for s in (_try_sanitize_ticker(x) for x in wl) if s][:20] or list(DEFAULT_WATCHLIST)
        cfg["pollIntervalSec"] = int(_clamp(_safe_float(cfg.get("pollIntervalSec"), 60), 15, 300))
        cfg["maxPositionPct"] = round(_clamp(_safe_float(cfg.get("maxPositionPct"), 0.15), 0.02, 0.50), 4)
        cfg["maxOpenPositions"] = int(_clamp(_safe_float(cfg.get("maxOpenPositions"), 4), 1, 20))
        cfg["dailyLossLimitPct"] = round(_clamp(_safe_float(cfg.get("dailyLossLimitPct"), 0.03), 0.005, 0.25), 4)
        cfg["stopAtrMult"] = round(_clamp(_safe_float(cfg.get("stopAtrMult"), 2.0), 0.5, 8.0), 2)
        cfg["takeProfitAtrMult"] = round(_clamp(_safe_float(cfg.get("takeProfitAtrMult"), 3.0), 0.5, 12.0), 2)
        cfg["slippageBps"] = round(_clamp(_safe_float(cfg.get("slippageBps"), 5.0), 0.0, 100.0), 2)
        cfg["orderCooldownSec"] = int(_clamp(_safe_float(cfg.get("orderCooldownSec"), 300), 30, 3600))
        cfg["maxSpreadPct"] = round(_clamp(_safe_float(cfg.get("maxSpreadPct"), 0.75), 0.05, 5.0), 2)
        if cfg.get("strategyId") not in SUPPORTED_STRATEGIES:
            cfg["strategyId"] = "composite_brain"
        cfg["executionMode"] = "SIMULATION_PAPER_ONLY"
        cfg.pop("liveConfirmed", None)
        if not cfg.get("dayStartDate"):
            cfg["dayStartDate"] = _utc_date_str()
            cfg["dayStartEquity"] = _safe_float(cfg.get("initialCapital"), 100000.0)
        return cfg

    def _is_in_order_cooldown(self, symbol: str) -> Tuple[bool, int]:
        cooldown = int(_clamp(_safe_float(self._config.get("orderCooldownSec"), 300), 30, 3600))
        last_ts = self._last_order_ts_by_symbol.get(symbol.upper(), 0.0)
        elapsed = time.time() - last_ts
        if last_ts > 0 and elapsed < cooldown:
            return True, int(max(1, cooldown - elapsed))
        return False, 0

    def check_spread_guard(self, bid: float, ask: float, ref_price: float = 0.0) -> Tuple[bool, str]:
        """Blocks entries when bid-ask spread exceeds configured maxSpreadPct."""
        max_spread = _clamp(_safe_float(self._config.get("maxSpreadPct"), 0.75), 0.05, 5.0)
        b = _safe_float(bid, 0.0)
        a = _safe_float(ask, 0.0)
        if b > 0 and a >= b:
            mid = (a + b) / 2.0
            spread_pct = ((a - b) / mid) * 100.0 if mid > 0 else 0.0
            if spread_pct > max_spread:
                return False, f"Spread {spread_pct:.2f}% exceeds limit {max_spread:.2f}%"
        elif ref_price > 0 and not math.isfinite(ref_price):
            return False, "Invalid quote price"
        return True, ""

    def _save_config(self) -> None:
        ledger_store.save_bot_config(self._config)

    def _load_positions(self) -> Dict[str, Dict[str, Any]]:
        rows = ledger_store.list_bot_positions()
        return {r["symbol"]: r for r in rows if r.get("symbol")}

    def _compute_portfolio_totals(self) -> Dict[str, float]:
        cash = _safe_float(self._config.get("cash"), 100000.0)
        initial = _safe_float(self._config.get("initialCapital"), 100000.0)
        unrealized = 0.0
        market_value = 0.0
        for pos in self._positions.values():
            qty = _safe_int(pos.get("quantity"), 0)
            entry = _safe_float(pos.get("entryPrice"), 0.0)
            last = _safe_float(pos.get("currentPrice"), entry)
            side = str(pos.get("side") or "LONG").upper()
            mv = qty * last
            market_value += mv
            if side == "LONG":
                unrealized += (last - entry) * qty
            else:
                unrealized += (entry - last) * qty
        # Long positions spend cash; short positions credit notional proceeds into cash
        equity = cash + sum(
            (_safe_int(p.get("quantity"), 0) * _safe_float(p.get("currentPrice"), _safe_float(p.get("entryPrice"), 0.0)))
            if str(p.get("side") or "LONG").upper() == "LONG"
            else -(_safe_int(p.get("quantity"), 0) * _safe_float(p.get("currentPrice"), _safe_float(p.get("entryPrice"), 0.0)))
            for p in self._positions.values()
        )
        return {
            "initialCapital": round(initial, 2),
            "cash": round(cash, 2),
            "marketValue": round(market_value, 2),
            "equity": round(equity, 2),
            "unrealizedPnl": round(unrealized, 2),
            "realizedPnl": round(_safe_float(self._config.get("realizedPnl"), 0.0), 2),
            "totalReturnPct": round(((equity - initial) / initial) * 100.0, 3) if initial > 0 else 0.0,
            "totalCommissions": round(_safe_float(self._config.get("totalCommissions"), 0.0), 2),
            "totalSlippage": round(_safe_float(self._config.get("totalSlippage"), 0.0), 2),
        }

    def _evaluate_entry_risk(
        self,
        symbol: str,
        price: float,
        strength: float,
        bars: List[Dict[str, Any]],
        cand_sector: str = "Equities",
        spread_pct: float = 0.0,
    ) -> Dict[str, Any]:
        totals = self._compute_portfolio_totals()
        equity = totals["equity"]
        cash = totals["cash"]
        max_pos_dec = _clamp(_safe_float(self._config.get("maxPositionPct"), 0.15), 0.01, 0.50)
        daily_limit_dec = _clamp(_safe_float(self._config.get("dailyLossLimitPct"), 0.03), 0.005, 0.25)
        max_spread_pct = _clamp(_safe_float(self._config.get("maxSpreadPct"), 0.75), 0.05, 5.0)
        max_per_sector = _safe_int(self._config.get("maxPositionsPerSector"), 2)
        in_cd, _ = self._is_in_order_cooldown(symbol)

        start_eq = _safe_float(self._config.get("dayStartEquity"), totals["initialCapital"])
        daily_dd_pct = max(0.0, ((start_eq - equity) / start_eq) * 100.0) if start_eq > 0 else 0.0
        peak_eq = max(totals["initialCapital"], start_eq, equity)
        current_dd_pct = max(0.0, ((peak_eq - equity) / peak_eq) * 100.0) if peak_eq > 0 else 0.0

        gross_val = sum(
            _safe_int(p.get("quantity"), 0) * _safe_float(p.get("currentPrice"), _safe_float(p.get("entryPrice"), 0.0))
            for p in self._positions.values()
        )
        gross_dec = (gross_val / equity) if equity > 0 else 1.0
        sec_count = 0
        if max_per_sector > 0 and cand_sector not in ("Equities", ""):
            sec_count = sum(1 for p in self._positions.values() if str(p.get("sector") or "") == cand_sector)

        # Estimate realized annual vol & bar-level freshness from OHLCV history
        realized_ann_vol = 0.25
        win_prob = 0.53
        avg_win = 0.03
        avg_loss = 0.02
        data_stale = False
        if bars:
            val_res = dqm.validate_ohlcv_series(bars, symbol, max_age_days=7.0)
            data_stale = bool(val_res.get("stats", {}).get("isStale", False))
            if len(bars) >= 20:
                closes = [_safe_float(b.get("close")) for b in bars]
                rets = qbd.compute_returns(closes)
                if len(rets) >= 15:
                    sd_d = _std(rets)
                    if sd_d > 1e-8:
                        realized_ann_vol = _clamp(sd_d * math.sqrt(252.0), 0.05, 2.0)
                    wins_r = [r for r in rets if r > 0]
                    loss_r = [abs(r) for r in rets if r < 0]
                    if wins_r and loss_r:
                        avg_win = max(0.005, _mean(wins_r))
                        avg_loss = max(0.005, _mean(loss_r))
                        emp_p = len(wins_r) / len(rets)
                        # Shrink empirical daily hit-rate toward 0.50 prior to avoid overconfident sizing
                        win_prob = _clamp(0.5 * 0.50 + 0.5 * emp_p, 0.35, 0.65)

        return dqm.evaluate_pre_trade_risk(
            equity=equity,
            cash=cash,
            price=price,
            signal_strength=_clamp(strength, 0.25, 1.0),
            win_prob=win_prob,
            avg_win=avg_win,
            avg_loss=avg_loss,
            max_position_dec=max_pos_dec,
            current_drawdown_pct=current_dd_pct,
            max_drawdown_guard_pct=15.0,
            daily_drawdown_pct=daily_dd_pct,
            daily_loss_limit_pct=daily_limit_dec * 100.0,
            kill_switch_active=bool(self._config.get("killSwitchTriggered")),
            data_is_stale=data_stale,
            data_is_available=bool(bars) and price > 0,
            spread_pct=spread_pct,
            max_spread_pct=max_spread_pct,
            realized_annual_vol=realized_ann_vol,
            target_annual_vol=0.25,
            existing_sector_positions=sec_count,
            max_positions_per_sector=max_per_sector if (max_per_sector > 0 and cand_sector not in ("Equities", "")) else 99,
            existing_gross_exposure_dec=gross_dec,
            max_gross_exposure_dec=1.0,
            in_cooldown=in_cd,
            duplicate_position=symbol in self._positions,
            kelly_fraction=0.25,
        )

    def _compute_position_qty(self, symbol: str, price: float, strength: float, bars: List[Dict[str, Any]]) -> int:
        res = self._evaluate_entry_risk(symbol, price, strength, bars)
        return int(res.get("recommendedQty", 0)) if res.get("allowed") else 0

    def _get_execution_handler(self) -> Tuple[Optional[ExecutionHandler], Optional[str]]:
        # Strictly theoretical internal simulation — no brokerage routing exists
        return PaperExecutionHandler(slippage_bps=_safe_float(self._config.get("slippageBps"), 5.0)), None

    def _apply_fill(self, fill: FillEvent, exit_reason: str = "") -> Optional[Dict[str, Any]]:
        ledger_store.record_bot_fill(fill.to_dict())
        ledger_store.record_bot_event(fill.to_dict())

        self._config["totalCommissions"] = round(_safe_float(self._config.get("totalCommissions")) + fill.commission, 2)
        self._config["totalSlippage"] = round(_safe_float(self._config.get("totalSlippage")) + fill.slippage_cost, 2)

        pos = self._positions.get(fill.symbol)
        closed_record: Optional[Dict[str, Any]] = None

        if pos is None:
            # Opening new position
            side = "LONG" if fill.direction == "BUY" else "SHORT"
            if side == "LONG":
                self._config["cash"] = round(_safe_float(self._config.get("cash")) - (fill.fill_cost + fill.commission), 2)
            else:
                self._config["cash"] = round(_safe_float(self._config.get("cash")) + (fill.fill_cost - fill.commission), 2)
            meta = self._pending_entry_meta.pop(fill.symbol, {})
            tp1_px = _safe_float(meta.get("tp1Price"), 0.0)
            entry_atr = _safe_float(meta.get("entryAtr"), 0.0)
            if tp1_px <= 0 and fill.take_profit > 0:
                tp1_px = (fill.fill_price + fill.take_profit) / 2.0
            new_pos = {
                "id": f"botpos_{uuid.uuid4().hex[:10]}",
                "symbol": fill.symbol,
                "side": side,
                "quantity": fill.quantity,
                "entryPrice": round(fill.fill_price, 4),
                "currentPrice": round(fill.fill_price, 4),
                "entryTime": fill.timeindex,
                "strategyId": fill.strategy_id or self._config.get("strategyId", "composite_brain"),
                "stopLoss": round(fill.stop_loss, 4),
                "takeProfit": round(fill.take_profit, 4),
                "tp1Price": round(tp1_px, 4),
                "tp1Hit": False,
                "highWaterMark": round(fill.fill_price, 4),
                "entryAtr": round(entry_atr, 4),
                "sector": str(meta.get("sector") or self._symbol_sectors.get(fill.symbol) or "Equities"),
                "commissionPaid": round(fill.commission, 2),
                "mode": fill.mode,
            }
            self._positions[fill.symbol] = new_pos
            ledger_store.upsert_bot_position(new_pos)
        else:
            side = str(pos.get("side") or "LONG").upper()
            pos_qty = _safe_int(pos.get("quantity"), 0)
            entry_px = _safe_float(pos.get("entryPrice"), 0.0)
            entry_comm = _safe_float(pos.get("commissionPaid"), 0.0)

            closing = (side == "LONG" and fill.direction == "SELL") or (side == "SHORT" and fill.direction == "BUY")
            if closing:
                close_qty = min(pos_qty, fill.quantity)
                gross_pnl = (
                    (fill.fill_price - entry_px) * close_qty
                    if side == "LONG"
                    else (entry_px - fill.fill_price) * close_qty
                )
                alloc_entry_comm = entry_comm * (close_qty / pos_qty) if pos_qty > 0 else 0.0
                net_pnl = round(gross_pnl - alloc_entry_comm - fill.commission, 2)
                cost_basis = entry_px * close_qty
                pnl_pct = round((net_pnl / cost_basis) * 100.0, 3) if cost_basis > 0 else 0.0

                if side == "LONG":
                    self._config["cash"] = round(_safe_float(self._config.get("cash")) + (fill.fill_price * close_qty - fill.commission), 2)
                else:
                    self._config["cash"] = round(_safe_float(self._config.get("cash")) - (fill.fill_price * close_qty + fill.commission), 2)

                self._config["realizedPnl"] = round(_safe_float(self._config.get("realizedPnl")) + net_pnl, 2)
                reason_text = exit_reason or fill.reason or "SIGNAL_EXIT"

                closed_record = {
                    "id": f"bottrd_{uuid.uuid4().hex[:10]}",
                    "ticker": fill.symbol,
                    "tradeType": side,
                    "entryPrice": round(entry_px, 4),
                    "exitPrice": round(fill.fill_price, 4),
                    "quantity": close_qty,
                    "entryTime": pos.get("entryTime") or fill.timeindex,
                    "exitTime": fill.timeindex,
                    "pnl": net_pnl,
                    "pnlPct": pnl_pct,
                    "isWin": net_pnl > 0,
                    "strategyUsed": pos.get("strategyId") or "composite_brain",
                    "exitReason": reason_text,
                    "mistakeAnalyzed": True,
                    "mistakeNote": (
                        f"Bot {fill.mode} {reason_text}: {'+' if net_pnl >= 0 else ''}${net_pnl:.2f} "
                        f"({pnl_pct:+.2f}%) after ${alloc_entry_comm + fill.commission:.2f} fees."
                    ),
                }
                # Persist closed trade to shared ledger_store
                try:
                    ledger_store.record_closed_trade(closed_record)
                except Exception:
                    pass
                # Feed outcome back into continuous learning Brain
                if bool(self._config.get("autoLearningFeedback", True)):
                    try:
                        continuous_learning_engine.record_trade_autopsy(
                            {
                                "ticker": fill.symbol,
                                "setup": pos.get("strategyId") or "composite_brain",
                                "strategyUsed": pos.get("strategyId") or "composite_brain",
                                "pnl": net_pnl,
                                "pnlPct": pnl_pct,
                                "isWin": net_pnl > 0,
                                "exitReason": reason_text,
                                "direction": side,
                            }
                        )
                    except Exception:
                        pass

                remaining = pos_qty - close_qty
                if remaining <= 0:
                    self._positions.pop(fill.symbol, None)
                    ledger_store.delete_bot_position(fill.symbol)
                else:
                    pos["quantity"] = remaining
                    pos["commissionPaid"] = round(max(0.0, entry_comm - alloc_entry_comm), 2)
                    if "TP1_PARTIAL" in reason_text:
                        pos["tp1Hit"] = True
                        be_px = entry_px * (1.0005 if side == "LONG" else 0.9995)
                        cur_sl = _safe_float(pos.get("stopLoss"), 0.0)
                        if side == "LONG" and (cur_sl <= 0 or be_px > cur_sl):
                            pos["stopLoss"] = round(be_px, 4)
                        elif side == "SHORT" and (cur_sl <= 0 or be_px < cur_sl):
                            pos["stopLoss"] = round(be_px, 4)
                    ledger_store.upsert_bot_position(pos)
            else:
                # Scale-in same direction
                new_qty = pos_qty + fill.quantity
                avg_px = ((entry_px * pos_qty) + (fill.fill_price * fill.quantity)) / new_qty if new_qty > 0 else fill.fill_price
                if side == "LONG":
                    self._config["cash"] = round(_safe_float(self._config.get("cash")) - (fill.fill_cost + fill.commission), 2)
                else:
                    self._config["cash"] = round(_safe_float(self._config.get("cash")) + (fill.fill_cost - fill.commission), 2)
                pos["quantity"] = new_qty
                pos["entryPrice"] = round(avg_px, 4)
                pos["currentPrice"] = round(fill.fill_price, 4)
                pos["commissionPaid"] = round(entry_comm + fill.commission, 2)
                ledger_store.upsert_bot_position(pos)

        self._save_config()
        return closed_record

    def _record_equity_snapshot(self) -> Dict[str, Any]:
        totals = self._compute_portfolio_totals()
        equity = totals["equity"]
        curve = ledger_store.get_bot_equity_curve(limit=500)
        peak = max([equity] + [_safe_float(p.get("equity"), equity) for p in curve]) if curve else equity
        dd_pct = round(((peak - equity) / peak) * 100.0, 3) if peak > 0 else 0.0
        point = {
            "timestamp": _utc_now_iso(),
            "equity": equity,
            "cash": totals["cash"],
            "drawdownPct": dd_pct,
        }
        ledger_store.record_bot_equity_point(point)
        return point

    def _check_daily_kill_switch(self) -> bool:
        today = _utc_date_str()
        totals = self._compute_portfolio_totals()
        if self._config.get("dayStartDate") != today:
            self._config["dayStartDate"] = today
            self._config["dayStartEquity"] = totals["equity"]
            self._config["killSwitchTriggered"] = False
            self._config["killSwitchReason"] = ""
            self._save_config()
            return False
        start_eq = _safe_float(self._config.get("dayStartEquity"), totals["initialCapital"])
        if start_eq <= 0:
            return False
        dd = (start_eq - totals["equity"]) / start_eq
        limit = _safe_float(self._config.get("dailyLossLimitPct"), 0.03)
        if dd >= limit:
            self._config["killSwitchTriggered"] = True
            self._config["killSwitchReason"] = f"Daily drawdown {dd*100:.2f}% reached limit {limit*100:.2f}%"
            self._running = False
            self._stop_event.set()
            self._save_config()
            ledger_store.record_bot_event(
                {
                    "id": f"evt_{uuid.uuid4().hex[:10]}",
                    "type": "ORDER",
                    "timestamp": _utc_now_iso(),
                    "symbol": "PORTFOLIO",
                    "summary": f"KILL SWITCH HALT: {self._config['killSwitchReason']}",
                    "payload": {"dailyDrawdownPct": round(dd * 100.0, 2), "limitPct": round(limit * 100.0, 2)},
                }
            )
            return True
        return bool(self._config.get("killSwitchTriggered"))

    def run_tick(self, force_refresh: bool = False) -> Dict[str, Any]:
        """Execute a single event-driven cycle: MarketEvent -> SignalEvent -> OrderEvent -> FillEvent."""
        with self._lock:
            self._tick_count += 1
            self._last_tick_at = _utc_now_iso()
            self._last_error = None
            # Optionally rotate watchlist into fresh high-EV market-wide opportunities every 10 minutes
            if self._config.get("autoScanUniverse") and (time.time() - self._last_auto_scan_ts) >= 600.0:
                try:
                    self._apply_market_scan_unlocked(
                        max_symbols=max(6, _safe_int(self._config.get("maxOpenPositions"), 4) + 3),
                        exclude_popular=bool(self._config.get("autoScanExcludePopular", True)),
                        force_refresh=force_refresh,
                    )
                except Exception as scan_exc:
                    self._last_error = f"Auto-scan warning: {scan_exc}"
            watchlist = list(self._config.get("watchlist") or DEFAULT_WATCHLIST)
            # Always track open positions even if removed from watchlist
            symbols = list(dict.fromkeys(watchlist + list(self._positions.keys())))

            handler = LiveMarketDataHandler(symbols, range_str="1y", force_refresh=force_refresh)
            market_events = handler.update_bars()
            self._data_errors = dict(handler.data_errors)

            strategy = _build_strategy(
                self._config.get("strategyId", "composite_brain"),
                handler,
                allow_short=bool(self._config.get("allowShort", False)),
            )
            eq_queue: queue.Queue = queue.Queue()
            for mkt in market_events:
                eq_queue.put(mkt)

            tick_events: List[Dict[str, Any]] = []
            closed_trades: List[Dict[str, Any]] = []
            fills_count = 0
            orders_count = 0
            signals_count = 0

            exec_handler, exec_err = self._get_execution_handler()
            if exec_err:
                self._last_error = exec_err

            stop_mult = _safe_float(self._config.get("stopAtrMult"), 2.0)
            tp_mult = _safe_float(self._config.get("takeProfitAtrMult"), 3.0)
            tp1_mult = _safe_float(self._config.get("tp1AtrMult"), 1.5)
            max_open = _safe_int(self._config.get("maxOpenPositions"), 4)
            max_per_sector = _safe_int(self._config.get("maxPositionsPerSector"), 2)
            partial_tp_on = bool(self._config.get("partialTpEnabled", True))
            trailing_on = bool(self._config.get("trailingStopEnabled", True))
            session_guard_on = bool(self._config.get("sessionGuardEnabled", False))
            eod_flatten_on = bool(self._config.get("eodFlattenEnabled", False))
            regime_filter_on = bool(self._config.get("regimeFilterEnabled", True))
            catalyst_veto_on = bool(self._config.get("catalystVetoEnabled", True))

            # Fetch live SPY/QQQ market regime & US Eastern session status
            try:
                mkt_regime = micro.fetch_market_regime(force_refresh=force_refresh)
                self._last_regime = mkt_regime
            except Exception:
                mkt_regime = {"regime": "NEUTRAL", "longSizeMult": 1.0, "shortSizeMult": 1.0, "session": micro.get_market_session_status()}
            session_info = mkt_regime.get("session") or micro.get_market_session_status()
            allow_new_by_session = True if not session_guard_on else bool(session_info.get("allowNewEntries", True))

            latest_prices: Dict[str, float] = {}
            cycle_diag_map: Dict[str, Dict[str, Any]] = {}
            for err_sym, err_msg in self._data_errors.items():
                cycle_diag_map[err_sym] = {
                    "symbol": err_sym,
                    "price": None,
                    "signal": "NONE",
                    "score": None,
                    "threshold": 0.28,
                    "probUpNext": None,
                    "calibrationStatus": "UNCALIBRATED_PRIOR",
                    "sampleCount": 0,
                    "conditionsFired": [],
                    "gatesBlocked": [f"DATA_UNAVAILABLE: {err_msg}"],
                    "action": "DATA_ERROR",
                    "reason": f"Market history unavailable ({err_msg}). No fake/cached-as-live price used.",
                }

            strat_id_active = self._config.get("strategyId", "composite_brain")
            cal_meta_global = scan_outcome_tracker.get_calibrated_win_prob(strat_id_active.upper(), 0.52)[1]

            def _init_diag(sym: str, price: float, cur_qty: int) -> Dict[str, Any]:
                last_d = getattr(strategy, "last_diagnostics", {}).get(sym, {})
                score = last_d.get("compositeScore")
                prob_up = last_d.get("probUpNext")
                entry = cycle_diag_map.get(sym)
                if entry is None:
                    entry = {
                        "symbol": sym,
                        "price": round(price, 4),
                        "currentQty": cur_qty,
                        "signal": "NONE",
                        "score": score,
                        "threshold": 0.28 if strat_id_active == "composite_brain" else None,
                        "probUpNext": prob_up,
                        "calibrationStatus": cal_meta_global.get("calibrationStatus", "UNCALIBRATED_PRIOR"),
                        "sampleCount": int(cal_meta_global.get("empiricalSamples", 0)),
                        "conditionsFired": [],
                        "gatesBlocked": [],
                        "action": "HOLD",
                        "reason": "",
                        "diagnostics": last_d,
                    }
                    cycle_diag_map[sym] = entry
                return entry

            while not eq_queue.empty():
                ev = eq_queue.get()
                if ev.type == "MARKET":
                    mkt_ev: MarketEvent = ev
                    if not (math.isfinite(mkt_ev.price) and mkt_ev.price > 0):
                        self._data_errors[mkt_ev.symbol] = "Invalid market price (non-positive or non-finite)"
                        continue
                    latest_prices[mkt_ev.symbol] = mkt_ev.price
                    ledger_store.record_bot_event(mkt_ev.to_dict())
                    tick_events.append(mkt_ev.to_dict())

                    # Mark existing position to market & evaluate EOD flatten, trailing ATR stop, TP1 trim, TP2, SL
                    pos = self._positions.get(mkt_ev.symbol)
                    if pos:
                        pos["currentPrice"] = round(mkt_ev.price, 4)
                        side = str(pos.get("side") or "LONG").upper()
                        entry_px = _safe_float(pos.get("entryPrice"), mkt_ev.price)
                        sl = _safe_float(pos.get("stopLoss"), 0.0)
                        tp = _safe_float(pos.get("takeProfit"), 0.0)
                        tp1 = _safe_float(pos.get("tp1Price"), 0.0)
                        tp1_hit = bool(pos.get("tp1Hit", False))
                        hwm = _safe_float(pos.get("highWaterMark"), entry_px)
                        entry_atr = _safe_float(pos.get("entryAtr"), 0.0)
                        if entry_atr <= 0:
                            entry_atr = entry_px * 0.02
                        qty = _safe_int(pos.get("quantity"), 0)

                        # Update high/low water mark & trailing ATR stop (never loosens)
                        if side == "LONG":
                            if mkt_ev.price > hwm:
                                hwm = mkt_ev.price
                                pos["highWaterMark"] = round(hwm, 4)
                            if trailing_on and (hwm - entry_px) >= entry_atr * 1.0:
                                trail_sl = round(hwm - stop_mult * entry_atr, 4)
                                if trail_sl > sl:
                                    sl = trail_sl
                                    pos["stopLoss"] = sl
                        else:
                            if hwm <= 0 or mkt_ev.price < hwm:
                                hwm = mkt_ev.price
                                pos["highWaterMark"] = round(hwm, 4)
                            if trailing_on and (entry_px - hwm) >= entry_atr * 1.0:
                                trail_sl = round(hwm + stop_mult * entry_atr, 4)
                                if sl <= 0 or trail_sl < sl:
                                    sl = trail_sl
                                    pos["stopLoss"] = sl

                        ledger_store.upsert_bot_position(pos)

                        hit_exit: Optional[str] = None
                        exit_qty = qty
                        if eod_flatten_on and session_info.get("isEodWindow"):
                            hit_exit = f"EOD_AUTO_FLATTEN ({session_info.get('timeET')})"
                        elif side == "LONG":
                            if sl > 0 and mkt_ev.price <= sl:
                                hit_exit = f"STOP_LOSS ({mkt_ev.price:.2f} <= {sl:.2f})"
                            elif tp > 0 and mkt_ev.price >= tp:
                                hit_exit = f"TAKE_PROFIT ({mkt_ev.price:.2f} >= {tp:.2f})"
                            elif partial_tp_on and not tp1_hit and tp1 > 0 and mkt_ev.price >= tp1 and qty >= 2:
                                exit_qty = max(1, qty // 2)
                                hit_exit = f"TP1_PARTIAL_TRIM ({mkt_ev.price:.2f} >= {tp1:.2f})"
                        else:
                            if sl > 0 and mkt_ev.price >= sl:
                                hit_exit = f"STOP_LOSS ({mkt_ev.price:.2f} >= {sl:.2f})"
                            elif tp > 0 and mkt_ev.price <= tp:
                                hit_exit = f"TAKE_PROFIT ({mkt_ev.price:.2f} <= {tp:.2f})"
                            elif partial_tp_on and not tp1_hit and tp1 > 0 and mkt_ev.price <= tp1 and qty >= 2:
                                exit_qty = max(1, qty // 2)
                                hit_exit = f"TP1_PARTIAL_TRIM ({mkt_ev.price:.2f} <= {tp1:.2f})"

                        if hit_exit and exit_qty > 0:
                            exit_dir = "SELL" if side == "LONG" else "BUY"
                            d_ent = _init_diag(mkt_ev.symbol, mkt_ev.price, qty if side == "LONG" else -qty)
                            d_ent["signal"] = "EXIT"
                            d_ent["conditionsFired"].append(hit_exit)
                            d_ent["action"] = "EXIT"
                            d_ent["reason"] = hit_exit
                            eq_queue.put(
                                OrderEvent(
                                    symbol=mkt_ev.symbol,
                                    order_type="MKT",
                                    quantity=exit_qty,
                                    direction=exit_dir,
                                    strategy_id=pos.get("strategyId") or strategy.strategy_id,
                                    reason=hit_exit,
                                    ref_price=mkt_ev.price,
                                    is_exit=True,
                                )
                            )
                            continue

                    cur_qty = 0
                    if pos:
                        cur_qty = _safe_int(pos.get("quantity"), 0) * (1 if pos.get("side") == "LONG" else -1)

                    sym_bars_len = len(handler.get_latest_bars(mkt_ev.symbol, n=260))
                    sig = strategy.calculate_signals(mkt_ev, current_qty=cur_qty)
                    d_ent = _init_diag(mkt_ev.symbol, mkt_ev.price, cur_qty)
                    if sig is not None:
                        self._latest_signals[mkt_ev.symbol] = sig.to_dict()
                        d_ent["signal"] = sig.signal_type
                        d_ent["conditionsFired"].append(sig.reason)
                        d_ent["reason"] = sig.reason
                        eq_queue.put(sig)
                    else:
                        if sym_bars_len < 60:
                            d_ent["gatesBlocked"].append(f"INSUFFICIENT_HISTORY ({sym_bars_len}/60 bars minimum)")
                            d_ent["action"] = "BLOCKED"
                            d_ent["reason"] = f"Need >=60 daily bars to compute indicators (got {sym_bars_len})."
                        elif d_ent["score"] is not None:
                            sc = float(d_ent["score"])
                            if cur_qty == 0 and sc < 0.28:
                                d_ent["gatesBlocked"].append(f"SCORE_BELOW_THRESHOLD (score {sc:+.3f} < +0.280 long threshold)")
                                d_ent["reason"] = f"Composite score {sc:+.3f} did not reach LONG entry threshold (+0.280)."
                            elif cur_qty > 0 and sc > -0.18:
                                d_ent["reason"] = f"Holding LONG; score {sc:+.3f} > -0.180 exit threshold."
                            else:
                                d_ent["reason"] = f"No actionable threshold crossed (score {sc:+.3f})."
                        else:
                            d_ent["gatesBlocked"].append("SIGNAL_THRESHOLD_NOT_MET")
                            d_ent["reason"] = f"Strategy '{strat_id_active}' conditions did not fire on latest bar."

                elif ev.type == "SIGNAL":
                    sig_ev: SignalEvent = ev
                    signals_count += 1
                    ledger_store.record_bot_event(sig_ev.to_dict())
                    tick_events.append(sig_ev.to_dict())

                    price = latest_prices.get(sig_ev.symbol, 0.0)
                    if price <= 0:
                        continue
                    pos = self._positions.get(sig_ev.symbol)
                    d_ent = _init_diag(sig_ev.symbol, price, _safe_int(pos.get("quantity"), 0) if pos else 0)
                    sym_bars = handler.get_latest_bars(sig_ev.symbol, n=120)
                    atr_est = qbd.compute_atr(sym_bars, period=14) or (price * 0.02)

                    if sig_ev.signal_type == "EXIT" and pos:
                        d_ent["action"] = "EXIT"
                        exit_dir = "SELL" if pos.get("side") == "LONG" else "BUY"
                        eq_queue.put(
                            OrderEvent(
                                symbol=sig_ev.symbol,
                                order_type="MKT",
                                quantity=_safe_int(pos.get("quantity"), 1),
                                direction=exit_dir,
                                strategy_id=sig_ev.strategy_id,
                                reason=sig_ev.reason,
                                ref_price=price,
                                is_exit=True,
                            )
                        )
                    elif sig_ev.signal_type in ("LONG", "SHORT") and not pos:
                        sl_log = max(0.01, price - stop_mult * atr_est) if sig_ev.signal_type == "LONG" else price + stop_mult * atr_est
                        tp1_log = price + tp1_mult * atr_est if sig_ev.signal_type == "LONG" else max(0.01, price - tp1_mult * atr_est)
                        tp2_log = price + tp_mult * atr_est if sig_ev.signal_type == "LONG" else max(0.01, price - tp_mult * atr_est)
                        prob_pred_pct = _safe_float((sig_ev.diagnostics or {}).get("probUpNext"), 0.52) * 100.0
                        if sig_ev.signal_type == "SHORT":
                            prob_pred_pct = 100.0 - prob_pred_pct

                        def _record_pred(action_str: str, reason_str: str) -> None:
                            try:
                                scan_outcome_tracker.log_prediction(
                                    ticker=sig_ev.symbol,
                                    direction=sig_ev.signal_type,
                                    setup_type=sig_ev.strategy_id.upper(),
                                    regime=str(mkt_regime.get("regime") or "NEUTRAL"),
                                    entry_price=price,
                                    stop_price=sl_log,
                                    tp1_price=tp1_log,
                                    tp2_price=tp2_log,
                                    predicted_win_prob_pct=prob_pred_pct,
                                    predicted_ev_pct=round(((tp1_log - price) / price) * 100.0 * 0.5 if sig_ev.signal_type == "LONG" else ((price - tp1_log) / price) * 100.0 * 0.5, 2),
                                    predicted_score=int(round(sig_ev.strength * 100)),
                                    thresholds_json={
                                        "scoreThreshold": 0.28 if sig_ev.strategy_id == "composite_brain" else None,
                                        "maxPositionPct": round(float(self._config.get("maxPositionPct", 0.15)) * 100.0, 2),
                                        "dailyLossLimitPct": round(float(self._config.get("dailyLossLimitPct", 0.03)) * 100.0, 2),
                                    },
                                    data_provenance="FREE_PUBLIC_OHLCV_SIM",
                                    fees_bps=1.3,
                                    slippage_bps=float(self._config.get("slippageBps", 5.0)),
                                    spread_bps=5.0,
                                    source="BOT_SIM",
                                    decision_action=action_str,
                                    decision_reason=reason_str,
                                )
                            except Exception:
                                pass

                        if self._config.get("killSwitchTriggered"):
                            msg = f"KILL_SWITCH_LOCKED: {self._config.get('killSwitchReason') or 'Daily loss limit reached'}"
                            d_ent["gatesBlocked"].append(msg)
                            d_ent["action"] = "BLOCKED"
                            d_ent["reason"] = msg
                            _record_pred("BLOCKED", msg)
                            continue
                        if not allow_new_by_session:
                            msg = f"SESSION_GUARD: Outside regular market hours ({session_info.get('phase')})"
                            d_ent["gatesBlocked"].append(msg)
                            d_ent["action"] = "BLOCKED"
                            d_ent["reason"] = msg
                            ledger_store.record_bot_event({
                                "id": f"grd_{uuid.uuid4().hex[:8]}",
                                "type": "SIGNAL",
                                "timestamp": _utc_now_iso(),
                                "symbol": sig_ev.symbol,
                                "summary": f"SESSION GUARD skipped {sig_ev.signal_type} {sig_ev.symbol} ({session_info.get('phase')})",
                                "payload": {"phase": session_info.get("phase")},
                            })
                            _record_pred("BLOCKED", msg)
                            continue
                        if len(self._positions) >= max_open:
                            msg = f"MAX_OPEN_POSITIONS ({len(self._positions)}/{max_open})"
                            d_ent["gatesBlocked"].append(msg)
                            d_ent["action"] = "BLOCKED"
                            d_ent["reason"] = msg
                            _record_pred("BLOCKED", msg)
                            continue
                        if sig_ev.symbol not in watchlist:
                            msg = "NOT_IN_WATCHLIST"
                            d_ent["gatesBlocked"].append(msg)
                            d_ent["action"] = "BLOCKED"
                            d_ent["reason"] = msg
                            continue
                        in_cd, cd_rem = self._is_in_order_cooldown(sig_ev.symbol)
                        if in_cd:
                            msg = f"ORDER_COOLDOWN ({cd_rem}s remaining)"
                            d_ent["gatesBlocked"].append(msg)
                            d_ent["action"] = "BLOCKED"
                            d_ent["reason"] = msg
                            ledger_store.record_bot_event({
                                "id": f"cld_{uuid.uuid4().hex[:8]}",
                                "type": "SIGNAL",
                                "timestamp": _utc_now_iso(),
                                "symbol": sig_ev.symbol,
                                "summary": f"COOLDOWN GUARD skipped {sig_ev.signal_type} {sig_ev.symbol} ({cd_rem}s remaining)",
                                "payload": {"cooldownRemainingSec": cd_rem},
                            })
                            _record_pred("BLOCKED", msg)
                            continue
                        latest_bar_list = handler.get_latest_bars(sig_ev.symbol, n=2)
                        if latest_bar_list:
                            last_b = latest_bar_list[-1]
                            b_close = _safe_float(last_b.get("close"), price)
                            b_hi = _safe_float(last_b.get("high"), b_close)
                            b_lo = _safe_float(last_b.get("low"), b_close)
                            if b_close <= 0 or b_hi < b_lo:
                                msg = "INVALID_BAR_OHLC"
                                d_ent["gatesBlocked"].append(msg)
                                d_ent["action"] = "BLOCKED"
                                d_ent["reason"] = msg
                                continue
                        cand_sector = self._symbol_sectors.get(sig_ev.symbol, "Equities")
                        if max_per_sector > 0 and cand_sector not in ("Equities", ""):
                            sec_count = sum(1 for p in self._positions.values() if str(p.get("sector") or "") == cand_sector)
                            if sec_count >= max_per_sector:
                                msg = f"SECTOR_CAP ({cand_sector}: {sec_count}/{max_per_sector})"
                                d_ent["gatesBlocked"].append(msg)
                                d_ent["action"] = "BLOCKED"
                                d_ent["reason"] = msg
                                _record_pred("BLOCKED", msg)
                                continue
                        if catalyst_veto_on and sig_ev.signal_type == "LONG":
                            try:
                                cat = micro.fetch_catalyst_risk(sig_ev.symbol)
                                if cat.get("isToxic"):
                                    msg = f"CATALYST_VETO ({cat.get('tag')})"
                                    d_ent["gatesBlocked"].append(msg)
                                    d_ent["action"] = "BLOCKED"
                                    d_ent["reason"] = msg
                                    ledger_store.record_bot_event({
                                        "id": f"cat_{uuid.uuid4().hex[:8]}",
                                        "type": "SIGNAL",
                                        "timestamp": _utc_now_iso(),
                                        "symbol": sig_ev.symbol,
                                        "summary": f"CATALYST VETO blocked LONG {sig_ev.symbol}: {cat.get('tag')}",
                                        "payload": cat,
                                    })
                                    _record_pred("BLOCKED", msg)
                                    continue
                            except Exception:
                                pass

                        regime_mult = 1.0
                        if regime_filter_on:
                            regime_mult = _safe_float(
                                mkt_regime.get("longSizeMult" if sig_ev.signal_type == "LONG" else "shortSizeMult"),
                                1.0,
                            )
                        risk_decision = self._evaluate_entry_risk(
                            sig_ev.symbol,
                            price,
                            sig_ev.strength * regime_mult,
                            sym_bars,
                            cand_sector=cand_sector,
                        )
                        if not risk_decision.get("allowed"):
                            reasons = risk_decision.get("reasons") or ["blocked"]
                            d_ent["gatesBlocked"].extend([f"RISK_GATE: {r}" for r in reasons])
                            d_ent["action"] = "BLOCKED"
                            d_ent["reason"] = "; ".join(reasons)
                            ledger_store.record_bot_event({
                                "id": f"rsk_{uuid.uuid4().hex[:8]}",
                                "type": "SIGNAL",
                                "timestamp": _utc_now_iso(),
                                "symbol": sig_ev.symbol,
                                "summary": f"RISK GATE {risk_decision.get('action')} {sig_ev.symbol}: {d_ent['reason']}",
                                "payload": risk_decision,
                            })
                            _record_pred("BLOCKED", d_ent["reason"])
                            continue
                        if risk_decision.get("action") == "DOWNSIZE":
                            d_ent["conditionsFired"].append(
                                f"RISK_DOWNSIZE ({risk_decision.get('rawQty')}->{risk_decision.get('recommendedQty')} sh)"
                            )
                            ledger_store.record_bot_event({
                                "id": f"rsd_{uuid.uuid4().hex[:8]}",
                                "type": "SIGNAL",
                                "timestamp": _utc_now_iso(),
                                "symbol": sig_ev.symbol,
                                "summary": f"RISK GATE DOWNSIZE {sig_ev.symbol} ({risk_decision.get('rawQty')}->{risk_decision.get('recommendedQty')} sh): {'; '.join(risk_decision.get('reasons') or [])}",
                                "payload": risk_decision,
                            })
                        qty = int(risk_decision.get("recommendedQty", 0))
                        if qty <= 0:
                            msg = "RECOMMENDED_QTY_ZERO (equity/Kelly/vol cap)"
                            d_ent["gatesBlocked"].append(msg)
                            d_ent["action"] = "BLOCKED"
                            d_ent["reason"] = msg
                            _record_pred("BLOCKED", msg)
                            continue

                        direction = "BUY" if sig_ev.signal_type == "LONG" else "SELL"
                        d_ent["action"] = "ENTRY"
                        d_ent["reason"] = f"Theoretical {sig_ev.signal_type} {qty} sh @ ~${price:.2f} (SL ${sl_log:.2f}, TP1 ${tp1_log:.2f})"
                        _record_pred("ENTRY", d_ent["reason"])
                        self._pending_entry_meta[sig_ev.symbol] = {
                            "tp1Price": tp1_log,
                            "entryAtr": atr_est,
                            "sector": cand_sector,
                        }
                        eq_queue.put(
                            OrderEvent(
                                symbol=sig_ev.symbol,
                                order_type="MKT",
                                quantity=qty,
                                direction=direction,
                                strategy_id=sig_ev.strategy_id,
                                reason=sig_ev.reason,
                                ref_price=price,
                                stop_loss=sl_log,
                                take_profit=tp2_log,
                                is_exit=False,
                            )
                        )

                elif ev.type == "ORDER":
                    ord_ev: OrderEvent = ev
                    if not ord_ev.is_exit and ord_ev.id in self._seen_client_order_ids:
                        continue
                    orders_count += 1
                    self._seen_client_order_ids.add(ord_ev.id)
                    if len(self._seen_client_order_ids) > 1000:
                        self._seen_client_order_ids = set(list(self._seen_client_order_ids)[-500:])
                    self._last_order_ts_by_symbol[ord_ev.symbol.upper()] = time.time()
                    ledger_store.record_bot_order(ord_ev.to_dict())
                    ledger_store.record_bot_event(ord_ev.to_dict())
                    tick_events.append(ord_ev.to_dict())

                    if exec_handler is None:
                        continue
                    fill, err = exec_handler.execute_order(ord_ev, latest_prices.get(ord_ev.symbol, ord_ev.ref_price))
                    if err:
                        self._last_error = err
                        ledger_store.record_bot_event(
                            {
                                "id": f"err_{uuid.uuid4().hex[:10]}",
                                "type": "ORDER",
                                "timestamp": _utc_now_iso(),
                                "symbol": ord_ev.symbol,
                                "summary": f"SIMULATED ORDER REJECTED {ord_ev.symbol}: {err}",
                                "payload": {"error": err},
                            }
                        )
                    elif fill is not None:
                        eq_queue.put(fill)

                elif ev.type == "FILL":
                    fill_ev: FillEvent = ev
                    fills_count += 1
                    closed = self._apply_fill(fill_ev, exit_reason=fill_ev.reason)
                    if closed:
                        closed_trades.append(closed)
                    tick_events.append(fill_ev.to_dict())

            cycle_diagnostics = list(cycle_diag_map.values())
            self._last_cycle_diagnostics = cycle_diagnostics
            # Persist runtime counters & diagnostics across server restarts
            self._config["persistedTickCount"] = self._tick_count
            self._config["persistedLastTickAt"] = self._last_tick_at
            self._config["persistedLastCycleDiagnostics"] = cycle_diagnostics[-25:]
            self._save_config()

            eq_pt = self._record_equity_snapshot()
            halted = self._check_daily_kill_switch()

            return {
                "success": True,
                "modeLabel": SIMULATION_MODE_LABEL,
                "tickNumber": self._tick_count,
                "timestamp": self._last_tick_at,
                "symbolsChecked": len(market_events),
                "signalsGenerated": signals_count,
                "ordersSubmitted": orders_count,
                "fillsExecuted": fills_count,
                "closedTrades": closed_trades,
                "cycleDiagnostics": cycle_diagnostics,
                "equityPoint": eq_pt,
                "killSwitchTriggered": halted,
                "dataErrors": self._data_errors,
                "error": self._last_error,
                "status": self.get_status(),
            }

    def _loop(self, stop_event: threading.Event) -> None:
        while not stop_event.is_set():
            try:
                self.run_tick(force_refresh=False)
            except Exception as e:
                with self._lock:
                    self._last_error = str(e)[:200]
            interval = _safe_int(self._config.get("pollIntervalSec"), 60)
            if stop_event.wait(timeout=max(15, interval)):
                break

    def reset_kill_switch(self) -> Dict[str, Any]:
        with self._lock:
            self._config["killSwitchTriggered"] = False
            self._config["killSwitchReason"] = ""
            totals = self._compute_portfolio_totals()
            self._config["dayStartDate"] = _utc_date_str()
            self._config["dayStartEquity"] = totals["equity"]
            self._save_config()
            ledger_store.record_bot_event({
                "id": f"evt_{uuid.uuid4().hex[:10]}",
                "type": "MARKET",
                "timestamp": _utc_now_iso(),
                "symbol": "PORTFOLIO",
                "summary": "Daily kill switch explicitly reset by user.",
                "payload": {"newDayStartEquity": totals["equity"]},
            })
            return {"success": True, "message": "Kill switch reset", "status": self.get_status()}

    def start(self, reset_kill_switch: bool = False) -> Dict[str, Any]:
        with self._lock:
            if self._config.get("killSwitchTriggered"):
                if not reset_kill_switch:
                    return {
                        "success": False,
                        "error": f"Daily loss kill switch is locked: {self._config.get('killSwitchReason') or 'Daily loss limit reached'}. Reset it explicitly before restarting.",
                        "killSwitchLocked": True,
                        "status": self.get_status(),
                    }
                totals = self._compute_portfolio_totals()
                self._config["killSwitchTriggered"] = False
                self._config["killSwitchReason"] = ""
                self._config["dayStartDate"] = _utc_date_str()
                self._config["dayStartEquity"] = totals["equity"]
                self._save_config()
            if self._running and self._thread and self._thread.is_alive():
                return {"success": True, "message": "Bot is already running", "status": self.get_status()}
            # Use a fresh per-thread stop event so rapid stop->start cannot revive a previous loop thread
            self._stop_event.set()
            loop_stop_event = threading.Event()
            self._stop_event = loop_stop_event
            self._running = True
            self._thread = threading.Thread(target=self._loop, args=(loop_stop_event,), name="QuantBotLoop", daemon=True)
            self._thread.start()
            ledger_store.record_bot_event(
                {
                    "id": f"evt_{uuid.uuid4().hex[:10]}",
                    "type": "MARKET",
                    "timestamp": _utc_now_iso(),
                    "symbol": "BOT",
                    "summary": f"Theoretical simulator started ({self._config['strategyId']}, {self._config['pollIntervalSec']}s interval — no real orders)",
                    "payload": {"watchlist": self._config["watchlist"]},
                }
            )
            return {"success": True, "message": "Simulated bot started", "status": self.get_status()}

    def stop(self) -> Dict[str, Any]:
        with self._lock:
            self._running = False
            self._stop_event.set()
            ledger_store.record_bot_event(
                {
                    "id": f"evt_{uuid.uuid4().hex[:10]}",
                    "type": "MARKET",
                    "timestamp": _utc_now_iso(),
                    "symbol": "BOT",
                    "summary": "Simulated bot paused by operator",
                    "payload": {},
                }
            )
            return {"success": True, "message": "Simulated bot paused", "status": self.get_status()}

    def update_config(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        if not isinstance(payload, dict):
            return {"success": False, "error": "Configuration payload must be a JSON object."}
        with self._lock:
            if "executionMode" in payload:
                req_mode = str(payload["executionMode"]).upper()
                if req_mode == "LIVE":
                    return {
                        "success": False,
                        "error": "Live brokerage execution has been permanently removed. Theoretical simulation only.",
                        "status": self.get_status(),
                    }

            def _parse_num(field: str, lo: float, hi: float, hint: str = "") -> Tuple[Optional[float], Optional[str]]:
                raw = payload[field]
                if isinstance(raw, bool):
                    return None, f"{field} must be a finite number between {lo} and {hi}."
                try:
                    val = float(raw)
                except (TypeError, ValueError):
                    return None, f"{field} must be a finite number between {lo} and {hi}."
                if not math.isfinite(val):
                    return None, f"{field} must be a finite number between {lo} and {hi}."
                if val < lo or val > hi:
                    suffix = f" {hint}" if hint else ""
                    return None, f"{field} must be between {lo} and {hi}.{suffix}"
                return val, None

            # Validate all supplied fields BEFORE mutating self._config
            updates: Dict[str, Any] = {}
            if "watchlist" in payload:
                if not isinstance(payload["watchlist"], list):
                    return {"success": False, "error": "watchlist must be an array of ticker symbols.", "status": self.get_status()}
                cleaned = [s for s in (_try_sanitize_ticker(x) for x in payload["watchlist"]) if s]
                dedup = list(dict.fromkeys(cleaned))[:20]
                if not dedup:
                    return {"success": False, "error": "Watchlist must contain at least one valid ticker symbol.", "status": self.get_status()}
                updates["watchlist"] = dedup
            if "strategyId" in payload:
                if payload["strategyId"] not in SUPPORTED_STRATEGIES:
                    return {"success": False, "error": f"Unsupported strategyId: {payload['strategyId']}", "status": self.get_status()}
                updates["strategyId"] = payload["strategyId"]
            if "executionMode" in payload:
                updates["executionMode"] = "SIMULATION_PAPER_ONLY"

            numeric_specs = [
                ("pollIntervalSec", 15, 300, True, ""),
                ("maxPositionPct", 0.02, 0.50, False, "(decimal fraction, e.g. 0.15 for 15%)"),
                ("maxOpenPositions", 1, 20, True, ""),
                ("dailyLossLimitPct", 0.005, 0.25, False, "(decimal fraction, e.g. 0.03 for 3%)"),
                ("stopAtrMult", 0.5, 8.0, False, ""),
                ("takeProfitAtrMult", 0.5, 12.0, False, ""),
                ("slippageBps", 0.0, 100.0, False, ""),
                ("tp1AtrMult", 0.5, 6.0, False, ""),
                ("maxPositionsPerSector", 1, 10, True, ""),
                ("orderCooldownSec", 30, 3600, True, ""),
                ("maxSpreadPct", 0.05, 5.0, False, "(percent, e.g. 0.75 for 0.75%)"),
            ]
            for field, lo, hi, as_int, hint in numeric_specs:
                if field in payload:
                    parsed, err = _parse_num(field, lo, hi, hint)
                    if err is not None or parsed is None:
                        return {"success": False, "error": err, "status": self.get_status()}
                    updates[field] = int(round(parsed)) if as_int else round(parsed, 4 if field in ("maxPositionPct", "dailyLossLimitPct") else 2)

            for bool_field in (
                "allowShort",
                "autoLearningFeedback",
                "autoScanUniverse",
                "autoScanExcludePopular",
                "partialTpEnabled",
                "trailingStopEnabled",
                "sessionGuardEnabled",
                "eodFlattenEnabled",
                "regimeFilterEnabled",
                "catalystVetoEnabled",
            ):
                if bool_field in payload:
                    updates[bool_field] = bool(payload[bool_field])

            self._config.update(updates)
            self._save_config()
            return {"success": True, "config": dict(self._config), "status": self.get_status()}

    def _apply_market_scan_unlocked(
        self,
        max_symbols: int = 8,
        exclude_popular: bool = True,
        force_refresh: bool = False,
        custom_symbols: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        """Updates bot watchlist from live market-wide intraday scanner (or explicit picks)."""
        if custom_symbols:
            picked = list(dict.fromkeys([s for s in (_try_sanitize_ticker(x) for x in custom_symbols) if s]))[:20]
            scan_res: Dict[str, Any] = {"symbols": picked, "picks": [], "scanMeta": {"source": "custom_scan_picks"}}
        else:
            try:
                import market_wide_scanner
            except ImportError:
                from python import market_wide_scanner  # type: ignore
            scan_res = market_wide_scanner.get_top_bot_candidates(
                max_symbols=int(_clamp(_safe_float(max_symbols, 8), 2, 16)),
                exclude_popular=bool(exclude_popular),
                force_refresh=bool(force_refresh),
            )
            picked = [s for s in (_try_sanitize_ticker(x) for x in (scan_res.get("symbols") or [])) if s]
            for pk in (scan_res.get("picks") or []):
                tkr = _try_sanitize_ticker(pk.get("ticker"))
                if tkr and pk.get("sector"):
                    self._symbol_sectors[tkr] = str(pk.get("sector"))

        if picked:
            self._config["watchlist"] = picked[:20]
            self._save_config()
            self._last_auto_scan_ts = time.time()
            ledger_store.record_bot_event(
                {
                    "id": f"evt_{uuid.uuid4().hex[:10]}",
                    "type": "MARKET",
                    "timestamp": _utc_now_iso(),
                    "symbol": "SCAN",
                    "summary": f"Market-wide scanner updated watchlist ({len(picked)} picks): {', '.join(picked[:8])}",
                    "payload": {"symbols": picked, "excludePopular": exclude_popular, "scanMeta": scan_res.get("scanMeta", {})},
                }
            )
        return scan_res

    def auto_scan_watchlist(
        self,
        max_symbols: int = 8,
        exclude_popular: Optional[bool] = None,
        force_refresh: bool = True,
        custom_symbols: Optional[List[str]] = None,
    ) -> Dict[str, Any]:
        with self._lock:
            excl = bool(self._config.get("autoScanExcludePopular", True)) if exclude_popular is None else bool(exclude_popular)
            self._config["autoScanExcludePopular"] = excl
            scan_res = self._apply_market_scan_unlocked(
                max_symbols=max_symbols,
                exclude_popular=excl,
                force_refresh=force_refresh,
                custom_symbols=custom_symbols,
            )
            return {
                "success": True,
                "symbols": scan_res.get("symbols") or [],
                "picks": scan_res.get("picks") or [],
                "scanMeta": scan_res.get("scanMeta") or {},
                "status": self.get_status(),
            }

    def submit_manual_order(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        with self._lock:
            try:
                sym = qbd.sanitize_ticker(payload.get("symbol") or payload.get("ticker") or "")
            except ValueError:
                sym = ""
            if not sym:
                return {"success": False, "error": "Invalid ticker symbol."}
            direction = str(payload.get("direction") or payload.get("side") or "BUY").upper()
            if direction not in ("BUY", "SELL"):
                return {"success": False, "error": "Direction must be BUY or SELL."}
            qty = _safe_int(payload.get("quantity") or payload.get("qty"), 0)
            if qty <= 0 or qty > 100000:
                return {"success": False, "error": "Quantity must be between 1 and 100,000 shares."}
            order_type = str(payload.get("orderType") or "MKT").upper()
            if order_type not in ("MKT", "LMT"):
                order_type = "MKT"
            limit_price = _safe_float(payload.get("limitPrice"), 0.0) if order_type == "LMT" else None
            if order_type == "LMT" and (limit_price is None or limit_price <= 0):
                return {"success": False, "error": "Limit price must be a positive number for LMT orders."}

            res = qbd.fetch_ohlcv_bars(sym, range_str="3mo", cache_ttl=60.0)
            bars = res.get("bars") or []
            if not bars:
                return {"success": False, "error": f"Unable to fetch live price for {sym}: {res.get('error') or 'no data'}"}
            mkt_price = _safe_float(bars[-1].get("close"), 0.0)
            if not (math.isfinite(mkt_price) and mkt_price > 0):
                return {"success": False, "error": f"Invalid market price received for {sym}."}
            atr = qbd.compute_atr(bars, period=14) or (mkt_price * 0.02)

            exec_handler, exec_err = self._get_execution_handler()
            if exec_err or exec_handler is None:
                return {"success": False, "error": exec_err or "Execution handler unavailable."}

            existing = self._positions.get(sym)
            existing_side = str(existing.get("side") or "LONG").upper() if existing else None
            if direction == "BUY" and (existing is None or existing_side == "LONG"):
                cash = _safe_float(self._config.get("cash"), 0.0)
                est_comm = calculate_ib_commission(qty)
                if mkt_price * qty + est_comm > cash:
                    return {"success": False, "error": f"Insufficient cash (${cash:.2f}) for ~${mkt_price * qty + est_comm:.2f} order."}
            if direction == "SELL" and existing is None and not bool(self._config.get("allowShort", False)):
                return {"success": False, "error": f"No open LONG position in {sym} to sell (enable Allow Short in Config to open simulated shorts)."}
            if order_type == "LMT" and limit_price is not None:
                if direction == "BUY" and mkt_price > limit_price:
                    return {"success": False, "error": f"Limit BUY ${limit_price:.2f} is below current market ${mkt_price:.2f}; order not filled in instant paper simulator."}
                if direction == "SELL" and mkt_price < limit_price:
                    return {"success": False, "error": f"Limit SELL ${limit_price:.2f} is above current market ${mkt_price:.2f}; order not filled in instant paper simulator."}

            stop_mult = _safe_float(self._config.get("stopAtrMult"), 2.0)
            tp_mult = _safe_float(self._config.get("takeProfitAtrMult"), 3.0)
            sl = max(0.01, mkt_price - stop_mult * atr) if direction == "BUY" else mkt_price + stop_mult * atr
            tp = mkt_price + tp_mult * atr if direction == "BUY" else max(0.01, mkt_price - tp_mult * atr)

            ord_ev = OrderEvent(
                symbol=sym,
                order_type=order_type,
                quantity=qty,
                direction=direction,
                strategy_id="manual",
                reason="MANUAL_ORDER",
                ref_price=mkt_price,
                limit_price=limit_price,
                stop_loss=sl,
                take_profit=tp,
            )
            ledger_store.record_bot_order(ord_ev.to_dict())
            ledger_store.record_bot_event(ord_ev.to_dict())

            fill, err = exec_handler.execute_order(ord_ev, mkt_price)
            if err or fill is None:
                return {"success": False, "error": err or "Order execution failed."}
            closed = self._apply_fill(fill, exit_reason="MANUAL_ORDER")
            self._record_equity_snapshot()
            return {"success": True, "fill": fill.to_dict(), "closedTrade": closed, "status": self.get_status()}

    def close_position(self, symbol: str, reason: str = "MANUAL_CLOSE") -> Dict[str, Any]:
        with self._lock:
            sym = _try_sanitize_ticker(symbol)
            if not sym:
                return {"success": False, "error": "Invalid ticker symbol."}
            pos = self._positions.get(sym)
            if not pos:
                return {"success": False, "error": f"No open bot position for {sym}."}
            res = qbd.fetch_ohlcv_bars(sym, range_str="1mo", cache_ttl=60.0)
            bars = res.get("bars") or []
            bar_px = _safe_float(bars[-1].get("close"), 0.0) if bars else 0.0
            mkt_price = bar_px if bar_px > 0 else _safe_float(pos.get("currentPrice"), _safe_float(pos.get("entryPrice"), 0.0))
            if not (math.isfinite(mkt_price) and mkt_price > 0):
                return {"success": False, "error": f"Invalid market price for {sym}."}
            exec_handler, exec_err = self._get_execution_handler()
            if exec_err or exec_handler is None:
                return {"success": False, "error": exec_err or "Execution handler unavailable."}
            exit_dir = "SELL" if str(pos.get("side") or "LONG").upper() == "LONG" else "BUY"
            ord_ev = OrderEvent(
                symbol=sym,
                order_type="MKT",
                quantity=_safe_int(pos.get("quantity"), 1),
                direction=exit_dir,
                strategy_id=pos.get("strategyId") or "manual",
                reason=reason,
                ref_price=mkt_price,
                is_exit=True,
            )
            ledger_store.record_bot_order(ord_ev.to_dict())
            ledger_store.record_bot_event(ord_ev.to_dict())
            fill, err = exec_handler.execute_order(ord_ev, mkt_price)
            if err or fill is None:
                return {"success": False, "error": err or "Close execution failed."}
            closed = self._apply_fill(fill, exit_reason=reason)
            self._record_equity_snapshot()
            return {"success": True, "fill": fill.to_dict(), "closedTrade": closed, "status": self.get_status()}

    def flatten_all(self, reason: str = "FLATTEN_ALL") -> Dict[str, Any]:
        with self._lock:
            self._running = False
            self._stop_event.set()
            symbols = list(self._positions.keys())
            closed_list = []
            errors = []
            for sym in symbols:
                res = self.close_position(sym, reason=reason)
                if res.get("success") and res.get("closedTrade"):
                    closed_list.append(res["closedTrade"])
                elif not res.get("success"):
                    errors.append(res.get("error") or f"Failed to close {sym}")
            return {
                "success": len(errors) == 0,
                "closedCount": len(closed_list),
                "closedTrades": closed_list,
                "errors": errors,
                "status": self.get_status(),
            }

    def reset_paper_account(self, initial_capital: float = 100000.0) -> Dict[str, Any]:
        with self._lock:
            if self._running:
                self._running = False
                self._stop_event.set()
            cap = round(_clamp(_safe_float(initial_capital, 100000.0), 1000.0, 10000000.0), 2)
            self._positions = {}
            self._latest_signals = {}
            self._data_errors = {}
            self._last_error = None
            self._tick_count = 0
            self._last_tick_at = None
            self._last_cycle_diagnostics = []
            self._last_order_ts_by_symbol = {}
            self._seen_client_order_ids = set()
            self._pending_entry_meta = {}
            self._config["executionMode"] = "SIMULATION_PAPER_ONLY"
            self._config.pop("liveConfirmed", None)
            self._config["initialCapital"] = cap
            self._config["cash"] = cap
            self._config["realizedPnl"] = 0.0
            self._config["totalCommissions"] = 0.0
            self._config["totalSlippage"] = 0.0
            self._config["killSwitchTriggered"] = False
            self._config["killSwitchReason"] = ""
            self._config["dayStartDate"] = _utc_date_str()
            self._config["dayStartEquity"] = cap
            self._config["persistedTickCount"] = 0
            self._config["persistedLastTickAt"] = None
            self._config["persistedLastCycleDiagnostics"] = []
            ledger_store.reset_bot_paper_account(self._config)
            self._record_equity_snapshot()
            return {"success": True, "modeLabel": SIMULATION_MODE_LABEL, "status": self.get_status()}

    @staticmethod
    def _estimate_half_spread_bps(price: float, volume: float) -> float:
        """Models wider bid-ask spread for lower-priced or lower-dollar-volume names."""
        dollar_vol = max(0.0, price * volume)
        if price >= 50 and dollar_vol >= 50_000_000:
            return 2.5   # 5 bps full spread
        if price >= 10 and dollar_vol >= 5_000_000:
            return 6.0   # 12 bps full spread
        if price >= 5 and dollar_vol >= 1_000_000:
            return 12.5  # 25 bps full spread
        return 20.0      # 40 bps full spread for illiquid/low-price stocks

    def run_backtest_validation(
        self,
        symbol: str,
        strategy_id: str = "composite_brain",
        range_str: str = "1y",
        initial_capital: float = 100000.0,
        slippage_bps: float = 5.0,
        bars_override: Optional[List[Dict[str, Any]]] = None,
        source_override: Optional[str] = None,
        strategy_override: Optional[Strategy] = None,
        spread_bps_override: Optional[float] = None,
    ) -> Dict[str, Any]:
        """
        Strict zero-look-ahead chronological event-driven backtest (theoretical money only).
        - Signal generated from bar t-1 close is queued and executed at bar t OPEN.
        - Models commission + half bid-ask spread + slippage bps on BOTH entry AND exit.
        - Computes Buy & Hold benchmark on the exact same bar range and cost basis.
        """
        try:
            sym = qbd.sanitize_ticker(symbol)
        except ValueError:
            sym = ""
        if not sym:
            return {"success": False, "dataMode": "UNAVAILABLE", "error": f"Invalid ticker symbol: {symbol!r}."}
        if strategy_id not in SUPPORTED_STRATEGIES:
            strategy_id = "composite_brain"
        if range_str not in ("6mo", "1y", "2y", "5y"):
            range_str = "1y"
        cap = _clamp(_safe_float(initial_capital, 100000.0), 1000.0, 10000000.0)
        slip_bps = _clamp(_safe_float(slippage_bps, 5.0), 0.0, 100.0)

        if bars_override is not None:
            bars = list(bars_override)
            data_source = source_override or "PROVIDED_HISTORICAL_BARS"
        else:
            res = qbd.fetch_ohlcv_bars(sym, range_str=range_str, cache_ttl=120.0)
            bars = res.get("bars") or []
            data_source = str(res.get("source") or "Free Public Daily OHLCV (Yahoo Finance v8 / Stooq)")
            if not bars:
                return {
                    "success": False,
                    "dataMode": "UNAVAILABLE",
                    "error": f"Historical OHLCV unavailable for {sym}. No fabricated prices were substituted ({res.get('error') or 'empty series'}).",
                }

        clean_bars = [b for b in bars if _safe_float(b.get("close"), 0.0) > 0]
        if len(clean_bars) < 80:
            return {
                "success": False,
                "dataMode": "UNAVAILABLE",
                "error": f"Need at least 80 valid real daily bars for {sym} replay (got {len(clean_bars)}).",
            }

        validation = dqm.validate_ohlcv_series(clean_bars, sym, max_age_days=14.0)

        handler = HistoricalBarReplayHandler(sym, clean_bars)
        strategy = strategy_override if strategy_override is not None else _build_strategy(strategy_id, handler, allow_short=False)
        if hasattr(strategy, "retrain_every"):
            strategy.retrain_every = 25  # type: ignore[attr-defined]

        cash = cap
        qty = 0
        entry_px = 0.0
        entry_date = ""
        entry_comm = 0.0
        stop_loss = 0.0
        take_profit = 0.0
        total_comm = 0.0
        total_slip = 0.0
        total_spread = 0.0
        spread_samples: List[float] = []
        trades: List[Dict[str, Any]] = []
        equity_curve: List[Dict[str, Any]] = []
        raw_equity: List[float] = []

        # Pending order queued from bar t-1 signal; executes strictly at bar t OPEN
        pending_action: Optional[Dict[str, Any]] = None

        # Buy & Hold benchmark on exact same range & cost basis (buy bar 0 open, mark close, liquidate last close)
        bh_first_open = _safe_float(clean_bars[0].get("open"), _safe_float(clean_bars[0].get("close")))
        bh_first_vol = _safe_float(clean_bars[0].get("volume"), 1_000_000.0)
        bh_half_spread_in = (float(spread_bps_override) / 2.0) if spread_bps_override is not None else self._estimate_half_spread_bps(bh_first_open, bh_first_vol)
        bh_in_mult = 1.0 + (slip_bps + bh_half_spread_in) / 10000.0
        bh_qty = int(math.floor((cap - 1.30) / max(0.01, bh_first_open * bh_in_mult))) if bh_first_open > 0 else 0
        bh_comm_in = calculate_ib_commission(bh_qty) if bh_qty > 0 else 0.0
        bh_cash = cap - (bh_qty * bh_first_open * bh_in_mult + bh_comm_in) if bh_qty > 0 else cap

        bar_idx = 0
        while handler.continue_backtest:
            ev_list = handler.update_bars()
            if not ev_list:
                break
            mkt = ev_list[0]
            cur_bar = handler.get_latest_bar(sym) or {}
            bar_open = _safe_float(cur_bar.get("open"), mkt.price)
            bar_high = max(bar_open, _safe_float(cur_bar.get("high"), mkt.price))
            bar_low = min(bar_open, _safe_float(cur_bar.get("low"), mkt.price))
            bar_close = mkt.price
            bar_vol = _safe_float(cur_bar.get("volume"), 0.0)
            if bar_open <= 0:
                bar_open = bar_close

            half_spread_bps = (
                float(spread_bps_override) / 2.0
                if spread_bps_override is not None
                else self._estimate_half_spread_bps(bar_open, bar_vol)
            )
            spread_samples.append(half_spread_bps * 2.0)
            slip_frac = slip_bps / 10000.0
            half_spr_frac = half_spread_bps / 10000.0

            # 1) Execute pending order from bar t-1 strictly at bar t OPEN
            exited_today = False
            if pending_action is not None:
                act = pending_action["type"]
                prev_atr = _safe_float(pending_action.get("atr"), bar_open * 0.02)
                pending_action = None
                if act == "LONG" and qty == 0:
                    fill_px = bar_open * (1.0 + slip_frac + half_spr_frac)
                    target_notional = cash * 0.95
                    est_qty = int(math.floor(target_notional / max(0.01, fill_px)))
                    if est_qty > 0:
                        comm = calculate_ib_commission(est_qty)
                        if cash >= fill_px * est_qty + comm:
                            qty = est_qty
                            entry_px = fill_px
                            entry_date = mkt.bar_date
                            entry_comm = comm
                            cash -= fill_px * qty + comm
                            total_comm += comm
                            total_slip += bar_open * slip_frac * qty
                            total_spread += bar_open * half_spr_frac * qty
                            stop_loss = max(0.01, fill_px - 2.0 * prev_atr)
                            take_profit = fill_px + 3.0 * prev_atr
                elif act == "EXIT" and qty > 0:
                    fill_px = bar_open * (1.0 - slip_frac - half_spr_frac)
                    comm = calculate_ib_commission(qty)
                    total_comm += comm
                    total_slip += bar_open * slip_frac * qty
                    total_spread += bar_open * half_spr_frac * qty
                    cash += fill_px * qty - comm
                    net_pnl = (fill_px - entry_px) * qty - entry_comm - comm
                    trades.append({
                        "side": "LONG",
                        "entryDate": entry_date,
                        "exitDate": mkt.bar_date,
                        "entryTime": entry_date,
                        "exitTime": mkt.bar_date,
                        "entryPrice": round(entry_px, 4),
                        "exitPrice": round(fill_px, 4),
                        "quantity": qty,
                        "pnl": round(net_pnl, 2),
                        "pnlPct": round((net_pnl / (entry_px * qty)) * 100.0, 2) if entry_px > 0 else 0.0,
                        "reason": "SIGNAL_EXIT_NEXT_OPEN",
                        "exitReason": "SIGNAL_EXIT_NEXT_OPEN",
                    })
                    qty = 0
                    entry_px = 0.0
                    entry_comm = 0.0
                    stop_loss = 0.0
                    take_profit = 0.0
                    exited_today = True

            # 2) Intrabar stop-loss / take-profit check using bar t low/high against prior bar's SL/TP
            if not exited_today and qty > 0:
                hit_sl = stop_loss > 0 and bar_low <= stop_loss
                hit_tp = take_profit > 0 and bar_high >= take_profit
                if hit_sl or hit_tp:
                    # Conservative: if both hit in same bar, assume stop loss hit first
                    raw_exit_px = min(bar_open, stop_loss) if hit_sl else max(bar_open, take_profit)
                    reason_lbl = "STOP_LOSS" if hit_sl else "TAKE_PROFIT"
                    fill_px = raw_exit_px * (1.0 - slip_frac - half_spr_frac)
                    comm = calculate_ib_commission(qty)
                    total_comm += comm
                    total_slip += raw_exit_px * slip_frac * qty
                    total_spread += raw_exit_px * half_spr_frac * qty
                    cash += fill_px * qty - comm
                    net_pnl = (fill_px - entry_px) * qty - entry_comm - comm
                    trades.append({
                        "side": "LONG",
                        "entryDate": entry_date,
                        "exitDate": mkt.bar_date,
                        "entryTime": entry_date,
                        "exitTime": mkt.bar_date,
                        "entryPrice": round(entry_px, 4),
                        "exitPrice": round(fill_px, 4),
                        "quantity": qty,
                        "pnl": round(net_pnl, 2),
                        "pnlPct": round((net_pnl / (entry_px * qty)) * 100.0, 2) if entry_px > 0 else 0.0,
                        "reason": reason_lbl,
                        "exitReason": reason_lbl,
                    })
                    qty = 0
                    entry_px = 0.0
                    entry_comm = 0.0
                    stop_loss = 0.0
                    take_profit = 0.0
                    exited_today = True

            # 3) Evaluate strategy strictly on bars <= t; queue action to fill at bar t+1 OPEN
            if not exited_today and bar_idx < len(clean_bars) - 1:
                sig = strategy.calculate_signals(mkt, current_qty=qty)
                if sig:
                    if sig.signal_type == "LONG" and qty == 0:
                        pending_action = {"type": "LONG", "atr": mkt.atr if mkt.atr > 0 else bar_close * 0.02, "signalBar": bar_idx}
                    elif sig.signal_type == "EXIT" and qty > 0:
                        pending_action = {"type": "EXIT", "signalBar": bar_idx}

            cur_eq = cash + qty * bar_close
            bh_eq = bh_cash + bh_qty * bar_close
            raw_equity.append(cur_eq)
            equity_curve.append({
                "date": mkt.bar_date,
                "equity": round(cur_eq, 2),
                "benchmarkEquity": round(bh_eq, 2),
            })
            bar_idx += 1

        # Compute drawdown & risk-adjusted metrics with stated risk-free rate
        dd_stats = qbd.compute_drawdown_stats(raw_equity)
        rets = qbd.compute_returns(raw_equity)
        rf_daily = (RISK_FREE_RATE_PCT / 100.0) / 252.0
        excess_rets = [r - rf_daily for r in rets]
        mean_ex = _mean(excess_rets)
        std_r = _std(rets)
        down_r = [r for r in excess_rets if r < 0]
        down_std = _std(down_r) if len(down_r) >= 2 else std_r
        sharpe = (math.sqrt(252.0) * mean_ex / std_r) if std_r > 1e-8 else 0.0
        sortino = (math.sqrt(252.0) * mean_ex / down_std) if down_std > 1e-8 else 0.0
        final_eq = raw_equity[-1] if raw_equity else cap
        total_ret_pct = ((final_eq - cap) / cap) * 100.0 if cap > 0 else 0.0
        max_dd_pct = _safe_float(dd_stats.get("max_drawdown_pct"), 0.0)
        ann_ret = total_ret_pct * (252.0 / max(len(clean_bars), 1))
        calmar = (ann_ret / max_dd_pct) if max_dd_pct > 0.01 else 0.0

        # Buy & Hold net final equity with exit costs on last close
        last_close = _safe_float(clean_bars[-1].get("close"))
        last_vol = _safe_float(clean_bars[-1].get("volume"), 1_000_000.0)
        bh_half_spread_out = (float(spread_bps_override) / 2.0) if spread_bps_override is not None else self._estimate_half_spread_bps(last_close, last_vol)
        bh_out_mult = 1.0 - (slip_bps + bh_half_spread_out) / 10000.0
        bh_comm_out = calculate_ib_commission(bh_qty) if bh_qty > 0 else 0.0
        bh_final_eq = (bh_cash + bh_qty * last_close * bh_out_mult - bh_comm_out) if bh_qty > 0 else cap
        bh_ret = ((bh_final_eq - cap) / cap) * 100.0 if cap > 0 else 0.0

        wins = [t for t in trades if t["pnl"] > 0]
        losses = [t for t in trades if t["pnl"] <= 0]
        win_rate = (len(wins) / len(trades)) * 100.0 if trades else 0.0
        gross_win = sum(t["pnl"] for t in wins)
        gross_loss = abs(sum(t["pnl"] for t in losses))
        profit_factor = (gross_win / gross_loss) if gross_loss > 0 else (round(gross_win, 2) if gross_win > 0 else 0.0)

        step = max(1, len(equity_curve) // 160)
        sampled_curve = equity_curve[::step]
        if equity_curve and sampled_curve[-1] != equity_curve[-1]:
            sampled_curve.append(equity_curve[-1])

        return {
            "success": True,
            "dataMode": "BACKTEST",
            "modeLabel": SIMULATION_MODE_LABEL,
            "executionRule": "STRICT_NEXT_BAR_OPEN (signal on bar t-1 close -> fill at bar t open; zero look-ahead)",
            "source": data_source,
            "interval": "1d",
            "symbol": sym,
            "strategyId": strategy_id,
            "range": range_str,
            "dateFrom": str(clean_bars[0].get("date") or ""),
            "dateTo": str(clean_bars[-1].get("date") or ""),
            "barsProcessed": len(clean_bars),
            "adjustedNote": "Free daily OHLCV closes reflect Yahoo Finance/Stooq split-adjusted series where provided; verify corporate actions independently.",
            "survivorshipNote": "Single-symbol historical test — does NOT account for delisted tickers or universe survivorship bias.",
            "corporateActionNote": "Dividends/splits handled as delivered by upstream feed; no cash dividend reinvestment modeled.",
            "riskFreeRatePct": RISK_FREE_RATE_PCT,
            "periodsPerYear": 252,
            "commissionModel": "IB US API Directed ($0.013/sh <=500, $0.008/sh >500, $1.30 min) on entry AND exit",
            "slippageBps": slip_bps,
            "spreadBpsAvg": round(_mean(spread_samples), 2),
            "buyHoldCostBasis": "Same range, bar 0 open entry & final close exit, identical commission/spread/slippage model",
            "initialCapital": round(cap, 2),
            "finalEquity": round(final_eq, 2),
            "totalReturnPct": round(total_ret_pct, 2),
            "buyHoldFinalEquity": round(bh_final_eq, 2),
            "buyHoldReturnPct": round(bh_ret, 2),
            "sharpe": round(sharpe, 2),
            "sortino": round(sortino, 2),
            "calmar": round(calmar, 2),
            "maxDrawdownPct": round(max_dd_pct, 2),
            "maxDrawdownDurationBars": _safe_int(dd_stats.get("max_drawdown_duration"), 0),
            "tradeCount": len(trades),
            "winRatePct": round(win_rate, 1),
            "profitFactor": round(profit_factor, 2),
            "totalCommissions": round(total_comm, 2),
            "totalSlippage": round(total_slip, 2),
            "totalSpreadCost": round(total_spread, 2),
            "openPositionAtEnd": qty,
            "dataQualityWarnings": validation.get("warnings") or [],
            "equityCurve": sampled_curve,
            "trades": trades[-60:],
        }

    def get_status(self) -> Dict[str, Any]:
        with self._lock:
            totals = self._compute_portfolio_totals()
            eq_curve = ledger_store.get_bot_equity_curve(limit=240)
            eq_vals = [_safe_float(p.get("equity"), totals["initialCapital"]) for p in eq_curve]
            if not eq_vals:
                eq_vals = [totals["equity"]]
            dd_stats = qbd.compute_drawdown_stats(eq_vals)
            rets = qbd.compute_returns(eq_vals)
            mean_r = _mean(rets)
            std_r = _std(rets)
            down_r = [r for r in rets if r < 0]
            down_std = _std(down_r) if len(down_r) >= 2 else std_r
            sharpe = (math.sqrt(252.0) * mean_r / std_r) if std_r > 1e-8 and len(rets) >= 3 else 0.0
            sortino = (math.sqrt(252.0) * mean_r / down_std) if down_std > 1e-8 and len(rets) >= 3 else 0.0
            max_dd_pct = _safe_float(dd_stats.get("max_drawdown_pct"), 0.0)
            calmar = (totals["totalReturnPct"] / max_dd_pct) if max_dd_pct > 0.05 and len(rets) >= 3 else 0.0
            var_95 = qbd.var_cov_var(totals["equity"], 0.95, mean_r, std_r) if std_r > 1e-8 and len(rets) >= 5 else 0.0

            # Closed bot trades metrics from shared ledger
            full_ledger = ledger_store.get_full_ledger()
            all_closed = full_ledger.get("closedTrades") or []
            bot_closed = [t for t in all_closed if str(t.get("id", "")).startswith("bottrd_")]
            wins = [t for t in bot_closed if t.get("isWin")]
            losses = [t for t in bot_closed if not t.get("isWin")]
            gross_win = sum(_safe_float(t.get("pnl")) for t in wins)
            gross_loss = abs(sum(_safe_float(t.get("pnl")) for t in losses))
            win_rate = (len(wins) / len(bot_closed)) * 100.0 if bot_closed else 0.0
            profit_factor = (gross_win / gross_loss) if gross_loss > 0 else (round(gross_win, 2) if gross_win > 0 else 0.0)

            positions_list = []
            for p in self._positions.values():
                qty = _safe_int(p.get("quantity"), 0)
                entry = _safe_float(p.get("entryPrice"), 0.0)
                curr = _safe_float(p.get("currentPrice"), entry)
                side = str(p.get("side") or "LONG").upper()
                upnl = (curr - entry) * qty if side == "LONG" else (entry - curr) * qty
                upnl_pct = ((upnl / (entry * qty)) * 100.0) if entry > 0 and qty > 0 else 0.0
                positions_list.append({**p, "unrealizedPnl": round(upnl, 2), "unrealizedPnlPct": round(upnl_pct, 2)})

            avg_win_usd = (gross_win / len(wins)) if wins else 0.0
            avg_loss_usd = -(gross_loss / len(losses)) if losses else 0.0
            win_prob = (len(wins) / len(bot_closed)) if bot_closed else 0.0
            expectancy_usd = (win_prob * avg_win_usd) + ((1.0 - win_prob) * avg_loss_usd) if bot_closed else 0.0

            try:
                brain_profile = continuous_learning_engine.get_brain_profile()
                brain_weights = brain_profile.get("weights") or {}
            except Exception:
                brain_weights = {}

            ai_conditions = {
                "title": "When Automated Model Logic Triggers",
                "dataMode": "SIMULATION_PAPER_ONLY",
                "disclaimer": "Educational simulation only — NOT financial advice, NOT a recommendation. Past or simulated performance does not predict future results.",
                "triggers": [
                    {"name": "Composite Brain LONG Entry", "rule": "Weighted score >= +0.280 (uses momentum, mean reversion, order flow, lagged logistic forecast)", "activeValue": "+0.280"},
                    {"name": "Composite Brain EXIT", "rule": "Weighted score <= -0.180 while holding a simulated LONG position", "activeValue": "-0.180"},
                    {"name": "Composite Brain SHORT Entry", "rule": "Weighted score <= -0.320 (only if Allow Short is enabled)", "activeValue": f"-0.320 (allowShort={bool(self._config.get('allowShort', False))})"},
                    {"name": "Minimum History Gate", "rule": "At least 60 daily OHLCV bars required before any signal can fire", "activeValue": "60 bars"},
                    {"name": "ATR Stop-Loss / TP1 / TP2", "rule": "Protective exits set from 14-day ATR on entry", "activeValue": f"SL {self._config.get('stopAtrMult', 2.0)}x | TP1 {self._config.get('tp1AtrMult', 1.5)}x | TP2 {self._config.get('takeProfitAtrMult', 3.0)}x"},
                    {"name": "Fractional Kelly & Position Cap", "rule": "0.25x Kelly capped by max position % and max open positions", "activeValue": f"{round(float(self._config.get('maxPositionPct', 0.15))*100,1)}% max / {int(self._config.get('maxOpenPositions', 4))} positions"},
                    {"name": "Daily Loss Kill Switch", "rule": "Halts new simulated entries if daily drawdown reaches limit", "activeValue": f"{round(float(self._config.get('dailyLossLimitPct', 0.03))*100,2)}% (locked={bool(self._config.get('killSwitchTriggered', False))})"},
                    {"name": "Order Cooldown & Spread Gate", "rule": "Prevents duplicate entries and wide-spread fills", "activeValue": f"{int(self._config.get('orderCooldownSec', 300))}s cooldown | max {self._config.get('maxSpreadPct', 0.75)}% spread"},
                ],
                "activeWeights": {k: round(_safe_float(v), 3) for k, v in brain_weights.items()},
                "dataUsed": [
                    "Free public daily OHLCV bars (Yahoo Finance v8 / Stooq CSV fallback)",
                    "Free SPY/QQQ/VIX regime indicator proxies",
                    "Internal SQLite simulated ledger & resolved prediction outcomes",
                ],
                "cannotDo": [
                    "Cannot connect to any real or paper brokerage account",
                    "Cannot place real-money orders or access bank/brokerage credentials",
                    "Cannot guarantee profitability or predict unseen market shocks/earnings",
                    "Cannot treat uncalibrated heuristic scores as measured win probabilities",
                ],
            }

            cached_regime = self._last_regime
            out_status = {
                "success": True,
                "running": bool(self._running and self._thread and self._thread.is_alive()),
                "executionMode": "SIMULATION_PAPER_ONLY",
                "modeLabel": SIMULATION_MODE_LABEL,
                "brokerConnected": False,
                "noBrokerNotice": NO_BROKER_NOTICE,
                "killSwitchTriggered": bool(self._config.get("killSwitchTriggered", False)),
                "killSwitchLocked": bool(self._config.get("killSwitchTriggered", False)),
                "killSwitchReason": self._config.get("killSwitchReason", ""),
                "tickCount": self._tick_count,
                "lastTickAt": self._last_tick_at,
                "lastError": self._last_error,
                "dataErrors": self._data_errors,
                "config": dict(self._config),
                "strategies": list(SUPPORTED_STRATEGIES.values()),
                "portfolio": totals,
                "metrics": {
                    "sharpe": round(sharpe, 2),
                    "sortino": round(sortino, 2),
                    "calmar": round(calmar, 2),
                    "maxDrawdownPct": round(max_dd_pct, 2),
                    "maxDrawdownDuration": _safe_int(dd_stats.get("max_drawdown_duration"), 0),
                    "dailyVar95": round(var_95, 2),
                    "closedTradeCount": len(bot_closed),
                    "winRatePct": round(win_rate, 1),
                    "profitFactor": round(profit_factor, 2),
                    "avgWinUsd": round(avg_win_usd, 2),
                    "avgLossUsd": round(avg_loss_usd, 2),
                    "expectancyUsd": round(expectancy_usd, 2),
                },
                "safetyRails": {
                    "orderCooldownSec": int(self._config.get("orderCooldownSec", 300)),
                    "maxSpreadPct": float(self._config.get("maxSpreadPct", 0.75)),
                    "dailyLossLimitPct": round(float(self._config.get("dailyLossLimitPct", 0.03)) * 100.0, 2),
                    "killSwitchLocked": bool(self._config.get("killSwitchTriggered", False)),
                },
                "riskPolicy": {
                    "unitsNote": "*_dec are decimal fractions in [0,1]; *_pct are percentages in [0,100].",
                    "maxPositionDec": round(float(self._config.get("maxPositionPct", 0.15)), 4),
                    "maxPositionPct": round(float(self._config.get("maxPositionPct", 0.15)) * 100.0, 2),
                    "dailyLossLimitDec": round(float(self._config.get("dailyLossLimitPct", 0.03)), 4),
                    "dailyLossLimitPct": round(float(self._config.get("dailyLossLimitPct", 0.03)) * 100.0, 2),
                    "maxSpreadPct": round(float(self._config.get("maxSpreadPct", 0.75)), 2),
                    "maxPositionsPerSector": _safe_int(self._config.get("maxPositionsPerSector"), 2),
                    "maxGrossExposureDec": 1.0,
                    "maxCorrelationLimit": 0.85,
                    "volTargetAnnualDec": 0.25,
                    "kellyFraction": 0.25,
                    "drawdownGuardPct": 15.0,
                    "orderCooldownSec": int(self._config.get("orderCooldownSec", 300)),
                    "staleBarGateDays": 7.0,
                    "duplicatePositionGate": True,
                },
                "aiConditions": ai_conditions,
                "lastCycleDiagnostics": list(self._last_cycle_diagnostics),
                "positions": positions_list,
                "latestSignals": list(self._latest_signals.values()),
                "equityCurve": eq_curve,
                "recentClosedTrades": bot_closed[:25],
                "marketRegime": cached_regime,
            }
        # Fetch market regime outside self._lock so live network I/O cannot block ticks/controls
        if out_status["marketRegime"] is None:
            try:
                fetched_regime = micro.fetch_market_regime()
            except Exception:
                fetched_regime = {"regime": "NEUTRAL", "longSizeMult": 1.0, "shortSizeMult": 1.0, "session": micro.get_market_session_status()}
            with self._lock:
                self._last_regime = fetched_regime
            out_status["marketRegime"] = fetched_regime
        return out_status

    def get_history(self, limit: int = 100, event_type: Optional[str] = None) -> Dict[str, Any]:
        with self._lock:
            lim = int(_clamp(limit, 1, 500))
            ev_filter = event_type.upper() if event_type and event_type.upper() in ("MARKET", "SIGNAL", "ORDER", "FILL") else None
            events = ledger_store.list_bot_events(limit=lim, event_type=ev_filter)
            orders = ledger_store.list_bot_orders(limit=lim)
            fills = ledger_store.list_bot_fills(limit=lim)
            full_ledger = ledger_store.get_full_ledger()
            bot_closed = [t for t in (full_ledger.get("closedTrades") or []) if str(t.get("id", "")).startswith("bottrd_")][:lim]
            return {
                "success": True,
                "events": events,
                "orders": orders,
                "fills": fills,
                "closedTrades": bot_closed,
            }


bot_trader_engine = BotTraderEngine()
