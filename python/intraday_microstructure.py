"""
Intraday 5m Microstructure, Market Regime & Catalyst Filter (Pure Python 3 Stdlib)
==================================================================================
Provides live intraday execution intelligence via HTTPS JSON (zero mock data):
  1. True 5-minute intraday bars (Yahoo Finance v8 chart API) -> session VWAP,
     15m/30m Opening Range Breakout (ORB), 5m ATR%, 5m RSI(14), intraday slope,
     and opening relative volume.
  2. Live US Eastern session clock (zoneinfo America/New_York) -> flags
     PRE_MARKET, OPEN_CHOP (09:30-09:35 ET), REGULAR, EOD_WINDOW (15:45-16:00 ET),
     AFTER_HOURS, CLOSED_WEEKEND.
  3. Live SPY & QQQ Market Regime -> RISK_ON, NEUTRAL, RISK_OFF with sizing
     multipliers for long/short exposure.
  4. Live News & Catalyst Risk Filter (Yahoo Finance search news) -> detects
     toxic dilution/offering/halt/miss/SEC headlines vs bullish catalysts so
     the scanner and Bot Trader avoid "falling knife" traps.
"""

from __future__ import annotations

import json
import math
import threading
import time
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

ET_TZ = ZoneInfo("America/New_York")
USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)

BARS_CACHE_TTL_SEC = 60.0
REGIME_CACHE_TTL_SEC = 90.0
NEWS_CACHE_TTL_SEC = 600.0

_CACHE_LOCK = threading.Lock()
_BARS_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_REGIME_CACHE: Tuple[float, Optional[Dict[str, Any]]] = (0.0, None)
_NEWS_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}

# Catalyst keyword lexicons (institutional intraday trap vs momentum detection)
TOXIC_CATALYSTS: List[Tuple[str, float, str]] = [
    ("chapter 11", 26.0, "BANKRUPTCY"),
    ("bankruptcy", 26.0, "BANKRUPTCY"),
    ("delisting", 24.0, "DELISTING"),
    ("sec investigation", 22.0, "SEC_PROBE"),
    ("subpoena", 22.0, "SEC_PROBE"),
    ("fraud", 24.0, "FRAUD_RISK"),
    ("restatement", 20.0, "RESTATEMENT"),
    ("trading halt", 20.0, "HALT_RISK"),
    ("halted", 18.0, "HALT_RISK"),
    ("public offering", 18.0, "DILUTION"),
    ("direct offering", 18.0, "DILUTION"),
    ("secondary offering", 16.0, "DILUTION"),
    ("priced offering", 18.0, "DILUTION"),
    ("dilution", 18.0, "DILUTION"),
    ("convertible notes", 14.0, "DILUTION"),
    ("reverse split", 18.0, "REVERSE_SPLIT"),
    ("reverse stock split", 18.0, "REVERSE_SPLIT"),
    ("cuts guidance", 15.0, "GUIDANCE_CUT"),
    ("guidance cut", 15.0, "GUIDANCE_CUT"),
    ("lowers outlook", 14.0, "GUIDANCE_CUT"),
    ("lowers guidance", 14.0, "GUIDANCE_CUT"),
    ("misses estimates", 13.0, "EARNINGS_MISS"),
    ("earnings miss", 13.0, "EARNINGS_MISS"),
    ("downgrade", 9.0, "DOWNGRADE"),
    ("downgraded", 9.0, "DOWNGRADE"),
    ("fda rejects", 20.0, "FDA_REJECT"),
    ("complete response letter", 18.0, "FDA_REJECT"),
    ("class action", 8.0, "LITIGATION"),
    ("recall", 10.0, "RECALL"),
    ("resigns", 9.0, "EXEC_EXIT"),
]

