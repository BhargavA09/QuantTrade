"""
Market-Wide Intraday Opportunity Scanner & Brain-Ranked Picker (Pure Python 3 Stdlib)
====================================================================================
Scans thousands of US equities across NASDAQ, NYSE, and AMEX in real time—never
restricted to popular mega-caps—and ranks intraday profit opportunities using:
  1. Multi-sleeve live discovery via TradingView America Scanner (HTTPS JSON)
     with Yahoo Finance predefined screeners & trending tickers as cross-source backup.
  2. Live Quantitative Brain factor weights (from continuous_learning_engine).
  3. Parallel deep OHLCV verification via quant_brain_diagnostics:
       - Hurst exponent regime (TRENDING vs MEAN_REVERTING vs RANDOM_WALK)
       - 14-day realized ATR & 20-day Z-score
       - Chronological L2 Lagged Logistic Forecaster hit rate & P(up next)
       - Half-Kelly position sizing & Sharpe
  4. Cost-adjusted Expected Value (EV%) & Risk/Reward math accounting for slippage,
     spread/liquidity tier, and intraday anti-chasing (close-location & wick) guards.
"""

from __future__ import annotations

import json
import math
import threading
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

try:
    import quant_brain_diagnostics as qbd
    from continuous_learning_engine import continuous_learning_engine
    import intraday_microstructure as micro
    import scan_outcome_tracker as outcome_tracker
except ImportError:
    from python import quant_brain_diagnostics as qbd  # type: ignore
    from python.continuous_learning_engine import continuous_learning_engine  # type: ignore
    from python import intraday_microstructure as micro  # type: ignore
    from python import scan_outcome_tracker as outcome_tracker  # type: ignore


TRADINGVIEW_SCAN_URL = "https://scanner.tradingview.com/america/scan"
YAHOO_SCREENER_URL = "https://query1.finance.yahoo.com/v1/finance/screener/predefined/saved"
YAHOO_TRENDING_URL = "https://query1.finance.yahoo.com/v1/finance/trending/US?count=25"

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

TV_COLUMNS = [
    "name",
    "description",
    "exchange",
    "close",
    "open",
    "high",
    "low",
    "change",
    "gap",
    "volume",
    "average_volume_10d_calc",
    "relative_volume_10d_calc",
    "Value.Traded",
    "market_cap_basic",
    "sector",
    "industry",
    "ATR",
    "RSI",
    "VWAP",
    "EMA20",
    "EMA50",
    "Volatility.D",
    "Recommend.All",
]

# Used purely for honest tagging and the optional "Exclude Popular Mega-Caps" toggle.
POPULAR_SYMBOLS = {
    "AAPL", "MSFT", "NVDA", "TSLA", "AMZN", "META", "GOOGL", "GOOG",
    "SPY", "QQQ", "IWM", "DIA", "PLTR", "AMD", "NFLX", "INTC",
    "AVGO", "ORCL", "JPM", "BAC", "WMT", "COST", "KO", "DIS",
    "BA", "COIN", "HOOD", "MSTR", "SOFI", "MARA", "SNDL", "PLUG",
    "PSEC", "DNA", "BABA", "NIO", "RIVN", "MU", "QCOM", "CRM",
}

SCAN_CACHE_TTL_SEC = 90.0
_CACHE_LOCK = threading.Lock()
_SCAN_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def _safe_float(val: Any, default: float = 0.0) -> float:
    try:
        if val is None:
            return default
        num = float(val)
        return num if math.isfinite(num) else default
    except (TypeError, ValueError):
        return default


def _clamp(val: float, lo: float, hi: float) -> float:
    return max(lo, min(hi, val))


def _price_decimals(price: float) -> int:
    if price > 0 and price < 1.0:
        return 4
    if price > 0 and price < 5.0:
        return 3
    return 2


def _cap_tier(market_cap: float, price: float) -> str:
    if price > 0 and price < 5.0:
        return "PENNY_RUNNER"
    if market_cap <= 0:
        return "SMALL_CAP"
    if market_cap >= 200_000_000_000:
        return "MEGA_CAP"
    if market_cap >= 10_000_000_000:
        return "LARGE_CAP"
    if market_cap >= 2_000_000_000:
        return "MID_CAP"
    if market_cap >= 300_000_000:
        return "SMALL_CAP"
    return "MICRO_CAP"


def _clean_symbol(raw: Any) -> str:
    s = str(raw or "").strip().upper()
    if ":" in s:
        s = s.split(":", 1)[1].strip()
    # Skip preferred/warrant/unit tickers that behave poorly intraday
    if any(tok in s for tok in ("/", "^", " ")):
        return ""
    cleaned = qbd.sanitize_ticker(s)
    if not cleaned:
        return ""
    # Skip obvious 5-letter Nasdaq warrants/units/rights
    if len(cleaned) == 5 and cleaned[-1] in ("W", "R", "U") and cleaned.isalpha():
        return ""
    return cleaned


def _http_post_json(url: str, payload: Dict[str, Any], timeout: float = 8.0) -> Optional[Dict[str, Any]]:
    body = json.dumps(payload).encode("utf-8")
    req = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="ignore")
            return json.loads(raw)
    except Exception:
        return None


def _http_get_json(url: str, timeout: float = 7.0) -> Optional[Dict[str, Any]]:
    req = urllib.request.Request(
        url,
        headers={
            "Accept": "application/json",
            "User-Agent": USER_AGENT,
        },
        method="GET",
    )
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="ignore")
            return json.loads(raw)
    except Exception:
        return None


