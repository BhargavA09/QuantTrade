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


def seeded_monte_carlo_summary(
    spot: float,
    annual_drift: float,
    annual_vol: float,
    days: int = 30,
    paths: int = 1000,
    seed: int = 42,
) -> Dict[str, Any]:
    """
    Reproducible seeded GBM Monte Carlo simulation returning full percentile distribution
    (p5 / p25 / p50 / p75 / p95) and empirical tail probabilities. Explicitly SIMULATION.
    """
    s0 = max(0.01, float(spot))
    n_days = max(1, min(365, int(days)))
    n_paths = max(100, min(10000, int(paths)))
    vol = max(0.01, min(2.5, float(annual_vol)))
    drift = max(-0.8, min(0.8, float(annual_drift)))
    dt_step = 1.0 / 252.0
    mu_dt = (drift - 0.5 * vol * vol) * dt_step
    sig_dt = vol * math.sqrt(dt_step)

    rng = random.Random(int(seed))
    terminals: List[float] = []
    for _ in range(n_paths):
        price = s0
        for _ in range(n_days):
            z = rng.gauss(0.0, 1.0)
            price *= math.exp(mu_dt + sig_dt * z)
        terminals.append(price)
    terminals.sort()

    p5 = _percentile(terminals, 0.05)
    p25 = _percentile(terminals, 0.25)
    p50 = _percentile(terminals, 0.50)
    p75 = _percentile(terminals, 0.75)
    p95 = _percentile(terminals, 0.95)
    prob_above = sum(1 for x in terminals if x > s0) / n_paths
    prob_up10 = sum(1 for x in terminals if x >= s0 * 1.10) / n_paths
    prob_dn10 = sum(1 for x in terminals if x <= s0 * 0.90) / n_paths

    return {
        "dataMode": "SIMULATION",
        "seed": int(seed),
        "paths": n_paths,
        "horizonDays": n_days,
        "spot": round(s0, 4),
        "assumptions": {
            "annualDriftPct": round(drift * 100.0, 2),
            "annualVolPct": round(vol * 100.0, 2),
            "model": "Geometric Brownian Motion (constant drift/vol, log-normal returns)",
        },
        "percentiles": {
            "p5": round(p5, 4),
            "p25": round(p25, 4),
            "p50": round(p50, 4),
            "p75": round(p75, 4),
            "p95": round(p95, 4),
        },
        "median": round(p50, 4),
        "probAboveSpot": round(prob_above, 4),
        "probGain10Pct": round(prob_up10, 4),
        "probLoss10Pct": round(prob_dn10, 4),
        "disclaimer": "Probabilistic simulation output — not a guarantee or financial advice.",
    }


# ---------------------------------------------------------------------------
# 4. Deterministic Self-Checks (Exposed to In-App Validation Checklist)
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

    # 1. Expected Value hand-computed check: p=0.60, W=200, L=100 => EV = 0.6*200 - 0.4*100 = 80.0
    ev = expected_value_metrics(0.60, 200.0, 100.0)
    add_check(
        "ev_hand_calc",
        "Expected Value (p=60%, W=200, L=100)",
        "Probability Math",
        abs(ev["expectedValue"] - 80.0) < 1e-6 and abs(ev["breakevenWinProb"] - 0.3333) < 1e-3,
        "EV=80.0, BE=0.3333",
        f"EV={ev['expectedValue']}, BE={ev['breakevenWinProb']}",
    )

    # 2. Wilson 95% CI check: 60/100 => ~[0.5020, 0.6908]
    wi = wilson_confidence_interval(60, 100)
    add_check(
        "wilson_ci",
        "Wilson 95% Win-Rate Confidence Interval (60/100)",
        "Probability Math",
        0.49 <= wi["ciLow"] <= 0.51 and 0.68 <= wi["ciHigh"] <= 0.70,
        "CI in [0.49-0.51, 0.68-0.70]",
        f"[{wi['ciLow']}, {wi['ciHigh']}]",
    )

    # 3. Sharpe ratio sanity: alternating positive drift returns with stated Rf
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

    # 4. VaR Historical & Parametric ordering (99% >= 95%)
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

    # 5. Capped Kelly + drawdown guard: p=0.6, b=2 => full Kelly=0.40; 0.25x=0.10; at full DD => 0.0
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

    # 6. Bayesian Beta-Binomial update: prior(2,2), evidence(6,4) => posterior(8,6) mean=8/14=0.5714
    by = bayesian_win_rate_update(wins=6, losses=4, prior_alpha=2.0, prior_beta=2.0)
    add_check(
        "bayesian_update",
        "Bayesian Beta-Binomial Win-Rate Update",
        "Probability Math",
        abs(by["priorMean"] - 0.5) < 1e-4 and abs(by["posteriorMean"] - round(8 / 14, 4)) < 1e-4 and by["credibleInterval95"][0] < by["posteriorMean"] < by["credibleInterval95"][1],
        "Prior=0.5000, Post=0.5714, CI wraps mean",
        f"Prior={by['priorMean']}, Post={by['posteriorMean']}, CI={by['credibleInterval95']}",
    )

    # 7. Monte Carlo reproducibility & percentile ordering
    mc1 = seeded_monte_carlo_summary(100.0, 0.08, 0.25, days=30, paths=500, seed=1234)
    mc2 = seeded_monte_carlo_summary(100.0, 0.08, 0.25, days=30, paths=500, seed=1234)
    ps = mc1["percentiles"]
    ordered = ps["p5"] <= ps["p25"] <= ps["p50"] <= ps["p75"] <= ps["p95"]
    add_check(
        "mc_reproducible_ordered",
        "Monte Carlo Seed Reproducibility & Percentile Ordering",
        "Simulation",
        mc1["percentiles"] == mc2["percentiles"] and ordered and mc1["dataMode"] == "SIMULATION",
        "Identical runs & p5<=p25<=p50<=p75<=p95",
        f"Ordered={ordered}, Equal={mc1['percentiles'] == mc2['percentiles']}, Mode={mc1['dataMode']}",
    )

    # 8. Staleness & no-mock-as-live policy
    old_ep = time.time() - 3600 * 3  # 3h ago
    stale_check = classify_quote_freshness(old_ep, "REGULAR", is_cached=False)
    add_check(
        "stale_detection",
        "Stale Quote Detection (Open Market, 3h Old)",
        "Data Integrity",
        stale_check["isStale"] is True and stale_check["marketState"] == "OPEN",
        "isStale=True, marketState=OPEN",
        f"isStale={stale_check['isStale']}, marketState={stale_check['marketState']}",
    )

    # 9. Positive finite price validator rejects NaN/Inf/0/negative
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

    passed_count = sum(1 for c in checks if c["passed"])
    return {
        "generatedAtUtc": dt.datetime.now(dt.timezone.utc).isoformat(),
        "totalChecks": len(checks),
        "passedChecks": passed_count,
        "failedChecks": len(checks) - passed_count,
        "allPassed": passed_count == len(checks),
        "checks": checks,
    }