BULLISH_CATALYSTS: List[Tuple[str, float, str]] = [
    ("raises guidance", 10.0, "GUIDANCE_RAISE"),
    ("raises outlook", 9.0, "GUIDANCE_RAISE"),
    ("beats estimates", 8.0, "EARNINGS_BEAT"),
    ("tops estimates", 8.0, "EARNINGS_BEAT"),
    ("earnings beat", 8.0, "EARNINGS_BEAT"),
    ("record revenue", 7.0, "RECORD_REV"),
    ("fda approves", 14.0, "FDA_APPROVAL"),
    ("fda approval", 14.0, "FDA_APPROVAL"),
    ("share buyback", 7.0, "BUYBACK"),
    ("share repurchase", 7.0, "BUYBACK"),
    ("upgraded", 7.0, "UPGRADE"),
    ("upgrade", 6.0, "UPGRADE"),
    ("major contract", 8.0, "CONTRACT_WIN"),
    ("awarded contract", 8.0, "CONTRACT_WIN"),
    ("strategic partnership", 6.0, "PARTNERSHIP"),
    ("acquisition", 6.0, "M&A"),
]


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


def _http_get_json(url: str, timeout: float = 5.5) -> Optional[Dict[str, Any]]:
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
            return json.loads(resp.read().decode("utf-8", errors="ignore"))
    except Exception:
        return None


def get_market_session_status(now_utc: Optional[datetime] = None) -> Dict[str, Any]:
    """Returns US equity regular-session status in America/New_York time."""
    dt_utc = now_utc or datetime.now(timezone.utc)
    dt_et = dt_utc.astimezone(ET_TZ)
    weekday = dt_et.weekday()  # 0=Mon .. 6=Sun
    hhmm = dt_et.hour * 100 + dt_et.minute

    if weekday >= 5:
        phase = "CLOSED_WEEKEND"
        is_regular = False
        is_open_chop = False
        is_eod_window = False
    elif hhmm < 400:
        phase = "CLOSED_OVERNIGHT"
        is_regular = False
        is_open_chop = False
        is_eod_window = False
    elif hhmm < 930:
        phase = "PRE_MARKET"
        is_regular = False
        is_open_chop = False
        is_eod_window = False
    elif hhmm < 935:
        phase = "OPEN_CHOP"
        is_regular = True
        is_open_chop = True
        is_eod_window = False
    elif hhmm < 1545:
        phase = "REGULAR"
        is_regular = True
        is_open_chop = False
        is_eod_window = False
    elif hhmm < 1600:
        phase = "EOD_WINDOW"
        is_regular = True
        is_open_chop = False
        is_eod_window = True
    elif hhmm < 2000:
        phase = "AFTER_HOURS"
        is_regular = False
        is_open_chop = False
        is_eod_window = False
    else:
        phase = "CLOSED_OVERNIGHT"
        is_regular = False
        is_open_chop = False
        is_eod_window = False

    return {
        "phase": phase,
        "timeET": dt_et.strftime("%Y-%m-%d %H:%M ET"),
        "isRegularHours": is_regular,
        "isOpenChop": is_open_chop,
        "isEodWindow": is_eod_window,
        "allowNewEntries": is_regular and not is_open_chop and not is_eod_window,
    }


def _compute_rsi(closes: List[float], period: int = 14) -> Optional[float]:
    if len(closes) < period + 1:
        return None
    gains = 0.0
    losses = 0.0
    for i in range(len(closes) - period, len(closes)):
        delta = closes[i] - closes[i - 1]
        if delta > 0:
            gains += delta
        else:
            losses -= delta
    avg_gain = gains / period
    avg_loss = losses / period
    if avg_loss <= 1e-12:
        return 100.0
    rs = avg_gain / avg_loss
    return round(100.0 - (100.0 / (1.0 + rs)), 1)


def _compute_atr_pct(bars: List[Dict[str, Any]], period: int = 14) -> Optional[float]:
    if len(bars) < period + 1:
        return None
    trs: List[float] = []
    for i in range(1, len(bars)):
        h = bars[i]["high"]
        l = bars[i]["low"]
        pc = bars[i - 1]["close"]
        trs.append(max(h - l, abs(h - pc), abs(l - pc)))
    recent = trs[-period:]
    last_close = bars[-1]["close"]
    if last_close <= 0:
        return None
    atr = sum(recent) / len(recent)
    return round((atr / last_close) * 100.0, 3)


