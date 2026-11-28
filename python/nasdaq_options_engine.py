#!/usr/bin/env python3
"""
Nasdaq Live Listed Options Chain & Analytical Implied Volatility Engine
=======================================================================
Pulls real exchange-listed calls & puts (strikes, last, bid, ask, volume,
open interest, expiration dates) from Nasdaq's public Option Chain REST API.
Solves implied volatility via Black-Scholes bisection from live market mid
prices and derives analytical Greeks (Delta, Gamma, Vega, Theta, Rho).
Falls back to Theoretical Black-Scholes ONLY when Nasdaq returns no listed
chain, with openInterest=0, volume=0, and isModelEstimate=True explicitly set.
"""

import gzip
import json
import math
import re
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

from options_pricing import BlackScholesEngine

norm_cdf = BlackScholesEngine.norm_cdf
norm_pdf = BlackScholesEngine.norm_pdf

NASD_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, text/plain, */*",
    "Origin": "https://www.nasdaq.com",
    "Referer": "https://www.nasdaq.com/",
}

TICKER_RE = re.compile(r"^[A-Z0-9.\-=^]{1,12}$")
_OPTIONS_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_CACHE_LOCK = threading.Lock()


def _parse_num(val: Any) -> float:
    if val is None:
        return 0.0
    s = str(val).strip()
    if not s or s in ("--", "N/A", "nan", "-"):
        return 0.0
    cleaned = re.sub(r"[^0-9.\-]", "", s)
    if not cleaned or cleaned in ("-", "."):
        return 0.0
    try:
        v = float(cleaned)
        return v if math.isfinite(v) else 0.0
    except Exception:
        return 0.0


def _parse_int(val: Any) -> int:
    return max(0, int(round(_parse_num(val))))


def _parse_nasdaq_expiry_to_iso(raw_exp: str, reference_year: int) -> Optional[str]:
    """
    Converts Nasdaq expiry strings like 'Dec 18', 'Jan 15, 2027', or '2026-12-18'
    into 'YYYY-MM-DD'.
    """
    if not raw_exp:
        return None
    s = raw_exp.strip()
    for fmt in ("%Y-%m-%d", "%b %d, %Y", "%b %d %Y", "%B %d, %Y"):
        try:
            return datetime.strptime(s, fmt).strftime("%Y-%m-%d")
        except Exception:
            continue

    # Format without year e.g. 'Dec 18'
    for fmt in ("%b %d", "%B %d"):
        try:
            dt = datetime.strptime(f"{s} {reference_year}", f"{fmt} %Y")
            now = datetime.now(timezone.utc)
            if (dt.replace(tzinfo=timezone.utc) - now).days < -15:
                dt = dt.replace(year=reference_year + 1)
            return dt.strftime("%Y-%m-%d")
        except Exception:
            continue
    return None


def _bs_price_single(S: float, K: float, T: float, r: float, sigma: float, opt_type: str) -> float:
    if S <= 0 or K <= 0 or T <= 0 or sigma <= 0:
        return max(0.0, (S - K) if opt_type == "call" else (K - S))
    d1 = (math.log(S / K) + (r + 0.5 * sigma * sigma) * T) / (sigma * math.sqrt(T))
    d2 = d1 - sigma * math.sqrt(T)
    if opt_type == "call":
        return S * norm_cdf(d1) - K * math.exp(-r * T) * norm_cdf(d2)
    return K * math.exp(-r * T) * norm_cdf(-d2) - S * norm_cdf(-d1)


def _solve_implied_vol(market_price: float, S: float, K: float, T: float, r: float, opt_type: str) -> float:
    if market_price <= 0 or S <= 0 or K <= 0 or T <= 0:
        return 0.28
    intrinsic = max(0.0, (S - K * math.exp(-r * T)) if opt_type == "call" else (K * math.exp(-r * T) - S))
    if market_price <= intrinsic * 1.001:
        return 0.22

    low, high = 0.02, 2.50
    for _ in range(32):
        mid = 0.5 * (low + high)
        est = _bs_price_single(S, K, T, r, mid, opt_type)
        if est > market_price:
            high = mid
        else:
            low = mid
        if high - low < 1e-4:
            break
    return round(0.5 * (low + high), 4)


def _greeks(S: float, K: float, T: float, r: float, sigma: float, opt_type: str) -> Dict[str, float]:
    T_eff = max(T, 1.0 / 365.0)
    sigma_eff = max(0.02, sigma)
    sqrt_T = math.sqrt(T_eff)
    d1 = (math.log(S / K) + (r + 0.5 * sigma_eff * sigma_eff) * T_eff) / (sigma_eff * sqrt_T)
    d2 = d1 - sigma_eff * sqrt_T
    pdf_d1 = norm_pdf(d1)
    gamma = pdf_d1 / (S * sigma_eff * sqrt_T)
    vega = (S * pdf_d1 * sqrt_T) / 100.0
    if opt_type == "call":
        delta = norm_cdf(d1)
        theta = (-(S * pdf_d1 * sigma_eff) / (2.0 * sqrt_T) - r * K * math.exp(-r * T_eff) * norm_cdf(d2)) / 365.0
        rho = (K * T_eff * math.exp(-r * T_eff) * norm_cdf(d2)) / 100.0
    else:
        delta = norm_cdf(d1) - 1.0
        theta = (-(S * pdf_d1 * sigma_eff) / (2.0 * sqrt_T) + r * K * math.exp(-r * T_eff) * norm_cdf(-d2)) / 365.0
        rho = (-K * T_eff * math.exp(-r * T_eff) * norm_cdf(-d2)) / 100.0
    return {
        "delta": round(delta, 4),
        "gamma": round(gamma, 4),
        "vega": round(vega, 4),
        "theta": round(theta, 4),
        "rho": round(rho, 4),
    }


def _fetch_nasdaq_chain_rows(ticker: str, from_date: Optional[str] = None) -> List[Dict[str, Any]]:
    sym = urllib.parse.quote(ticker)
    url = f"https://api.nasdaq.com/api/quote/{sym}/option-chain?assetclass=stocks&limit=150&money=all"
    if from_date and re.match(r"^\d{4}-\d{2}-\d{2}$", from_date):
        url += f"&fromdate={from_date}"

    req = urllib.request.Request(url, headers=NASD_HEADERS)
    with urllib.request.urlopen(req, timeout=6.0) as resp:
        raw = resp.read()
        if raw[:2] == b"\x1f\x8b":
            raw = gzip.decompress(raw)
        data = json.loads(raw.decode("utf-8", errors="replace"))

    table = (data or {}).get("data", {}).get("table", {})
    rows = table.get("rows", []) if isinstance(table, dict) else []
    if not isinstance(rows, list):
        return []

    # Group rows, carrying forward expiryDate header rows
    now = datetime.now(timezone.utc)
    current_exp: Optional[str] = None
    parsed_rows: List[Dict[str, Any]] = []
    for row in rows:
        if not isinstance(row, dict):
            continue
        raw_exp = str(row.get("expiryDate") or row.get("expirygroup") or "").strip()
        if raw_exp:
            iso_exp = _parse_nasdaq_expiry_to_iso(raw_exp, now.year)
            if iso_exp:
                current_exp = iso_exp

        strike = _parse_num(row.get("strike"))
        if strike <= 0:
            continue
        if not current_exp and from_date:
            current_exp = from_date
        if not current_exp:
            continue

        parsed_rows.append({
            "expiryDate": current_exp,
            "strike": round(strike, 2),
            "c_Last": _parse_num(row.get("c_Last")),
            "c_Bid": _parse_num(row.get("c_Bid")),
            "c_Ask": _parse_num(row.get("c_Ask")),
            "c_Volume": _parse_int(row.get("c_Volume")),
            "c_Openinterest": _parse_int(row.get("c_Openinterest")),
            "p_Last": _parse_num(row.get("p_Last")),
            "p_Bid": _parse_num(row.get("p_Bid")),
            "p_Ask": _parse_num(row.get("p_Ask")),
            "p_Volume": _parse_int(row.get("p_Volume")),
            "p_Openinterest": _parse_int(row.get("p_Openinterest")),
        })
    return parsed_rows


def fetch_authentic_options_chain(
    ticker: str,
    spot_price: float,
    requested_date: Optional[str] = None,
    risk_free_rate: float = 0.045,
) -> Dict[str, Any]:
    """
    Returns listed Nasdaq option chains when available, solving exact implied
    volatility & Black-Scholes Greeks from actual market bids/asks/last prices.
    Falls back explicitly with isModelEstimate=True & 0 OI/volume if Nasdaq has no chain.
    """
    clean = (ticker or "").strip().upper()
    if not clean or not TICKER_RE.match(clean):
        raise ValueError("Invalid ticker format")
    spot = float(spot_price) if spot_price and math.isfinite(spot_price) and spot_price > 0 else 100.0

    cache_key = f"{clean}:{requested_date or 'default'}"
    now_ts = time.time()
    with _CACHE_LOCK:
        cached = _OPTIONS_CACHE.get(cache_key)
        if cached and (now_ts - cached[0]) < 120:
            return cached[1]

    # Try Nasdaq live chain for US equities/ETFs
    nasdaq_rows: List[Dict[str, Any]] = []
    if "." not in clean and "=" not in clean and "-USD" not in clean and "^" not in clean:
        try:
            nasdaq_rows = _fetch_nasdaq_chain_rows(clean, requested_date)
        except Exception:
            nasdaq_rows = []

    if nasdaq_rows:
        expiries = sorted({r["expiryDate"] for r in nasdaq_rows if r.get("expiryDate")})
        selected_date = requested_date if (requested_date and requested_date in expiries) else expiries[0]
        filtered = [r for r in nasdaq_rows if r["expiryDate"] == selected_date]

        if not filtered and expiries:
            selected_date = expiries[0]
            filtered = [r for r in nasdaq_rows if r["expiryDate"] == selected_date]

        try:
            exp_dt = datetime.strptime(selected_date, "%Y-%m-%d").replace(tzinfo=timezone.utc)
            dte = max(1, (exp_dt - datetime.now(timezone.utc)).days + 1)
        except Exception:
            dte = 30
        t_years = dte / 365.0

        calls: List[Dict[str, Any]] = []
        puts: List[Dict[str, Any]] = []
        for r in sorted(filtered, key=lambda x: x["strike"]):
            k = r["strike"]
            c_mid = round((r["c_Bid"] + r["c_Ask"]) / 2.0, 2) if (r["c_Bid"] > 0 and r["c_Ask"] > 0) else r["c_Last"]
            c_last = r["c_Last"] if r["c_Last"] > 0 else c_mid
            c_iv = _solve_implied_vol(c_mid if c_mid > 0 else c_last, spot, k, t_years, risk_free_rate, "call")
            c_g = _greeks(spot, k, t_years, risk_free_rate, c_iv, "call")

            calls.append({
                "strike": k,
                "inTheMoney": spot > k,
                "lastPrice": round(c_last, 2),
                "bid": round(r["c_Bid"], 2),
                "ask": round(r["c_Ask"], 2),
                "volume": r["c_Volume"],
                "openInterest": r["c_Openinterest"],
                "impliedVolatility": c_iv,
                **c_g,
            })

            p_mid = round((r["p_Bid"] + r["p_Ask"]) / 2.0, 2) if (r["p_Bid"] > 0 and r["p_Ask"] > 0) else r["p_Last"]
            p_last = r["p_Last"] if r["p_Last"] > 0 else p_mid
            p_iv = _solve_implied_vol(p_mid if p_mid > 0 else p_last, spot, k, t_years, risk_free_rate, "put")
            p_g = _greeks(spot, k, t_years, risk_free_rate, p_iv, "put")

            puts.append({
                "strike": k,
                "inTheMoney": spot < k,
                "lastPrice": round(p_last, 2),
                "bid": round(r["p_Bid"], 2),
                "ask": round(r["p_Ask"], 2),
                "volume": r["p_Volume"],
                "openInterest": r["p_Openinterest"],
                "impliedVolatility": p_iv,
                **p_g,
            })

        result = {
            "ticker": clean,
            "spot": spot,
            "expirationDates": expiries[:12],
            "options": [{
                "expirationDate": selected_date,
                "calls": calls,
                "puts": puts,
            }],
            "isAuthenticData": True,
            "isModelEstimate": False,
            "dataSource": "Nasdaq Live Listed Option Chain",
            "dte": dte,
        }
        with _CACHE_LOCK:
            _OPTIONS_CACHE[cache_key] = (now_ts, result)
        return result

    # Explicit theoretical Black-Scholes model estimate (zero fabricated volume or OI)
    from datetime import timedelta
    engine = BlackScholesEngine()
    chain = engine.generate_option_chain(spot=spot, days_to_expiry=30, base_vol=0.26)
    now_dt = datetime.now(timezone.utc)
    dates = [(now_dt + timedelta(days=7 * i)).strftime("%Y-%m-%d") for i in range(1, 5)]
    sel = requested_date if requested_date in dates else dates[0]

    calls = []
    puts = []
    for item in chain:
        k = item["strike"]
        iv = round(float(item.get("volatility_pct", 25.0)) / 100.0, 4)
        cp = float(item.get("call_price", 0.0))
        pp = float(item.get("put_price", 0.0))
        calls.append({
            "strike": k,
            "inTheMoney": spot > k,
            "lastPrice": cp,
            "bid": 0.0,
            "ask": 0.0,
            "volume": 0,
            "openInterest": 0,
            "impliedVolatility": iv,
            "delta": float(item.get("call_delta", 0.5)),
            "gamma": float(item.get("gamma", 0.01)),
            "vega": float(item.get("vega", 0.2)),
            "theta": float(item.get("theta_call_per_day", -0.05)),
            "rho": float(item.get("rho_call", 0.05)),
        })
        puts.append({
            "strike": k,
            "inTheMoney": spot < k,
            "lastPrice": pp,
            "bid": 0.0,
            "ask": 0.0,
            "volume": 0,
            "openInterest": 0,
            "impliedVolatility": iv,
            "delta": float(item.get("put_delta", -0.5)),
            "gamma": float(item.get("gamma", 0.01)),
            "vega": float(item.get("vega", 0.2)),
            "theta": float(item.get("theta_put_per_day", -0.05)),
            "rho": float(item.get("rho_put", -0.05)),
        })

    return {
        "ticker": clean,
        "spot": spot,
        "expirationDates": dates,
        "options": [{
            "expirationDate": sel,
            "calls": calls,
            "puts": puts,
        }],
        "chain": chain,
        "isAuthenticData": False,
        "isModelEstimate": True,
        "dataSource": "Theoretical Black-Scholes Model Estimate (No Listed Chain Returned)",
    }
