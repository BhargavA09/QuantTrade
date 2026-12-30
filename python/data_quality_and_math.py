"""
Pure Python 3 stdlib Data Provenance, Free-Source Health Registry,
Probability/Risk Math, and Automated Self-Check Module for QuantTrade Pro.

Strict rules:
- Zero paid APIs required. Optional Twelve Data / Alpha Vantage free tiers are used
  ONLY when server-side env vars (TWELVE_DATA_API_KEY / ALPHA_VANTAGE_API_KEY) are set.
- Zero hardcoded API keys. Zero mock prices labelled as live.
- All math helpers are deterministic, hand-verifiable, and expose assumptions/CI/units.
"""

from __future__ import annotations

import datetime as dt
import json
import math
import os
import random
import statistics
import threading
import time
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple


# ---------------------------------------------------------------------------
# 1. Free Data-Source Health Registry & Optional Free-Tier Connectors
# ---------------------------------------------------------------------------

_HEALTH_LOCK = threading.Lock()

SOURCE_CATALOG: List[Dict[str, Any]] = [
    {
        "id": "yahoo_v8_primary",
        "name": "Yahoo Finance v8 Chart API (Primary)",
        "tier": "FREE_NO_KEY",
        "requiresKey": False,
        "envVar": None,
        "rateLimitNote": "No official SLA; undocumented soft limit (~2,000 req/hr/IP). Uses short caching & backoff.",
        "dataTypes": ["quotes", "intraday_1m", "daily_ohlcv", "adj_close"],
    },
    {
        "id": "yahoo_v8_query2",
        "name": "Yahoo Finance v8 Chart API (Backup cluster)",
        "tier": "FREE_NO_KEY",
        "requiresKey": False,
        "envVar": None,
        "rateLimitNote": "Backup cluster for query1 throttling; shares Yahoo undocumented rate limits.",
        "dataTypes": ["quotes", "daily_ohlcv", "adj_close"],
    },
    {
        "id": "stooq_free_csv",
        "name": "Stooq Free Daily CSV",
        "tier": "FREE_NO_KEY",
        "requiresKey": False,
        "envVar": None,
        "rateLimitNote": "Free EOD daily CSV (no key). Occasional throttling/blocks in datacenter proxies; EOD only.",
        "dataTypes": ["daily_ohlcv"],
    },
    {
        "id": "cnbc_quote_rest",
        "name": "CNBC Quote REST Cross-Check",
        "tier": "FREE_NO_KEY",
        "requiresKey": False,
        "envVar": None,
        "rateLimitNote": "Free delayed/real-time web feed for cross-source quote sanity checks.",
        "dataTypes": ["quotes"],
    },
    {
        "id": "nasdaq_public_api",
        "name": "Nasdaq Public Quote API",
        "tier": "FREE_NO_KEY",
        "requiresKey": False,
        "envVar": None,
        "rateLimitNote": "Free public US equity/ETF endpoint; rate-limited if polled aggressively.",
        "dataTypes": ["quotes", "options_chain"],
    },
    {
        "id": "coinbase_spot",
        "name": "Coinbase Public Spot API",
        "tier": "FREE_NO_KEY",
        "requiresKey": False,
        "envVar": None,
        "rateLimitNote": "Free public crypto spot price endpoint (USD pairs).",
        "dataTypes": ["crypto_spot"],
    },
    {
        "id": "twelve_data_free",
        "name": "Twelve Data (Optional Free Tier)",
        "tier": "FREE_OPTIONAL_KEY",
        "requiresKey": True,
        "envVar": "TWELVE_DATA_API_KEY",
        "rateLimitNote": "Optional server-side key only: 8 req/min, 800 req/day on free tier.",
        "dataTypes": ["quotes"],
    },
    {
        "id": "alpha_vantage_free",
        "name": "Alpha Vantage (Optional Free Tier)",
        "tier": "FREE_OPTIONAL_KEY",
        "requiresKey": True,
        "envVar": "ALPHA_VANTAGE_API_KEY",
        "rateLimitNote": "Optional server-side key only: 5 req/min, 25 req/day on free tier.",
        "dataTypes": ["quotes"],
    },
]

_SOURCE_STATS: Dict[str, Dict[str, Any]] = {}


def _is_env_configured(env_var: Optional[str]) -> bool:
    if not env_var:
        return True
    val = str(os.environ.get(env_var) or "").strip()
    return len(val) >= 6


def record_source_event(
    source_id: str,
    ok: bool,
    latency_ms: float = 0.0,
    error_msg: Optional[str] = None,
    symbol: Optional[str] = None,
) -> None:
    now_iso = dt.datetime.now(dt.timezone.utc).isoformat()
    now_epoch = time.time()
    with _HEALTH_LOCK:
        st = _SOURCE_STATS.setdefault(
            source_id,
            {
                "successCount": 0,
                "errorCount": 0,
                "lastSuccessAt": None,
                "lastSuccessEpoch": None,
                "lastErrorAt": None,
                "lastErrorMessage": None,
                "lastLatencyMs": None,
                "lastSymbol": None,
            },
        )
        st["lastLatencyMs"] = round(float(latency_ms), 1)
        if symbol:
            st["lastSymbol"] = str(symbol).upper()
        if ok:
            st["successCount"] += 1
            st["lastSuccessAt"] = now_iso
            st["lastSuccessEpoch"] = now_epoch
        else:
            st["errorCount"] += 1
            st["lastErrorAt"] = now_iso
            st["lastErrorMessage"] = str(error_msg or "fetch failed")[:200]


def get_source_health_report() -> Dict[str, Any]:
    now_epoch = time.time()
    sources_out: List[Dict[str, Any]] = []
    with _HEALTH_LOCK:
        for meta in SOURCE_CATALOG:
            sid = meta["id"]
            st = dict(_SOURCE_STATS.get(sid) or {})
            configured = _is_env_configured(meta.get("envVar"))
            last_ok_ep = st.get("lastSuccessEpoch")
            age_sec = round(max(0.0, now_epoch - last_ok_ep), 1) if last_ok_ep else None
            if not configured:
                status = "OPTIONAL_NOT_CONFIGURED"
            elif st.get("successCount", 0) > 0 and (
                not st.get("lastErrorAt") or (st.get("lastSuccessAt") or "") >= (st.get("lastErrorAt") or "")
            ):
                status = "HEALTHY" if (age_sec is None or age_sec < 900) else "IDLE"
            elif st.get("errorCount", 0) > 0:
                status = "DEGRADED"
            else:
                status = "READY_UNTESTED"

            sources_out.append(
                {
                    "id": sid,
                    "name": meta["name"],
                    "tier": meta["tier"],
                    "requiresKey": meta["requiresKey"],
                    "keyEnvVar": meta["envVar"],
                    "keyConfigured": configured if meta["requiresKey"] else None,
                    "rateLimitNote": meta["rateLimitNote"],
                    "dataTypes": meta["dataTypes"],
                    "status": status,
                    "successCount": st.get("successCount", 0),
                    "errorCount": st.get("errorCount", 0),
                    "lastSuccessAt": st.get("lastSuccessAt"),
                    "lastSuccessAgeSec": age_sec,
                    "lastErrorAt": st.get("lastErrorAt"),
                    "lastErrorMessage": st.get("lastErrorMessage"),
                    "lastLatencyMs": st.get("lastLatencyMs"),
                    "lastSymbol": st.get("lastSymbol"),
                }
            )
    return {
        "generatedAtUtc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "paidApisUsed": False,
        "mockFallbackAllowedAsLive": False,
        "sources": sources_out,
        "limitations": [
            "Yahoo Finance v8 is an unofficial free endpoint without an uptime SLA; temporary throttling or outages are possible.",
            "Stooq provides end-of-day daily CSV only (not intraday) and may time out from certain cloud/proxy IP ranges.",
            "CNBC/Nasdaq free feeds may omit extended-hours prints or return delayed quotes for certain non-US listings.",
            "Twelve Data and Alpha Vantage are optional server-side free-tier keys only (8 req/min and 5 req/min respectively) and are never required.",
            "Historical daily bars use split/dividend-adjusted closes where provided; intraday quotes reflect unadjusted market prints.",
            "Single-ticker backtests do not automatically adjust for survivorship bias or delisted securities.",
        ],
    }


def fetch_twelve_data_quote_optional(symbol: str, timeout: float = 3.0) -> Optional[Dict[str, Any]]:
    """Optional free-tier Twelve Data quote. Only runs if TWELVE_DATA_API_KEY env var is set."""
    api_key = str(os.environ.get("TWELVE_DATA_API_KEY") or "").strip()
    if len(api_key) < 6:
        return None
    t0 = time.time()
    clean = symbol.strip().upper()
    url = (
        "https://api.twelvedata.com/quote?"
        + urllib.parse.urlencode({"symbol": clean, "apikey": api_key})
    )
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "QuantTradePro/1.0", "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read(256 * 1024).decode("utf-8", errors="replace"))
        if data.get("status") == "error" or not data.get("close"):
            record_source_event("twelve_data_free", False, (time.time() - t0) * 1000, data.get("message") or "no quote", clean)
            return None
        price = float(data["close"])
        prev = float(data.get("previous_close") or price)
        if not (math.isfinite(price) and price > 0):
            return None
        lat = round((time.time() - t0) * 1000, 1)
        record_source_event("twelve_data_free", True, lat, symbol=clean)
        return {
            "source_id": "twelve_data_free",
            "name": "Twelve Data (Free Tier)",
            "type": "Optional Free-Tier API (8 req/min, 800/day)",
            "price": price,
            "prev_close": prev if math.isfinite(prev) and prev > 0 else price,
            "volume": int(float(data.get("volume") or 0)),
            "high": float(data.get("high") or price),
            "low": float(data.get("low") or price),
            "companyName": data.get("name") or clean,
            "currency": data.get("currency") or "USD",
            "exchange": data.get("exchange") or "",
            "market_state": "OPEN" if data.get("is_market_open") is True else ("CLOSED" if data.get("is_market_open") is False else "UNKNOWN"),
            "latency_ms": lat,
            "status": "HEALTHY",
        }
    except Exception as exc:
        record_source_event("twelve_data_free", False, (time.time() - t0) * 1000, str(exc), clean)
        return None


