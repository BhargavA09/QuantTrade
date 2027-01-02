"""
Pure Python 3 stdlib Quantitative Brain Diagnostics module.
Grounded in *Successful Algorithmic Trading* by Michael L. Halls-Moore:
  - Ch. 7–8 (Data Cleaning & Storage): Canonical tickers, HTTPS Yahoo v8 OHLCV,
    spike/null filtering, and 120s in-memory TTL caching.
  - Ch. 10 (Time Series Analysis): Lag-1 Augmented Dickey-Fuller (ADF) test,
    Hurst Exponent (log-price diffusion), and OLS/CADF Pairs Cointegration.
  - Ch. 11 & 16 (Forecasting & Anti-Overfitting): Lagged-return Logistic Regression
    with strict chronological 75/25 train/test split, hit rate, and 2x2 confusion matrix.
  - Ch. 12–13 (Performance, Risk & Money Management): Annualized Sharpe, Sortino,
    Calmar, High-Water Mark drawdown curve & duration, Half-Kelly sizing, and
    Variance-Covariance daily VaR at 95% and 99% via statistics.NormalDist.
"""

from __future__ import annotations

import csv
import datetime as dt
import io
import json
import math
import re
import statistics
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional, Tuple

try:
    from python import data_quality_and_math as _dqm
except Exception:
    try:
        import data_quality_and_math as _dqm  # type: ignore
    except Exception:
        _dqm = None


def _record_dqm_event(source_id: str, ok: bool, latency_ms: float = 0.0, error_msg: Optional[str] = None, symbol: Optional[str] = None) -> None:
    if _dqm is not None:
        try:
            _dqm.record_source_event(source_id, ok, latency_ms, error_msg, symbol)
        except Exception:
            pass

TICKER_RE = re.compile(r"^[A-Z0-9][A-Z0-9.\-^=]{0,11}$")
DEFAULT_CACHE_TTL_SEC = 120.0
DEFAULT_HTTP_TIMEOUT_SEC = 6.0
MAX_RESPONSE_BYTES = 2 * 1024 * 1024
MAX_SPIKE_Z = 8.0
RANGE_LOOKBACK_DAYS = {
    "3mo": 95,
    "6mo": 190,
    "1y": 370,
    "2y": 740,
    "5y": 1850,
}

_cache_lock = threading.Lock()
_bars_cache: Dict[Tuple[str, str], Tuple[float, Dict[str, Any]]] = {}

ADF_CRITICAL_VALUES = {
    "1%": -3.43,
    "5%": -2.86,
    "10%": -2.57,
}


def sanitize_ticker(symbol: str) -> str:
    cleaned = str(symbol or "").strip().upper()
    if not TICKER_RE.match(cleaned):
        raise ValueError(f"Invalid ticker symbol: {symbol!r}")
    return cleaned


def _safe_float(val: Any) -> Optional[float]:
    if val is None:
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    if math.isnan(f) or math.isinf(f):
        return None
    return f


def _mean(values: List[float]) -> float:
    if not values:
        return 0.0
    return sum(values) / len(values)


def _std(values: List[float], ddof: int = 1) -> float:
    n = len(values)
    if n <= ddof:
        return 0.0
    m = _mean(values)
    var = sum((x - m) ** 2 for x in values) / (n - ddof)
    return math.sqrt(max(var, 0.0))


def _solve_linear_system(a: List[List[float]], b: List[float]) -> Optional[List[float]]:
    """Gaussian elimination with partial pivoting for small dense systems."""
    n = len(b)
    mat = [list(a[i]) + [b[i]] for i in range(n)]
    for col in range(n):
        pivot_row = max(range(col, n), key=lambda r: abs(mat[r][col]))
        if abs(mat[pivot_row][col]) < 1e-12:
            return None
        if pivot_row != col:
            mat[col], mat[pivot_row] = mat[pivot_row], mat[col]
        pivot = mat[col][col]
        for j in range(col, n + 1):
            mat[col][j] /= pivot
        for r in range(n):
            if r == col:
                continue
            factor = mat[r][col]
            if factor == 0.0:
                continue
            for j in range(col, n + 1):
                mat[r][j] -= factor * mat[col][j]
    return [mat[i][n] for i in range(n)]


def _invert_matrix(a: List[List[float]]) -> Optional[List[List[float]]]:
    n = len(a)
    inv: List[List[float]] = []
    for i in range(n):
        e = [1.0 if j == i else 0.0 for j in range(n)]
        col = _solve_linear_system(a, e)
        if col is None:
            return None
        inv.append(col)
    # Transpose list of columns into rows
    return [[inv[c][r] for c in range(n)] for r in range(n)]


def _clean_bars(raw_bars: List[Dict[str, Any]]) -> Tuple[List[Dict[str, Any]], int]:
    """Filter null/non-positive rows and flag/repair extreme tick spikes (Ch. 7.5 & 8.5)."""
    valid: List[Dict[str, Any]] = []
    dropped_or_repaired = 0
    for b in raw_bars:
        c = _safe_float(b.get("close"))
        ac = _safe_float(b.get("adj_close"))
        o = _safe_float(b.get("open"))
        h = _safe_float(b.get("high"))
        l = _safe_float(b.get("low"))
        v = _safe_float(b.get("volume"))
        if c is None or c <= 0:
            dropped_or_repaired += 1
            continue
        adj = ac if (ac is not None and ac > 0) else c
        op = o if (o is not None and o > 0) else c
        hi = h if (h is not None and h > 0) else max(op, c)
        lo = l if (l is not None and l > 0) else min(op, c)
        if hi < lo:
            hi, lo = lo, hi
        hi = max(hi, op, c)
        lo = min(lo, op, c)
        vol = int(max(v, 0)) if v is not None else 0
        valid.append(
            {
                "date": str(b["date"]),
                "open": round(op, 6),
                "high": round(hi, 6),
                "low": round(lo, 6),
                "close": round(c, 6),
                "adj_close": round(adj, 6),
                "volume": vol,
            }
        )

    if len(valid) < 10:
        return valid, dropped_or_repaired

    # Robust spike detection on log returns using MAD
    log_rets: List[float] = []
    for i in range(1, len(valid)):
        p0 = valid[i - 1]["adj_close"]
        p1 = valid[i]["adj_close"]
        if p0 > 0 and p1 > 0:
            log_rets.append(math.log(p1 / p0))
        else:
            log_rets.append(0.0)

    med = statistics.median(log_rets)
    abs_devs = [abs(r - med) for r in log_rets]
    mad = statistics.median(abs_devs)
    sigma_rob = max(1.4826 * mad, 0.005)

    cleaned = [valid[0]]
    for i in range(1, len(valid)):
        z = abs(log_rets[i - 1] - med) / sigma_rob
        # Only suppress extreme isolated single-bar bad ticks (>8 sigma and >35% jump that immediately reverses)
        is_isolated_spike = False
        if z > MAX_SPIKE_Z and abs(log_rets[i - 1]) > 0.35 and i + 1 < len(valid):
            prev_p = valid[i - 1]["adj_close"]
            curr_p = valid[i]["adj_close"]
            next_p = valid[i + 1]["adj_close"]
            if prev_p > 0 and next_p > 0:
                if abs(math.log(next_p / prev_p)) < 0.15 and abs(math.log(curr_p / prev_p)) > 0.35:
                    is_isolated_spike = True
        if is_isolated_spike:
            dropped_or_repaired += 1
            continue
        cleaned.append(valid[i])

    return cleaned, dropped_or_repaired


