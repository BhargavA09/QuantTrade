#!/usr/bin/env python3
"""
=============================================================================
QuantLab Python Quantitative Forecasting Engine
- Real Historical OHLCV Feature Calibration (EWMA Vol, Realized Skew/Kurtosis,
  James-Stein Shrunk Drift, Empirical Jump Detection, RSI-14, ATR-14, RVOL)
- Multi-Input Mamdani Fuzzy Logic Controller (12 interpretable IF-THEN rules,
  centroid defuzzification modulating drift, volatility, and jump intensity)
- Seeded Antithetic Merton Jump-Diffusion Monte Carlo Simulator
  (isolated thread-safe PRNG, linear-interpolated percentiles, VaR/CVaR,
  convergence diagnostics, baseline-vs-fuzzy & parameter sensitivity matrix)
- Fourier Transform (DFT) Spectral Decomposition & Cycle Filtering
=============================================================================
"""

from __future__ import annotations

import hashlib
import json
import math
import random
import re
import sys
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple

GLOBAL_TICKER_RE = re.compile(r"^[A-Z0-9.\-=^]{1,20}$")


def sanitize_global_ticker(raw: str) -> str:
    """Validate and normalize a ticker from any global exchange (e.g. AAPL, RELIANCE.NS, 7203.T, BTC-USD, ^NSEI)."""
    clean = str(raw or "").strip().upper()
    if not clean or not GLOBAL_TICKER_RE.match(clean):
        raise ValueError(f"Invalid ticker format: {raw!r}")
    return clean


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        if val is None:
            return default
        num = float(val)
        return num if math.isfinite(num) else default
    except (TypeError, ValueError):
        return default


def _round_price(price: float, spot: float) -> float:
    if spot < 1.0:
        return round(price, 4)
    if spot < 5.0:
        return round(price, 3)
    return round(price, 2)


def _quantile(sorted_vals: List[float], p: float) -> float:
    """Linearly interpolated quantile matching NumPy's default method='linear'."""
    n = len(sorted_vals)
    if n == 0:
        return 0.0
    if n == 1:
        return sorted_vals[0]
    pos = _clamp(p, 0.0, 1.0) * (n - 1)
    lo = int(math.floor(pos))
    hi = int(math.ceil(pos))
    if lo == hi:
        return sorted_vals[lo]
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (pos - lo)


def _derive_seed(ticker: str, day_key: Optional[str] = None) -> int:
    """Deterministic 32-bit unsigned seed anchored to ticker + UTC calendar day."""
    anchor = day_key or datetime.now(timezone.utc).strftime("%Y-%m-%d")
    digest = hashlib.sha256(f"quantlab-mc-fuzzy:{ticker.upper()}:{anchor}".encode("utf-8")).digest()
    return int.from_bytes(digest[:4], "big")


def _trading_day_labels(days_ahead: int, start_dt: Optional[datetime] = None) -> List[str]:
    cur = (start_dt or datetime.now(timezone.utc)).date()
    labels: List[str] = []
    added = 0
    while added < days_ahead:
        cur = cur + timedelta(days=1)
        if cur.weekday() < 5:  # Mon-Fri
            labels.append(cur.strftime("%b %-d") if sys.platform != "win32" else cur.strftime("%b %d"))
            added += 1
    return labels


def _centroid_defuzzify(
    sample_points: List[float],
    rule_firings: List[Tuple[float, float]],
    half_width: float,
) -> float:
    """Mamdani max-min implication with triangular consequent sets and centroid defuzzification."""
    n = len(sample_points)
    agg = [0.0] * n
    for strength, target in rule_firings:
        if strength <= 1e-9:
            continue
        for i, pt in enumerate(sample_points):
            mem = min(strength, max(0.0, 1.0 - abs(pt - target) / half_width))
            if mem > agg[i]:
                agg[i] = mem
    den = sum(agg)
    if den <= 1e-9:
        return 0.0
    num = sum(pt * mem for pt, mem in zip(sample_points, agg))
    return num / den