def fetch_alpha_vantage_quote_optional(symbol: str, timeout: float = 3.0) -> Optional[Dict[str, Any]]:
    """Optional free-tier Alpha Vantage quote. Only runs if ALPHA_VANTAGE_API_KEY env var is set."""
    api_key = str(os.environ.get("ALPHA_VANTAGE_API_KEY") or "").strip()
    if len(api_key) < 6:
        return None
    t0 = time.time()
    clean = symbol.strip().upper()
    url = (
        "https://www.alphavantage.co/query?"
        + urllib.parse.urlencode({"function": "GLOBAL_QUOTE", "symbol": clean, "apikey": api_key})
    )
    try:
        req = urllib.request.Request(url, headers={"User-Agent": "QuantTradePro/1.0", "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read(256 * 1024).decode("utf-8", errors="replace"))
        gq = data.get("Global Quote") or {}
        raw_p = gq.get("05. price")
        if not raw_p:
            note = data.get("Note") or data.get("Information") or "empty global quote"
            record_source_event("alpha_vantage_free", False, (time.time() - t0) * 1000, str(note), clean)
            return None
        price = float(raw_p)
        prev = float(gq.get("08. previous close") or price)
        if not (math.isfinite(price) and price > 0):
            return None
        lat = round((time.time() - t0) * 1000, 1)
        record_source_event("alpha_vantage_free", True, lat, symbol=clean)
        return {
            "source_id": "alpha_vantage_free",
            "name": "Alpha Vantage (Free Tier)",
            "type": "Optional Free-Tier API (5 req/min, 25/day)",
            "price": price,
            "prev_close": prev if math.isfinite(prev) and prev > 0 else price,
            "volume": int(float(gq.get("06. volume") or 0)),
            "high": float(gq.get("03. high") or price),
            "low": float(gq.get("04. low") or price),
            "companyName": clean,
            "currency": "USD",
            "exchange": "",
            "market_state": "UNKNOWN",
            "latency_ms": lat,
            "status": "HEALTHY",
        }
    except Exception as exc:
        record_source_event("alpha_vantage_free", False, (time.time() - t0) * 1000, str(exc), clean)
        return None


# ---------------------------------------------------------------------------
# 2. Timestamp Sanity, Market State & Staleness Classifier
# ---------------------------------------------------------------------------

def normalize_market_state(raw_state: Optional[str]) -> str:
    s = str(raw_state or "").strip().upper()
    if s in ("REGULAR", "OPEN", "LIVE"):
        return "OPEN"
    if s in ("PRE", "PREPRE", "PRE_MARKET", "PREMARKET"):
        return "PRE_MARKET"
    if s in ("POST", "POSTPOST", "AFTER_HOURS", "AFTERHOURS"):
        return "AFTER_HOURS"
    if s in ("CLOSED", "CLOSE"):
        return "CLOSED"
    return "UNKNOWN"


def classify_quote_freshness(
    market_time_epoch: Optional[float],
    market_state_raw: Optional[str],
    now_epoch: Optional[float] = None,
    is_cached: bool = False,
    cache_age_sec: float = 0.0,
) -> Dict[str, Any]:
    now_ep = float(now_epoch if now_epoch is not None else time.time())
    m_state = normalize_market_state(market_state_raw)

    valid_epoch = None
    if market_time_epoch is not None:
        try:
            ep = float(market_time_epoch)
            # Reject clearly corrupt epochs (before 2010 or > 10 minutes in the future)
            if 1262304000.0 <= ep <= now_ep + 600.0:
                valid_epoch = ep
        except (TypeError, ValueError):
            valid_epoch = None

    if valid_epoch is not None:
        age_sec = max(0.0, now_ep - valid_epoch)
        quote_ts = dt.datetime.fromtimestamp(valid_epoch, tz=dt.timezone.utc).isoformat()
    else:
        age_sec = max(0.0, float(cache_age_sec))
        quote_ts = dt.datetime.fromtimestamp(now_ep, tz=dt.timezone.utc).isoformat()

    # Staleness policy: >15 min during open session, >90h over weekends/holidays when closed, or >30 min unknown
    if is_cached and cache_age_sec > 60.0:
        is_stale = True
        stale_reason = f"Served from cache ({int(cache_age_sec)}s old)"
    elif valid_epoch is None:
        is_stale = False
        stale_reason = "Exchange trade timestamp not provided by feed"
    elif m_state == "OPEN" and age_sec > 900.0:
        is_stale = True
        stale_reason = f"Delayed print ({int(age_sec // 60)}m old during open market)"
    elif m_state in ("PRE_MARKET", "AFTER_HOURS") and age_sec > 1800.0:
        is_stale = True
        stale_reason = f"Last extended-hours print is {int(age_sec // 60)}m old"
    elif m_state == "CLOSED" and age_sec > 3600.0 * 96.0:
        is_stale = True
        stale_reason = f"Last market print is {round(age_sec / 3600.0, 1)}h old"
    elif m_state == "UNKNOWN" and age_sec > 3600.0 * 24.0:
        is_stale = True
        stale_reason = f"Quote timestamp is {round(age_sec / 3600.0, 1)}h old"
    else:
        is_stale = False
        stale_reason = None

    return {
        "marketState": m_state,
        "quoteTimestampUtc": quote_ts,
        "hasExchangeTimestamp": valid_epoch is not None,
        "dataAgeSec": round(age_sec, 1),
        "isCached": bool(is_cached),
        "cacheAgeSec": round(max(0.0, float(cache_age_sec)), 1),
        "isStale": is_stale,
        "staleReason": stale_reason,
    }


def is_valid_positive_price(value: Any) -> bool:
    try:
        f = float(value)
        return math.isfinite(f) and f > 0.0
    except (TypeError, ValueError):
        return False


# ---------------------------------------------------------------------------
# 3. Probability & Applied Math (Hand-Verifiable, Explicit Assumptions)
# ---------------------------------------------------------------------------

def expected_value_metrics(win_prob: float, avg_win: float, avg_loss: float) -> Dict[str, Any]:
    """
    EV = p * avg_win - (1 - p) * abs(avg_loss)
    avg_win and avg_loss are positive magnitudes (e.g. % or $ per trade).
    """
    p = max(0.0, min(1.0, float(win_prob)))
    w = max(0.0, float(avg_win))
    l = max(0.0, abs(float(avg_loss)))
    ev = p * w - (1.0 - p) * l
    breakeven_p = (l / (w + l)) if (w + l) > 1e-12 else 0.5
    payoff_ratio = (w / l) if l > 1e-12 else None
    profit_factor = ((p * w) / ((1.0 - p) * l)) if ((1.0 - p) * l) > 1e-12 else None
    return {
        "winProb": round(p, 4),
        "avgWin": round(w, 4),
        "avgLoss": round(l, 4),
        "expectedValue": round(ev, 4),
        "breakevenWinProb": round(breakeven_p, 4),
        "payoffRatio": round(payoff_ratio, 4) if payoff_ratio is not None else None,
        "profitFactor": round(profit_factor, 4) if profit_factor is not None else None,
    }


def wilson_confidence_interval(wins: int, total: int, z: float = 1.959964) -> Dict[str, Any]:
    """Exact Wilson score interval for a binomial proportion."""
    n = max(0, int(total))
    k = max(0, min(n, int(wins)))
    if n == 0:
        return {
            "wins": 0,
            "total": 0,
            "pointEstimate": 0.0,
            "ciLow": 0.0,
            "ciHigh": 1.0,
            "confidenceLevel": 0.95,
            "method": "Wilson Score Interval",
        }
    p_hat = k / n
    z2 = z * z
    denom = 1.0 + z2 / n
    center = (p_hat + z2 / (2.0 * n)) / denom
    half_width = (z * math.sqrt((p_hat * (1.0 - p_hat) + z2 / (4.0 * n)) / n)) / denom
    return {
        "wins": k,
        "total": n,
        "pointEstimate": round(p_hat, 4),
        "ciLow": round(max(0.0, center - half_width), 4),
        "ciHigh": round(min(1.0, center + half_width), 4),
        "confidenceLevel": 0.95 if abs(z - 1.96) < 0.01 else round(2.0 * statistics.NormalDist().cdf(z) - 1.0, 4),
        "method": "Wilson Score Interval",
    }


def sharpe_ratio_summary(
    returns: List[float],
    annual_rf: float = 0.0425,
    periods_per_year: int = 252,
) -> Dict[str, Any]:
    clean = [float(r) for r in returns if r is not None and math.isfinite(float(r))]
    n = len(clean)
    if n < 2:
        return {
            "sharpe": 0.0,
            "annualizedReturnPct": 0.0,
            "annualizedVolPct": 0.0,
            "riskFreeRatePct": round(annual_rf * 100.0, 2),
            "periodsPerYear": periods_per_year,
            "sampleCount": n,
        }
    rf_period = annual_rf / float(periods_per_year)
    excess = [r - rf_period for r in clean]
    mu_ex = sum(excess) / n
    var_ex = sum((x - mu_ex) ** 2 for x in excess) / (n - 1)
    sd_ex = math.sqrt(max(var_ex, 0.0))
    mu_raw = sum(clean) / n
    var_raw = sum((x - mu_raw) ** 2 for x in clean) / (n - 1)
    sd_raw = math.sqrt(max(var_raw, 0.0))
    sharpe = (math.sqrt(periods_per_year) * mu_ex / sd_ex) if sd_ex > 1e-12 else 0.0
    return {
        "sharpe": round(sharpe, 4),
        "annualizedReturnPct": round(mu_raw * periods_per_year * 100.0, 2),
        "annualizedVolPct": round(sd_raw * math.sqrt(periods_per_year) * 100.0, 2),
        "riskFreeRatePct": round(annual_rf * 100.0, 2),
        "periodsPerYear": periods_per_year,
        "sampleCount": n,
    }


def _percentile(sorted_vals: List[float], p: float) -> float:
    if not sorted_vals:
        return 0.0
    idx = (len(sorted_vals) - 1) * max(0.0, min(1.0, p))
    lo = int(math.floor(idx))
    hi = int(math.ceil(idx))
    if lo == hi:
        return sorted_vals[lo]
    return sorted_vals[lo] + (sorted_vals[hi] - sorted_vals[lo]) * (idx - lo)


def var_summary(
    returns: List[float],
    portfolio_value: float = 100_000.0,
    confidence: float = 0.95,
    horizon_days: int = 1,
) -> Dict[str, Any]:
    """
    Computes BOTH Historical (empirical percentile) and Parametric (Normal variance-covariance)
    Value at Risk & Expected Shortfall (CVaR), stating confidence, horizon, and sample size.
    """
    clean = sorted(float(r) for r in returns if r is not None and math.isfinite(float(r)))
    pv = max(0.0, float(portfolio_value))
    conf = max(0.5, min(0.999, float(confidence)))
    h = max(1, int(horizon_days))
    sqrt_h = math.sqrt(h)
    n = len(clean)
    if n < 2 or pv <= 0:
        return {
            "confidence": conf,
            "horizonDays": h,
            "sampleCount": n,
            "portfolioValue": pv,
            "historicalVarDollar": 0.0,
            "historicalVarPct": 0.0,
            "historicalCvarDollar": 0.0,
            "parametricVarDollar": 0.0,
            "parametricVarPct": 0.0,
            "methods": ["Historical Percentile", "Parametric Normal Variance-Covariance"],
        }

    tail_p = 1.0 - conf
    q_ret = _percentile(clean, tail_p)
    hist_var_pct = max(0.0, -q_ret * sqrt_h)
    tail_slice = [r for r in clean if r <= q_ret]
    hist_cvar_pct = max(hist_var_pct, -(sum(tail_slice) / len(tail_slice)) * sqrt_h) if tail_slice else hist_var_pct

    mu = sum(clean) / n
    sd = math.sqrt(sum((r - mu) ** 2 for r in clean) / (n - 1))
    z_val = statistics.NormalDist().inv_cdf(tail_p)  # negative for conf > 0.5
    param_ret = mu * h + z_val * sd * sqrt_h
    param_var_pct = max(0.0, -param_ret)

    return {
        "confidence": conf,
        "horizonDays": h,
        "sampleCount": n,
        "portfolioValue": pv,
        "historicalVarDollar": round(pv * hist_var_pct, 2),
        "historicalVarPct": round(hist_var_pct * 100.0, 4),
        "historicalCvarDollar": round(pv * hist_cvar_pct, 2),
        "parametricVarDollar": round(pv * param_var_pct, 2),
        "parametricVarPct": round(param_var_pct * 100.0, 4),
        "methods": ["Historical Percentile", "Parametric Normal Variance-Covariance"],
        "scalingNote": "Multi-day scaling uses sqrt(T) approximation; ignores autocorrelation & fat-tail clustering.",
    }


def capped_kelly_sizing(
    win_prob: float,
    avg_win: float,
    avg_loss: float,
    fractional: float = 0.25,
    hard_cap: float = 0.20,
    current_drawdown_pct: float = 0.0,
    max_drawdown_guard_pct: float = 15.0,
) -> Dict[str, Any]:
    """
    Discrete Kelly criterion: f* = p - (1 - p) / b, where b = avg_win / avg_loss.
    Applies fractional multiplier (default Quarter-Kelly 0.25x), hard cap (default 20%),
    and linear drawdown guard throttling allocation to 0% at max_drawdown_guard_pct.
    """
    p = max(0.0, min(1.0, float(win_prob)))
    w = max(0.0, float(avg_win))
    l = max(0.0, abs(float(avg_loss)))
    frac = max(0.05, min(1.0, float(fractional)))
    cap = max(0.01, min(1.0, float(hard_cap)))
    dd = max(0.0, float(current_drawdown_pct))
    dd_limit = max(1.0, float(max_drawdown_guard_pct))

    if w <= 1e-12 or l <= 1e-12:
        full_kelly = 0.0
        payoff_b = 0.0
    else:
        payoff_b = w / l
        full_kelly = max(0.0, p - ((1.0 - p) / payoff_b))

    fractional_kelly = full_kelly * frac
    capped = min(cap, fractional_kelly)
    dd_scale = max(0.0, 1.0 - (dd / dd_limit))
    recommended = capped * dd_scale

    return {
        "payoffRatioB": round(payoff_b, 4),
        "fullKelly": round(full_kelly, 4),
        "fractionalMultiplier": frac,
        "fractionalKelly": round(fractional_kelly, 4),
        "hardCap": cap,
        "cappedKelly": round(capped, 4),
        "currentDrawdownPct": round(dd, 2),
        "maxDrawdownGuardPct": round(dd_limit, 2),
        "drawdownThrottleScale": round(dd_scale, 4),
        "recommendedAllocation": round(recommended, 4),
        "recommendedAllocationPct": round(recommended * 100.0, 2),
        "guardActive": dd > 0.0,
        "haltedByDrawdown": dd >= dd_limit,
    }


def _beta_quantile_approx(alpha: float, beta: float, q: float) -> float:
    """Fast pure-stdlib Beta quantile via Wilson-Hilferty / normal moment + Newton polish?
    Uses deterministic Monte-Carlo-free regularized incomplete beta via continued fraction bisection."""
    # Lentz continued fraction for regularized incomplete beta I_x(a, b)
    def betacf(a: float, b: float, x: float) -> float:
        max_iter = 100
        eps = 1e-10
        fpmin = 1e-30
        qab = a + b
        qap = a + 1.0
        qam = a - 1.0
        c = 1.0
        d = 1.0 - qab * x / qap
        if abs(d) < fpmin:
            d = fpmin
        d = 1.0 / d
        h = d
        for m in range(1, max_iter + 1):
            m2 = 2 * m
            aa = m * (b - m) * x / ((qam + m2) * (a + m2))
            d = 1.0 + aa * d
            if abs(d) < fpmin:
                d = fpmin
            c = 1.0 + aa / c
            if abs(c) < fpmin:
                c = fpmin
            d = 1.0 / d
            h *= d * c
            aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2))
            d = 1.0 + aa * d
            if abs(d) < fpmin:
                d = fpmin
            c = 1.0 + aa / c
            if abs(c) < fpmin:
                c = fpmin
            d = 1.0 / d
            del_val = d * c
            h *= del_val
            if abs(del_val - 1.0) < eps:
                break
        return h

    def betainc(a: float, b: float, x: float) -> float:
        if x <= 0.0:
            return 0.0
        if x >= 1.0:
            return 1.0
        ln_bt = math.lgamma(a + b) - math.lgamma(a) - math.lgamma(b) + a * math.log(x) + b * math.log(1.0 - x)
        bt = math.exp(ln_bt)
        if x < (a + 1.0) / (a + b + 2.0):
            return bt * betacf(a, b, x) / a
        return 1.0 - bt * betacf(b, a, 1.0 - x) / b

    lo, hi = 0.0, 1.0
    for _ in range(42):
        mid = 0.5 * (lo + hi)
        if betainc(alpha, beta, mid) < q:
            lo = mid
        else:
            hi = mid
    return 0.5 * (lo + hi)