def fetch_intraday_bars(symbol: str, interval: str = "5m", range_str: str = "5d", force_refresh: bool = False) -> Dict[str, Any]:
    """
    Fetches live 5m (or 15m) OHLCV intraday bars from Yahoo Finance v8 chart API.
    Returns parsed bars grouped with session date in ET plus computed intraday metrics.
    """
    sym = str(symbol or "").strip().upper()
    if not sym:
        return {"ok": False, "symbol": sym, "bars": [], "error": "Invalid symbol"}

    cache_key = f"{sym}|{interval}|{range_str}"
    now = time.time()
    if not force_refresh:
        with _CACHE_LOCK:
            cached = _BARS_CACHE.get(cache_key)
            if cached and (now - cached[0]) < BARS_CACHE_TTL_SEC:
                return cached[1]

    encoded = urllib.parse.quote(sym, safe="")
    url = (
        f"https://query1.finance.yahoo.com/v8/finance/chart/{encoded}"
        f"?interval={interval}&range={range_str}&includePrePost=false"
    )
    data = _http_get_json(url, timeout=5.5)
    result_list = ((data or {}).get("chart") or {}).get("result") or []
    if not result_list:
        out = {"ok": False, "symbol": sym, "interval": interval, "bars": [], "error": "No intraday chart data"}
        with _CACHE_LOCK:
            _BARS_CACHE[cache_key] = (now, out)
        return out

    chart = result_list[0]
    meta = chart.get("meta") or {}
    timestamps = chart.get("timestamp") or []
    quote = (((chart.get("indicators") or {}).get("quote") or [{}])[0]) or {}
    opens = quote.get("open") or []
    highs = quote.get("high") or []
    lows = quote.get("low") or []
    closes = quote.get("close") or []
    volumes = quote.get("volume") or []

    bars: List[Dict[str, Any]] = []
    for i, ts in enumerate(timestamps):
        if i >= len(closes) or closes[i] is None:
            continue
        c = _safe_float(closes[i])
        if c <= 0:
            continue
        o = _safe_float(opens[i] if i < len(opens) else c, c)
        h = max(_safe_float(highs[i] if i < len(highs) else c, c), c, o)
        l = min(_safe_float(lows[i] if i < len(lows) else c, c), c, o)
        v = max(0.0, _safe_float(volumes[i] if i < len(volumes) else 0.0, 0.0))
        dt_et = datetime.fromtimestamp(int(ts), tz=timezone.utc).astimezone(ET_TZ)
        bars.append({
            "ts": int(ts),
            "dateET": dt_et.strftime("%Y-%m-%d"),
            "hhmm": dt_et.strftime("%H:%M"),
            "open": o,
            "high": h,
            "low": l,
            "close": c,
            "volume": v,
        })

    if not bars:
        out = {"ok": False, "symbol": sym, "interval": interval, "bars": [], "error": "Empty intraday bars"}
        with _CACHE_LOCK:
            _BARS_CACHE[cache_key] = (now, out)
        return out

    # Isolate latest trading session in ET
    latest_date = bars[-1]["dateET"]
    session_bars = [b for b in bars if b["dateET"] == latest_date]
    prev_bars = [b for b in bars if b["dateET"] != latest_date]

    last_price = session_bars[-1]["close"]
    prev_close = _safe_float(meta.get("chartPreviousClose") or meta.get("previousClose"), 0.0)
    if prev_close <= 0 and prev_bars:
        prev_close = prev_bars[-1]["close"]
    if prev_close <= 0:
        prev_close = session_bars[0]["open"]

    day_change_pct = round(((last_price - prev_close) / max(1e-6, prev_close)) * 100.0, 2)

    # True session VWAP (typical price * volume)
    cum_pv = 0.0
    cum_v = 0.0
    for b in session_bars:
        tp = (b["high"] + b["low"] + b["close"]) / 3.0
        vol = b["volume"]
        cum_pv += tp * vol
        cum_v += vol
    session_vwap = (cum_pv / cum_v) if cum_v > 0 else last_price
    vwap_dist_pct = round(((last_price - session_vwap) / max(1e-6, session_vwap)) * 100.0, 2)

    # Opening Range Breakout (first 3x 5m bars = 15m, first 6x = 30m)
    orb15_bars = session_bars[:3] if interval == "5m" else session_bars[:1]
    orb30_bars = session_bars[:6] if interval == "5m" else session_bars[:2]
    orb15_high = max(b["high"] for b in orb15_bars) if orb15_bars else last_price
    orb15_low = min(b["low"] for b in orb15_bars) if orb15_bars else last_price
    orb30_high = max(b["high"] for b in orb30_bars) if orb30_bars else last_price
    orb30_low = min(b["low"] for b in orb30_bars) if orb30_bars else last_price

    if len(session_bars) < (4 if interval == "5m" else 2):
        orb_status = "FORMING"
    elif last_price > orb15_high * 1.0008 and last_price >= session_vwap:
        orb_status = "ORB_BREAKOUT_UP"
    elif last_price < orb15_low * 0.9992 and last_price <= session_vwap:
        orb_status = "ORB_BREAKDOWN"
    elif last_price >= orb15_high:
        orb_status = "ABOVE_ORB_HIGH"
    elif last_price <= orb15_low:
        orb_status = "BELOW_ORB_LOW"
    else:
        orb_status = "INSIDE_RANGE"

    # Recent intraday momentum slope (last 6x 5m bars = ~30m)
    recent_slice = session_bars[-6:] if len(session_bars) >= 6 else session_bars
    slope_ref = recent_slice[0]["open"] if recent_slice else last_price
    slope_30m_pct = round(((last_price - slope_ref) / max(1e-6, slope_ref)) * 100.0, 2)

    # Bar volume surge (last 3 bars vs prior session average)
    if len(session_bars) >= 6:
        avg_bar_vol = sum(b["volume"] for b in session_bars[:-3]) / max(1, len(session_bars) - 3)
        recent_bar_vol = sum(b["volume"] for b in session_bars[-3:]) / 3.0
        intraday_rvol = round(_clamp(recent_bar_vol / max(1.0, avg_bar_vol), 0.1, 20.0), 2)
    else:
        intraday_rvol = 1.0

    # Microstructure trend label
    if last_price > session_vwap * 1.001 and slope_30m_pct >= 0.15:
        micro_trend = "BULLISH"
    elif last_price < session_vwap * 0.999 and slope_30m_pct <= -0.15:
        micro_trend = "BEARISH"
    else:
        micro_trend = "CHOPPY"

    # Close-to-low/high position within today's session range
    sess_high = max(b["high"] for b in session_bars)
    sess_low = min(b["low"] for b in session_bars)
    sess_range = max(1e-6, sess_high - sess_low)
    sess_close_loc = round(_clamp((last_price - sess_low) / sess_range, 0.0, 1.0), 3)

    # 5m RSI & 5m ATR%
    all_closes = [b["close"] for b in bars[-40:]]
    rsi_5m = _compute_rsi(all_closes, period=14)
    atr_5m_pct = _compute_atr_pct(bars[-30:], period=14)

    out = {
        "ok": True,
        "symbol": sym,
        "interval": interval,
        "sessionDate": latest_date,
        "sessionBarCount": len(session_bars),
        "lastBarTimeET": f"{session_bars[-1]['hhmm']} ET",
        "lastPrice": round(last_price, 4),
        "prevClose": round(prev_close, 4),
        "dayChangePercent": day_change_pct,
        "sessionVwap": round(session_vwap, 4),
        "vwapDistPct": vwap_dist_pct,
        "orb15High": round(orb15_high, 4),
        "orb15Low": round(orb15_low, 4),
        "orb30High": round(orb30_high, 4),
        "orb30Low": round(orb30_low, 4),
        "orbStatus": orb_status,
        "slope30mPct": slope_30m_pct,
        "intradayRvol": intraday_rvol,
        "microTrend": micro_trend,
        "sessionCloseLoc": sess_close_loc,
        "sessionHigh": round(sess_high, 4),
        "sessionLow": round(sess_low, 4),
        "rsi5m": rsi_5m,
        "atr5mPct": atr_5m_pct,
        "bars": bars[-120:],  # Keep compact window for outcome evaluation
    }
    with _CACHE_LOCK:
        _BARS_CACHE[cache_key] = (now, out)
    return out