def _build_tv_sleeves(min_price: float, max_price: float, min_dollar_vol: float) -> List[Tuple[str, Dict[str, Any]]]:
    base_filters = [
        {"left": "type", "operation": "in_range", "right": ["stock"]},
        {"left": "subtype", "operation": "in_range", "right": ["common", "foreign-issuer"]},
        {"left": "exchange", "operation": "in_range", "right": ["NASDAQ", "NYSE", "AMEX"]},
        {"left": "volume", "operation": "greater", "right": 300000},
        {"left": "close", "operation": "in_range", "right": [min_price, max_price]},
        {"left": "Value.Traded", "operation": "greater", "right": min_dollar_vol},
    ]

    sleeves: List[Tuple[str, Dict[str, Any]]] = [
        (
            "MOMENTUM",
            {
                "filter": base_filters + [
                    {"left": "relative_volume_10d_calc", "operation": "greater", "right": 1.2},
                    {"left": "change", "operation": "in_range", "right": [2.0, 45.0]},
                    {"left": "RSI", "operation": "in_range", "right": [42, 78]},
                ],
                "options": {"lang": "en"},
                "columns": TV_COLUMNS,
                "sort": {"sortBy": "relative_volume_10d_calc", "sortOrder": "desc"},
                "range": [0, 35],
            },
        ),
        (
            "HIDDEN_GEMS",
            {
                "filter": base_filters + [
                    {"left": "market_cap_basic", "operation": "in_range", "right": [50_000_000, 12_000_000_000]},
                    {"left": "relative_volume_10d_calc", "operation": "greater", "right": 1.3},
                    {"left": "Volatility.D", "operation": "greater", "right": 2.5},
                    {"left": "change", "operation": "in_range", "right": [1.5, 40.0]},
                ],
                "options": {"lang": "en"},
                "columns": TV_COLUMNS,
                "sort": {"sortBy": "relative_volume_10d_calc", "sortOrder": "desc"},
                "range": [0, 35],
            },
        ),
        (
            "BREAKOUT",
            {
                "filter": base_filters + [
                    {"left": "gap", "operation": "greater", "right": 1.5},
                    {"left": "relative_volume_10d_calc", "operation": "greater", "right": 1.25},
                    {"left": "change", "operation": "in_range", "right": [1.0, 50.0]},
                ],
                "options": {"lang": "en"},
                "columns": TV_COLUMNS,
                "sort": {"sortBy": "gap", "sortOrder": "desc"},
                "range": [0, 30],
            },
        ),
        (
            "MEAN_REVERSION",
            {
                "filter": [
                    {"left": "type", "operation": "in_range", "right": ["stock"]},
                    {"left": "subtype", "operation": "in_range", "right": ["common", "foreign-issuer"]},
                    {"left": "exchange", "operation": "in_range", "right": ["NASDAQ", "NYSE", "AMEX"]},
                    {"left": "volume", "operation": "greater", "right": 500000},
                    {"left": "close", "operation": "in_range", "right": [max(2.0, min_price), max_price]},
                    {"left": "Value.Traded", "operation": "greater", "right": max(5_000_000.0, min_dollar_vol)},
                    {"left": "RSI", "operation": "less", "right": 36},
                    {"left": "change", "operation": "in_range", "right": [-28.0, -1.5]},
                ],
                "options": {"lang": "en"},
                "columns": TV_COLUMNS,
                "sort": {"sortBy": "Value.Traded", "sortOrder": "desc"},
                "range": [0, 30],
            },
        ),
        (
            "PENNY",
            {
                "filter": [
                    {"left": "type", "operation": "in_range", "right": ["stock"]},
                    {"left": "subtype", "operation": "in_range", "right": ["common", "foreign-issuer"]},
                    {"left": "exchange", "operation": "in_range", "right": ["NASDAQ", "NYSE", "AMEX"]},
                    {"left": "close", "operation": "in_range", "right": [max(0.50, min_price), min(5.0, max_price)]},
                    {"left": "Value.Traded", "operation": "greater", "right": max(2_000_000.0, min_dollar_vol * 0.6)},
                    {"left": "relative_volume_10d_calc", "operation": "greater", "right": 1.3},
                    {"left": "change", "operation": "in_range", "right": [2.0, 60.0]},
                ],
                "options": {"lang": "en"},
                "columns": TV_COLUMNS,
                "sort": {"sortBy": "Value.Traded", "sortOrder": "desc"},
                "range": [0, 25],
            },
        ),
        (
            "LIQUID_MOVERS",
            {
                "filter": base_filters + [
                    {"left": "Volatility.D", "operation": "in_range", "right": [2.0, 22.0]},
                    {"left": "Value.Traded", "operation": "greater", "right": max(15_000_000.0, min_dollar_vol)},
                ],
                "options": {"lang": "en"},
                "columns": TV_COLUMNS,
                "sort": {"sortBy": "change", "sortOrder": "desc"},
                "range": [0, 30],
            },
        ),
        (
            "SHORT",
            {
                "filter": [
                    {"left": "type", "operation": "in_range", "right": ["stock"]},
                    {"left": "subtype", "operation": "in_range", "right": ["common", "foreign-issuer"]},
                    {"left": "exchange", "operation": "in_range", "right": ["NASDAQ", "NYSE", "AMEX"]},
                    {"left": "volume", "operation": "greater", "right": 600000},
                    {"left": "close", "operation": "in_range", "right": [max(5.0, min_price), max_price]},
                    {"left": "Value.Traded", "operation": "greater", "right": max(10_000_000.0, min_dollar_vol)},
                    {"left": "relative_volume_10d_calc", "operation": "greater", "right": 1.3},
                    {"left": "change", "operation": "in_range", "right": [-35.0, -2.5]},
                ],
                "options": {"lang": "en"},
                "columns": TV_COLUMNS,
                "sort": {"sortBy": "relative_volume_10d_calc", "sortOrder": "desc"},
                "range": [0, 30],
            },
        ),
    ]
    return sleeves


def _parse_tv_row(row_vals: List[Any], sleeve: str) -> Optional[Dict[str, Any]]:
    raw = dict(zip(TV_COLUMNS, row_vals))
    sym = _clean_symbol(raw.get("name"))
    price = _safe_float(raw.get("close"))
    if not sym or price <= 0:
        return None
    opn = _safe_float(raw.get("open"), price)
    hi = max(_safe_float(raw.get("high"), price), price)
    lo = min(_safe_float(raw.get("low"), price), price)
    vol = _safe_float(raw.get("volume"))
    avg_vol = _safe_float(raw.get("average_volume_10d_calc"), vol)
    rvol = _safe_float(raw.get("relative_volume_10d_calc"), (vol / avg_vol) if avg_vol > 0 else 1.0)
    dollar_vol = _safe_float(raw.get("Value.Traded"), vol * price)
    mcap = _safe_float(raw.get("market_cap_basic"), 0.0)
    change_pct = _safe_float(raw.get("change"))
    gap_pct = _safe_float(raw.get("gap"))
    atr = _safe_float(raw.get("ATR"), 0.0)
    vwap = _safe_float(raw.get("VWAP"), price)
    rsi = _safe_float(raw.get("RSI"), 50.0)
    ema20 = _safe_float(raw.get("EMA20"), price)
    ema50 = _safe_float(raw.get("EMA50"), price)
    vol_d = _safe_float(raw.get("Volatility.D"), (atr / price * 100.0) if (atr > 0 and price > 0) else 2.5)
    tv_rec = _safe_float(raw.get("Recommend.All"), 0.0)

    rng = max(1e-6, hi - lo)
    close_loc = _clamp((price - lo) / rng, 0.0, 1.0) if hi > lo else 0.5
    atr_pct = _clamp((atr / price) if atr > 0 else (vol_d / 100.0), 0.008, 0.16)

    return {
        "ticker": sym,
        "name": str(raw.get("description") or sym).strip()[:64],
        "exchange": str(raw.get("exchange") or "US").upper(),
        "sector": str(raw.get("sector") or "Equities"),
        "industry": str(raw.get("industry") or ""),
        "price": price,
        "open": opn,
        "high": hi,
        "low": lo,
        "changePercent": change_pct,
        "gapPercent": gap_pct,
        "volume": vol,
        "avgVolume10d": avg_vol,
        "relativeVolume": _clamp(rvol, 0.1, 250.0),
        "dollarVolume": dollar_vol,
        "marketCap": mcap,
        "vwap": vwap if vwap > 0 else price,
        "atr": atr if atr > 0 else price * atr_pct,
        "atrPct": atr_pct,
        "rsi": _clamp(rsi, 1.0, 99.0),
        "ema20": ema20 if ema20 > 0 else price,
        "ema50": ema50 if ema50 > 0 else price,
        "volatilityDailyPct": vol_d,
        "tvRecommend": tv_rec,
        "closeLocation": close_loc,
        "sleeves": [sleeve],
        "source": "TradingView-America-Scanner",
        "isPopular": sym in POPULAR_SYMBOLS or mcap >= 200_000_000_000,
        "capTier": _cap_tier(mcap, price),
    }