def bayesian_win_rate_update(
    wins: int,
    losses: int,
    prior_alpha: float = 2.0,
    prior_beta: float = 2.0,
) -> Dict[str, Any]:
    """
    Beta-Binomial conjugate update of trade win-rate / edge estimate.
    Shows prior mean, evidence counts, posterior mean, and 95% credible interval.
    """
    w = max(0, int(wins))
    l = max(0, int(losses))
    pa = max(0.1, float(prior_alpha))
    pb = max(0.1, float(prior_beta))
    post_a = pa + w
    post_b = pb + l
    prior_mean = pa / (pa + pb)
    post_mean = post_a / (post_a + post_b)
    ci_low = _beta_quantile_approx(post_a, post_b, 0.025)
    ci_high = _beta_quantile_approx(post_a, post_b, 0.975)
    return {
        "priorAlpha": round(pa, 3),
        "priorBeta": round(pb, 3),
        "priorMean": round(prior_mean, 4),
        "evidenceWins": w,
        "evidenceLosses": l,
        "evidenceCount": w + l,
        "posteriorAlpha": round(post_a, 3),
        "posteriorBeta": round(post_b, 3),
        "posteriorMean": round(post_mean, 4),
        "credibleInterval95": [round(ci_low, 4), round(ci_high, 4)],
        "method": "Beta-Binomial Conjugate Update",
    }


def _sigmoid(x: float) -> float:
    xc = max(-30.0, min(30.0, float(x)))
    return 1.0 / (1.0 + math.exp(-xc))


def _logit(p: float) -> float:
    pc = max(1e-6, min(1.0 - 1e-6, float(p)))
    return math.log(pc / (1.0 - pc))


def _fit_platt_scaling(
    probs: List[float],
    labels: List[int],
    l2: float = 0.05,
    steps: int = 350,
    lr: float = 0.15,
) -> Tuple[float, float]:
    """Deterministic L2-regularized Platt scaling: q = sigmoid(a * logit(p) + b)."""
    xs = [_logit(p) for p in probs]
    ys = [float(y) for y in labels]
    n = float(len(xs))
    a = 1.0
    b = 0.0
    for _ in range(steps):
        ga = 0.0
        gb = 0.0
        for x, y in zip(xs, ys):
            err = _sigmoid(a * x + b) - y
            ga += err * x
            gb += err
        # Regularize a toward 1.0 (identity), b toward 0.0 (no bias)
        ga = (ga / n) + l2 * (a - 1.0)
        gb = (gb / n) + l2 * b
        a = max(0.05, min(5.0, a - lr * ga))
        b = max(-4.0, min(4.0, b - lr * gb))
    return a, b