class FuzzyLogicController:
    """
    Multi-Input Mamdani Fuzzy Logic Controller for market regime adaptation.

    Inputs:
      - rsi: 14-period RSI [0, 100]
      - volatility_pct: Annualized volatility in percent (e.g. 25.0 for 25%)
      - trend_slope: 20-day percentage trend slope (e.g. +3.5 for +3.5%)
      - rel_volume: 20-day relative volume ratio (1.0 = average)
      - catalyst_bias: External news/insider sentiment bias in [-1, 1] (0.0 = neutral)

    Outputs (via centroid defuzzification):
      - drift_adjustment: Annualized drift modifier in [-0.18, +0.18]
      - volatility_multiplier: Stochastic volatility scale in [0.75, 1.45]
      - jump_intensity_multiplier: Merton jump arrival scale in [0.60, 2.20]
    """

    @staticmethod
    def _triangular(x: float, a: float, b: float, c: float) -> float:
        if x <= a or x >= c:
            return 0.0
        if a < x <= b:
            return (x - a) / (b - a + 1e-9)
        return (c - x) / (c - b + 1e-9)

    @staticmethod
    def _trapezoidal(x: float, a: float, b: float, c: float, d: float) -> float:
        if x <= a or x >= d:
            return 0.0
        if b <= x <= c:
            return 1.0
        if a < x < b:
            return (x - a) / (b - a + 1e-9)
        return (d - x) / (d - c + 1e-9)

    def evaluate(
        self,
        rsi: float,
        volatility_pct: float,
        trend_slope: float,
        rel_volume: float = 1.0,
        catalyst_bias: float = 0.0,
    ) -> Dict[str, Any]:
        """Evaluate all fuzzy rules and defuzzify drift, volatility, and jump-intensity adjustments."""
        rsi_v = _clamp(_safe_float(rsi, 50.0), 0.0, 100.0)
        vol_v = _clamp(_safe_float(volatility_pct, 25.0), 0.0, 250.0)
        slope_v = _clamp(_safe_float(trend_slope, 0.0), -60.0, 60.0)
        rvol_v = _clamp(_safe_float(rel_volume, 1.0), 0.0, 10.0)
        cat_v = _clamp(_safe_float(catalyst_bias, 0.0), -1.0, 1.0)

        # 1. Fuzzification
        rsi_oversold = self._trapezoidal(rsi_v, -1.0, 0.0, 28.0, 44.0)
        rsi_neutral = self._triangular(rsi_v, 35.0, 50.0, 65.0)
        rsi_overbought = self._trapezoidal(rsi_v, 56.0, 72.0, 100.0, 101.0)

        vol_low = self._trapezoidal(vol_v, -1.0, 0.0, 14.0, 24.0)
        vol_medium = self._triangular(vol_v, 17.0, 30.0, 46.0)
        vol_high = self._trapezoidal(vol_v, 36.0, 55.0, 250.0, 251.0)
        vol_extreme = self._trapezoidal(vol_v, 58.0, 80.0, 250.0, 251.0)

        trend_strong_down = self._trapezoidal(slope_v, -61.0, -60.0, -8.0, -3.0)
        trend_down = self._trapezoidal(slope_v, -61.0, -60.0, -3.0, 0.2)
        trend_flat = self._triangular(slope_v, -2.5, 0.0, 2.5)
        trend_up = self._trapezoidal(slope_v, -0.2, 3.0, 60.0, 61.0)
        trend_strong_up = self._trapezoidal(slope_v, 3.0, 8.0, 60.0, 61.0)

        rvol_dry = self._trapezoidal(rvol_v, -1.0, 0.0, 0.65, 0.90)
        rvol_normal = self._triangular(rvol_v, 0.70, 1.0, 1.45)
        rvol_surge = self._trapezoidal(rvol_v, 1.25, 1.80, 10.0, 11.0)

        cat_bearish = self._trapezoidal(cat_v, -1.1, -1.0, -0.30, -0.05)
        cat_bullish = self._trapezoidal(cat_v, 0.05, 0.30, 1.0, 1.1)

        # 2. Rule Base (12 interpretable Mamdani rules)
        # Each tuple: (id, name, strength, drift_target, vol_mult_target, jump_mult_target)
        raw_rules = [
            (
                "R1",
                "Bullish Trend Continuation",
                min(trend_up, max(vol_low, vol_medium), 1.0 - rsi_overbought),
                0.085,
                0.92,
                0.85,
            ),
            (
                "R2",
                "High-Conviction Breakout (Volume Surge)",
                min(trend_strong_up, rvol_surge, 1.0 - vol_extreme),
                0.11,
                1.10,
                1.20,
            ),
            (
                "R3",
                "Oversold Mean-Reversion Bounce",
                min(rsi_oversold, max(trend_flat, 0.6 * (1.0 - trend_strong_down))),
                0.06,
                1.05,
                1.05,
            ),
            (
                "R4",
                "Overbought Momentum Squeeze Risk",
                min(trend_up, rsi_overbought, vol_high),
                0.015,
                1.26,
                1.55,
            ),
            (
                "R5",
                "Bearish Trend + High Volatility Contraction",
                min(trend_down, vol_high),
                -0.105,
                1.30,
                1.80,
            ),
            (
                "R6",
                "Overbought Exhaustion Reversal",
                min(rsi_overbought, trend_down),
                -0.115,
                1.18,
                1.40,
            ),
            (
                "R7",
                "Calm Equilibrium Consolidation",
                min(rsi_neutral, vol_low, trend_flat),
                0.01,
                0.84,
                0.70,
            ),
            (
                "R8",
                "Low-Volume Drift Decay",
                min(rvol_dry, trend_flat),
                -0.01,
                0.88,
                0.78,
            ),
            (
                "R9",
                "Extreme Volatility Tail Stress",
                vol_extreme,
                -0.05,
                1.42,
                2.10,
            ),
            (
                "R10",
                "Bullish Catalyst Alignment",
                min(cat_bullish, 1.0 - trend_strong_down),
                0.065,
                1.04,
                1.12,
            ),
            (
                "R11",
                "Bearish Catalyst Distribution",
                min(cat_bearish, 1.0 - trend_strong_up),
                -0.075,
                1.20,
                1.50,
            ),
            (
                "R12",
                "High-Volume Capitulation Watch",
                min(trend_strong_down, rvol_surge, rsi_oversold),
                -0.035,
                1.36,
                1.95,
            ),
        ]

        # 3. Centroid defuzzification across discrete output universes
        drift_universe = [-0.18 + i * 0.01 for i in range(37)]
        vol_universe = [0.75 + i * 0.025 for i in range(29)]       # [0.75, 1.45]
        jump_universe = [0.60 + i * 0.05 for i in range(33)]       # [0.60, 2.20]

        drift_adj = _centroid_defuzzify(
            drift_universe,
            [(r[2], r[3]) for r in raw_rules],
            half_width=0.05,
        )
        # Blend volatility and jump multipliers softly toward 1.0 when rule firing is weak
        total_strength = sum(r[2] for r in raw_rules)
        raw_vol_mult = _centroid_defuzzify(
            vol_universe,
            [(r[2], r[4]) for r in raw_rules],
            half_width=0.14,
        )
        raw_jump_mult = _centroid_defuzzify(
            jump_universe,
            [(r[2], r[5]) for r in raw_rules],
            half_width=0.30,
        )
        if total_strength <= 1e-6:
            vol_mult = 1.0
            jump_mult = 1.0
        else:
            blend = _clamp(total_strength / 0.6, 0.25, 1.0)
            vol_mult = _clamp(1.0 + (raw_vol_mult - 1.0) * blend, 0.75, 1.45)
            jump_mult = _clamp(1.0 + (raw_jump_mult - 1.0) * blend, 0.60, 2.20)

        active_rules = sorted(
            [
                {
                    "id": r[0],
                    "name": r[1],
                    "strength": round(r[2], 3),
                    "driftTarget": r[3],
                    "volMultTarget": r[4],
                    "jumpMultTarget": r[5],
                }
                for r in raw_rules
                if r[2] >= 0.02
            ],
            key=lambda x: x["strength"],
            reverse=True,
        )

        # Regime classification
        if vol_extreme > 0.55:
            regime = "Extreme Volatility Tail Regime"
        elif trend_up > 0.5 and rsi_overbought > 0.55:
            regime = "Overbought Squeeze Risk"
        elif trend_up > 0.5:
            regime = "Bullish Trend Expansion"
        elif trend_down > 0.5:
            regime = "Bearish Trend Contraction"
        elif vol_high > 0.6:
            regime = "High Volatility Regime"
        elif rsi_oversold > 0.6:
            regime = "Oversold Mean Reversion"
        else:
            regime = "Equilibrium Consolidation"

        # Heuristic conviction score (NOT a calibrated statistical probability)
        top_strength = active_rules[0]["strength"] if active_rules else 0.0
        confidence = _clamp(0.42 + abs(drift_adj) * 2.6 + top_strength * 0.14, 0.40, 0.94)

        return {
            "drift_adjustment": round(drift_adj, 4),
            "volatility_multiplier": round(vol_mult, 4),
            "jump_intensity_multiplier": round(jump_mult, 4),
            "regime": regime,
            "confidence_score": round(confidence, 2),
            "confidence_label": "HEURISTIC_FUZZY_CONVICTION",
            "memberships": {
                "rsi_oversold": round(rsi_oversold, 3),
                "rsi_neutral": round(rsi_neutral, 3),
                "rsi_overbought": round(rsi_overbought, 3),
                "vol_low": round(vol_low, 3),
                "vol_medium": round(vol_medium, 3),
                "vol_high": round(vol_high, 3),
                "vol_extreme": round(vol_extreme, 3),
                "trend_down": round(trend_down, 3),
                "trend_flat": round(trend_flat, 3),
                "trend_up": round(trend_up, 3),
                "rvol_dry": round(rvol_dry, 3),
                "rvol_normal": round(rvol_normal, 3),
                "rvol_surge": round(rvol_surge, 3),
                "catalyst_bearish": round(cat_bearish, 3),
                "catalyst_bullish": round(cat_bullish, 3),
            },
            "active_rules": active_rules[:8],
            "rule_count_evaluated": len(raw_rules),
            "rule_count_active": len(active_rules),
        }