def _fetch_yahoo_backup_candidates(min_price: float, max_price: float, min_dollar_vol: float) -> List[Dict[str, Any]]:
    """Cross-source discovery from Yahoo Finance predefined screeners & US trending list."""
    out: List[Dict[str, Any]] = []
    scr_map = {
        "day_gainers": "MOMENTUM",
        "small_cap_gainers": "HIDDEN_GEMS",
        "day_losers": "MEAN_REVERSION",
        "most_actives": "LIQUID_MOVERS",
    }

    def _pull(scr_id: str, sleeve: str) -> List[Dict[str, Any]]:
        url = f"{YAHOO_SCREENER_URL}?formatted=false&scrIds={scr_id}&count=25"
        data = _http_get_json(url, timeout=6.5)
        quotes = (
            ((data or {}).get("finance") or {}).get("result") or [{}]
        )[0].get("quotes") or []
        items: List[Dict[str, Any]] = []
        for q in quotes:
            sym = _clean_symbol(q.get("symbol"))
            price = _safe_float(q.get("regularMarketPrice"))
            vol = _safe_float(q.get("regularMarketVolume"))
            avg_vol = _safe_float(q.get("averageDailyVolume10Day") or q.get("averageDailyVolume3Month"), vol)
            dvol = price * vol
            if not sym or price < min_price or price > max_price or dvol < min_dollar_vol:
                continue
            hi = max(_safe_float(q.get("regularMarketDayHigh"), price), price)
            lo = min(_safe_float(q.get("regularMarketDayLow"), price), price)
            opn = _safe_float(q.get("regularMarketOpen"), price)
            rng = max(1e-6, hi - lo)
            close_loc = _clamp((price - lo) / rng, 0.0, 1.0) if hi > lo else 0.5
            mcap = _safe_float(q.get("marketCap"), 0.0)
            chg = _safe_float(q.get("regularMarketChangePercent"), 0.0)
            rvol = (vol / avg_vol) if avg_vol > 0 else 1.0
            est_atr_pct = _clamp((hi - lo) / max(1e-6, price), 0.012, 0.14)
            items.append({
                "ticker": sym,
                "name": str(q.get("shortName") or q.get("longName") or sym)[:64],
                "exchange": str(q.get("fullExchangeName") or q.get("exchange") or "US").upper(),
                "sector": "Equities",
                "industry": "",
                "price": price,
                "open": opn,
                "high": hi,
                "low": lo,
                "changePercent": chg,
                "gapPercent": 0.0,
                "volume": vol,
                "avgVolume10d": avg_vol,
                "relativeVolume": _clamp(rvol, 0.1, 100.0),
                "dollarVolume": dvol,
                "marketCap": mcap,
                "vwap": (hi + lo + price) / 3.0,
                "atr": price * est_atr_pct,
                "atrPct": est_atr_pct,
                "rsi": 30.0 if chg <= -4.0 else (66.0 if chg >= 4.0 else 52.0),
                "ema20": price * (0.98 if chg > 2 else 1.02 if chg < -2 else 1.0),
                "ema50": price,
                "volatilityDailyPct": est_atr_pct * 100.0,
                "tvRecommend": 0.0,
                "closeLocation": close_loc,
                "sleeves": [sleeve],
                "source": f"Yahoo-{scr_id}",
                "isPopular": sym in POPULAR_SYMBOLS or mcap >= 200_000_000_000,
                "capTier": _cap_tier(mcap, price),
            })
        return items

    with ThreadPoolExecutor(max_workers=4) as ex:
        futs = [ex.submit(_pull, sid, slv) for sid, slv in scr_map.items()]
        for f in as_completed(futs):
            try:
                out.extend(f.result())
            except Exception:
                pass
    return out


def _prescore_candidate(cand: Dict[str, Any], weights: Dict[str, float]) -> Tuple[float, str, str]:
    """
    Fast pre-scoring using live continuous-learning Brain weights to select top
    diverse candidates for deep OHLCV verification.
    Returns (score_0_100, primary_setup, direction).
    """
    w_mom = _safe_float(weights.get("momentum"), 0.28)
    w_mr = _safe_float(weights.get("mean_reversion"), 0.20)
    w_brk = _safe_float(weights.get("pattern_breakout"), 0.18)
    w_vol_pen = _safe_float(weights.get("volatility_penalty"), 0.10)
    w_flow = _safe_float(weights.get("order_flow"), 0.08)

    price = cand["price"]
    vwap = cand["vwap"]
    ema20 = cand["ema20"]
    ema50 = cand["ema50"]
    rsi = cand["rsi"]
    chg = cand["changePercent"]
    gap = cand["gapPercent"]
    rvol = cand["relativeVolume"]
    dvol = cand["dollarVolume"]
    close_loc = cand["closeLocation"]
    atr_pct = cand["atrPct"]
    sleeves = set(cand.get("sleeves") or [])

    # Liquidity / institutional participation score (0..1)
    liq_score = _clamp((math.log10(max(1.0, dvol)) - 5.8) / 2.6, 0.0, 1.0)
    rvol_score = _clamp((math.log2(max(1.0, rvol))) / 4.0, 0.0, 1.0)
    flow_score = 0.55 * rvol_score + 0.45 * liq_score

    # Anti-wick-reversal guard: penalize stocks that spiked & dumped hard intraday
    # (e.g., opened at 2.04, spiked to 2.89, closed at 1.19 -> close_loc ~0.02!)
    is_bull_bar = price >= cand["open"] * 0.995
    vwap_dist_pct = ((price - vwap) / vwap * 100.0) if vwap > 0 else 0.0

    # Momentum / Breakout quality
    mom_raw = 0.0
    if chg > 0:
        mom_raw += _clamp(chg / 14.0, 0.0, 1.0) * 0.45
    if price >= vwap * 0.995:
        mom_raw += 0.25
    if price >= ema20:
        mom_raw += 0.15
    if ema20 >= ema50:
        mom_raw += 0.15
    mom_score = mom_raw * (0.45 + 0.55 * close_loc)

    # Breakout / Gap-and-go quality
    brk_raw = 0.0
    if gap >= 1.5:
        brk_raw += _clamp(gap / 10.0, 0.0, 1.0) * 0.40
    if close_loc >= 0.65:
        brk_raw += _clamp((close_loc - 0.5) * 2.0, 0.0, 1.0) * 0.35
    if rvol >= 1.5:
        brk_raw += _clamp(rvol / 6.0, 0.0, 1.0) * 0.25
    brk_score = brk_raw if is_bull_bar else brk_raw * 0.35

    # Mean reversion oversold bounce quality (RSI < 38, liquid, stabilizing)
    mr_score = 0.0
    if rsi < 39.0:
        mr_score = _clamp((42.0 - rsi) / 22.0, 0.0, 1.0) * (0.55 + 0.45 * liq_score)
        if chg <= -2.0 and chg >= -22.0:
            mr_score *= 1.15
        if close_loc >= 0.30:
            mr_score *= 1.10  # buyers stepping in off the low!
    mr_score = _clamp(mr_score, 0.0, 1.0)

    # Volatility / blow-off / pump-dump penalty
    penalty = 0.0
    if atr_pct > 0.08:
        penalty += _clamp((atr_pct - 0.08) / 0.10, 0.0, 0.6)
    if rsi > 79.0:
        penalty += _clamp((rsi - 79.0) / 16.0, 0.0, 0.55)
    if chg > 32.0:
        penalty += _clamp((chg - 32.0) / 40.0, 0.0, 0.55)
    if chg > 0 and close_loc < 0.30:
        penalty += 0.55  # classic intraday fade/trap
    if vwap_dist_pct > 18.0:
        penalty += 0.35  # dangerously stretched above VWAP

    # Short breakdown quality (liquid red stock rejecting VWAP with weak close location)
    short_score = 0.0
    if chg <= -2.5 and price < vwap and price >= 5.0 and close_loc <= 0.35:
        short_score = _clamp(abs(chg) / 16.0, 0.0, 1.0) * 0.40
        short_score += _clamp((0.5 - close_loc) * 2.0, 0.0, 1.0) * 0.30
        short_score += flow_score * 0.30
        if rsi > 25.0 and rsi < 52.0:
            short_score *= 1.12
        elif rsi <= 22.0:
            short_score *= 0.65  # avoid shorting deeply washed-out capitulation
    short_score = _clamp(short_score, 0.0, 1.0)

    # Pick dominant setup sleeve
    if "SHORT" in sleeves and short_score >= 0.56 and close_loc <= 0.32 and rsi >= 28.0:
        setup = "BREAKDOWN_SHORT"
        direction = "SHORT"
        base_alpha = 0.45 * short_score + 0.25 * flow_score + 0.20 * liq_score + 0.10 * max(0.0, 1.0 - penalty)
    elif mr_score >= 0.55 and ("MEAN_REVERSION" in sleeves or rsi < 36.0):
        setup = "OVERSOLD_BOUNCE"
        direction = "LONG"
        base_alpha = 0.45 * mr_score + 0.25 * flow_score + 0.15 * liq_score + 0.15 * max(0.0, 1.0 - penalty)
    elif "PENNY" in sleeves and price < 5.0 and mom_score >= 0.35:
        setup = "PENNY_RUNNER"
        direction = "LONG"
        base_alpha = 0.38 * mom_score + 0.30 * flow_score + 0.22 * brk_score + 0.10 * liq_score
    elif "BREAKOUT" in sleeves and gap >= 2.0 and close_loc >= 0.60:
        setup = "GAP_AND_GO"
        direction = "LONG"
        base_alpha = 0.36 * brk_score + 0.34 * mom_score + 0.22 * flow_score + 0.08 * liq_score
    elif price >= vwap and close_loc >= 0.62 and mom_score >= 0.42:
        setup = "MOMENTUM_BREAKOUT" if rvol >= 2.0 else "VWAP_CONTINUATION"
        direction = "LONG"
        base_alpha = 0.40 * mom_score + 0.28 * brk_score + 0.24 * flow_score + 0.08 * liq_score
    elif short_score >= 0.52 and "MEAN_REVERSION" not in sleeves:
        setup = "BREAKDOWN_SHORT"
        direction = "SHORT"
        base_alpha = 0.42 * short_score + 0.28 * flow_score + 0.20 * liq_score + 0.10 * max(0.0, 1.0 - penalty)
    else:
        setup = "MOMENTUM_WATCH" if chg >= 0 else "PULLBACK_RECLAIM"
        direction = "LONG"
        base_alpha = 0.35 * mom_score + 0.25 * mr_score + 0.25 * flow_score + 0.15 * liq_score

    # Apply live Brain factor weighting scale
    weight_norm = max(0.2, w_mom + w_mr + w_brk + w_flow)
    weighted_edge = (
        (w_mom * mom_score + w_mr * mr_score + w_brk * brk_score + w_flow * flow_score)
        / weight_norm
    )
    combined = (0.55 * base_alpha + 0.45 * weighted_edge) - (w_vol_pen * 1.4 + 0.20) * penalty

    # Small bonus for actionable mid/small-cap edge (not mega-cap sluggishness)
    if cand["capTier"] in ("SMALL_CAP", "MID_CAP") and dvol >= 5_000_000 and 0.022 <= atr_pct <= 0.075:
        combined += 0.06
    elif cand["capTier"] == "MICRO_CAP" and dvol >= 5_000_000 and close_loc >= 0.55 and 0.03 <= atr_pct <= 0.09:
        combined += 0.04

    score = _clamp(combined * 105.0, 10.0, 96.0)
    return round(score, 1), setup, direction