def evaluate_probability_calibration(
    pairs: List[Tuple[float, int]],
    n_bins: int = 5,
    min_samples_shrink: int = 3,
    min_samples_platt: int = 20,
) -> Dict[str, Any]:
    """
    Evaluates predicted probabilities against realized binary outcomes (0/1).
    Computes Brier score, Brier skill score (vs base-rate climatology), log loss,
    reliability bins with Wilson 95% CIs, ECE (Expected Calibration Error), and
    applies Platt scaling ONLY when sample count >= min_samples_platt AND both
    classes exist AND it strictly reduces Brier score.
    """
    clean: List[Tuple[float, int]] = []
    dropped = 0
    for item in pairs or []:
        try:
            p_raw = float(item[0])
            y_raw = int(item[1])
            if not math.isfinite(p_raw) or y_raw not in (0, 1):
                dropped += 1
                continue
            clean.append((max(1e-6, min(1.0 - 1e-6, p_raw)), y_raw))
        except Exception:
            dropped += 1

    n = len(clean)
    bins_n = max(2, min(10, int(n_bins)))
    if n == 0:
        return {
            "sampleCount": 0,
            "droppedCount": dropped,
            "calibrationStatus": "UNCALIBRATED_PRIOR",
            "calibrationApplied": False,
            "isMeasuredProbability": False,
            "note": (
                f"No resolved outcomes logged (need >= {min_samples_shrink} for Bayesian shrinkage, "
                f">= {min_samples_platt} for Platt calibration). Showing uncalibrated prior."
            ),
            "baseRate": None,
            "brierScore": None,
            "brierClimatology": None,
            "brierSkillScore": None,
            "logLoss": None,
            "ece": None,
            "overallWilson95": wilson_confidence_interval(0, 0),
            "reliabilityBins": [],
            "plattParams": None,
            "plattBrierScore": None,
        }

    probs = [p for p, _ in clean]
    labels = [y for _, y in clean]
    wins = sum(labels)
    base_rate = wins / n

    brier = sum((p - y) ** 2 for p, y in clean) / n
    brier_clim = sum((base_rate - y) ** 2 for y in labels) / n
    bss = (1.0 - (brier / brier_clim)) if brier_clim > 1e-12 else 0.0
    log_loss = -sum(
        y * math.log(p) + (1 - y) * math.log(1.0 - p)
        for p, y in clean
    ) / n

    # Equal-width reliability bins over [0, 1]
    bins_out: List[Dict[str, Any]] = []
    ece = 0.0
    for b_idx in range(bins_n):
        lo = b_idx / bins_n
        hi = (b_idx + 1) / bins_n
        bucket = [
            (p, y)
            for p, y in clean
            if (lo <= p < hi) or (b_idx == bins_n - 1 and p == 1.0)
        ]
        cnt = len(bucket)
        if cnt == 0:
            bins_out.append({
                "bin": f"{int(round(lo * 100))}-{int(round(hi * 100))}%",
                "lo": round(lo, 2),
                "hi": round(hi, 2),
                "count": 0,
                "avgPredicted": None,
                "empiricalRate": None,
                "absGap": None,
                "wilson95": None,
            })
            continue
        avg_p = sum(p for p, _ in bucket) / cnt
        b_wins = sum(y for _, y in bucket)
        emp_r = b_wins / cnt
        gap = abs(emp_r - avg_p)
        ece += (cnt / n) * gap
        bins_out.append({
            "bin": f"{int(round(lo * 100))}-{int(round(hi * 100))}%",
            "lo": round(lo, 2),
            "hi": round(hi, 2),
            "count": cnt,
            "avgPredicted": round(avg_p, 4),
            "empiricalRate": round(emp_r, 4),
            "absGap": round(gap, 4),
            "wilson95": wilson_confidence_interval(b_wins, cnt),
        })

    # Calibration gating: Platt scaling only if enough samples + both classes + improves Brier
    has_both = 0 < wins < n
    platt_params = None
    platt_brier = None
    cal_applied = False
    if n < min_samples_shrink:
        status = "UNCALIBRATED_PRIOR"
        note = (
            f"Only {n} resolved outcome(s) (need >= {min_samples_shrink} for shrinkage, "
            f">= {min_samples_platt} for Platt scaling). Prior estimates remain uncalibrated."
        )
    elif n < min_samples_platt or not has_both:
        status = "BAYESIAN_SHRUNK"
        note = (
            f"{n} resolved outcome(s) available (Platt calibration requires >= {min_samples_platt} "
            "with both wins and losses). Using conservative Bayesian shrinkage only."
        )
    else:
        a, b = _fit_platt_scaling(probs, labels)
        cal_probs = [_sigmoid(a * _logit(p) + b) for p in probs]
        platt_brier = sum((cp - y) ** 2 for cp, y in zip(cal_probs, labels)) / n
        platt_params = {"a": round(a, 4), "b": round(b, 4), "method": "L2-Regularized Platt Scaling"}
        if platt_brier + 1e-6 < brier:
            status = "PLATT_CALIBRATED"
            cal_applied = True
            note = (
                f"Platt scaling active on {n} resolved outcomes "
                f"(Brier {brier:.4f} -> {platt_brier:.4f}). Re-evaluate out-of-sample regularly."
            )
        else:
            status = "EMPIRICAL_UNIMPROVED_FALLBACK"
            note = (
                f"Platt scaling evaluated on {n} outcomes but did not improve Brier "
                f"({brier:.4f} vs {platt_brier:.4f}); retaining unscaled Bayesian-shrunk probabilities."
            )

    return {
        "sampleCount": n,
        "droppedCount": dropped,
        "wins": wins,
        "losses": n - wins,
        "calibrationStatus": status,
        "calibrationApplied": cal_applied,
        "isMeasuredProbability": n >= min_samples_shrink,
        "note": note,
        "baseRate": round(base_rate, 4),
        "brierScore": round(brier, 4),
        "brierClimatology": round(brier_clim, 4),
        "brierSkillScore": round(bss, 4),
        "logLoss": round(log_loss, 4),
        "ece": round(ece, 4),
        "overallWilson95": wilson_confidence_interval(wins, n),
        "reliabilityBins": bins_out,
        "plattParams": platt_params,
        "plattBrierScore": round(platt_brier, 4) if platt_brier is not None else None,
        "minSamplesShrink": min_samples_shrink,
        "minSamplesPlatt": min_samples_platt,
    }


def apply_platt_prob(raw_prob: float, platt_params: Optional[Dict[str, Any]]) -> float:
    """Applies fitted Platt scaling parameters to a raw probability in [0, 1]."""
    p = max(1e-6, min(1.0 - 1e-6, float(raw_prob)))
    if not platt_params or "a" not in platt_params or "b" not in platt_params:
        return round(p, 4)
    return round(_sigmoid(float(platt_params["a"]) * _logit(p) + float(platt_params["b"])), 4)


def bayesian_return_update(
    returns: List[float],
    prior_mean: float = 0.0,
    prior_std: float = 0.02,
) -> Dict[str, Any]:
    """
    Normal-Normal conjugate Bayesian update for mean per-trade return (decimal units, e.g. 0.02 = 2%).
    Explicitly states prior mean/std, sample evidence, shrinkage weight, posterior mean/std, and 95% CI.
    """
    clean = [float(r) for r in (returns or []) if r is not None and math.isfinite(float(r))]
    n = len(clean)
    mu0 = float(prior_mean)
    sd0 = max(1e-4, float(prior_std))
    tau0 = 1.0 / (sd0 * sd0)

    if n == 0:
        return {
            "priorMean": round(mu0, 6),
            "priorStd": round(sd0, 6),
            "evidenceCount": 0,
            "sampleMean": None,
            "sampleStd": None,
            "posteriorMean": round(mu0, 6),
            "posteriorStd": round(sd0, 6),
            "credibleInterval95": [round(mu0 - 1.959964 * sd0, 6), round(mu0 + 1.959964 * sd0, 6)],
            "shrinkageWeight": 0.0,
            "method": "Normal-Normal Conjugate Update (decimal returns)",
        }

    samp_mean = sum(clean) / n
    if n >= 2:
        samp_var = sum((x - samp_mean) ** 2 for x in clean) / (n - 1)
        # Prevent degenerate zero-variance samples from implying infinite precision
        samp_std = math.sqrt(max(samp_var, (0.25 * sd0) ** 2))
    else:
        samp_std = sd0

    tau_obs = 1.0 / (samp_std * samp_std)
    tau_post = tau0 + n * tau_obs
    post_mean = (tau0 * mu0 + n * tau_obs * samp_mean) / tau_post
    post_std = math.sqrt(1.0 / tau_post)
    shrink_w = (n * tau_obs) / tau_post

    return {
        "priorMean": round(mu0, 6),
        "priorStd": round(sd0, 6),
        "evidenceCount": n,
        "sampleMean": round(samp_mean, 6),
        "sampleStd": round(samp_std, 6),
        "posteriorMean": round(post_mean, 6),
        "posteriorStd": round(post_std, 6),
        "credibleInterval95": [
            round(post_mean - 1.959964 * post_std, 6),
            round(post_mean + 1.959964 * post_std, 6),
        ],
        "shrinkageWeight": round(shrink_w, 4),
        "method": "Normal-Normal Conjugate Update (decimal returns)",
    }