class FourierSignalFilter:
    """
    Discrete Fourier Transform (DFT) spectral filtering for extracting dominant harmonic cycles
    and suppressing noise in financial time series.
    """

    @staticmethod
    def extract_cycles(series: List[float], top_k: int = 3) -> Dict[str, Any]:
        clean = [float(x) for x in series if math.isfinite(_safe_float(x, float("nan")))]
        n = len(clean)
        if n < 8:
            return {"dominant_periods": [], "filtered_trend": clean, "spectral_energy": 0.0}

        # Cap series length for bounded O(N^2) DFT latency on long multi-year bars
        if n > 180:
            clean = clean[-180:]
            n = len(clean)

        mean_val = sum(clean) / n
        detrended = [x - mean_val for x in clean]

        frequencies = []
        for k in range(1, n // 2):
            real_part = sum(detrended[t] * math.cos(2 * math.pi * k * t / n) for t in range(n))
            imag_part = sum(-detrended[t] * math.sin(2 * math.pi * k * t / n) for t in range(n))
            power = (real_part ** 2 + imag_part ** 2) / n
            period = round(n / k, 1)
            frequencies.append({
                "k": k,
                "period": period,
                "power": power,
                "real": real_part,
                "imag": imag_part,
            })

        frequencies.sort(key=lambda x: x["power"], reverse=True)
        top_components = frequencies[:max(1, top_k)]

        reconstructed = []
        for t in range(n):
            val = mean_val
            for comp in top_components:
                k = comp["k"]
                angle = 2 * math.pi * k * t / n
                val += (2.0 / n) * (comp["real"] * math.cos(angle) - comp["imag"] * math.sin(angle))
            reconstructed.append(round(val, 2))

        return {
            "dominant_periods": [c["period"] for c in top_components],
            "filtered_trend": reconstructed,
            "spectral_energy": round(sum(c["power"] for c in top_components), 2),
        }


def calibrate_from_bars(bars: List[Dict[str, Any]], spot: float) -> Dict[str, Any]:
    """
    Derive empirical volatility, drift, momentum, volume, and Merton jump parameters
    from real historical daily OHLCV bars. Never fabricates price history.
    """
    valid_bars: List[Dict[str, float]] = []
    for b in bars or []:
        if not isinstance(b, dict):
            continue
        c = _safe_float(b.get("close", b.get("price")), 0.0)
        if c <= 0.0:
            continue
        h = _safe_float(b.get("high"), c)
        lo = _safe_float(b.get("low"), c)
        v = max(0.0, _safe_float(b.get("volume"), 0.0))
        valid_bars.append({"close": c, "high": max(h, c), "low": min(lo if lo > 0 else c, c), "volume": v})

    if spot > 0 and valid_bars:
        last = valid_bars[-1]
        valid_bars[-1] = {
            "close": spot,
            "high": max(last["high"], spot),
            "low": min(last["low"], spot),
            "volume": last["volume"],
        }

    closes = [b["close"] for b in valid_bars]
    n_bars = len(closes)

    if n_bars < 5:
        return {
            "bar_count": n_bars,
            "insufficient_history": True,
            "realized_vol_annual": 0.28,
            "ewma_vol_annual": 0.28,
            "calibrated_vol_annual": 0.28,
            "raw_annual_drift": 0.0,
            "annual_drift": 0.04,
            "rsi_14": 50.0,
            "atr_pct": 1.8,
            "ema_20": _round_price(spot, spot),
            "ema_50": _round_price(spot, spot),
            "trend_bias": 0.0,
            "trend_slope_20d_pct": 0.0,
            "rel_volume_20d": 1.0,
            "skewness": 0.0,
            "excess_kurtosis": 0.0,
            "jump_intensity": 0.5,
            "jump_mean": -0.01,
            "jump_std": 0.04,
            "dominant_cycles": [],
        }

    log_returns: List[float] = []
    for i in range(1, n_bars):
        r = math.log(closes[i] / closes[i - 1])
        if math.isfinite(r):
            log_returns.append(_clamp(r, -0.25, 0.25))

    n_ret = max(1, len(log_returns))
    mean_d = sum(log_returns) / n_ret
    var_d = sum((r - mean_d) ** 2 for r in log_returns) / max(1, n_ret - 1)
    std_d = math.sqrt(max(1e-10, var_d))
    realized_vol = _clamp(std_d * math.sqrt(252.0), 0.08, 1.50)

    # RiskMetrics EWMA volatility (lambda = 0.94)
    lam = 0.94
    ewma_var = var_d
    for r in log_returns:
        ewma_var = lam * ewma_var + (1.0 - lam) * (r * r)
    ewma_vol = _clamp(math.sqrt(max(1e-10, ewma_var) * 252.0), 0.08, 1.60)
    calibrated_vol = _clamp(0.60 * ewma_vol + 0.40 * realized_vol, 0.08, 1.55)

    # Higher moments (skewness & excess kurtosis)
    if len(log_returns) >= 15 and std_d > 1e-8:
        m3 = sum(((r - mean_d) / std_d) ** 3 for r in log_returns) / n_ret
        m4 = sum(((r - mean_d) / std_d) ** 4 for r in log_returns) / n_ret
        skewness = _clamp(m3, -5.0, 5.0)
        excess_kurtosis = _clamp(m4 - 3.0, -2.0, 15.0)
    else:
        skewness = 0.0
        excess_kurtosis = 0.0

    # Empirical Merton jump detection (|z| > 2.5 sigma)
    jump_returns = [r for r in log_returns if abs(r - mean_d) > 2.5 * std_d]
    if len(jump_returns) >= 2 and len(log_returns) >= 20:
        jump_intensity = _clamp((len(jump_returns) / len(log_returns)) * 252.0, 0.25, 14.0)
        jump_mean = _clamp(sum(jump_returns) / len(jump_returns), -0.10, 0.06)
        j_var = sum((jr - jump_mean) ** 2 for jr in jump_returns) / max(1, len(jump_returns) - 1)
        jump_std = _clamp(math.sqrt(max(0.0, j_var)), 0.02, 0.14)
    else:
        # Prior scaled mildly by excess kurtosis
        jump_intensity = _clamp(0.5 + max(0.0, excess_kurtosis) * 0.4, 0.25, 8.0)
        jump_mean = -0.012 if skewness <= 0 else 0.005
        jump_std = _clamp(std_d * 2.2, 0.025, 0.10)

    # RSI-14 (Wilder-like simple average on log returns slice)
    rsi_slice = log_returns[-14:]
    gains = sum(r for r in rsi_slice if r >= 0.0)
    losses = sum(abs(r) for r in rsi_slice if r < 0.0)
    avg_gain = gains / max(1, len(rsi_slice))
    avg_loss = losses / max(1, len(rsi_slice))
    rs = 10.0 if avg_loss <= 1e-12 else avg_gain / avg_loss
    rsi_14 = round(100.0 - 100.0 / (1.0 + rs), 1)

    # ATR-14 (%)
    recent = valid_bars[-15:]
    trs: List[float] = []
    for i in range(1, len(recent)):
        cur = recent[i]
        prev_c = recent[i - 1]["close"]
        tr = max(cur["high"] - cur["low"], abs(cur["high"] - prev_c), abs(cur["low"] - prev_c))
        if math.isfinite(tr) and tr >= 0.0:
            trs.append(tr)
    atr_pct = _clamp(((sum(trs) / len(trs)) / max(0.0001, spot)) * 100.0, 0.20, 20.0) if trs else 1.8

    # EMA-20 & EMA-50
    ema20 = closes[0]
    ema50 = closes[0]
    k20 = 2.0 / 21.0
    k50 = 2.0 / 51.0
    for c in closes[1:]:
        ema20 = c * k20 + ema20 * (1.0 - k20)
        ema50 = c * k50 + ema50 * (1.0 - k50)
    trend_bias = _clamp((ema20 - ema50) / max(0.0001, ema50), -0.25, 0.25)

    # 20-day % slope for fuzzy controller
    lookback = min(20, n_bars - 1)
    base_px = closes[-(lookback + 1)]
    trend_slope_20d = _clamp(((closes[-1] - base_px) / max(0.0001, base_px)) * 100.0, -50.0, 50.0)

    # Relative Volume (latest bar vs prior 20-bar average, ignoring zero-volume bars)
    vols = [b["volume"] for b in valid_bars if b["volume"] > 0]
    if len(vols) >= 6:
        avg_vol = sum(vols[-21:-1]) / max(1, len(vols[-21:-1]))
        rel_vol = _clamp(vols[-1] / max(1.0, avg_vol), 0.10, 6.0)
    else:
        rel_vol = 1.0

    # James-Stein shrunk annualized drift
    raw_annual_drift = mean_d * 252.0
    shrunk_drift = _clamp(raw_annual_drift * 0.35 + trend_bias * 0.50, -0.35, 0.42)

    cycles = FourierSignalFilter.extract_cycles(closes[-90:], top_k=3)

    return {
        "bar_count": n_bars,
        "insufficient_history": n_bars < 20,
        "realized_vol_annual": round(realized_vol, 4),
        "ewma_vol_annual": round(ewma_vol, 4),
        "calibrated_vol_annual": round(calibrated_vol, 4),
        "raw_annual_drift": round(raw_annual_drift, 4),
        "annual_drift": round(shrunk_drift, 4),
        "rsi_14": rsi_14,
        "atr_pct": round(atr_pct, 2),
        "ema_20": _round_price(ema20, spot),
        "ema_50": _round_price(ema50, spot),
        "trend_bias": round(trend_bias, 4),
        "trend_slope_20d_pct": round(trend_slope_20d, 2),
        "rel_volume_20d": round(rel_vol, 2),
        "skewness": round(skewness, 3),
        "excess_kurtosis": round(excess_kurtosis, 3),
        "jump_intensity": round(jump_intensity, 3),
        "jump_mean": round(jump_mean, 4),
        "jump_std": round(jump_std, 4),
        "dominant_cycles": cycles["dominant_periods"],
    }


class MonteCarloProjectionEngine:
    """
    Thread-safe, deterministic quantitative Monte Carlo simulator combining:
      1. Geometric Brownian Motion (GBM) with Antithetic Variates
      2. Merton Poisson Jump Diffusion (fat-tail jump arrivals)
      3. Multi-Input Mamdani Fuzzy Logic modulation (drift, vol, jump intensity)
      4. Convergence standard error & parameter sensitivity matrix
    """

    def __init__(self, seed: Optional[int] = None):
        self.default_seed = seed
        self.fuzzy = FuzzyLogicController()
        self.fourier = FourierSignalFilter()

    @staticmethod
    def _box_muller(rng: random.Random) -> Tuple[float, float]:
        u1 = max(1e-12, rng.random())
        u2 = rng.random()
        r = math.sqrt(-2.0 * math.log(u1))
        theta = 2.0 * math.pi * u2
        return r * math.cos(theta), r * math.sin(theta)

    @classmethod
    def _simulate_paths(
        cls,
        spot: float,
        annual_drift: float,
        annual_vol: float,
        days_ahead: int,
        num_simulations: int,
        seed: int,
        jump_intensity: float,
        jump_mean: float,
        jump_std: float,
        record_all_days: bool = True,
    ) -> Tuple[List[float], List[List[float]], List[List[float]]]:
        rng = random.Random(int(seed))
        dt = 1.0 / 252.0
        # Compensate GBM drift for Merton jump expectation so expected drift matches effective_drift
        jump_comp = jump_intensity * (math.exp(jump_mean + 0.5 * jump_std * jump_std) - 1.0)
        drift_term = (annual_drift - jump_comp - 0.5 * annual_vol * annual_vol) * dt
        vol_term = annual_vol * math.sqrt(dt)
        jump_prob = _clamp(jump_intensity * dt, 0.0, 0.35)

        num_pairs = max(1, (num_simulations + 1) // 2)
        terminals: List[float] = []
        day_slices: List[List[float]] = [[] for _ in range(days_ahead)] if record_all_days else []
        sample_paths: List[List[float]] = []

        for pair_idx in range(num_pairs):
            pa = spot
            pb = spot
            path_a = [spot] if pair_idx < 5 else None
            path_b = [spot] if pair_idx < 5 else None
            keep_b = len(terminals) + 1 < num_simulations or (pair_idx * 2 + 1) < num_simulations

            for d in range(days_ahead):
                z, _ = cls._box_muller(rng)
                jump_a = 0.0
                jump_b = 0.0
                if jump_prob > 0.0:
                    if rng.random() < jump_prob:
                        jz_a, _ = cls._box_muller(rng)
                        jump_a = jump_mean + jump_std * jz_a
                    if keep_b and rng.random() < jump_prob:
                        jz_b, _ = cls._box_muller(rng)
                        jump_b = jump_mean + jump_std * jz_b

                pa = max(1e-6, pa * math.exp(_clamp(drift_term + vol_term * z + jump_a, -1.5, 1.5)))
                pb = max(1e-6, pb * math.exp(_clamp(drift_term - vol_term * z + jump_b, -1.5, 1.5)))

                if record_all_days:
                    day_slices[d].append(pa)
                    if keep_b:
                        day_slices[d].append(pb)
                if path_a is not None:
                    path_a.append(pa)
                if path_b is not None and keep_b:
                    path_b.append(pb)

            terminals.append(pa)
            if len(terminals) < num_simulations:
                terminals.append(pb)
            if path_a is not None and len(sample_paths) < 10:
                sample_paths.append([_round_price(v, spot) for v in path_a])
            if path_b is not None and keep_b and len(sample_paths) < 10:
                sample_paths.append([_round_price(v, spot) for v in path_b])

        return terminals, day_slices, sample_paths

    def run_simulation(
        self,
        current_price: float,
        annual_drift: float = 0.08,
        annual_volatility: float = 0.25,
        days_ahead: int = 30,
        num_simulations: int = 1000,
        rsi: float = 52.0,
        trend_slope: float = 1.5,
        rel_volume: float = 1.0,
        catalyst_bias: float = 0.0,
        jump_intensity: float = 0.35,
        jump_mean: float = -0.015,
        jump_std: float = 0.05,
        seed: Optional[int] = None,
        use_fuzzy: bool = True,
        include_sensitivity: bool = True,
    ) -> Dict[str, Any]:
        """Execute full seeded fuzzy-modulated Monte Carlo simulation."""
        spot = _safe_float(current_price, 0.0)
        if spot <= 0.0:
            raise ValueError(f"current_price must be finite and > 0, got {current_price!r}")

        base_drift = _clamp(_safe_float(annual_drift, 0.0), -0.80, 0.80)
        base_vol = _clamp(_safe_float(annual_volatility, 0.25), 0.04, 2.20)
        n_days = max(1, min(365, int(days_ahead)))
        n_sims = max(100, min(5000, int(num_simulations)))
        if n_sims % 2 == 1:
            n_sims += 1
        base_jump_int = _clamp(_safe_float(jump_intensity, 0.35), 0.0, 20.0)
        base_jump_mean = _clamp(_safe_float(jump_mean, -0.015), -0.15, 0.15)
        base_jump_std = _clamp(_safe_float(jump_std, 0.05), 0.005, 0.20)

        sim_seed = (
            int(seed)
            if seed is not None
            else (int(self.default_seed) if self.default_seed is not None else _derive_seed("CUSTOM"))
        ) & 0xFFFFFFFF

        # Fuzzy Logic Evaluation
        fuzzy_eval = self.fuzzy.evaluate(
            rsi=rsi,
            volatility_pct=base_vol * 100.0,
            trend_slope=trend_slope,
            rel_volume=rel_volume,
            catalyst_bias=catalyst_bias,
        )

        if use_fuzzy:
            effective_drift = _clamp(base_drift + fuzzy_eval["drift_adjustment"], -0.80, 0.80)
            effective_vol = _clamp(base_vol * fuzzy_eval["volatility_multiplier"], 0.04, 2.20)
            effective_jump_int = _clamp(base_jump_int * fuzzy_eval["jump_intensity_multiplier"], 0.0, 24.0)
        else:
            effective_drift = base_drift
            effective_vol = base_vol
            effective_jump_int = base_jump_int

        terminals, day_slices, sample_paths = self._simulate_paths(
            spot=spot,
            annual_drift=effective_drift,
            annual_vol=effective_vol,
            days_ahead=n_days,
            num_simulations=n_sims,
            seed=sim_seed,
            jump_intensity=effective_jump_int,
            jump_mean=base_jump_mean,
            jump_std=base_jump_std,
            record_all_days=True,
        )

        # Build backward-compatible timeline + Recharts-ready percentileFan
        labels = _trading_day_labels(n_days)
        spot_r = _round_price(spot, spot)
        timeline_stats = [
            {
                "day": 0,
                "date": "Today",
                "median": spot_r,
                "ci_80_lower": spot_r,
                "ci_80_upper": spot_r,
                "ci_95_lower": spot_r,
                "ci_95_upper": spot_r,
                "min": spot_r,
                "max": spot_r,
            }
        ]
        percentile_fan = [
            {
                "day": 0,
                "date": "Today",
                "spot": spot_r,
                "p5": spot_r,
                "p25": spot_r,
                "p50": spot_r,
                "p75": spot_r,
                "p95": spot_r,
            }
        ]

        for d_idx, slice_vals in enumerate(day_slices):
            s = sorted(slice_vals)
            p5 = _round_price(_quantile(s, 0.05), spot)
            p25 = _round_price(_quantile(s, 0.25), spot)
            p50 = _round_price(_quantile(s, 0.50), spot)
            p75 = _round_price(_quantile(s, 0.75), spot)
            p95 = _round_price(_quantile(s, 0.95), spot)
            timeline_stats.append({
                "day": d_idx + 1,
                "date": labels[d_idx],
                "median": p50,
                "ci_80_lower": _round_price(_quantile(s, 0.10), spot),
                "ci_80_upper": _round_price(_quantile(s, 0.90), spot),
                "ci_95_lower": _round_price(_quantile(s, 0.025), spot),
                "ci_95_upper": _round_price(_quantile(s, 0.975), spot),
                "min": _round_price(s[0], spot),
                "max": _round_price(s[-1], spot),
            })
            percentile_fan.append({
                "day": d_idx + 1,
                "date": labels[d_idx],
                "spot": spot_r,
                "p5": p5,
                "p25": p25,
                "p50": p50,
                "p75": p75,
                "p95": p95,
            })

        final_sorted = sorted(terminals)
        n_final = len(final_sorted)
        mean_price = sum(final_sorted) / n_final
        var_price = sum((p - mean_price) ** 2 for p in final_sorted) / max(1, n_final - 1)
        mc_se_mean = math.sqrt(max(0.0, var_price)) / math.sqrt(n_final)
        mc_se_median = 1.253314 * mc_se_mean
        rel_se_pct = (mc_se_mean / max(0.0001, mean_price)) * 100.0

        p5_f = _round_price(_quantile(final_sorted, 0.05), spot)
        p25_f = _round_price(_quantile(final_sorted, 0.25), spot)
        p50_f = _round_price(_quantile(final_sorted, 0.50), spot)
        p75_f = _round_price(_quantile(final_sorted, 0.75), spot)
        p95_f = _round_price(_quantile(final_sorted, 0.95), spot)

        expected_return_pct = round(((p50_f / spot) - 1.0) * 100.0, 2)
        prob_profit = round((sum(1 for p in final_sorted if p > spot) / n_final) * 100.0, 1)
        prob_loss = round((sum(1 for p in final_sorted if p < spot) / n_final) * 100.0, 1)
        prob_gain_10 = round((sum(1 for p in final_sorted if p >= spot * 1.10) / n_final) * 100.0, 1)
        prob_loss_10 = round((sum(1 for p in final_sorted if p <= spot * 0.90) / n_final) * 100.0, 1)

        var_95_pct = round(max(0.0, ((spot - p5_f) / spot) * 100.0), 2)
        tail_cut = max(1, int(math.floor(n_final * 0.05)))
        cvar_95_price = sum(final_sorted[:tail_cut]) / tail_cut
        cvar_95_pct = round(max(0.0, ((spot - cvar_95_price) / spot) * 100.0), 2)

        # Sensitivity matrix + Fuzzy Off baseline comparison
        sensitivity: List[Dict[str, Any]] = []
        baseline_comparison: Optional[Dict[str, Any]] = None
        if include_sensitivity:
            sens_paths = min(400, n_sims)
            # Baseline GBM without fuzzy modulation
            b_terms, _, _ = self._simulate_paths(
                spot=spot,
                annual_drift=base_drift,
                annual_vol=base_vol,
                days_ahead=n_days,
                num_simulations=sens_paths,
                seed=sim_seed,
                jump_intensity=base_jump_int,
                jump_mean=base_jump_mean,
                jump_std=base_jump_std,
                record_all_days=False,
            )
            b_sorted = sorted(b_terms)
            b_med = _round_price(_quantile(b_sorted, 0.50), spot)
            baseline_comparison = {
                "baselineMedian": b_med,
                "fuzzyMedian": p50_f,
                "deltaUsd": _round_price(p50_f - b_med, spot),
                "deltaPct": round(((p50_f - b_med) / max(0.0001, b_med)) * 100.0, 2),
                "baselineAnnualDriftPct": round(base_drift * 100.0, 2),
                "effectiveAnnualDriftPct": round(effective_drift * 100.0, 2),
                "baselineAnnualVolPct": round(base_vol * 100.0, 2),
                "effectiveAnnualVolPct": round(effective_vol * 100.0, 2),
            }

            specs = [
                ("Fuzzy Off (Baseline)", base_drift, base_vol, base_jump_int),
                ("Vol -25%", effective_drift, max(0.04, effective_vol * 0.75), effective_jump_int),
                ("Fuzzy Base", effective_drift, effective_vol, effective_jump_int),
                ("Vol +25%", effective_drift, min(2.20, effective_vol * 1.25), effective_jump_int),
                ("Drift -5%", _clamp(effective_drift - 0.05, -0.80, 0.80), effective_vol, effective_jump_int),
                ("Drift +5%", _clamp(effective_drift + 0.05, -0.80, 0.80), effective_vol, effective_jump_int),
            ]
            for label, d_sc, v_sc, j_sc in specs:
                sc_terms, _, _ = self._simulate_paths(
                    spot=spot,
                    annual_drift=d_sc,
                    annual_vol=v_sc,
                    days_ahead=n_days,
                    num_simulations=sens_paths,
                    seed=sim_seed,
                    jump_intensity=j_sc,
                    jump_mean=base_jump_mean,
                    jump_std=base_jump_std,
                    record_all_days=False,
                )
                sc_s = sorted(sc_terms)
                sensitivity.append({
                    "scenario": label,
                    "annualDriftPct": round(d_sc * 100.0, 2),
                    "annualVolPct": round(v_sc * 100.0, 2),
                    "p5": _round_price(_quantile(sc_s, 0.05), spot),
                    "p50": _round_price(_quantile(sc_s, 0.50), spot),
                    "p95": _round_price(_quantile(sc_s, 0.95), spot),
                    "probLossPct": round((sum(1 for p in sc_s if p < spot) / len(sc_s)) * 100.0, 1),
                })

        return {
            "success": True,
            "dataMode": "SIMULATION",
            "engine": "Python-QuantLab-FuzzyMonteCarlo-v4",
            "varianceReduction": "Antithetic Variates + Merton Jump Diffusion",
            "mc_seed": sim_seed,
            "current_price": spot_r,
            "days_ahead": n_days,
            "num_simulations": n_final,
            "base_drift": round(base_drift, 4),
            "base_volatility": round(base_vol, 4),
            "effective_drift": round(effective_drift, 4),
            "annual_volatility": round(effective_vol, 4),
            "effective_jump_intensity": round(effective_jump_int, 3),
            "market_regime": fuzzy_eval["regime"],
            "fuzzy_drift_adjustment": fuzzy_eval["drift_adjustment"],
            "fuzzy_volatility_multiplier": fuzzy_eval["volatility_multiplier"],
            "fuzzy_jump_multiplier": fuzzy_eval["jump_intensity_multiplier"],
            "confidence_score": fuzzy_eval["confidence_score"],
            "fuzzy_logic": fuzzy_eval,
            "convergence": {
                "meanPrice": _round_price(mean_price, spot),
                "mcStdErrorMean": round(mc_se_mean, 4),
                "mcStdErrorMedian": round(mc_se_median, 4),
                "relativeStdErrorPct": round(rel_se_pct, 4),
                "converged": rel_se_pct < 2.0,
            },
            "baseline_comparison": baseline_comparison,
            "sensitivity": sensitivity,
            "percentiles": {
                "p5": p5_f,
                "p25": p25_f,
                "p50": p50_f,
                "p75": p75_f,
                "p95": p95_f,
            },
            "projections": {
                "expected_price_median": p50_f,
                "expected_return_pct": expected_return_pct,
                "prob_profit_pct": prob_profit,
                "prob_loss_pct": prob_loss,
                "prob_gain_10_pct": prob_gain_10,
                "prob_loss_10_pct": prob_loss_10,
                "var_95_pct": var_95_pct,
                "cvar_95_pct": cvar_95_pct,
                "expected_shortfall_95_pct": cvar_95_pct,
                "target_high_95": p95_f,
                "target_low_95": p5_f,
            },
            "timeline": timeline_stats,
            "percentile_fan": percentile_fan,
            "sample_paths": sample_paths,
        }

    def forecast_ticker(
        self,
        ticker: str,
        spot: float,
        bars: List[Dict[str, Any]],
        days_ahead: int = 30,
        num_simulations: int = 1000,
        news_sentiment: float = 0.0,
        insider_net_score: float = 0.0,
        currency: str = "USD",
        exchange: str = "",
        source: str = "Free Multi-Source Consensus",
        history_range: str = "6mo",
        seed: Optional[int] = None,
    ) -> Dict[str, Any]:
        """
        End-to-end ticker forecast: calibrates real OHLCV features, runs Mamdani
        fuzzy inference (drift/vol/jump modulation), executes seeded antithetic
        Merton jump-diffusion Monte Carlo, and returns full provenance + explainability.
        """
        clean_ticker = sanitize_global_ticker(ticker)
        spot_val = _safe_float(spot, 0.0)
        if spot_val <= 0.0:
            raise ValueError(f"Live spot price must be finite and > 0 for {clean_ticker}")

        cal = calibrate_from_bars(bars, spot_val)
        catalyst_bias = _clamp(
            _safe_float(news_sentiment, 0.0) * 0.65 + (_safe_float(insider_net_score, 0.0) / 100.0) * 0.35,
            -1.0,
            1.0,
        )
        sim_seed = int(seed) if seed is not None else _derive_seed(clean_ticker)

        sim = self.run_simulation(
            current_price=spot_val,
            annual_drift=cal["annual_drift"],
            annual_volatility=cal["calibrated_vol_annual"],
            days_ahead=days_ahead,
            num_simulations=num_simulations,
            rsi=cal["rsi_14"],
            trend_slope=cal["trend_slope_20d_pct"],
            rel_volume=cal["rel_volume_20d"],
            catalyst_bias=catalyst_bias,
            jump_intensity=cal["jump_intensity"],
            jump_mean=cal["jump_mean"],
            jump_std=cal["jump_std"],
            seed=sim_seed,
            use_fuzzy=True,
            include_sensitivity=True,
        )

        # Normalize response cleanly for REST consumers (camelCase) while keeping calibration transparency
        proj = sim["projections"]
        return {
            "success": True,
            "dataMode": "SIMULATION",
            "engine": sim["engine"],
            "ticker": clean_ticker,
            "currency": str(currency or "USD"),
            "exchange": str(exchange or ""),
            "source": str(source or "Free Multi-Source Consensus"),
            "historyRange": str(history_range or "6mo"),
            "currentPrice": _round_price(spot_val, spot_val),
            "daysAhead": sim["days_ahead"],
            "numSimulations": sim["num_simulations"],
            "mcSeed": sim["mc_seed"],
            "insufficientHistory": cal["insufficient_history"],
            "calibration": {
                "historicalBarCount": cal["bar_count"],
                "realizedVolAnnualPct": round(cal["realized_vol_annual"] * 100.0, 2),
                "ewmaVolAnnualPct": round(cal["ewma_vol_annual"] * 100.0, 2),
                "calibratedVolAnnualPct": round(cal["calibrated_vol_annual"] * 100.0, 2),
                "effectiveVolAnnualPct": round(sim["annual_volatility"] * 100.0, 2),
                "baseAnnualDriftPct": round(cal["annual_drift"] * 100.0, 2),
                "effectiveAnnualDriftPct": round(sim["effective_drift"] * 100.0, 2),
                "rsi14": cal["rsi_14"],
                "atrPct": cal["atr_pct"],
                "ema20": cal["ema_20"],
                "ema50": cal["ema_50"],
                "trendSlope20dPct": cal["trend_slope_20d_pct"],
                "relVolume20d": cal["rel_volume_20d"],
                "skewness": cal["skewness"],
                "excessKurtosis": cal["excess_kurtosis"],
                "jumpIntensity": cal["jump_intensity"],
                "effectiveJumpIntensity": sim["effective_jump_intensity"],
                "dominantCycles": cal["dominant_cycles"],
                "catalystBias": round(catalyst_bias, 3),
                "simulationsCount": sim["num_simulations"],
                "mcSeed": sim["mc_seed"],
                "dataMode": "SIMULATION",
            },
            "fuzzyLogic": {
                "regime": sim["market_regime"],
                "driftAdjustment": sim["fuzzy_drift_adjustment"],
                "driftAdjustmentPct": round(sim["fuzzy_drift_adjustment"] * 100.0, 2),
                "volatilityMultiplier": sim["fuzzy_volatility_multiplier"],
                "jumpIntensityMultiplier": sim["fuzzy_jump_multiplier"],
                "confidenceScore": sim["confidence_score"],
                "confidenceLabel": sim["fuzzy_logic"]["confidence_label"],
                "memberships": sim["fuzzy_logic"]["memberships"],
                "activeRules": sim["fuzzy_logic"]["active_rules"],
                "ruleCountEvaluated": sim["fuzzy_logic"]["rule_count_evaluated"],
                "ruleCountActive": sim["fuzzy_logic"]["rule_count_active"],
            },
            "monteCarloProjection": {
                "dataMode": "SIMULATION",
                "varianceReduction": sim["varianceReduction"],
                "insufficientHistory": cal["insufficient_history"],
                "historyBarsUsed": cal["bar_count"],
                "mcSeed": sim["mc_seed"],
                "paths": sim["num_simulations"],
                "daysAhead": sim["days_ahead"],
                "horizonDays": sim["days_ahead"],
                "expectedPriceMedian": proj["expected_price_median"],
                "expectedReturnPct": proj["expected_return_pct"],
                "probProfitPct": proj["prob_profit_pct"],
                "probLossPct": proj["prob_loss_pct"],
                "probAboveSpot": proj["prob_profit_pct"],
                "probGain10Pct": proj["prob_gain_10_pct"],
                "probLoss10Pct": proj["prob_loss_10_pct"],
                "varConfidencePct": 95,
                "varMethod": "FUZZY_MERTON_MC_ANTITHETIC",
                "var95Pct": proj["var_95_pct"],
                "cvar95Pct": proj["cvar_95_pct"],
                "expectedShortfall95Pct": proj["expected_shortfall_95_pct"],
                "targetHigh95": proj["target_high_95"],
                "targetLow95": proj["target_low_95"],
                "percentiles": sim["percentiles"],
                "convergence": sim["convergence"],
                "baselineComparison": sim["baseline_comparison"],
                "sensitivity": sim["sensitivity"],
                "timeline": sim["timeline"],
                "percentileFan": sim["percentile_fan"],
                "samplePaths": sim["sample_paths"],
            },
            "disclaimer": (
                "THEORETICAL / SIMULATED — educational research only, not financial advice. "
                "Fuzzy-modulated Monte Carlo projections estimate probabilistic ranges from historical "
                "OHLCV statistics and heuristic regime rules, not guaranteed future prices."
            ),
            "executionTimestamp": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        }


def main():
    """CLI runner for standalone checks."""
    args = sys.argv[1:]
    price = float(args[0]) if len(args) > 0 else 225.50
    days = int(args[1]) if len(args) > 1 else 30
    sims = int(args[2]) if len(args) > 2 else 1000

    engine = MonteCarloProjectionEngine(seed=42)
    res = engine.run_simulation(
        current_price=price,
        days_ahead=days,
        num_simulations=sims,
        annual_drift=0.08,
        annual_volatility=0.24,
        rsi=54.0,
        trend_slope=2.1,
        rel_volume=1.15,
    )
    print(json.dumps(res, indent=2))


if __name__ == "__main__":
    main()