def _enrich_with_brain_diagnostics(
    cand: Dict[str, Any],
    prescore: float,
    setup: str,
    direction: str,
    brain_weights: Dict[str, float],
    portfolio_value: float = 100000.0,
    market_regime: Optional[Dict[str, Any]] = None,
    intraday_ctx: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    """
    Runs real historical OHLCV verification via quant_brain_diagnostics plus live
    5m intraday microstructure (VWAP, ORB, 5m ATR/RSI), catalyst risk screening,
    SPY/QQQ regime gating, and Bayesian outcome calibration.
    """
    sym = cand["ticker"]
    price = cand["price"]
    dec = _price_decimals(price)
    is_short = (direction == "SHORT")

    diag: Optional[Dict[str, Any]] = None
    try:
        diag = qbd.analyze_ticker(sym, portfolio_value=portfolio_value, range_str="6mo")
        if diag and diag.get("error"):
            diag = None
    except Exception:
        diag = None

    # Pull 5m intraday microstructure + catalyst risk (pre-fetched in batch when available)
    if intraday_ctx:
        intra = intraday_ctx.get("intraday") or {}
        catalyst = intraday_ctx.get("catalyst") or {}
    else:
        intra = micro.fetch_intraday_summary(sym)
        catalyst = micro.fetch_catalyst_risk(sym)

    # Use live 5m session VWAP & spot when available for true intraday accuracy
    vwap = _safe_float(intra.get("sessionVwap"), cand["vwap"]) if intra.get("ok") else cand["vwap"]
    if vwap <= 0:
        vwap = cand["vwap"]
    orb_status = str(intra.get("orbStatus") or "UNAVAILABLE")
    micro_trend = str(intra.get("microTrend") or "UNAVAILABLE")
    slope_30m_pct = _safe_float(intra.get("slope30mPct"), 0.0)
    rsi_5m = intra.get("rsi5m")
    atr_5m_pct = intra.get("atr5mPct")
    intraday_rvol = _safe_float(intra.get("intradayRvol"), 1.0)
    last_bar_et = str(intra.get("lastBarTimeET") or "")

    # Use realized 14-day ATR from historical bars when available, else scanner ATR
    atr_pct = cand["atrPct"]
    hurst_val: Optional[float] = None
    hurst_regime = "UNVERIFIED"
    zscore20: Optional[float] = None
    hit_rate: Optional[float] = None
    prob_up: Optional[float] = None
    forecast_dir = "NEUTRAL"
    sharpe = 0.0
    half_kelly = 0.0
    bar_count = 0

    if diag:
        bar_count = int(diag.get("bar_count") or 0)
        ind = diag.get("indicators") or {}
        if _safe_float(ind.get("atr14_pct"), 0.0) > 0:
            atr_pct = _clamp(_safe_float(ind.get("atr14_pct")) / 100.0, 0.008, 0.14)
        zscore20 = ind.get("zscore20")
        h_obj = diag.get("hurst") or {}
        hurst_val = h_obj.get("hurst")
        hurst_regime = str(h_obj.get("regime") or "RANDOM_WALK")
        fc = diag.get("forecaster") or {}
        hit_rate = fc.get("hit_rate")
        prob_up = fc.get("prob_up_next")
        forecast_dir = str(fc.get("predicted_direction") or "NEUTRAL")
        risk_obj = diag.get("risk") or {}
        sharpe = _safe_float(risk_obj.get("sharpe"), 0.0)
        half_kelly = _safe_float(risk_obj.get("half_kelly_fraction"), 0.0)

    # Regime, 5m microstructure & catalyst adjustments
    regime_adj = 0.0
    regime_note = ""
    if setup == "OVERSOLD_BOUNCE":
        if hurst_regime == "MEAN_REVERTING":
            regime_adj += 6.5
            regime_note = f"Hurst {hurst_val:.2f} confirms mean-reverting snapback behavior"
        elif hurst_regime == "TRENDING" and (zscore20 is not None and zscore20 < -2.2):
            regime_adj -= 5.0
            regime_note = f"Caution: Hurst {hurst_val:.2f} is trending — wait for green reclaim candle"
    elif is_short:
        if hurst_regime == "TRENDING":
            regime_adj += 5.5
            regime_note = f"Hurst {hurst_val:.2f} supports downside breakdown continuation"
    else:
        if hurst_regime == "TRENDING":
            regime_adj += 5.5
            regime_note = f"Hurst {hurst_val:.2f} confirms persistent trend continuation"
        elif hurst_regime == "MEAN_REVERTING":
            regime_adj -= 2.5
            regime_note = f"Hurst {hurst_val:.2f} favors taking quick scalp trims rather than chasing"

    # Lagged logistic forecaster alignment
    if hit_rate is not None and hit_rate > 0:
        if not is_short:
            if hit_rate >= 0.55 and forecast_dir == "UP":
                regime_adj += 6.0
            elif hit_rate >= 0.52 and forecast_dir == "UP":
                regime_adj += 3.0
            elif hit_rate >= 0.54 and forecast_dir == "DOWN":
                regime_adj -= 6.5
        else:
            if hit_rate >= 0.54 and forecast_dir == "DOWN":
                regime_adj += 6.0
            elif hit_rate >= 0.55 and forecast_dir == "UP":
                regime_adj -= 6.0

    # 5m intraday microstructure confirmation
    if intra.get("ok"):
        if not is_short:
            if orb_status == "ORB_BREAKOUT_UP":
                regime_adj += 5.0
            elif orb_status == "ORB_BREAKDOWN":
                regime_adj -= 5.5
            if micro_trend == "BULLISH":
                regime_adj += 3.5
            elif micro_trend == "BEARISH" and setup != "OVERSOLD_BOUNCE":
                regime_adj -= 4.0
        else:
            if orb_status == "ORB_BREAKDOWN":
                regime_adj += 5.5
            elif orb_status == "ORB_BREAKOUT_UP":
                regime_adj -= 6.5
            if micro_trend == "BEARISH":
                regime_adj += 3.5
            elif micro_trend == "BULLISH":
                regime_adj -= 5.0

    # Broad market SPY/QQQ regime alignment
    mkt_regime_name = str((market_regime or {}).get("regime") or "NEUTRAL")
    long_mult = _safe_float((market_regime or {}).get("longSizeMult"), 1.0)
    short_mult = _safe_float((market_regime or {}).get("shortSizeMult"), 0.8)
    size_mult = short_mult if is_short else long_mult
    if mkt_regime_name == "RISK_OFF":
        regime_adj += (4.5 if is_short else -4.0)
    elif mkt_regime_name == "RISK_ON":
        regime_adj += (-3.5 if is_short else 2.5)

    # Catalyst risk / boost filter (prevents buying dilution/offering/halt knives)
    cat_sentiment = str(catalyst.get("sentiment") or "NEUTRAL")
    cat_tag = str(catalyst.get("tag") or "NO_NEWS")
    cat_toxic = bool(catalyst.get("isToxic"))
    cat_penalty = _safe_float(catalyst.get("riskPenalty"), 0.0)
    cat_boost = _safe_float(catalyst.get("bullishBoost"), 0.0)
    cat_headline = str(catalyst.get("topHeadline") or "")
    if not is_short:
        regime_adj -= cat_penalty
        regime_adj += cat_boost
    else:
        # Toxic news confirms downside for shorts (still cap boost for halt risk)
        if cat_tag not in ("HALT_RISK", "BANKRUPTCY", "DELISTING"):
            regime_adj += min(8.0, cat_penalty * 0.4)
        regime_adj -= cat_boost * 0.8

    if not is_short and sharpe > 1.2:
        regime_adj += 3.0
    elif not is_short and sharpe < -0.5:
        regime_adj -= 3.0

    final_score = round(_clamp(prescore + regime_adj, 12.0, 96.0), 1)

    # Calibrated intraday entry / stop / target geometry using real ATR & 5m VWAP
    if is_short:
        entry_anchor = price * 1.003
        stop_mult = 0.85
        tp1_mult = 0.85
        tp2_mult = 1.65
        window_label = "09:45 - 14:30 EST (VWAP Rejection Short)"
    elif setup == "OVERSOLD_BOUNCE":
        entry_anchor = price * 0.996
        stop_mult = 0.85
        tp1_mult = 0.80
        tp2_mult = 1.55
        window_label = "09:45 - 11:30 AM EST (Flush Reclaim)"
    elif setup == "PENNY_RUNNER":
        entry_anchor = min(price, vwap * 1.03) if vwap > 0 and price > vwap * 1.05 else price
        stop_mult = 0.75
        tp1_mult = 0.85
        tp2_mult = 1.70
        window_label = "09:35 - 10:30 AM EST (Momentum Burst)"
    elif setup == "GAP_AND_GO":
        entry_anchor = price * (0.995 if cand["closeLocation"] >= 0.7 else 0.992)
        stop_mult = 0.80
        tp1_mult = 0.80
        tp2_mult = 1.60
        window_label = "09:35 - 10:45 AM EST (Opening Drive)"
    else:
        entry_anchor = price * 0.997
        stop_mult = 0.85
        tp1_mult = 0.85
        tp2_mult = 1.65
        window_label = "09:35 - 11:00 AM EST (Trend Continuation)"

    eff_atr_pct = _clamp(atr_pct, 0.010, 0.11)
    stop_pct = _clamp(eff_atr_pct * stop_mult, 0.010, 0.085)
    tp1_pct = _clamp(eff_atr_pct * tp1_mult, 0.012, 0.090)
    tp2_pct = _clamp(eff_atr_pct * tp2_mult, 0.022, 0.165)

    if not is_short:
        buy_entry = round(entry_anchor, dec)
        buy_zone_min = round(buy_entry * (1.0 - stop_pct * 0.35), dec)
        buy_zone_max = round(max(buy_entry, price * 1.002), dec)
        hard_stop = round(max(0.01, buy_entry * (1.0 - stop_pct)), dec)
        scalp_trim = round(buy_entry * (1.0 + tp1_pct), dec)
        out_price_cap = round(buy_entry * (1.0 + tp2_pct), dec)
        risk_amt = max(1e-6, buy_entry - hard_stop)
        rr_ratio = round((out_price_cap - buy_entry) / risk_amt, 2)
        tp2_gain_pct = round(((out_price_cap - buy_entry) / max(1e-6, buy_entry)) * 100.0, 2)
        tp1_gain_pct = round(((scalp_trim - buy_entry) / max(1e-6, buy_entry)) * 100.0, 2)
        stop_risk_pct = round(((buy_entry - hard_stop) / max(1e-6, buy_entry)) * 100.0, 2)
    else:
        buy_entry = round(entry_anchor, dec)
        buy_zone_min = round(price * 0.998, dec)
        buy_zone_max = round(buy_entry * (1.0 + stop_pct * 0.35), dec)
        hard_stop = round(buy_entry * (1.0 + stop_pct), dec)
        scalp_trim = round(max(0.01, buy_entry * (1.0 - tp1_pct)), dec)
        out_price_cap = round(max(0.01, buy_entry * (1.0 - tp2_pct)), dec)
        risk_amt = max(1e-6, hard_stop - buy_entry)
        rr_ratio = round((buy_entry - out_price_cap) / risk_amt, 2)
        tp2_gain_pct = round(((buy_entry - out_price_cap) / max(1e-6, buy_entry)) * 100.0, 2)
        tp1_gain_pct = round(((buy_entry - scalp_trim) / max(1e-6, buy_entry)) * 100.0, 2)
        stop_risk_pct = round(((hard_stop - buy_entry) / max(1e-6, buy_entry)) * 100.0, 2)

    # Dynamic liquidity & volatility-aware round-trip cost (spread + slippage + fees)
    dvol_m = cand["dollarVolume"] / 1_000_000.0
    liq_slip = 0.06 if dvol_m >= 50 else (0.12 if dvol_m >= 15 else (0.20 if dvol_m >= 5 else 0.32))
    vol_slip = _clamp(eff_atr_pct * 1.6, 0.02, 0.14)
    short_borrow = 0.05 if is_short else 0.0
    roundtrip_cost_pct = round(_clamp(liq_slip + vol_slip + short_borrow, 0.08, 0.55), 2)

    # Win probability blending forecaster + Bayesian empirical outcome calibration
    p_base = 0.42 + (final_score - 50.0) * 0.0040
    dir_fc_prob = (1.0 - _safe_float(prob_up, 0.5)) if is_short else _safe_float(prob_up, p_base)
    if prob_up is not None and 0.05 < prob_up < 0.95:
        p_heur = 0.65 * p_base + 0.35 * dir_fc_prob
    elif hit_rate is not None and 0.2 < hit_rate < 0.9:
        p_heur = 0.65 * p_base + 0.35 * _safe_float(hit_rate, p_base)
    else:
        p_heur = p_base
    p_heur = _clamp(p_heur, 0.34, 0.64)

    p_win, cal_meta = outcome_tracker.get_calibrated_win_prob(setup, p_heur)

    blended_win_pct = 0.5 * tp1_gain_pct + 0.5 * tp2_gain_pct
    ev_pct = round(p_win * blended_win_pct - (1.0 - p_win) * stop_risk_pct - roundtrip_cost_pct, 2)

    # Half-Kelly position sizing scaled by SPY/QQQ market regime multiplier
    kelly_raw = (half_kelly if (half_kelly > 0 and not is_short) else max(0.0, (p_win - (1.0 - p_win) / max(0.5, rr_ratio)) * 0.5))
    kelly_raw *= size_mult
    if cand["capTier"] in ("PENNY_RUNNER", "MICRO_CAP"):
        alloc_pct = round(_clamp(kelly_raw * 100.0, 1.5, 6.0), 1)
    else:
        alloc_pct = round(_clamp(kelly_raw * 100.0, 2.0, 12.0), 1)

    if cat_toxic and not is_short:
        rec_label = "AVOID_CATALYST"
    elif is_short and final_score >= 64 and ev_pct >= 0.25:
        rec_label = "STRONG_SHORT"
    elif not is_short and final_score >= 66 and ev_pct >= 0.35:
        rec_label = "STRONG_BUY"
    elif final_score >= 54 and ev_pct >= 0.05:
        rec_label = "SHORT_ON_POP" if is_short else "BUY_ON_PULLBACK"
    else:
        rec_label = "WATCH_SETUP"

    mcap_str = (
        f"${cand['marketCap']/1e9:.1f}B" if cand["marketCap"] >= 1e9
        else (f"${cand['marketCap']/1e6:.0f}M" if cand["marketCap"] >= 1e6 else "Micro")
    )
    vwap_state = "above 5m VWAP" if price >= vwap else "below 5m VWAP"
    thesis_parts = [
        f"RVol {cand['relativeVolume']:.1f}x with ${dvol_m:.1f}M traded ({cand['exchange']}, {mcap_str})",
        f"{vwap_state} · ORB: {orb_status.replace('_', ' ')}",
    ]
    if regime_note:
        thesis_parts.append(regime_note)
    if hit_rate is not None:
        thesis_parts.append(f"Lagged forecaster {round(hit_rate*100, 1)}% OOS hit rate ({forecast_dir})")
    if cat_sentiment in ("TOXIC", "BULLISH"):
        thesis_parts.append(f"Catalyst {cat_tag}: {cat_headline[:80]}")

    risk_flags: List[str] = []
    if cat_toxic and not is_short:
        risk_flags.append(f"TOXIC CATALYST ({cat_tag}): avoid catching falling knife")
    elif cat_sentiment == "NEGATIVE" and not is_short:
        risk_flags.append(f"Negative headline risk ({cat_tag})")
    if cand["capTier"] in ("PENNY_RUNNER", "MICRO_CAP"):
        risk_flags.append("High volatility micro/penny cap — use limit orders only")
    if cand["rsi"] > 74 and not is_short:
        risk_flags.append(f"Elevated RSI ({cand['rsi']:.0f}) — wait for pullback toward buy zone")
    if is_short and cand["rsi"] < 26:
        risk_flags.append(f"Deeply oversold RSI ({cand['rsi']:.0f}) — short squeeze risk")
    if mkt_regime_name == "RISK_OFF" and not is_short:
        risk_flags.append("SPY/QQQ RISK-OFF tape — size reduced 50%")
    if dvol_m < 8.0:
        risk_flags.append("Moderate liquidity — wider bid/ask slippage modeled")
    if hurst_regime == "RANDOM_WALK":
        risk_flags.append("Hurst near 0.50 (noisy regime) — stick to strict stop-loss")

    low_score_penalty = (50.0 - final_score) * 0.65 if final_score < 50.0 else 0.0
    toxic_rank_penalty = 24.0 if (cat_toxic and not is_short) else 0.0
    rank_score = round(
        final_score * 0.72
        + _clamp((ev_pct + 0.5) * 11.0, 0.0, 30.0)
        + _clamp(rr_ratio * 3.0, 0.0, 8.0)
        - low_score_penalty
        - toxic_rank_penalty,
        2,
    )

    is_hidden = (not cand["isPopular"]) and cand["capTier"] in ("MID_CAP", "SMALL_CAP", "MICRO_CAP", "PENNY_RUNNER")

    return {
        "ticker": sym,
        "name": cand["name"],
        "exchange": cand["exchange"],
        "sector": cand["sector"],
        "industry": cand["industry"],
        "capTier": cand["capTier"],
        "isPopular": cand["isPopular"],
        "isHiddenGem": is_hidden,
        "setupType": setup,
        "direction": direction,
        "recommendation": rec_label,
        "recommendationScore": int(round(final_score)),
        "rankScore": rank_score,
        "actionTag": f"{setup.replace('_', ' ')} · EV {'+' if ev_pct >= 0 else ''}{ev_pct:.2f}%",
        "currentPrice": round(price, dec),
        "changePercent": round(cand["changePercent"], 2),
        "gapPercent": round(cand["gapPercent"], 2),
        "open": round(cand["open"], dec),
        "high": round(cand["high"], dec),
        "low": round(cand["low"], dec),
        "vwap": round(vwap, dec),
        "volume": int(cand["volume"]),
        "relativeVolume": round(cand["relativeVolume"], 2),
        "dollarVolume": round(cand["dollarVolume"], 0),
        "marketCap": round(cand["marketCap"], 0),
        "rsi": round(cand["rsi"], 1),
        "atrPct": round(atr_pct * 100.0, 2),
        "closeLocationPct": int(round(cand["closeLocation"] * 100)),
        "suggestedBuyEntry": buy_entry,
        "suggestedBuyZone": {"min": buy_zone_min, "max": buy_zone_max, "optimal": buy_entry},
        "scalpTrimCap": scalp_trim,
        "scalpTrimGainPct": tp1_gain_pct,
        "outPriceCap": out_price_cap,
        "outPriceCapGainPct": tp2_gain_pct,
        "hardStopLoss": hard_stop,
        "stopRiskPct": stop_risk_pct,
        "riskRewardRatio": f"1 : {rr_ratio:.1f}",
        "riskRewardNumeric": rr_ratio,
        "winProbEstPct": round(p_win * 100.0, 1),
        "expectedValuePct": ev_pct,
        "roundtripCostPct": roundtrip_cost_pct,
        "recommendedAllocPct": alloc_pct,
        "suggestiveTimeWindow": window_label,
        "capOutTimeLimit": "15:45 PM EST (Strict Intraday Cap-Out)",
        "optimalHoldingMinutes": "15 - 40 Minutes" if price < 5.0 else "30 - 90 Minutes",
        "intradayMicro": {
            "available": bool(intra.get("ok")),
            "sessionVwap": round(vwap, dec),
            "vwapDistPct": round(((price - vwap) / max(1e-6, vwap)) * 100.0, 2),
            "orbStatus": orb_status,
            "orb15High": intra.get("orb15High"),
            "orb15Low": intra.get("orb15Low"),
            "microTrend": micro_trend,
            "slope30mPct": slope_30m_pct,
            "intradayRvol": intraday_rvol,
            "rsi5m": rsi_5m,
            "atr5mPct": atr_5m_pct,
            "lastBarTimeET": last_bar_et,
        },
        "catalyst": {
            "sentiment": cat_sentiment,
            "tag": cat_tag,
            "isToxic": cat_toxic,
            "riskPenalty": cat_penalty,
            "bullishBoost": cat_boost,
            "headline": cat_headline,
        },
        "brainDiagnostics": {
            "verified": diag is not None,
            "barCount": bar_count,
            "hurst": round(hurst_val, 3) if hurst_val is not None else None,
            "hurstRegime": hurst_regime,
            "zScore20": round(_safe_float(zscore20), 2) if zscore20 is not None else None,
            "forecasterHitRatePct": round(hit_rate * 100.0, 1) if hit_rate is not None else None,
            "forecasterProbUpPct": round(prob_up * 100.0, 1) if prob_up is not None else None,
            "forecasterDirection": forecast_dir,
            "sharpe": round(sharpe, 2),
            "halfKellyPct": round(half_kelly * 100.0, 1),
            "calibrated": bool(cal_meta.get("calibrated")),
            "empiricalSamples": int(cal_meta.get("empiricalSamples") or 0),
            "empiricalWinRatePct": cal_meta.get("empiricalWinRatePct"),
            "brainWeightsUsed": {k: round(float(v), 4) for k, v in brain_weights.items()},
        },
        "thesis": ". ".join(thesis_parts) + ".",
        "riskFlags": risk_flags,
        "source": cand["source"],
        "sleeves": cand["sleeves"],
        "scannedAt": _utc_now_iso(),
    }


def scan_intraday_opportunities(
    mode: str = "ALL",
    limit: int = 12,
    exclude_popular: bool = False,
    min_dollar_vol: float = 2_000_000.0,
    min_price: float = 0.75,
    max_price: float = 500.0,
    deep_verify: bool = True,
    force_refresh: bool = False,
    portfolio_value: float = 100_000.0,
) -> Dict[str, Any]:
    """
    Scans the entire US equity market across multiple intraday sleeves, ranks
    candidates using live Brain weights, verifies top setups with historical OHLCV
    diagnostics (Hurst, ATR, lagged logistic forecast, Half-Kelly), and returns
    cost-adjusted Expected Value (EV%) intraday trade plans.
    """
    clean_mode = (mode or "ALL").strip().upper()
    if clean_mode not in ("ALL", "HIDDEN_GEMS", "MOMENTUM", "MEAN_REVERSION", "PENNY", "BREAKOUT", "SHORT"):
        clean_mode = "ALL"
    limit = int(_clamp(limit, 1, 30))
    min_dollar_vol = _clamp(_safe_float(min_dollar_vol, 2_000_000.0), 500_000.0, 100_000_000.0)
    min_price = _clamp(_safe_float(min_price, 0.75), 0.25, 200.0)
    max_price = _clamp(_safe_float(max_price, 500.0), max(min_price + 1.0, 5.0), 5000.0)

    cache_key = f"{clean_mode}|{int(exclude_popular)}|{int(min_dollar_vol)}|{min_price:.2f}|{max_price:.2f}|{int(deep_verify)}"
    now = time.time()
    if not force_refresh:
        with _CACHE_LOCK:
            cached = _SCAN_CACHE.get(cache_key)
            if cached and (now - cached[0]) < SCAN_CACHE_TTL_SEC:
                res = dict(cached[1])
                res["picks"] = res["picks"][:limit]
                res["cached"] = True
                return res

    t0 = time.time()
    profile = continuous_learning_engine.get_brain_profile()
    brain_weights = profile.get("core_weights") or profile.get("weights") or {
        "momentum": 0.29,
        "mean_reversion": 0.21,
        "pattern_breakout": 0.19,
        "news_catalyst": 0.19,
        "volatility_penalty": 0.08,
        "order_flow": 0.04,
    }

    # 1. Parallel multi-sleeve market-wide discovery
    sleeves = _build_tv_sleeves(min_price, max_price, min_dollar_vol)
    if clean_mode != "ALL":
        target_sleeves = [s for s in sleeves if s[0] == clean_mode]
        if target_sleeves:
            sleeves = target_sleeves

    merged: Dict[str, Dict[str, Any]] = {}
    sources_used: List[str] = []
    raw_rows_count = 0

    def _run_tv_sleeve(item: Tuple[str, Dict[str, Any]]) -> Tuple[str, List[Dict[str, Any]], int]:
        sname, payload = item
        data = _http_post_json(TRADINGVIEW_SCAN_URL, payload, timeout=8.0)
        if not data or not isinstance(data.get("data"), list):
            return sname, [], 0
        total_cnt = int(data.get("totalCount") or 0)
        parsed_items: List[Dict[str, Any]] = []
        for row in data["data"]:
            d = row.get("d")
            if isinstance(d, list):
                p = _parse_tv_row(d, sname)
                if p:
                    parsed_items.append(p)
        return sname, parsed_items, total_cnt

    tv_pool_counts: Dict[str, int] = {}
    with ThreadPoolExecutor(max_workers=min(6, max(1, len(sleeves)))) as ex:
        futs = [ex.submit(_run_tv_sleeve, s) for s in sleeves]
        for f in as_completed(futs):
            try:
                sname, items, tot = f.result()
                if items:
                    sources_used.append(f"TV:{sname}")
                    tv_pool_counts[sname] = tot
                    raw_rows_count += len(items)
                    for it in items:
                        sym = it["ticker"]
                        if sym in merged:
                            if sname not in merged[sym]["sleeves"]:
                                merged[sym]["sleeves"].append(sname)
                        else:
                            merged[sym] = it
            except Exception:
                pass

    # Always supplement with Yahoo screeners if fewer than 18 unique candidates discovered
    if len(merged) < 18:
        yb = _fetch_yahoo_backup_candidates(min_price, max_price, min_dollar_vol)
        if yb:
            sources_used.append("Yahoo:Screeners")
            raw_rows_count += len(yb)
            for it in yb:
                sym = it["ticker"]
                if sym in merged:
                    for sl in it["sleeves"]:
                        if sl not in merged[sym]["sleeves"]:
                            merged[sym]["sleeves"].append(sl)
                else:
                    merged[sym] = it

    # 2. Apply user filters (exclude popular mega-caps, strict HIDDEN_GEMS cap tier)
    candidates: List[Dict[str, Any]] = []
    for cand in merged.values():
        if exclude_popular and cand["isPopular"]:
            continue
        if clean_mode == "HIDDEN_GEMS":
            if cand["isPopular"] or cand["capTier"] not in ("PENNY_RUNNER", "MICRO_CAP", "SMALL_CAP", "MID_CAP"):
                continue
        if clean_mode == "PENNY" and cand["price"] > 5.0:
            continue
        if clean_mode == "MEAN_REVERSION" and cand["rsi"] > 45.0:
            continue
        if clean_mode == "SHORT" and cand["changePercent"] > -1.5:
            continue
        candidates.append(cand)

    # 3. Fast Brain-weighted pre-scoring across the whole discovered pool
    prescored: List[Tuple[float, str, str, Dict[str, Any]]] = []
    for c in candidates:
        sc, setup, direction = _prescore_candidate(c, brain_weights)
        if clean_mode == "SHORT":
            setup = "BREAKDOWN_SHORT"
            direction = "SHORT"
        prescored.append((sc, setup, direction, c))

    prescored.sort(key=lambda x: x[0], reverse=True)

    # Promote diversity across cap tiers & setups when in ALL mode
    shortlist: List[Tuple[float, str, str, Dict[str, Any]]] = []
    if clean_mode == "ALL" and len(prescored) > 12:
        picked_syms = set()
        by_setup: Dict[str, List[Tuple[float, str, str, Dict[str, Any]]]] = {}
        for item in prescored:
            by_setup.setdefault(item[1], []).append(item)
        for setup_key in ("MOMENTUM_BREAKOUT", "VWAP_CONTINUATION", "GAP_AND_GO", "OVERSOLD_BOUNCE", "BREAKDOWN_SHORT", "PENNY_RUNNER"):
            for it in by_setup.get(setup_key, [])[:3]:
                if it[3]["ticker"] not in picked_syms:
                    shortlist.append(it)
                    picked_syms.add(it[3]["ticker"])
        for it in prescored:
            if len(shortlist) >= max(16, limit + 4):
                break
            if it[3]["ticker"] not in picked_syms:
                shortlist.append(it)
                picked_syms.add(it[3]["ticker"])
    else:
        shortlist = prescored[: max(16, limit + 4)]

    # 3b. Fetch live SPY/QQQ market regime + parallel 5m intraday & catalyst context
    market_regime = micro.fetch_market_regime()
    shortlist_top = shortlist[:18]
    intra_map = micro.fetch_batch_intraday_context(
        [it[3]["ticker"] for it in shortlist_top],
        max_workers=6,
    ) if deep_verify else {}

    # 4. Parallel deep OHLCV verification pass via quant_brain_diagnostics
    picks: List[Dict[str, Any]] = []
    if deep_verify and shortlist_top:
        def _verify(item: Tuple[float, str, str, Dict[str, Any]]) -> Dict[str, Any]:
            sc, setup, direction, c = item
            return _enrich_with_brain_diagnostics(
                c, sc, setup, direction, brain_weights, portfolio_value,
                market_regime=market_regime,
                intraday_ctx=intra_map.get(c["ticker"]),
            )

        with ThreadPoolExecutor(max_workers=6) as ex:
            futs = [ex.submit(_verify, it) for it in shortlist_top]
            for f in as_completed(futs):
                try:
                    picks.append(f.result())
                except Exception:
                    pass
    else:
        for sc, setup, direction, c in shortlist_top:
            picks.append(
                _enrich_with_brain_diagnostics(
                    c, sc, setup, direction, brain_weights, portfolio_value,
                    market_regime=market_regime,
                )
            )

    # Extra safety guard on strict HIDDEN_GEMS output
    if clean_mode == "HIDDEN_GEMS":
        picks = [p for p in picks if p.get("isHiddenGem")]

    # Strict money-making sort: Rank Score (combines Brain confidence, cost-adjusted EV%, and R:R)
    picks.sort(key=lambda p: (p["rankScore"], p["expectedValuePct"], p["recommendationScore"]), reverse=True)

    # Log top actionable non-toxic picks for forward empirical outcome calibration
    try:
        loggable = [p for p in picks if p.get("recommendation") != "AVOID_CATALYST" and p.get("expectedValuePct", -9) >= 0.0]
        outcome_tracker.log_scan_picks(loggable[:8], market_regime=market_regime.get("regime", "NEUTRAL"))
    except Exception:
        pass

    hidden_count = sum(1 for p in picks if p.get("isHiddenGem"))
    pos_ev_count = sum(1 for p in picks if p.get("expectedValuePct", 0) > 0)
    toxic_flagged_count = sum(1 for p in picks if (p.get("catalyst") or {}).get("isToxic"))
    short_count = sum(1 for p in picks if p.get("direction") == "SHORT")
    elapsed_ms = int((time.time() - t0) * 1000)

    payload: Dict[str, Any] = {
        "success": True,
        "mode": clean_mode,
        "excludePopular": exclude_popular,
        "scannedAt": _utc_now_iso(),
        "scanTimeMs": elapsed_ms,
        "cached": False,
        "universeCoverage": "US Equities (NASDAQ · NYSE · AMEX)",
        "sourcesUsed": sources_used,
        "totalMatchesAcrossMarket": sum(tv_pool_counts.values()),
        "sleevePoolCounts": tv_pool_counts,
        "candidatesDiscovered": len(merged),
        "candidatesFiltered": len(candidates),
        "candidatesDeepVerified": len(picks),
        "hiddenGemsFound": hidden_count,
        "positiveEvCount": pos_ev_count,
        "shortSetupsFound": short_count,
        "toxicFlaggedCount": toxic_flagged_count,
        "marketRegime": market_regime,
        "outcomeStats": outcome_tracker.get_outcomes_summary(),
        "brainWeights": {k: round(float(v), 4) for k, v in brain_weights.items()},
        "picks": picks,
    }

    with _CACHE_LOCK:
        _SCAN_CACHE[cache_key] = (time.time(), dict(payload))

    out = dict(payload)
    out["picks"] = picks[:limit]
    return out


def get_top_bot_candidates(
    max_symbols: int = 8,
    exclude_popular: bool = True,
    min_dollar_vol: float = 4_000_000.0,
    force_refresh: bool = False,
) -> Dict[str, Any]:
    """Selects top high-EV, liquid intraday picks across the entire market for the Bot Trader."""
    res = scan_intraday_opportunities(
        mode="ALL",
        limit=max(max_symbols + 4, 12),
        exclude_popular=exclude_popular,
        min_dollar_vol=min_dollar_vol,
        min_price=1.0,
        max_price=400.0,
        deep_verify=True,
        force_refresh=force_refresh,
    )
    picks = res.get("picks") or []
    # Prefer positive EV and strong liquidity for automated execution safety
    strong = [p for p in picks if p.get("expectedValuePct", -99) >= 0.0 and p.get("dollarVolume", 0) >= min_dollar_vol]
    chosen = (strong if len(strong) >= 3 else picks)[:max_symbols]
    return {
        "symbols": [p["ticker"] for p in chosen],
        "picks": chosen,
        "scanMeta": {
            "scannedAt": res.get("scannedAt"),
            "candidatesDiscovered": res.get("candidatesDiscovered"),
            "totalMatchesAcrossMarket": res.get("totalMatchesAcrossMarket"),
            "hiddenGemsFound": res.get("hiddenGemsFound"),
            "positiveEvCount": res.get("positiveEvCount"),
            "excludePopular": exclude_popular,
        },
    }


if __name__ == "__main__":
    result = scan_intraday_opportunities(mode="ALL", limit=10, exclude_popular=True)
    print(json.dumps({
        "scanTimeMs": result["scanTimeMs"],
        "sourcesUsed": result["sourcesUsed"],
        "totalMatchesAcrossMarket": result["totalMatchesAcrossMarket"],
        "candidatesDiscovered": result["candidatesDiscovered"],
        "hiddenGemsFound": result["hiddenGemsFound"],
        "positiveEvCount": result["positiveEvCount"],
        "top_picks": [
            {
                "ticker": p["ticker"],
                "tier": p["capTier"],
                "setup": p["setupType"],
                "price": p["currentPrice"],
                "rvol": p["relativeVolume"],
                "evPct": p["expectedValuePct"],
                "rr": p["riskRewardRatio"],
                "score": p["recommendationScore"],
                "hurst": p["brainDiagnostics"]["hurst"],
            }
            for p in result["picks"]
        ],
    }, indent=2))