def hierarchical_bayesian_posteriors(
    outcomes: List[Dict[str, Any]],
    prior_alpha: float = 2.0,
    prior_beta: float = 2.0,
    group_prior_strength: float = 6.0,
) -> Dict[str, Any]:
    """
    Computes deduplicated global, setup-specific, and regime-specific Beta-Binomial posteriors.
    Small setup/regime buckets shrink toward the global posterior mean (or Beta(2,2) prior when empty).
    Each outcome dict may contain: id, is_win/isWin, return_dec/returnPct, setup, regime.
    """
    seen_ids = set()
    deduped: List[Dict[str, Any]] = []
    duplicates_skipped = 0
    for idx, rec in enumerate(outcomes or []):
        oid = str(rec.get("id") or f"{rec.get('ticker','')}|{rec.get('timestamp','')}|{rec.get('setup','')}|{rec.get('pnl','')}|{idx}")
        if oid in seen_ids:
            duplicates_skipped += 1
            continue
        seen_ids.add(oid)
        deduped.append(rec)

    g_wins = sum(1 for r in deduped if bool(r.get("is_win") if "is_win" in r else r.get("isWin")))
    g_losses = len(deduped) - g_wins
    global_post = bayesian_win_rate_update(g_wins, g_losses, prior_alpha=prior_alpha, prior_beta=prior_beta)

    # Hierarchical group prior anchored to global posterior mean with modest strength
    gp_strength = max(1.0, float(group_prior_strength))
    g_alpha = global_post["posteriorMean"] * gp_strength
    g_beta = (1.0 - global_post["posteriorMean"]) * gp_strength

    by_setup: Dict[str, List[Dict[str, Any]]] = {}
    by_regime: Dict[str, List[Dict[str, Any]]] = {}
    returns_dec: List[float] = []
    for r in deduped:
        by_setup.setdefault(str(r.get("setup") or "UNKNOWN").upper(), []).append(r)
        by_regime.setdefault(str(r.get("regime") or "UNKNOWN").upper(), []).append(r)
        if r.get("return_dec") is not None:
            try:
                rv = float(r["return_dec"])
                if math.isfinite(rv):
                    returns_dec.append(rv)
            except (TypeError, ValueError):
                pass
        elif r.get("returnPct") is not None:
            try:
                rv = float(r["returnPct"]) / 100.0
                if math.isfinite(rv):
                    returns_dec.append(rv)
            except (TypeError, ValueError):
                pass

    def _agg_groups(groups: Dict[str, List[Dict[str, Any]]]) -> Dict[str, Any]:
        out = {}
        for k in sorted(groups.keys()):
            items = groups[k]
            w = sum(1 for r in items if bool(r.get("is_win") if "is_win" in r else r.get("isWin")))
            l = len(items) - w
            out[k] = bayesian_win_rate_update(w, l, prior_alpha=g_alpha, prior_beta=g_beta)
        return out

    return {
        "globalWinRate": global_post,
        "globalReturnDec": bayesian_return_update(returns_dec, prior_mean=0.0, prior_std=0.02),
        "bySetup": _agg_groups(by_setup),
        "byRegime": _agg_groups(by_regime),
        "uniqueOutcomes": len(deduped),
        "duplicatesSkipped": duplicates_skipped,
        "priorDocumentation": {
            "globalWinRatePrior": f"Beta({prior_alpha}, {prior_beta}) — weakly informative mean {prior_alpha/(prior_alpha+prior_beta):.2f}",
            "groupPriorStrength": f"{gp_strength} pseudo-observations shrunk toward global posterior mean",
            "returnPrior": "Normal(mu=0.0, sigma=0.02) decimal return per trade (skeptical zero-edge prior)",
        },
    }


def _run_mc_paths(
    s0: float,
    drift: float,
    vol: float,
    n_days: int,
    n_paths: int,
    seed: int,
    use_antithetic: bool = True,
    jump_lambda: float = 0.0,
    jump_mean: float = -0.015,
    jump_std: float = 0.04,
) -> List[float]:
    dt_step = 1.0 / 252.0
    # Merton compensator ensures expected drift remains consistent with jump intensity
    lam = max(0.0, float(jump_lambda))
    k_comp = math.exp(jump_mean + 0.5 * jump_std * jump_std) - 1.0 if lam > 0 else 0.0
    mu_dt = (drift - lam * k_comp - 0.5 * vol * vol) * dt_step
    sig_dt = vol * math.sqrt(dt_step)
    p_jump_step = min(0.5, lam * dt_step)

    rng = random.Random(int(seed))
    terminals: List[float] = []

    if use_antithetic:
        pairs_count = (n_paths + 1) // 2
        for _ in range(pairs_count):
            p_pos = s0
            p_neg = s0
            for _ in range(n_days):
                z = rng.gauss(0.0, 1.0)
                j_pos = 0.0
                j_neg = 0.0
                if p_jump_step > 0.0:
                    if rng.random() < p_jump_step:
                        j_pos = rng.gauss(jump_mean, jump_std)
                    if rng.random() < p_jump_step:
                        j_neg = rng.gauss(jump_mean, jump_std)
                p_pos *= math.exp(mu_dt + sig_dt * z + j_pos)
                p_neg *= math.exp(mu_dt - sig_dt * z + j_neg)
            terminals.append(p_pos)
            if len(terminals) < n_paths:
                terminals.append(p_neg)
    else:
        for _ in range(n_paths):
            price = s0
            for _ in range(n_days):
                z = rng.gauss(0.0, 1.0)
                j = rng.gauss(jump_mean, jump_std) if (p_jump_step > 0.0 and rng.random() < p_jump_step) else 0.0
                price *= math.exp(mu_dt + sig_dt * z + j)
            terminals.append(price)

    return terminals


def seeded_monte_carlo_summary(
    spot: float,
    annual_drift: float,
    annual_vol: float,
    days: int = 30,
    paths: int = 1000,
    seed: int = 42,
    use_antithetic: bool = True,
    jump_lambda: float = 0.0,
    jump_mean: float = -0.015,
    jump_std: float = 0.04,
    include_sensitivity: bool = True,
) -> Dict[str, Any]:
    """
    Reproducible seeded GBM / Merton jump-diffusion Monte Carlo simulation with optional
    antithetic variates variance reduction. Rejects NaN/Inf/non-positive spot prices.
    Reports p5/p25/p50/p75/p95, probability of loss, Expected Shortfall (CVaR 95%),
    Monte Carlo standard error / convergence estimate, and vol/drift sensitivity.
    Explicitly labelled SIMULATION.
    """
    try:
        s0 = float(spot)
        drift_in = float(annual_drift)
        vol_in = float(annual_vol)
    except (TypeError, ValueError) as exc:
        raise ValueError("Monte Carlo inputs must be finite numeric values.") from exc

    if not math.isfinite(s0) or s0 <= 0.0:
        raise ValueError(f"Monte Carlo spot price must be finite and > 0, got {spot!r}")
    if not math.isfinite(drift_in):
        raise ValueError(f"Monte Carlo annual_drift must be finite, got {annual_drift!r}")
    if not math.isfinite(vol_in) or vol_in <= 0.0:
        raise ValueError(f"Monte Carlo annual_vol must be finite and > 0, got {annual_vol!r}")

    n_days = max(1, min(365, int(days)))
    n_paths = max(100, min(10000, int(paths)))
    vol = max(0.01, min(2.5, vol_in))
    drift = max(-0.8, min(0.8, drift_in))

    terminals = _run_mc_paths(
        s0=s0,
        drift=drift,
        vol=vol,
        n_days=n_days,
        n_paths=n_paths,
        seed=seed,
        use_antithetic=use_antithetic,
        jump_lambda=jump_lambda,
        jump_mean=jump_mean,
        jump_std=jump_std,
    )
    terminals.sort()

    mean_term = sum(terminals) / n_paths
    var_term = sum((x - mean_term) ** 2 for x in terminals) / max(1, n_paths - 1)
    sd_term = math.sqrt(max(0.0, var_term))
    se_mean = sd_term / math.sqrt(n_paths)
    # Asymptotic standard error of the median ≈ 1.2533 * SE(mean)
    se_median = 1.253314 * se_mean

    p5 = _percentile(terminals, 0.05)
    p25 = _percentile(terminals, 0.25)
    p50 = _percentile(terminals, 0.50)
    p75 = _percentile(terminals, 0.75)
    p95 = _percentile(terminals, 0.95)

    returns = [(x - s0) / s0 for x in terminals]
    tail_cut = max(1, int(math.floor(n_paths * 0.05)))
    tail_prices = terminals[:tail_cut]
    es95_price = sum(tail_prices) / len(tail_prices)
    es95_loss_pct = max(0.0, ((s0 - es95_price) / s0) * 100.0)
    var95_loss_pct = max(0.0, ((s0 - p5) / s0) * 100.0)

    prob_above = sum(1 for x in terminals if x > s0) / n_paths
    prob_loss = sum(1 for x in terminals if x < s0) / n_paths
    prob_up10 = sum(1 for x in terminals if x >= s0 * 1.10) / n_paths
    prob_dn10 = sum(1 for x in terminals if x <= s0 * 0.90) / n_paths

    sensitivity: List[Dict[str, Any]] = []
    if include_sensitivity:
        sens_paths = min(500, n_paths)
        scenarios = [
            ("Vol -25%", drift, max(0.01, vol * 0.75)),
            ("Base", drift, vol),
            ("Vol +25%", drift, min(2.5, vol * 1.25)),
            ("Drift -5%", max(-0.8, drift - 0.05), vol),
            ("Drift +5%", min(0.8, drift + 0.05), vol),
        ]
        for label, d_sc, v_sc in scenarios:
            sc_terms = sorted(_run_mc_paths(
                s0=s0, drift=d_sc, vol=v_sc, n_days=n_days, n_paths=sens_paths,
                seed=seed, use_antithetic=use_antithetic,
                jump_lambda=jump_lambda, jump_mean=jump_mean, jump_std=jump_std,
            ))
            sc_p5 = _percentile(sc_terms, 0.05)
            sc_p50 = _percentile(sc_terms, 0.50)
            sc_p95 = _percentile(sc_terms, 0.95)
            sensitivity.append({
                "scenario": label,
                "annualDriftPct": round(d_sc * 100.0, 2),
                "annualVolPct": round(v_sc * 100.0, 2),
                "p5": round(sc_p5, 2),
                "p50": round(sc_p50, 2),
                "p95": round(sc_p95, 2),
                "probLoss": round(sum(1 for x in sc_terms if x < s0) / sens_paths, 4),
            })

    return {
        "dataMode": "SIMULATION",
        "seed": int(seed),
        "paths": n_paths,
        "horizonDays": n_days,
        "spot": round(s0, 4),
        "varianceReduction": "Antithetic Variates" if use_antithetic else "Standard i.i.d.",
        "assumptions": {
            "annualDriftPct": round(drift * 100.0, 2),
            "annualVolPct": round(vol * 100.0, 2),
            "jumpLambdaPerYear": round(max(0.0, float(jump_lambda)), 3),
            "jumpMeanPct": round(jump_mean * 100.0, 2) if jump_lambda > 0 else 0.0,
            "jumpStdPct": round(jump_std * 100.0, 2) if jump_lambda > 0 else 0.0,
            "model": (
                "Merton Jump-Diffusion (antithetic fat-tail)"
                if jump_lambda > 0
                else "Geometric Brownian Motion (constant drift/vol, log-normal returns)"
            ),
        },
        "convergence": {
            "meanPrice": round(mean_term, 4),
            "mcStdErrorMean": round(se_mean, 4),
            "mcStdErrorMedian": round(se_median, 4),
            "relativeStdErrorPct": round((se_mean / max(1e-6, mean_term)) * 100.0, 4),
            "converged": (se_mean / max(1e-6, mean_term)) < 0.02,
        },
        "percentiles": {
            "p5": round(p5, 4),
            "p25": round(p25, 4),
            "p50": round(p50, 4),
            "p75": round(p75, 4),
            "p95": round(p95, 4),
        },
        "median": round(p50, 4),
        "var95LossPct": round(var95_loss_pct, 2),
        "expectedShortfall95Price": round(es95_price, 4),
        "expectedShortfall95LossPct": round(es95_loss_pct, 2),
        "probAboveSpot": round(prob_above, 4),
        "probLoss": round(prob_loss, 4),
        "probGain10Pct": round(prob_up10, 4),
        "probLoss10Pct": round(prob_dn10, 4),
        "meanReturnPct": round((sum(returns) / n_paths) * 100.0, 2),
        "sensitivity": sensitivity,
        "disclaimer": "Probabilistic SIMULATION output only — never live market data, not a guarantee or financial advice.",
    }