def fetch_intraday_summary(symbol: str, force_refresh: bool = False) -> Dict[str, Any]:
    """Returns compact 5m summary without the raw bar array."""
    res = fetch_intraday_bars(symbol, interval="5m", range_str="5d", force_refresh=force_refresh)
    summary = {k: v for k, v in res.items() if k != "bars"}
    return summary


def fetch_market_regime(force_refresh: bool = False) -> Dict[str, Any]:
    """
    Determines live intraday market regime from SPY and QQQ 5m structure.
    Returns RISK_ON, NEUTRAL, or RISK_OFF with sizing multipliers for long/short trades.
    """
    global _REGIME_CACHE
    now = time.time()
    if not force_refresh:
        with _CACHE_LOCK:
            ts, cached = _REGIME_CACHE
            if cached is not None and (now - ts) < REGIME_CACHE_TTL_SEC:
                return dict(cached)

    session = get_market_session_status()
    spy = fetch_intraday_summary("SPY", force_refresh=force_refresh)
    qqq = fetch_intraday_summary("QQQ", force_refresh=force_refresh)

    def _score_index(idx: Dict[str, Any]) -> float:
        if not idx.get("ok"):
            return 0.0
        sc = 0.0
        chg = _safe_float(idx.get("dayChangePercent"), 0.0)
        vwap_d = _safe_float(idx.get("vwapDistPct"), 0.0)
        slope = _safe_float(idx.get("slope30mPct"), 0.0)
        if chg >= 0.35:
            sc += 1.0
        elif chg <= -0.35:
            sc -= 1.0
        if vwap_d >= 0.08:
            sc += 1.0
        elif vwap_d <= -0.08:
            sc -= 1.0
        if slope >= 0.12:
            sc += 0.6
        elif slope <= -0.12:
            sc -= 0.6
        if idx.get("orbStatus") in ("ORB_BREAKOUT_UP", "ABOVE_ORB_HIGH"):
            sc += 0.4
        elif idx.get("orbStatus") in ("ORB_BREAKDOWN", "BELOW_ORB_LOW"):
            sc -= 0.4
        return sc

    spy_sc = _score_index(spy)
    qqq_sc = _score_index(qqq)
    combined = 0.55 * spy_sc + 0.45 * qqq_sc

    if combined >= 0.85:
        regime = "RISK_ON"
        long_mult = 1.0
        short_mult = 0.55
        note = "Broad tape bullish (SPY/QQQ above VWAP) — full sizing on longs, selective shorts."
    elif combined <= -0.85:
        regime = "RISK_OFF"
        long_mult = 0.50
        short_mult = 1.0
        note = "Broad tape weak (SPY/QQQ below VWAP) — cut long size 50%, favor breakdown shorts."
    else:
        regime = "NEUTRAL"
        long_mult = 0.85
        short_mult = 0.75
        note = "Mixed/choppy broad tape — favor high-RVol idiosyncratic catalysts & quick TP1 trims."

    result: Dict[str, Any] = {
        "regime": regime,
        "regimeScore": round(combined, 2),
        "longSizeMult": long_mult,
        "shortSizeMult": short_mult,
        "summary": note,
        "session": session,
        "spy": {
            "ok": bool(spy.get("ok")),
            "price": spy.get("lastPrice"),
            "changePercent": spy.get("dayChangePercent"),
            "vwap": spy.get("sessionVwap"),
            "vwapDistPct": spy.get("vwapDistPct"),
            "orbStatus": spy.get("orbStatus"),
            "microTrend": spy.get("microTrend"),
        },
        "qqq": {
            "ok": bool(qqq.get("ok")),
            "price": qqq.get("lastPrice"),
            "changePercent": qqq.get("dayChangePercent"),
            "vwap": qqq.get("sessionVwap"),
            "vwapDistPct": qqq.get("vwapDistPct"),
            "orbStatus": qqq.get("orbStatus"),
            "microTrend": qqq.get("microTrend"),
        },
        "updatedAt": datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
    }
    with _CACHE_LOCK:
        _REGIME_CACHE = (now, result)
    return dict(result)