def _read_bounded_utf8(resp: Any, max_bytes: int = MAX_RESPONSE_BYTES) -> str:
    raw = resp.read(max_bytes + 1)
    if len(raw) > max_bytes:
        raise RuntimeError("Upstream response exceeded maximum allowed size")
    return raw.decode("utf-8", errors="replace")


def _to_stooq_symbol(sym: str) -> Optional[str]:
    """Map canonical equity ticker to Stooq free daily CSV symbol, or None if unsupported."""
    raw_cleaned = str(sym or "").strip().upper()
    if not raw_cleaned or raw_cleaned.startswith("^") or "=" in raw_cleaned or raw_cleaned.endswith("-USD"):
        return None
    cleaned = sanitize_ticker(raw_cleaned)
    if cleaned.endswith(".US"):
        return cleaned.lower()
    if cleaned.endswith(".L") and len(cleaned) > 2:
        return f"{cleaned[:-2].lower()}.uk"
    if cleaned.endswith(".DE") and len(cleaned) > 3:
        return f"{cleaned[:-3].lower()}.de"
    if cleaned.endswith(".HK") and len(cleaned) > 3:
        return f"{cleaned[:-3].lower()}.hk"
    if cleaned.endswith(".T") and len(cleaned) > 2:
        return f"{cleaned[:-2].lower()}.jp"
    if re.match(r"^[A-Z0-9]{1,6}$", cleaned):
        return f"{cleaned.lower()}.us"
    if re.match(r"^[A-Z]{1,5}\.[A-Z]$", cleaned):
        return f"{cleaned.replace('.', '-').lower()}.us"
    return None


def _parse_stooq_csv(csv_text: str, range_str: str = "1y") -> List[Dict[str, Any]]:
    """Parse Stooq free daily CSV rows into normalized OHLCV dicts filtered to range_str."""
    if not csv_text or "No data" in csv_text[:64]:
        return []
    reader = csv.DictReader(io.StringIO(csv_text.strip()))
    if not reader.fieldnames:
        return []
    fields = {str(f).strip().lower(): f for f in reader.fieldnames if f}
    date_col = fields.get("date")
    close_col = fields.get("close")
    if not date_col or not close_col:
        return []

    open_col = fields.get("open")
    high_col = fields.get("high")
    low_col = fields.get("low")
    vol_col = fields.get("volume")

    by_date: Dict[str, Dict[str, Any]] = {}
    for row in reader:
        date_str = str(row.get(date_col) or "").strip()
        if not re.match(r"^\d{4}-\d{2}-\d{2}$", date_str):
            continue
        close_val = _safe_float(row.get(close_col))
        if close_val is None or close_val <= 0:
            continue
        by_date[date_str] = {
            "date": date_str,
            "open": _safe_float(row.get(open_col)) if open_col else close_val,
            "high": _safe_float(row.get(high_col)) if high_col else close_val,
            "low": _safe_float(row.get(low_col)) if low_col else close_val,
            "close": close_val,
            "adj_close": close_val,
            "volume": _safe_float(row.get(vol_col)) if vol_col else 0,
        }

    if not by_date:
        return []
    sorted_dates = sorted(by_date.keys())
    latest_date = dt.date.fromisoformat(sorted_dates[-1])
    lookback_days = RANGE_LOOKBACK_DAYS.get(range_str, 370)
    cutoff = (latest_date - dt.timedelta(days=lookback_days)).isoformat()
    return [by_date[d] for d in sorted_dates if d >= cutoff]