# ---------------------------------------------------------------------------
# 4. OHLCV Series Validation & Centralized Pre-Trade Risk Gate
# ---------------------------------------------------------------------------

def validate_ohlcv_series(
    bars: List[Dict[str, Any]],
    symbol: str,
    max_age_days: float = 5.0,
    now_utc: Optional[dt.datetime] = None,
    adjusted_note: str = "SPLIT_DIV_ADJUSTED_WHERE_PROVIDED",
) -> Dict[str, Any]:
    """
    Validates ticker format, finite positive OHLC, high>=max(o,c)/low<=min(o,c),
    strict ascending monotonic timestamps, duplicate dates, future/look-ahead dates,
    isolated extreme outliers (>8 sigma), and staleness.
    """
    import re

    sym = str(symbol or "").strip().upper()
    errors: List[str] = []
    warnings: List[str] = []
    if not sym or not re.match(r"^[A-Z0-9][A-Z0-9.\-^=]{0,11}$", sym):
        errors.append(f"Invalid ticker symbol: {symbol!r}")
        return {
            "valid": False,
            "status": "INVALID",
            "provenance": "UNAVAILABLE",
            "ticker": sym,
            "errors": errors,
            "warnings": warnings,
            "stats": {"inputCount": len(bars or []), "validCount": 0},
            "cleanedBars": [],
            "adjustedNote": adjusted_note,
        }

    if not bars:
        errors.append("Empty OHLCV series")
        return {
            "valid": False,
            "status": "INVALID",
            "provenance": "UNAVAILABLE",
            "ticker": sym,
            "errors": errors,
            "warnings": warnings,
            "stats": {"inputCount": 0, "validCount": 0},
            "cleanedBars": [],
            "adjustedNote": adjusted_note,
        }

    ref_now = now_utc or dt.datetime.now(dt.timezone.utc)
    max_allowed_dt = ref_now + dt.timedelta(minutes=10)

    seen_dates = set()
    prev_date: Optional[str] = None
    duplicate_count = 0
    out_of_order_count = 0
    future_count = 0
    bad_ohlc_count = 0
    invalid_price_count = 0
    cleaned: List[Dict[str, Any]] = []

    for b in bars:
        d_raw = str(b.get("date") or "").strip()[:10]
        try:
            d_obj = dt.datetime.strptime(d_raw, "%Y-%m-%d").replace(tzinfo=dt.timezone.utc)
        except Exception:
            invalid_price_count += 1
            continue

        if d_obj > max_allowed_dt:
            future_count += 1
            continue

        if d_raw in seen_dates:
            duplicate_count += 1
            continue

        if prev_date is not None and d_raw < prev_date:
            out_of_order_count += 1

        try:
            o = float(b.get("open", b.get("close")))
            h = float(b.get("high", b.get("close")))
            l = float(b.get("low", b.get("close")))
            c = float(b.get("close"))
            v = float(b.get("volume", 0) or 0)
        except (TypeError, ValueError):
            invalid_price_count += 1
            continue

        if not all(math.isfinite(x) and x > 0.0 for x in (o, h, l, c)):
            invalid_price_count += 1
            continue
        if not math.isfinite(v) or v < 0.0:
            v = 0.0

        if h < max(o, c) - 1e-6 or l > min(o, c) + 1e-6 or h < l:
            bad_ohlc_count += 1
            h = max(h, o, c)
            l = min(l, o, c)

        seen_dates.add(d_raw)
        prev_date = d_raw
        cleaned.append({
            "date": d_raw,
            "open": o,
            "high": h,
            "low": l,
            "close": c,
            "adj_close": float(b.get("adj_close")) if is_valid_positive_price(b.get("adj_close")) else c,
            "volume": int(v),
        })

    if duplicate_count > 0:
        warnings.append(f"Dropped {duplicate_count} duplicate bar timestamp(s)")
    if future_count > 0:
        errors.append(f"Rejected {future_count} future/look-ahead bar timestamp(s)")
    if out_of_order_count > 0:
        errors.append(f"Detected {out_of_order_count} out-of-order bar timestamp(s) (non-monotonic)")
    if bad_ohlc_count > 0:
        warnings.append(f"Repaired {bad_ohlc_count} bar(s) with inconsistent high/low bounds")
    if invalid_price_count > 0:
        warnings.append(f"Dropped {invalid_price_count} bar(s) with NaN/Inf/non-positive price or bad date")

    cleaned.sort(key=lambda x: x["date"])

    # Outlier spike check on log returns (MAD > 8 sigma & > 35% jump)
    outlier_count = 0
    if len(cleaned) >= 10:
        lrs = [math.log(cleaned[i]["close"] / cleaned[i - 1]["close"]) for i in range(1, len(cleaned))]
        med = statistics.median(lrs)
        mad = statistics.median([abs(x - med) for x in lrs])
        sigma_rob = max(1.4826 * mad, 0.005)
        for lr in lrs:
            if abs(lr - med) / sigma_rob > 8.0 and abs(lr) > 0.35:
                outlier_count += 1
        if outlier_count > 0:
            warnings.append(f"Flagged {outlier_count} extreme return outlier(s) (>8σ & >35% move — verify splits/events)")

    if not cleaned:
        errors.append("No valid OHLCV bars remained after validation")
        return {
            "valid": False,
            "status": "INVALID",
            "provenance": "UNAVAILABLE",
            "ticker": sym,
            "errors": errors,
            "warnings": warnings,
            "stats": {
                "inputCount": len(bars),
                "validCount": 0,
                "duplicateCount": duplicate_count,
                "outOfOrderCount": out_of_order_count,
                "futureCount": future_count,
                "badOhlcCount": bad_ohlc_count,
                "invalidPriceCount": invalid_price_count,
                "outlierCount": outlier_count,
            },
            "cleanedBars": [],
            "adjustedNote": adjusted_note,
        }

    last_dt = dt.datetime.strptime(cleaned[-1]["date"], "%Y-%m-%d").replace(tzinfo=dt.timezone.utc)
    days_old = max(0.0, (ref_now - last_dt).total_seconds() / 86400.0)
    is_stale = days_old > float(max_age_days)
    if is_stale:
        warnings.append(f"Latest bar ({cleaned[-1]['date']}) is {days_old:.1f} days old (> {max_age_days}d threshold)")

    has_fatal = bool(errors)
    status = "INVALID" if has_fatal else ("STALE" if is_stale else "OK")
    provenance = "UNAVAILABLE" if has_fatal else ("STALE" if is_stale else "BACKTEST")

    return {
        "valid": not has_fatal,
        "status": status,
        "provenance": provenance,
        "ticker": sym,
        "errors": errors,
        "warnings": warnings,
        "stats": {
            "inputCount": len(bars),
            "validCount": len(cleaned),
            "duplicateCount": duplicate_count,
            "outOfOrderCount": out_of_order_count,
            "futureCount": future_count,
            "badOhlcCount": bad_ohlc_count,
            "invalidPriceCount": invalid_price_count,
            "outlierCount": outlier_count,
            "daysSinceLastBar": round(days_old, 2),
            "isStale": is_stale,
        },
        "cleanedBars": cleaned,
        "adjustedNote": adjusted_note,
    }


def normalize_fraction_or_pct(value: float, name: str = "value") -> float:
    """
    Ensures explicit unit consistency: converts percent values (>1.0, e.g. 15.0 -> 0.15)
    only when clearly in [1, 100]; rejects NaN/Inf/negative values.
    """
    f = float(value)
    if not math.isfinite(f) or f < 0.0:
        raise ValueError(f"{name} must be finite and >= 0, got {value!r}")
    if f > 1.0:
        if f > 100.0:
            raise ValueError(f"{name} exceeds 100%: {value!r}")
        return f / 100.0
    return f