def fetch_catalyst_risk(symbol: str, force_refresh: bool = False) -> Dict[str, Any]:
    """
    Checks recent headlines for the ticker via Yahoo Finance search API to detect
    toxic catalysts (dilution, offering, bankruptcy, halt, SEC probe, earnings miss)
    vs positive catalysts (beat, raise, upgrade, contract, FDA approval).
    """
    sym = str(symbol or "").strip().upper()
    if not sym:
        return {
            "ok": False,
            "sentiment": "NEUTRAL",
            "tag": "NO_NEWS",
            "riskPenalty": 0.0,
            "bullishBoost": 0.0,
            "isToxic": False,
            "headlineCount": 0,
            "topHeadline": "",
            "matchedKeywords": [],
        }

    now = time.time()
    if not force_refresh:
        with _CACHE_LOCK:
            cached = _NEWS_CACHE.get(sym)
            if cached and (now - cached[0]) < NEWS_CACHE_TTL_SEC:
                return dict(cached[1])

    encoded = urllib.parse.quote(sym, safe="")
    url = f"https://query1.finance.yahoo.com/v1/finance/search?q={encoded}&quotesCount=0&newsCount=6"
    data = _http_get_json(url, timeout=4.5)
    news_items = (data or {}).get("news") or []

    # Only inspect headlines from the last ~7 days so old filings don't distort today's tape
    cutoff_ts = int(now - 7 * 86400)
    toxic_score = 0.0
    bull_score = 0.0
    toxic_tags: List[str] = []
    bull_tags: List[str] = []
    top_headline = ""
    relevant_count = 0

    for item in news_items:
        title = str(item.get("title") or "").strip()
        if not title:
            continue
        pub_ts = int(_safe_float(item.get("providerPublishTime"), 0))
        if pub_ts > 0 and pub_ts < cutoff_ts:
            continue
        relevant_count += 1
        if not top_headline:
            top_headline = title[:140]
        lower = title.lower()
        for kw, weight, tag in TOXIC_CATALYSTS:
            if kw in lower:
                toxic_score += weight
                if tag not in toxic_tags:
                    toxic_tags.append(tag)
        for kw, weight, tag in BULLISH_CATALYSTS:
            if kw in lower:
                bull_score += weight
                if tag not in bull_tags:
                    bull_tags.append(tag)

    toxic_score = _clamp(toxic_score, 0.0, 32.0)
    bull_score = _clamp(bull_score, 0.0, 18.0)

    is_toxic = toxic_score >= 14.0
    if is_toxic:
        sentiment = "TOXIC"
        tag = toxic_tags[0] if toxic_tags else "TOXIC_NEWS"
    elif toxic_score >= 8.0 and toxic_score > bull_score:
        sentiment = "NEGATIVE"
        tag = toxic_tags[0] if toxic_tags else "NEG_CATALYST"
    elif bull_score >= 10.0 and bull_score > toxic_score:
        sentiment = "BULLISH"
        tag = bull_tags[0] if bull_tags else "BULL_CATALYST"
    elif bull_score >= 5.0 and bull_score > toxic_score:
        sentiment = "POSITIVE"
        tag = bull_tags[0] if bull_tags else "POS_NEWS"
    else:
        sentiment = "NEUTRAL"
        tag = "CLEAN_TAPE" if relevant_count > 0 else "NO_NEWS"

    out = {
        "ok": True,
        "sentiment": sentiment,
        "tag": tag,
        "riskPenalty": round(toxic_score, 1),
        "bullishBoost": round(bull_score, 1),
        "isToxic": is_toxic,
        "headlineCount": relevant_count,
        "topHeadline": top_headline,
        "matchedKeywords": (toxic_tags + bull_tags)[:4],
    }
    with _CACHE_LOCK:
        _NEWS_CACHE[sym] = (now, out)
    return dict(out)


def fetch_batch_intraday_context(symbols: List[str], max_workers: int = 6) -> Dict[str, Dict[str, Any]]:
    """Parallel fetch of 5m intraday summary + catalyst risk for a shortlist of symbols."""
    out: Dict[str, Dict[str, Any]] = {}
    unique = list(dict.fromkeys([s.strip().upper() for s in symbols if s]))

    def _one(sym: str) -> Tuple[str, Dict[str, Any]]:
        return sym, {
            "intraday": fetch_intraday_summary(sym),
            "catalyst": fetch_catalyst_risk(sym),
        }

    with ThreadPoolExecutor(max_workers=max(1, min(max_workers, len(unique) or 1))) as ex:
        futs = [ex.submit(_one, s) for s in unique]
        for f in as_completed(futs):
            try:
                sym, data = f.result()
                out[sym] = data
            except Exception:
                pass
    return out


if __name__ == "__main__":
    print(json.dumps({
        "regime": fetch_market_regime(),
        "sample_catalyst": fetch_catalyst_risk("ELF"),
    }, indent=2))