def _fetch_yahoo_bars(sym: str, rng: str, host: str, source_label: str) -> Dict[str, Any]:
    src_id = "yahoo_v8_query2" if "query2" in host else "yahoo_v8_primary"
    t0 = time.time()
    encoded_sym = urllib.parse.quote(sym, safe="")
    url = f"https://{host}/v8/finance/chart/{encoded_sym}?interval=1d&range={rng}"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) QuantTradePro/1.0",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=DEFAULT_HTTP_TIMEOUT_SEC) as resp:
            raw = _read_bounded_utf8(resp)
    except urllib.error.HTTPError as e:
        _record_dqm_event(src_id, False, (time.time() - t0) * 1000, f"HTTP {e.code}", sym)
        raise RuntimeError(f"Yahoo chart API ({host}) HTTP {e.code} for {sym}") from e
    except Exception as e:
        _record_dqm_event(src_id, False, (time.time() - t0) * 1000, str(e), sym)
        raise RuntimeError(f"Failed to fetch OHLCV bars from {host} for {sym}: {e}") from e

    payload = json.loads(raw)
    chart = payload.get("chart") or {}
    if chart.get("error"):
        err_msg = chart["error"].get("description") or str(chart["error"])
        _record_dqm_event(src_id, False, (time.time() - t0) * 1000, err_msg, sym)
        raise RuntimeError(f"Yahoo chart error ({host}) for {sym}: {err_msg}")
    results = chart.get("result") or []
    if not results:
        _record_dqm_event(src_id, False, (time.time() - t0) * 1000, "Empty result", sym)
        raise RuntimeError(f"No historical bar data returned from {host} for {sym}")

    r0 = results[0]
    timestamps = r0.get("timestamp") or []
    indicators = r0.get("indicators") or {}
    quote_list = indicators.get("quote") or [{}]
    quote = quote_list[0] if quote_list else {}
    adj_list = indicators.get("adjclose") or [{}]
    adj_closes = adj_list[0].get("adjclose") if adj_list else []

    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    # Deduplicate by UTC calendar date (keep latest bar per date)
    by_date: Dict[str, Dict[str, Any]] = {}
    for i, ts in enumerate(timestamps):
        if ts is None:
            continue
        date_str = dt.datetime.fromtimestamp(int(ts), tz=dt.timezone.utc).strftime("%Y-%m-%d")
        by_date[date_str] = {
            "date": date_str,
            "open": opens[i] if i < len(opens) else None,
            "high": highs[i] if i < len(highs) else None,
            "low": lows[i] if i < len(lows) else None,
            "close": closes[i] if i < len(closes) else None,
            "adj_close": adj_closes[i] if (adj_closes and i < len(adj_closes)) else None,
            "volume": volumes[i] if i < len(volumes) else 0,
        }

    raw_bars = [by_date[d] for d in sorted(by_date.keys())]
    cleaned_bars, cleaned_count = _clean_bars(raw_bars)
    if len(cleaned_bars) < 20:
        _record_dqm_event(src_id, False, (time.time() - t0) * 1000, f"Insufficient bars ({len(cleaned_bars)})", sym)
        raise RuntimeError(f"Insufficient valid daily bars from {host} for {sym} ({len(cleaned_bars)})")

    _record_dqm_event(src_id, True, (time.time() - t0) * 1000, None, sym)
    meta = r0.get("meta") or {}
    live_price = _safe_float(meta.get("regularMarketPrice"))
    return {
        "symbol": sym,
        "currency": meta.get("currency") or "USD",
        "exchange": meta.get("exchangeName") or "",
        "regular_market_price": live_price if (live_price and live_price > 0) else cleaned_bars[-1]["close"],
        "bars": cleaned_bars,
        "source": source_label,
        "as_of": cleaned_bars[-1]["date"],
        "cleaned_count": cleaned_count,
        "cached": False,
        "fetched_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }


def _fetch_stooq_daily_bars(sym: str, rng: str) -> Dict[str, Any]:
    t0 = time.time()
    stooq_sym = _to_stooq_symbol(sym)
    if not stooq_sym:
        raise RuntimeError(f"Stooq fallback does not support symbol {sym}")
    encoded = urllib.parse.quote(stooq_sym, safe=".-")
    url = f"https://stooq.com/q/d/l/?s={encoded}&i=d"
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) QuantTradePro/1.0",
            "Accept": "text/csv,text/plain",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=DEFAULT_HTTP_TIMEOUT_SEC) as resp:
            csv_text = _read_bounded_utf8(resp)
    except urllib.error.HTTPError as e:
        _record_dqm_event("stooq_free_csv", False, (time.time() - t0) * 1000, f"HTTP {e.code}", sym)
        raise RuntimeError(f"Stooq CSV HTTP {e.code} for {sym}") from e
    except Exception as e:
        _record_dqm_event("stooq_free_csv", False, (time.time() - t0) * 1000, str(e), sym)
        raise RuntimeError(f"Failed to fetch Stooq CSV for {sym}: {e}") from e

    raw_bars = _parse_stooq_csv(csv_text, rng)
    cleaned_bars, cleaned_count = _clean_bars(raw_bars)
    if len(cleaned_bars) < 20:
        _record_dqm_event("stooq_free_csv", False, (time.time() - t0) * 1000, f"Insufficient bars ({len(cleaned_bars)})", sym)
        raise RuntimeError(f"Insufficient valid Stooq daily bars for {sym} ({len(cleaned_bars)})")

    _record_dqm_event("stooq_free_csv", True, (time.time() - t0) * 1000, None, sym)
    return {
        "symbol": sym,
        "currency": "USD" if stooq_sym.endswith(".us") else "",
        "exchange": "STOOQ",
        "regular_market_price": cleaned_bars[-1]["close"],
        "bars": cleaned_bars,
        "source": "stooq_free_csv_https",
        "as_of": cleaned_bars[-1]["date"],
        "cleaned_count": cleaned_count,
        "cached": False,
        "fetched_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }


def fetch_ohlcv_bars(
    symbol: str,
    range_str: str = "1y",
    cache_ttl: float = DEFAULT_CACHE_TTL_SEC,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    """
    Fetch daily HTTPS OHLCV bars using free zero-key sources with 120s TTL cache:
    1) Yahoo Finance v8 (query1)  2) Yahoo Finance v8 (query2)  3) Stooq daily CSV.
    Returns dict: {symbol, bars, source, as_of, cleaned_count, cached}.
    """
    sym = sanitize_ticker(symbol)
    allowed_ranges = set(RANGE_LOOKBACK_DAYS.keys())
    rng = range_str if range_str in allowed_ranges else "1y"
    key = (sym, rng)
    now = time.time()

    if not force_refresh:
        with _cache_lock:
            hit = _bars_cache.get(key)
            if hit and (now - hit[0]) < cache_ttl:
                data = dict(hit[1])
                data["cached"] = True
                return data

    errors: List[str] = []
    result: Optional[Dict[str, Any]] = None
    attempts = (
        lambda: _fetch_yahoo_bars(sym, rng, "query1.finance.yahoo.com", "yahoo_finance_v8_https"),
        lambda: _fetch_yahoo_bars(sym, rng, "query2.finance.yahoo.com", "yahoo_finance_v8_query2_https"),
        lambda: _fetch_stooq_daily_bars(sym, rng),
    )
    for fn in attempts:
        try:
            result = fn()
            break
        except Exception as exc:
            errors.append(str(exc))

    if result is None:
        raise RuntimeError(f"All free OHLCV sources failed for {sym}: {' | '.join(errors)}")

    with _cache_lock:
        _bars_cache[key] = (now, result)
    return dict(result)


def compute_returns(prices: List[float]) -> List[float]:
    rets: List[float] = []
    for i in range(1, len(prices)):
        p0, p1 = prices[i - 1], prices[i]
        if p0 > 0:
            rets.append((p1 - p0) / p0)
        else:
            rets.append(0.0)
    return rets


def compute_atr(bars: List[Dict[str, Any]], period: int = 14) -> float:
    """Wilder-style simple ATR over the latest `period` bars."""
    if len(bars) < 2:
        return 0.0
    trs: List[float] = []
    for i in range(1, len(bars)):
        hi = float(bars[i]["high"])
        lo = float(bars[i]["low"])
        prev_c = float(bars[i - 1]["close"])
        tr = max(hi - lo, abs(hi - prev_c), abs(lo - prev_c))
        trs.append(tr)
    window = trs[-max(1, min(period, len(trs))):]
    return round(_mean(window), 4)


def compute_hurst_exponent(prices: List[float]) -> Dict[str, Any]:
    """
    Hurst Exponent estimate from *Successful Algorithmic Trading* Ch. 10.2.1 (Eq. 10.4–10.6):
        tau(lag) = sqrt(std(log_p[lag:] - log_p[:-lag]))
        log(tau) ~ 0.5 * H * log(lag)  =>  H = 2 * slope
    """
    log_p = [math.log(p) for p in prices if p and p > 0]
    n = len(log_p)
    if n < 30:
        return {
            "hurst": None,
            "regime": "INSUFFICIENT_DATA",
            "interpretation": "Need at least 30 positive price bars to estimate Hurst exponent.",
            "lags_used": 0,
        }
    max_lag = min(40, max(6, n // 3))
    xs: List[float] = []
    ys: List[float] = []
    for lag in range(2, max_lag + 1):
        diffs = [log_p[i] - log_p[i - lag] for i in range(lag, n)]
        sd = _std(diffs, ddof=0)
        if sd <= 1e-12:
            continue
        tau = math.sqrt(sd)
        if tau <= 1e-12:
            continue
        xs.append(math.log(lag))
        ys.append(math.log(tau))

    if len(xs) < 4:
        return {
            "hurst": None,
            "regime": "INSUFFICIENT_DATA",
            "interpretation": "Price series variance too low to estimate Hurst exponent.",
            "lags_used": len(xs),
        }

    mx = _mean(xs)
    my = _mean(ys)
    sxx = sum((x - mx) ** 2 for x in xs)
    sxy = sum((x - mx) * (y - my) for x, y in zip(xs, ys))
    if sxx <= 1e-12:
        return {
            "hurst": None,
            "regime": "INSUFFICIENT_DATA",
            "interpretation": "Degenerate lag regression.",
            "lags_used": len(xs),
        }

    slope = sxy / sxx
    h = max(0.0, min(1.0, slope * 2.0))
    if h < 0.45:
        regime = "MEAN_REVERTING"
        interp = "Sub-diffusive series (H < 0.45); favors Z-score / Ornstein-Uhlenbeck mean reversion."
    elif h > 0.55:
        regime = "TRENDING"
        interp = "Super-diffusive persistent series (H > 0.55); favors momentum / MA crossover."
    else:
        regime = "RANDOM_WALK"
        interp = "Near Geometric Brownian Motion (0.45 <= H <= 0.55); weak single-asset predictability."

    return {
        "hurst": round(h, 4),
        "regime": regime,
        "interpretation": interp,
        "lags_used": len(xs),
    }


def compute_adf_test(series: List[float]) -> Dict[str, Any]:
    """
    Lag-1 Augmented Dickey-Fuller (ADF) test from Ch. 10.1.1 (Eq. 10.2–10.3):
        Delta y_t = alpha + gamma * y_{t-1} + delta_1 * Delta y_{t-1} + eps_t
        DF_tau = gamma_hat / SE(gamma_hat)
    Solved with pure-Python 3x3 OLS normal equations.
    """
    vals = [float(x) for x in series if _safe_float(x) is not None]
    n_total = len(vals)
    if n_total < 25:
        return {
            "test_statistic": None,
            "critical_values": dict(ADF_CRITICAL_VALUES),
            "sample_size": n_total,
            "lags": 1,
            "gamma": None,
            "se_gamma": None,
            "is_stationary_5pct": False,
            "is_stationary_10pct": False,
            "verdict": "INSUFFICIENT_DATA",
            "approx_p_bucket": "N/A",
        }

    # Build regression rows for t = 2 .. n_total - 1
    x_rows: List[List[float]] = []
    y_vec: List[float] = []
    for t in range(2, n_total):
        dy_t = vals[t] - vals[t - 1]
        y_prev = vals[t - 1]
        dy_prev = vals[t - 1] - vals[t - 2]
        x_rows.append([1.0, y_prev, dy_prev])
        y_vec.append(dy_t)

    n = len(y_vec)
    k = 3
    xtx = [[0.0] * k for _ in range(k)]
    xty = [0.0] * k
    for row, y in zip(x_rows, y_vec):
        for i in range(k):
            xty[i] += row[i] * y
            for j in range(k):
                xtx[i][j] += row[i] * row[j]

    # Tiny ridge guard only if matrix is near-singular
    inv_xtx = _invert_matrix(xtx)
    if inv_xtx is None:
        return {
            "test_statistic": None,
            "critical_values": dict(ADF_CRITICAL_VALUES),
            "sample_size": n,
            "lags": 1,
            "gamma": None,
            "se_gamma": None,
            "is_stationary_5pct": False,
            "is_stationary_10pct": False,
            "verdict": "SINGULAR_SERIES",
            "approx_p_bucket": "N/A",
        }

    beta = [sum(inv_xtx[i][j] * xty[j] for j in range(k)) for i in range(k)]
    rss = 0.0
    for row, y in zip(x_rows, y_vec):
        y_hat = sum(beta[j] * row[j] for j in range(k))
        err = y - y_hat
        rss += err * err

    df = max(n - k, 1)
    sigma2 = rss / df
    var_gamma = sigma2 * inv_xtx[1][1]
    if var_gamma <= 1e-18:
        return {
            "test_statistic": None,
            "critical_values": dict(ADF_CRITICAL_VALUES),
            "sample_size": n,
            "lags": 1,
            "gamma": round(beta[1], 6),
            "se_gamma": 0.0,
            "is_stationary_5pct": False,
            "is_stationary_10pct": False,
            "verdict": "DEGENERATE_VARIANCE",
            "approx_p_bucket": "N/A",
        }

    se_gamma = math.sqrt(var_gamma)
    tau = beta[1] / se_gamma

    stat_1 = tau <= ADF_CRITICAL_VALUES["1%"]
    stat_5 = tau <= ADF_CRITICAL_VALUES["5%"]
    stat_10 = tau <= ADF_CRITICAL_VALUES["10%"]

    if stat_1:
        verdict = "STATIONARY_1PCT"
        p_bucket = "< 0.01"
    elif stat_5:
        verdict = "STATIONARY_5PCT"
        p_bucket = "0.01 - 0.05"
    elif stat_10:
        verdict = "STATIONARY_10PCT"
        p_bucket = "0.05 - 0.10"
    else:
        verdict = "NON_STATIONARY"
        p_bucket = "> 0.10"

    return {
        "test_statistic": round(tau, 4),
        "critical_values": dict(ADF_CRITICAL_VALUES),
        "sample_size": n,
        "lags": 1,
        "gamma": round(beta[1], 6),
        "se_gamma": round(se_gamma, 6),
        "is_stationary_5pct": stat_5,
        "is_stationary_10pct": stat_10,
        "verdict": verdict,
        "approx_p_bucket": p_bucket,
    }


def compute_pairs_cointegration(
    symbol_a: str,
    symbol_b: str,
    range_str: str = "1y",
    z_window: int = 30,
) -> Dict[str, Any]:
    """
    Cointegrated Augmented Dickey-Fuller (CADF) pairs test (Ch. 10.3.1, Eq. 10.7).
    Aligns common trading dates, fits OLS y = alpha + beta * x, builds spread
    residuals, computes rolling Z-score, and runs lag-1 ADF on the spread.
    """
    sym_a = sanitize_ticker(symbol_a)
    sym_b = sanitize_ticker(symbol_b)
    if sym_a == sym_b:
        raise ValueError("Select two distinct ticker symbols for cointegration testing.")

    data_a = fetch_ohlcv_bars(sym_a, range_str=range_str)
    data_b = fetch_ohlcv_bars(sym_b, range_str=range_str)

    map_a = {b["date"]: b["adj_close"] for b in data_a["bars"]}
    map_b = {b["date"]: b["adj_close"] for b in data_b["bars"]}
    common_dates = sorted(set(map_a.keys()) & set(map_b.keys()))
    if len(common_dates) < 40:
        raise ValueError(f"Insufficient overlapping dates between {sym_a} and {sym_b} ({len(common_dates)})")

    y_vals = [map_a[d] for d in common_dates]
    x_vals = [map_b[d] for d in common_dates]

    mx = _mean(x_vals)
    my = _mean(y_vals)
    sxx = sum((x - mx) ** 2 for x in x_vals)
    syy = sum((y - my) ** 2 for y in y_vals)
    sxy = sum((x - mx) * (y - my) for x, y in zip(x_vals, y_vals))
    if sxx <= 1e-12:
        raise ValueError(f"Zero variance in reference series {sym_b}")

    hedge_ratio = sxy / sxx
    intercept = my - hedge_ratio * mx
    corr = sxy / math.sqrt(max(sxx * syy, 1e-18))

    spread = [y - (intercept + hedge_ratio * x) for x, y in zip(x_vals, y_vals)]
    adf = compute_adf_test(spread)
    hurst = compute_hurst_exponent(spread)

    win = max(10, min(z_window, len(spread)))
    recent = spread[-win:]
    sp_mean = _mean(recent)
    sp_std = _std(recent, ddof=1)
    latest_z = ((spread[-1] - sp_mean) / sp_std) if sp_std > 1e-12 else 0.0

    # Half-life of mean reversion from spread AR(1): delta_s = a + g * s_{t-1}
    half_life = None
    gamma = adf.get("gamma")
    if gamma is not None and -1.0 < gamma < 0.0:
        half_life = round(-math.log(2.0) / math.log(1.0 + gamma), 2)

    is_coint = bool(adf.get("is_stationary_5pct"))
    if latest_z >= 2.0:
        signal = f"SHORT_{sym_a}_LONG_{sym_b}"
    elif latest_z <= -2.0:
        signal = f"LONG_{sym_a}_SHORT_{sym_b}"
    elif abs(latest_z) <= 0.5:
        signal = "FLAT_EQUILIBRIUM"
    else:
        signal = "MONITOR_SPREAD"

    # Downsample last 120 points for lightweight charting
    tail_n = min(120, len(common_dates))
    series = []
    for i in range(len(common_dates) - tail_n, len(common_dates)):
        start_idx = max(0, i - win + 1)
        w_slice = spread[start_idx : i + 1]
        wm = _mean(w_slice)
        ws = _std(w_slice, ddof=1) if len(w_slice) > 2 else 0.0
        z_i = ((spread[i] - wm) / ws) if ws > 1e-12 else 0.0
        series.append(
            {
                "date": common_dates[i],
                "priceA": round(y_vals[i], 4),
                "priceB": round(x_vals[i], 4),
                "spread": round(spread[i], 4),
                "zScore": round(z_i, 3),
            }
        )

    return {
        "symbolA": sym_a,
        "symbolB": sym_b,
        "common_observations": len(common_dates),
        "hedge_ratio": round(hedge_ratio, 4),
        "intercept": round(intercept, 4),
        "correlation": round(corr, 4),
        "r_squared": round(corr * corr, 4),
        "spread_mean": round(sp_mean, 4),
        "spread_std": round(sp_std, 4),
        "latest_spread": round(spread[-1], 4),
        "latest_zscore": round(latest_z, 3),
        "half_life_days": half_life,
        "cointegrated_5pct": is_coint,
        "signal_hint": signal,
        "adf": adf,
        "hurst": hurst,
        "series": series,
        "source": "yahoo_finance_v8_https",
    }


def _sigmoid(z: float) -> float:
    if z >= 35.0:
        return 1.0
    if z <= -35.0:
        return 0.0
    return 1.0 / (1.0 + math.exp(-z))


def _build_lagged_features(bars: List[Dict[str, Any]]) -> Tuple[List[List[float]], List[int], List[str]]:
    """
    Build lagged-return features per Ch. 11.2.1 without look-ahead bias:
      [Lag1, Lag2, Lag3, Ret5d, VolRatio] -> Direction of next bar (+1 / 0)
    """
    closes = [
        float(val) if (val := (_safe_float(b.get("adj_close")) if b.get("adj_close") is not None else _safe_float(b.get("close")))) is not None else 0.0
        for b in bars
    ]
    vols = [float(_safe_float(b.get("volume")) or 0.0) for b in bars]
    features: List[List[float]] = []
    targets: List[int] = []
    dates: List[str] = []

    for i in range(20, len(bars)):
        # Features strictly use information available at close of bar i-1 to predict bar i direction
        c_prev = closes[i - 1]
        c_l1 = closes[i - 2]
        c_l2 = closes[i - 3]
        c_l3 = closes[i - 4]
        c_l5 = closes[i - 6]
        if min(c_prev, c_l1, c_l2, c_l3, c_l5, closes[i]) <= 0:
            continue
        lag1 = (c_prev - c_l1) / c_l1
        lag2 = (c_l1 - c_l2) / c_l2
        lag3 = (c_l2 - c_l3) / c_l3
        ret5 = (c_prev - c_l5) / c_l5
        avg_vol = _mean(vols[i - 20 : i])
        vol_ratio = (vols[i - 1] / avg_vol) if avg_vol > 0 else 1.0
        vol_ratio = max(0.2, min(5.0, vol_ratio)) - 1.0

        y = 1 if closes[i] >= c_prev else 0
        features.append([lag1, lag2, lag3, ret5, vol_ratio])
        targets.append(y)
        dates.append(str(bars[i]["date"]))

    return features, targets, dates


def _build_latest_feature_vector(bars: List[Dict[str, Any]]) -> Optional[List[float]]:
    if len(bars) < 21:
        return None
    closes = [
        float(val) if (val := (_safe_float(b.get("adj_close")) if b.get("adj_close") is not None else _safe_float(b.get("close")))) is not None else 0.0
        for b in bars
    ]
    vols = [float(_safe_float(b.get("volume")) or 0.0) for b in bars]
    c0, c1, c2, c3, c5 = closes[-1], closes[-2], closes[-3], closes[-4], closes[-6]
    if min(c0, c1, c2, c3, c5) <= 0:
        return None
    lag1 = (c0 - c1) / c1
    lag2 = (c1 - c2) / c2
    lag3 = (c2 - c3) / c3
    ret5 = (c0 - c5) / c5
    avg_vol = _mean(vols[-20:])
    vol_ratio = (vols[-1] / avg_vol) if avg_vol > 0 else 1.0
    vol_ratio = max(0.2, min(5.0, vol_ratio)) - 1.0
    return [lag1, lag2, lag3, ret5, vol_ratio]


def evaluate_lagged_forecaster(
    bars: List[Dict[str, Any]],
    train_ratio: float = 0.75,
    l2_reg: float = 1.5,
    learning_rate: float = 0.12,
    epochs: int = 350,
) -> Dict[str, Any]:
    """
    L2-regularized Logistic Regression forecaster (Ch. 11.3.1, Eq. 11.2)
    with strict chronological train/test split (Ch. 16.2.1 — zero shuffling).
    Returns out-of-sample Hit Rate (Eq. 11.1), 2x2 Confusion Matrix [[UT, UF],[DF, DT]],
    coefficients, and next-bar UP probability.
    """
    X, y, dates = _build_lagged_features(bars)
    n = len(y)
    if n < 60:
        return {
            "model": "L2 Logistic Regression",
            "status": "INSUFFICIENT_DATA",
            "sample_count": n,
            "train_size": 0,
            "test_size": 0,
            "hit_rate": 0.5,
            "baseline_up_rate": 0.5,
            "confusion_matrix": {"ut": 0, "uf": 0, "df": 0, "dt": 0},
            "prob_up_next": 0.5,
            "predicted_direction": "NEUTRAL",
            "feature_names": ["Lag1", "Lag2", "Lag3", "Ret5d", "VolRatio"],
            "coefficients": [0.0, 0.0, 0.0, 0.0, 0.0],
        }

    split_idx = max(30, min(n - 15, int(n * train_ratio)))
    X_train, y_train = X[:split_idx], y[:split_idx]
    X_test, y_test = X[split_idx:], y[split_idx:]
    d = len(X[0])

    # Standardize using ONLY training split statistics (no leakage!)
    means = [_mean([row[j] for row in X_train]) for j in range(d)]
    stds = [max(_std([row[j] for row in X_train], ddof=0), 1e-6) for j in range(d)]

    def standardize(row: List[float]) -> List[float]:
        return [(row[j] - means[j]) / stds[j] for j in range(d)]

    Xtr_s = [standardize(r) for r in X_train]
    Xte_s = [standardize(r) for r in X_test]

    w = [0.0] * d
    b_bias = 0.0
    m = float(len(Xtr_s))
    for _ in range(epochs):
        grad_w = [0.0] * d
        grad_b = 0.0
        for row, target in zip(Xtr_s, y_train):
            z = b_bias + sum(w[j] * row[j] for j in range(d))
            err = _sigmoid(z) - target
            grad_b += err
            for j in range(d):
                grad_w[j] += err * row[j]
        b_bias -= learning_rate * (grad_b / m)
        for j in range(d):
            grad = (grad_w[j] / m) + (l2_reg / m) * w[j]
            w[j] -= learning_rate * grad

    # Out-of-sample evaluation
    ut = uf = df_err = dt_ok = 0
    for row, target in zip(Xte_s, y_test):
        p_up = _sigmoid(b_bias + sum(w[j] * row[j] for j in range(d)))
        pred = 1 if p_up >= 0.5 else 0
        if target == 1 and pred == 1:
            ut += 1
        elif target == 1 and pred == 0:
            uf += 1
        elif target == 0 and pred == 1:
            df_err += 1
        else:
            dt_ok += 1

    test_n = len(y_test)
    hit_rate = (ut + dt_ok) / test_n if test_n > 0 else 0.5
    baseline_up = sum(y_test) / test_n if test_n > 0 else 0.5

    latest_vec = _build_latest_feature_vector(bars)
    if latest_vec is not None:
        lv_s = standardize(latest_vec)
        prob_up = _sigmoid(b_bias + sum(w[j] * lv_s[j] for j in range(d)))
    else:
        prob_up = 0.5

    if prob_up >= 0.55:
        pred_dir = "UP"
    elif prob_up <= 0.45:
        pred_dir = "DOWN"
    else:
        pred_dir = "NEUTRAL"

    return {
        "model": "L2 Logistic Regression",
        "status": "OK",
        "split_method": "Chronological 75/25 (No Look-Ahead)",
        "sample_count": n,
        "train_size": len(y_train),
        "test_size": test_n,
        "test_start_date": dates[split_idx],
        "test_end_date": dates[-1],
        "hit_rate": round(hit_rate, 4),
        "baseline_up_rate": round(baseline_up, 4),
        "confusion_matrix": {"ut": ut, "uf": uf, "df": df_err, "dt": dt_ok},
        "prob_up_next": round(prob_up, 4),
        "prob_down_next": round(1.0 - prob_up, 4),
        "predicted_direction": pred_dir,
        "feature_names": ["Lag1", "Lag2", "Lag3", "Ret5d", "VolRatio"],
        "coefficients": [round(val, 4) for val in w],
        "intercept": round(b_bias, 4),
    }


def compute_drawdown_stats(equity_curve: List[float]) -> Dict[str, Any]:
    """High-Water Mark drawdown curve, max drawdown %, and max drawdown duration (Ch. 12.2.3)."""
    if not equity_curve:
        return {"max_drawdown_pct": 0.0, "max_drawdown_duration": 0, "current_drawdown_pct": 0.0, "curve": []}
    hwm = equity_curve[0]
    max_dd = 0.0
    cur_dur = 0
    max_dur = 0
    dd_curve: List[float] = []
    for eq in equity_curve:
        if eq >= hwm:
            hwm = eq
            cur_dur = 0
        else:
            cur_dur += 1
        dd = ((hwm - eq) / hwm) if hwm > 0 else 0.0
        dd_curve.append(round(dd * 100.0, 4))
        if dd > max_dd:
            max_dd = dd
        if cur_dur > max_dur:
            max_dur = cur_dur
    return {
        "max_drawdown_pct": round(max_dd * 100.0, 2),
        "max_drawdown_duration": max_dur,
        "current_drawdown_pct": round(dd_curve[-1], 2) if dd_curve else 0.0,
        "curve": dd_curve,
    }


def var_cov_var(portfolio_value: float, confidence: float, mu: float, sigma: float) -> float:
    """
    Variance-Covariance daily Value-at-Risk (Ch. 13.3.1, Eq. 13.5):
        alpha = NormalDist(mu, sigma).inv_cdf(1 - c)
        VaR = P - P * (alpha + 1)
    """
    if portfolio_value <= 0 or sigma <= 1e-12:
        return 0.0
    alpha = statistics.NormalDist(mu, sigma).inv_cdf(1.0 - confidence)
    var_val = portfolio_value - portfolio_value * (alpha + 1.0)
    return max(0.0, var_val)


def compute_risk_metrics(
    returns: List[float],
    portfolio_value: float = 100_000.0,
    equity_curve: Optional[List[float]] = None,
    annual_rf: float = 0.04,
    periods_per_year: int = 252,
) -> Dict[str, Any]:
    """
    Compute annualized Sharpe (Eq. 12.2), Sortino (Eq. 12.3), Calmar (Eq. 12.4),
    Kelly & Half-Kelly (Eq. 13.1), daily 95%/99% VaR (Eq. 13.5), and HWM drawdown.
    """
    if equity_curve is None:
        eq = [portfolio_value]
        for r in returns:
            eq.append(eq[-1] * (1.0 + r))
        equity_curve = eq

    dd_stats = compute_drawdown_stats(equity_curve)
    if len(returns) < 5:
        return {
            "annualized_return_pct": 0.0,
            "annualized_vol_pct": 0.0,
            "sharpe": 0.0,
            "sortino": 0.0,
            "calmar": 0.0,
            "kelly_fraction": 0.0,
            "half_kelly_fraction": 0.0,
            "var_95_dollar": 0.0,
            "var_99_dollar": 0.0,
            "var_95_pct": 0.0,
            "var_99_pct": 0.0,
            "max_drawdown_pct": dd_stats["max_drawdown_pct"],
            "max_drawdown_duration": dd_stats["max_drawdown_duration"],
            "current_drawdown_pct": dd_stats["current_drawdown_pct"],
            "drawdown_curve": dd_stats["curve"],
        }

    rf_per_period = annual_rf / periods_per_year
    excess = [r - rf_per_period for r in returns]
    mu_raw = _mean(returns)
    mu_ex = _mean(excess)
    sd_raw = _std(returns, ddof=1)
    sd_ex = _std(excess, ddof=1)

    ann_ret = mu_raw * periods_per_year
    ann_vol = sd_raw * math.sqrt(periods_per_year)
    sharpe = (math.sqrt(periods_per_year) * mu_ex / sd_ex) if sd_ex > 1e-12 else 0.0

    downside = [min(0.0, r - rf_per_period) for r in returns]
    down_var = sum(d * d for d in downside) / max(len(downside), 1)
    down_sd = math.sqrt(down_var)
    sortino = (math.sqrt(periods_per_year) * mu_ex / down_sd) if down_sd > 1e-12 else 0.0

    max_dd_dec = dd_stats["max_drawdown_pct"] / 100.0
    ann_ex = mu_ex * periods_per_year
    calmar = (ann_ex / max_dd_dec) if max_dd_dec > 1e-6 else 0.0

    # Continuous-time Kelly: f = mu_excess / sigma^2 (annualized units), hard-capped & drawdown-guarded
    ann_var = max(sd_ex * sd_ex * periods_per_year, 1e-8)
    raw_kelly = ann_ex / ann_var
    kelly_clamped = max(0.0, min(1.0, raw_kelly))
    half_kelly = kelly_clamped * 0.5
    hard_cap = 0.20
    cur_dd_pct = float(dd_stats["current_drawdown_pct"])
    dd_guard_limit = 15.0
    dd_scale = max(0.0, 1.0 - (cur_dd_pct / dd_guard_limit))
    kelly_guarded = min(hard_cap, kelly_clamped * 0.25) * dd_scale

    var95_param = var_cov_var(portfolio_value, 0.95, mu_raw, sd_raw)
    var99_param = var_cov_var(portfolio_value, 0.99, mu_raw, sd_raw)
    sorted_rets = sorted(returns)
    q95_idx = max(0, int(math.floor(0.05 * (len(sorted_rets) - 1))))
    q99_idx = max(0, int(math.floor(0.01 * (len(sorted_rets) - 1))))
    var95_hist = max(0.0, -sorted_rets[q95_idx] * portfolio_value)
    var99_hist = max(0.0, -sorted_rets[q99_idx] * portfolio_value)

    return {
        "annualized_return_pct": round(ann_ret * 100.0, 2),
        "annualized_vol_pct": round(ann_vol * 100.0, 2),
        "sharpe": round(sharpe, 3),
        "sharpe_risk_free_rate_pct": round(annual_rf * 100.0, 2),
        "sharpe_periods_per_year": periods_per_year,
        "sortino": round(sortino, 3),
        "calmar": round(calmar, 3),
        "kelly_fraction": round(kelly_clamped, 3),
        "half_kelly_fraction": round(half_kelly, 3),
        "kelly_hard_cap": hard_cap,
        "kelly_drawdown_guarded": round(kelly_guarded, 3),
        "kelly_drawdown_guard_limit_pct": dd_guard_limit,
        "var_method": "Parametric Normal (1D) + Historical Empirical Percentile (1D)",
        "var_horizon_days": 1,
        "var_95_dollar": round(var95_param, 2),
        "var_99_dollar": round(var99_param, 2),
        "var_95_hist_dollar": round(var95_hist, 2),
        "var_99_hist_dollar": round(var99_hist, 2),
        "var_95_pct": round((var95_param / portfolio_value) * 100.0, 2) if portfolio_value > 0 else 0.0,
        "var_99_pct": round((var99_param / portfolio_value) * 100.0, 2) if portfolio_value > 0 else 0.0,
        "max_drawdown_pct": dd_stats["max_drawdown_pct"],
        "max_drawdown_duration": dd_stats["max_drawdown_duration"],
        "current_drawdown_pct": dd_stats["current_drawdown_pct"],
        "drawdown_curve": dd_stats["curve"],
    }


def analyze_ticker(
    symbol: str,
    portfolio_value: float = 100_000.0,
    range_str: str = "1y",
) -> Dict[str, Any]:
    """Run complete Ch. 10–13 quantitative diagnostic suite for a ticker."""
    data = fetch_ohlcv_bars(symbol, range_str=range_str)
    bars = data["bars"]
    closes = [b["adj_close"] for b in bars]
    rets = compute_returns(closes)
    atr14 = compute_atr(bars, period=14)
    hurst = compute_hurst_exponent(closes)
    adf = compute_adf_test(closes)
    forecaster = evaluate_lagged_forecaster(bars)
    risk = compute_risk_metrics(rets, portfolio_value=portfolio_value)
    # Remove full drawdown array from single-ticker diagnostic payload to keep JSON compact
    risk.pop("drawdown_curve", None)

    sma20 = _mean(closes[-20:]) if len(closes) >= 20 else closes[-1]
    sma50 = _mean(closes[-50:]) if len(closes) >= 50 else closes[-1]
    sma20_std = _std(closes[-20:], ddof=1) if len(closes) >= 20 else 0.0
    zscore20 = ((closes[-1] - sma20) / sma20_std) if sma20_std > 1e-9 else 0.0

    # Strategy recommendation grounded in statistical regime
    h_val = hurst.get("hurst")
    if h_val is not None and h_val < 0.45:
        recommended_strategy = "MEAN_REVERSION_ZSCORE"
    elif h_val is not None and h_val > 0.55:
        recommended_strategy = "MA_CROSSOVER"
    elif forecaster.get("hit_rate", 0.5) >= 0.54:
        recommended_strategy = "LAGGED_FORECAST"
    else:
        recommended_strategy = "COMPOSITE_BRAIN"

    return {
        "symbol": data["symbol"],
        "exchange": data["exchange"],
        "currency": data["currency"],
        "latest_price": round(float(data["regular_market_price"]), 4),
        "last_bar_close": round(float(bars[-1]["close"]), 4),
        "as_of": data["as_of"],
        "bar_count": len(bars),
        "cleaned_count": data["cleaned_count"],
        "cached": data["cached"],
        "source": data["source"],
        "data_mode": "BACKTEST",
        "adjusted_label": "SPLIT_DIV_ADJUSTED" if "yahoo" in str(data["source"]) else "UNADJUSTED_EOD",
        "indicators": {
            "sma20": round(sma20, 4),
            "sma50": round(sma50, 4),
            "zscore20": round(zscore20, 3),
            "atr14": atr14,
            "atr14_pct": round((atr14 / closes[-1]) * 100.0, 2) if closes[-1] > 0 else 0.0,
        },
        "hurst": hurst,
        "adf": adf,
        "forecaster": forecaster,
        "risk": risk,
        "recommended_strategy": recommended_strategy,
        "disclaimer": "Historical statistical diagnostic (not live performance or financial advice).",
    }