def evaluate_pre_trade_risk(
    *,
    equity: float,
    cash: float,
    price: float,
    signal_strength: float = 1.0,
    win_prob: float = 0.52,
    avg_win: float = 0.03,
    avg_loss: float = 0.02,
    max_position_dec: float = 0.15,
    current_drawdown_pct: float = 0.0,
    max_drawdown_guard_pct: float = 15.0,
    daily_drawdown_pct: float = 0.0,
    daily_loss_limit_pct: float = 3.0,
    kill_switch_active: bool = False,
    data_is_stale: bool = False,
    data_is_available: bool = True,
    spread_pct: float = 0.0,
    max_spread_pct: float = 0.75,
    realized_annual_vol: float = 0.25,
    target_annual_vol: float = 0.25,
    existing_sector_positions: int = 0,
    max_positions_per_sector: int = 2,
    existing_gross_exposure_dec: float = 0.0,
    max_gross_exposure_dec: float = 1.0,
    max_pair_correlation: float = 0.0,
    max_correlation_limit: float = 0.85,
    in_cooldown: bool = False,
    duplicate_position: bool = False,
    kelly_fraction: float = 0.25,
) -> Dict[str, Any]:
    """
    Centralized deterministic pre-trade risk gate enforcing consistent units:
      - *_dec: decimal fractions in [0, 1] (e.g., 0.15 = 15%)
      - *_pct: percentages in [0, 100] (e.g., 3.0 = 3%, 0.75 = 0.75%)
    Returns ALLOW, DOWNSIZE, or REJECT with explicit gate-by-gate audit reasons.
    """
    reasons: List[str] = []
    gates: List[Dict[str, Any]] = []

    def add_gate(name: str, passed: bool, detail: str):
        gates.append({"gate": name, "passed": bool(passed), "detail": detail})
        if not passed:
            reasons.append(f"{name}: {detail}")

    eq = float(equity) if math.isfinite(equity) else 0.0
    csh = float(cash) if math.isfinite(cash) else 0.0
    px = float(price) if math.isfinite(price) else 0.0

    # Hard rejection gates
    add_gate("KILL_SWITCH", not kill_switch_active, "Daily loss kill switch active" if kill_switch_active else "OK")
    add_gate("DATA_AVAILABLE", data_is_available and px > 0.0, "Price/bar data unavailable or non-positive" if (not data_is_available or px <= 0.0) else "OK")
    add_gate("DATA_FRESH", not data_is_stale, "Underlying market data is stale" if data_is_stale else "OK")
    add_gate("DAILY_LOSS_LIMIT", daily_drawdown_pct < daily_loss_limit_pct, f"Daily DD {daily_drawdown_pct:.2f}% >= limit {daily_loss_limit_pct:.2f}%" if daily_drawdown_pct >= daily_loss_limit_pct else f"DD {daily_drawdown_pct:.2f}% < {daily_loss_limit_pct:.2f}%")
    add_gate("SPREAD_LIQUIDITY", spread_pct <= max_spread_pct, f"Spread {spread_pct:.2f}% > max {max_spread_pct:.2f}%" if spread_pct > max_spread_pct else f"Spread {spread_pct:.2f}% OK")
    add_gate("NO_DUPLICATE", not duplicate_position, "Open position already exists for symbol" if duplicate_position else "OK")
    add_gate("COOLDOWN", not in_cooldown, "Symbol in post-order cooldown window" if in_cooldown else "OK")
    add_gate("SECTOR_CAP", existing_sector_positions < max_positions_per_sector, f"Sector holds {existing_sector_positions}/{max_positions_per_sector}" if existing_sector_positions >= max_positions_per_sector else f"{existing_sector_positions}/{max_positions_per_sector}")
    add_gate("CORRELATION_CAP", max_pair_correlation <= max_correlation_limit, f"Correlation {max_pair_correlation:.2f} > limit {max_correlation_limit:.2f}" if max_pair_correlation > max_correlation_limit else f"Corr {max_pair_correlation:.2f} OK")
    add_gate("CAPITAL_OK", eq > 0.0 and csh >= px, "Insufficient cash or equity" if (eq <= 0.0 or csh < px) else "OK")

    hard_failed = any(not g["passed"] for g in gates)
    if hard_failed:
        return {
            "allowed": False,
            "action": "REJECT",
            "recommendedQty": 0,
            "rawQty": 0,
            "targetAllocationDec": 0.0,
            "targetAllocationPct": 0.0,
            "reasons": reasons,
            "gates": gates,
        }

    # Sizing: fractional Kelly capped by max_position_dec, drawdown guard, volatility target, gross cap
    kelly_info = capped_kelly_sizing(
        win_prob=win_prob,
        avg_win=avg_win,
        avg_loss=avg_loss,
        fractional=kelly_fraction,
        hard_cap=max_position_dec,
        current_drawdown_pct=current_drawdown_pct,
        max_drawdown_guard_pct=max_drawdown_guard_pct,
    )
    if kelly_info["haltedByDrawdown"]:
        add_gate("DRAWDOWN_GUARD", False, f"Drawdown {current_drawdown_pct:.2f}% >= guard {max_drawdown_guard_pct:.2f}%")
        return {
            "allowed": False,
            "action": "REJECT",
            "recommendedQty": 0,
            "rawQty": 0,
            "targetAllocationDec": 0.0,
            "targetAllocationPct": 0.0,
            "reasons": reasons,
            "gates": gates,
            "kelly": kelly_info,
        }

    base_alloc = max(0.0, kelly_info["recommendedAllocation"]) * max(0.25, min(1.0, float(signal_strength)))
    raw_alloc = min(max_position_dec, base_alloc if base_alloc > 0 else 0.0)
    downsize_reasons: List[str] = []

    if raw_alloc <= 0.0:
        add_gate("POSITIVE_EDGE", False, "Non-positive Kelly expectancy edge (f* = 0)")
        return {
            "allowed": False,
            "action": "REJECT",
            "recommendedQty": 0,
            "rawQty": 0,
            "targetAllocationDec": 0.0,
            "targetAllocationPct": 0.0,
            "reasons": reasons,
            "gates": gates,
            "kelly": kelly_info,
        }

    # Volatility targeting: only scales DOWN when realized vol exceeds target vol
    vol_scale = 1.0
    if realized_annual_vol > target_annual_vol and target_annual_vol > 0.0:
        vol_scale = max(0.2, min(1.0, target_annual_vol / realized_annual_vol))
        downsize_reasons.append(f"Vol-targeted to {vol_scale:.2f}x (realized {realized_annual_vol*100:.1f}% > target {target_annual_vol*100:.1f}%)")

    if kelly_info["guardActive"]:
        downsize_reasons.append(f"Drawdown throttle {kelly_info['drawdownThrottleScale']:.2f}x (DD {current_drawdown_pct:.1f}%)")

    gross_headroom = max(0.0, max_gross_exposure_dec - existing_gross_exposure_dec)
    if gross_headroom <= 0.0:
        add_gate("GROSS_EXPOSURE", False, f"Gross exposure {existing_gross_exposure_dec*100:.1f}% >= cap {max_gross_exposure_dec*100:.1f}%")
        return {
            "allowed": False,
            "action": "REJECT",
            "recommendedQty": 0,
            "rawQty": 0,
            "targetAllocationDec": 0.0,
            "targetAllocationPct": 0.0,
            "reasons": reasons,
            "gates": gates,
            "kelly": kelly_info,
        }

    final_alloc = min(max_position_dec, gross_headroom, raw_alloc * vol_scale)
    if final_alloc + 1e-6 < raw_alloc:
        downsize_reasons.append(f"Capped at {final_alloc*100:.2f}% by vol/gross exposure limits")

    raw_qty = int(math.floor(min(eq * raw_alloc, csh * 0.98) / px))
    rec_qty = int(math.floor(min(eq * final_alloc, csh * 0.98) / px))

    if rec_qty <= 0:
        add_gate("MIN_QTY", False, "Risk-adjusted notional below 1 share price")
        return {
            "allowed": False,
            "action": "REJECT",
            "recommendedQty": 0,
            "rawQty": raw_qty,
            "targetAllocationDec": round(final_alloc, 4),
            "targetAllocationPct": round(final_alloc * 100.0, 2),
            "reasons": reasons,
            "gates": gates,
            "kelly": kelly_info,
        }

    action = "DOWNSIZE" if downsize_reasons else "ALLOW"
    return {
        "allowed": True,
        "action": action,
        "recommendedQty": rec_qty,
        "rawQty": raw_qty,
        "targetAllocationDec": round(final_alloc, 4),
        "targetAllocationPct": round(final_alloc * 100.0, 2),
        "volTargetScale": round(vol_scale, 4),
        "reasons": downsize_reasons,
        "gates": gates,
        "kelly": kelly_info,
    }


# ---------------------------------------------------------------------------
# 5. Deterministic Self-Checks (Exposed to In-App Validation Checklist)
# ---------------------------------------------------------------------------

def run_validation_self_checks() -> Dict[str, Any]:
    checks: List[Dict[str, Any]] = []

    def add_check(check_id: str, name: str, category: str, passed: bool, expected: str, actual: str):
        checks.append({
            "id": check_id,
            "name": name,
            "category": category,
            "passed": bool(passed),
            "expected": expected,
            "actual": actual,
        })

    # 1. Expected Value hand-computed check
    ev = expected_value_metrics(0.60, 200.0, 100.0)
    add_check(
        "ev_hand_calc",
        "Expected Value (p=60%, W=200, L=100)",
        "Probability Math",
        abs(ev["expectedValue"] - 80.0) < 1e-6 and abs(ev["breakevenWinProb"] - 0.3333) < 1e-3,
        "EV=80.0, BE=0.3333",
        f"EV={ev['expectedValue']}, BE={ev['breakevenWinProb']}",
    )

    # 2. Wilson 95% CI check
    wi = wilson_confidence_interval(60, 100)
    add_check(
        "wilson_ci",
        "Wilson 95% Win-Rate Confidence Interval (60/100)",
        "Probability Math",
        0.49 <= wi["ciLow"] <= 0.51 and 0.68 <= wi["ciHigh"] <= 0.70,
        "CI in [0.49-0.51, 0.68-0.70]",
        f"[{wi['ciLow']}, {wi['ciHigh']}]",
    )

    # 3. Sharpe ratio sanity
    sample_rets = [0.002, 0.001, 0.003, -0.0005, 0.0015, 0.0025] * 20
    sr = sharpe_ratio_summary(sample_rets, annual_rf=0.04, periods_per_year=252)
    add_check(
        "sharpe_assumptions",
        "Sharpe Ratio States Risk-Free Rate & Period",
        "Risk Math",
        sr["sharpe"] > 0 and sr["riskFreeRatePct"] == 4.0 and sr["periodsPerYear"] == 252,
        "Sharpe>0, Rf=4.0%, PPY=252",
        f"Sharpe={sr['sharpe']}, Rf={sr['riskFreeRatePct']}%, PPY={sr['periodsPerYear']}",
    )

    # 4. VaR Historical & Parametric ordering
    ret_series = [-0.05, -0.03, -0.02, -0.015, -0.01, -0.005, 0.0, 0.005, 0.01, 0.015, 0.02, 0.03] * 10
    v95 = var_summary(ret_series, 100_000.0, 0.95, 1)
    v99 = var_summary(ret_series, 100_000.0, 0.99, 1)
    add_check(
        "var_dual_method",
        "VaR Dual Method (Historical + Parametric, 99% >= 95%)",
        "Risk Math",
        v95["historicalVarDollar"] > 0 and v95["parametricVarDollar"] > 0 and v99["historicalVarDollar"] >= v95["historicalVarDollar"],
        "Both > 0 and VaR99 >= VaR95",
        f"Hist95=${v95['historicalVarDollar']}, Param95=${v95['parametricVarDollar']}, Hist99=${v99['historicalVarDollar']}",
    )

    # 5. Capped Kelly + drawdown guard
    k_normal = capped_kelly_sizing(0.60, 200.0, 100.0, fractional=0.25, hard_cap=0.20, current_drawdown_pct=0.0, max_drawdown_guard_pct=15.0)
    k_dd = capped_kelly_sizing(0.60, 200.0, 100.0, fractional=0.25, hard_cap=0.20, current_drawdown_pct=15.0, max_drawdown_guard_pct=15.0)
    add_check(
        "kelly_cap_dd_guard",
        "Capped Fractional Kelly & Drawdown Guard",
        "Risk Math",
        abs(k_normal["fullKelly"] - 0.40) < 1e-4 and abs(k_normal["recommendedAllocation"] - 0.10) < 1e-4 and k_dd["recommendedAllocation"] == 0.0 and k_dd["haltedByDrawdown"],
        "Full=0.40, 0.25x=0.10, Halted@15%DD=0.0",
        f"Full={k_normal['fullKelly']}, Rec={k_normal['recommendedAllocation']}, DD15={k_dd['recommendedAllocation']}",
    )

    # 6. Bayesian Beta-Binomial update
    by = bayesian_win_rate_update(wins=6, losses=4, prior_alpha=2.0, prior_beta=2.0)
    add_check(
        "bayesian_update",
        "Bayesian Beta-Binomial Win-Rate Update",
        "Probability Math",
        abs(by["priorMean"] - 0.5) < 1e-4 and abs(by["posteriorMean"] - round(8 / 14, 4)) < 1e-4 and by["credibleInterval95"][0] < by["posteriorMean"] < by["credibleInterval95"][1],
        "Prior=0.5000, Post=0.5714, CI wraps mean",
        f"Prior={by['priorMean']}, Post={by['posteriorMean']}, CI={by['credibleInterval95']}",
    )

    # 7. Monte Carlo reproducibility, antithetic variance reduction, ES & percentile ordering
    mc1 = seeded_monte_carlo_summary(100.0, 0.08, 0.25, days=30, paths=500, seed=1234, use_antithetic=True)
    mc2 = seeded_monte_carlo_summary(100.0, 0.08, 0.25, days=30, paths=500, seed=1234, use_antithetic=True)
    ps = mc1["percentiles"]
    ordered = ps["p5"] <= ps["p25"] <= ps["p50"] <= ps["p75"] <= ps["p95"]
    add_check(
        "mc_reproducible_ordered",
        "Antithetic Monte Carlo Reproducibility, ES & Ordering",
        "Simulation",
        mc1["percentiles"] == mc2["percentiles"] and ordered and mc1["dataMode"] == "SIMULATION" and mc1["expectedShortfall95LossPct"] >= mc1["var95LossPct"],
        "Identical runs, p5<=..<=p95, ES95>=VaR95",
        f"Ordered={ordered}, ES={mc1['expectedShortfall95LossPct']}%, VaR={mc1['var95LossPct']}%",
    )

    # 8. Staleness & no-mock-as-live policy
    old_ep = time.time() - 3600 * 3
    stale_check = classify_quote_freshness(old_ep, "REGULAR", is_cached=False)
    add_check(
        "stale_detection",
        "Stale Quote Detection (Open Market, 3h Old)",
        "Data Integrity",
        stale_check["isStale"] is True and stale_check["marketState"] == "OPEN",
        "isStale=True, marketState=OPEN",
        f"isStale={stale_check['isStale']}, marketState={stale_check['marketState']}",
    )

    # 9. Positive finite price validator
    price_ok = (
        is_valid_positive_price(142.5)
        and not is_valid_positive_price(0)
        and not is_valid_positive_price(-5)
        and not is_valid_positive_price(float("nan"))
        and not is_valid_positive_price(float("inf"))
    )
    add_check(
        "price_sanity_guard",
        "Price Sanity Validator (Rejects 0 / Neg / NaN / Inf)",
        "Data Integrity",
        price_ok,
        "Valid positive only",
        f"Passed={price_ok}",
    )

    # 10. Calibration Brier/ECE/Bins hand check: [(0.8,1), (0.8,0), (0.2,0), (0.2,0)]
    cal = evaluate_probability_calibration([(0.8, 1), (0.8, 0), (0.2, 0), (0.2, 0)], n_bins=5)
    # Brier = (0.04 + 0.64 + 0.04 + 0.04)/4 = 0.19
    add_check(
        "calibration_brier_ece",
        "Probability Calibration (Brier=0.19, ECE, Honest Gate)",
        "Calibration",
        abs((cal["brierScore"] or 0) - 0.19) < 1e-4 and cal["calibrationStatus"] == "BAYESIAN_SHRUNK",
        "Brier=0.19, Status=BAYESIAN_SHRUNK (n=4)",
        f"Brier={cal['brierScore']}, ECE={cal['ece']}, Status={cal['calibrationStatus']}",
    )

    # 11. Empty calibration falls back honestly to UNCALIBRATED_PRIOR
    cal_empty = evaluate_probability_calibration([])
    add_check(
        "calibration_empty_fallback",
        "Empty Calibration Falls Back to UNCALIBRATED_PRIOR",
        "Calibration",
        cal_empty["calibrationStatus"] == "UNCALIBRATED_PRIOR" and not cal_empty["calibrationApplied"],
        "Status=UNCALIBRATED_PRIOR",
        f"Status={cal_empty['calibrationStatus']}",
    )

    # 12. Bayesian Normal-Normal return update shrinkage check
    br = bayesian_return_update([0.04, 0.04, 0.04, 0.04], prior_mean=0.0, prior_std=0.02)
    add_check(
        "bayesian_normal_update",
        "Bayesian Normal-Normal Return Shrinkage",
        "Probability Math",
        0.0 < br["posteriorMean"] < 0.04 and 0.0 < br["shrinkageWeight"] < 1.0,
        "0 < postMean < sampleMean(0.04)",
        f"Post={br['posteriorMean']}, Shrink={br['shrinkageWeight']}",
    )

    # 13. OHLCV validator rejects future/out-of-order bars
    bad_bars = [
        {"date": "2026-01-05", "open": 100, "high": 102, "low": 99, "close": 101, "volume": 1000},
        {"date": "2026-01-04", "open": 100, "high": 102, "low": 99, "close": 101, "volume": 1000},
        {"date": "2099-01-01", "open": 100, "high": 102, "low": 99, "close": 101, "volume": 1000},
    ]
    ov = validate_ohlcv_series(bad_bars, "NVDA")
    add_check(
        "ohlcv_monotonic_lookahead",
        "OHLCV Validator Rejects Out-of-Order & Future Bars",
        "Data Integrity",
        not ov["valid"] and ov["stats"]["outOfOrderCount"] == 1 and ov["stats"]["futureCount"] == 1,
        "valid=False, OOO=1, Future=1",
        f"valid={ov['valid']}, OOO={ov['stats']['outOfOrderCount']}, Future={ov['stats']['futureCount']}",
    )

    # 14. Pre-trade risk gate refuses stale data and kill switch
    rg_stale = evaluate_pre_trade_risk(equity=100000, cash=100000, price=100, data_is_stale=True)
    rg_ks = evaluate_pre_trade_risk(equity=100000, cash=100000, price=100, kill_switch_active=True)
    add_check(
        "risk_gate_stale_killswitch",
        "Pre-Trade Risk Gate Blocks Stale Data & Kill Switch",
        "Risk Math",
        rg_stale["action"] == "REJECT" and rg_ks["action"] == "REJECT",
        "Both REJECT",
        f"Stale={rg_stale['action']}, KillSwitch={rg_ks['action']}",
    )

    # 15. Monte Carlo rejects NaN / zero price cleanly
    mc_rejected = False
    try:
        seeded_monte_carlo_summary(0.0, 0.05, 0.20)
    except ValueError:
        mc_rejected = True
    add_check(
        "mc_rejects_bad_spot",
        "Monte Carlo Rejects Zero/NaN Spot Price",
        "Simulation",
        mc_rejected,
        "Raises ValueError",
        f"Rejected={mc_rejected}",
    )

    passed_count = sum(1 for c in checks if c["passed"])
    return {
        "generatedAtUtc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "totalChecks": len(checks),
        "passedChecks": passed_count,
        "failedChecks": len(checks) - passed_count,
        "allPassed": passed_count == len(checks),
        "checks": checks,
    }
