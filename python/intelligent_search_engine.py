"""
Universal Intelligent Equity Search Engine (Pure Python 3 Stdlib)
=================================================================
Allows searching ANY global security—stocks, ETFs, ADRs, small/micro caps,
international listings (.TO, .L, .AS, .PA, .DE, .T, .HK, .AX), crypto, FX,
futures, and indices—using:
  1. Natural-language noise stripping ("boeing stock price" -> "boeing")
  2. Typo & fuzzy Damerau-Levenshtein correction ("boing" -> "BA", "nvdia" -> "NVDA")
  3. Thematic & sector intent expansion ("electric cars", "quantum", "weight loss", "banks")
  4. Live global Yahoo Finance search (with automatic retry on corrected query)
  5. Concurrent live quote enrichment (zero static/fake prices)
  6. Bounded thread-safe TTL cache (max 250 entries, 20s TTL)
"""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.parse
import urllib.request
from collections import OrderedDict
from typing import Any, Callable, Dict, List, Optional, Tuple

try:
    from common_utils import clamp, safe_float
except ImportError:
    from python.common_utils import clamp, safe_float  # type: ignore


SEARCH_CACHE_TTL_SEC = 20.0
SEARCH_CACHE_MAX_ITEMS = 250
MAX_QUERY_LEN = 80
YAHOO_SEARCH_TIMEOUT_SEC = 2.8
YAHOO_MAX_BYTES = 2 * 1024 * 1024

_CACHE_LOCK = threading.Lock()
_SEARCH_CACHE: "OrderedDict[str, Tuple[float, Dict[str, Any]]]" = OrderedDict()

# Noise words people naturally type around a ticker or company name
_NOISE_WORDS = {
    "stock", "stocks", "share", "shares", "price", "prices", "quote", "quotes",
    "ticker", "symbol", "chart", "charts", "live", "today", "current", "now",
    "buy", "sell", "trade", "forecast", "projection", "prediction", "target",
    "news", "analysis", "what", "is", "the", "of", "for", "me", "show", "find",
    "search", "lookup", "equity", "equities", "company", "corp", "corporation",
    "inc", "incorporated", "ltd", "limited", "plc", "group", "holdings", "co",
    "value", "worth", "market", "cap",
}

# High-frequency typo & colloquial alias corrections mapped to canonical company/ticker
_TYPO_ALIASES: Dict[str, Tuple[str, str]] = {
    "boing": ("BA", "The Boeing Company"),
    "boeing": ("BA", "The Boeing Company"),
    "boen": ("BA", "The Boeing Company"),
    "bueing": ("BA", "The Boeing Company"),
    "nvdia": ("NVDA", "NVIDIA Corporation"),
    "nividia": ("NVDA", "NVIDIA Corporation"),
    "nvidea": ("NVDA", "NVIDIA Corporation"),
    "nvidia": ("NVDA", "NVIDIA Corporation"),
    "aple": ("AAPL", "Apple Inc."),
    "appel": ("AAPL", "Apple Inc."),
    "apple": ("AAPL", "Apple Inc."),
    "iphone": ("AAPL", "Apple Inc."),
    "microsft": ("MSFT", "Microsoft Corporation"),
    "mircosoft": ("MSFT", "Microsoft Corporation"),
    "microsoft": ("MSFT", "Microsoft Corporation"),
    "msft": ("MSFT", "Microsoft Corporation"),
    "tesal": ("TSLA", "Tesla, Inc."),
    "telsa": ("TSLA", "Tesla, Inc."),
    "tesla": ("TSLA", "Tesla, Inc."),
    "amzon": ("AMZN", "Amazon.com Inc."),
    "amazn": ("AMZN", "Amazon.com Inc."),
    "amazon": ("AMZN", "Amazon.com Inc."),
    "gogle": ("GOOGL", "Alphabet Inc."),
    "googl": ("GOOGL", "Alphabet Inc."),
    "google": ("GOOGL", "Alphabet Inc."),
    "alphabet": ("GOOGL", "Alphabet Inc."),
    "facebook": ("META", "Meta Platforms Inc."),
    "meta": ("META", "Meta Platforms Inc."),
    "instagram": ("META", "Meta Platforms Inc."),
    "palantr": ("PLTR", "Palantir Technologies"),
    "palintir": ("PLTR", "Palantir Technologies"),
    "palantir": ("PLTR", "Palantir Technologies"),
    "netflx": ("NFLX", "Netflix Inc."),
    "netflix": ("NFLX", "Netflix Inc."),
    "caterpilar": ("CAT", "Caterpillar Inc."),
    "caterpillar": ("CAT", "Caterpillar Inc."),
    "lokheed": ("LMT", "Lockheed Martin Corp."),
    "lockheed": ("LMT", "Lockheed Martin Corp."),
    "raytheon": ("RTX", "RTX Corporation"),
    "airbus": ("AIR.PA", "Airbus SE"),
    "shopify": ("SHOP.TO", "Shopify Inc."),
    "rbc": ("RY.TO", "Royal Bank of Canada"),
    "royal bank": ("RY.TO", "Royal Bank of Canada"),
    "td bank": ("TD.TO", "Toronto-Dominion Bank"),
    "enbridge": ("ENB.TO", "Enbridge Inc."),
    "astrazenka": ("AZN.L", "AstraZeneca PLC"),
    "astrazeneca": ("AZN.L", "AstraZeneca PLC"),
    "jpmorgn": ("JPM", "JPMorgan Chase & Co."),
    "jpmorgan": ("JPM", "JPMorgan Chase & Co."),
    "jp morgan": ("JPM", "JPMorgan Chase & Co."),
    "goldman": ("GS", "Goldman Sachs Group"),
    "berkshire": ("BRK-B", "Berkshire Hathaway"),
    "buffett": ("BRK-B", "Berkshire Hathaway"),
    "walmrt": ("WMT", "Walmart Inc."),
    "walmart": ("WMT", "Walmart Inc."),
    "costc": ("COST", "Costco Wholesale"),
    "costco": ("COST", "Costco Wholesale"),
    "coke": ("KO", "The Coca-Cola Company"),
    "coca cola": ("KO", "The Coca-Cola Company"),
    "pepsi": ("PEP", "PepsiCo Inc."),
    "mcdonalds": ("MCD", "McDonald's Corp."),
    "starbucks": ("SBUX", "Starbucks Corp."),
    "ozempic": ("NVO", "Novo Nordisk A/S"),
    "novo nordisk": ("NVO", "Novo Nordisk A/S"),
    "eli lilly": ("LLY", "Eli Lilly and Company"),
    "lilly": ("LLY", "Eli Lilly and Company"),
    "disney": ("DIS", "The Walt Disney Company"),
    "broadcom": ("AVGO", "Broadcom Inc."),
    "tsmc": ("TSM", "Taiwan Semiconductor"),
    "crowdstrike": ("CRWD", "CrowdStrike Holdings"),
    "palo alto": ("PANW", "Palo Alto Networks"),
    "salesforce": ("CRM", "Salesforce Inc."),
    "oracle": ("ORCL", "Oracle Corporation"),
    "coinbase": ("COIN", "Coinbase Global Inc."),
    "robinhood": ("HOOD", "Robinhood Markets"),
    "microstrategy": ("MSTR", "Strategy Inc."),
    "rocket lab": ("RKLB", "Rocket Lab USA"),
    "rocketlab": ("RKLB", "Rocket Lab USA"),
    "sofi": ("SOFI", "SoFi Technologies"),
    "mercado libre": ("MELI", "MercadoLibre Inc."),
    "mercadolibre": ("MELI", "MercadoLibre Inc."),
    "alibaba": ("BABA", "Alibaba Group Holding"),
    "toyota": ("TM", "Toyota Motor Corp."),
    "sony": ("SONY", "Sony Group Corp."),
    "samsung": ("005930.KS", "Samsung Electronics"),
    "shell": ("SHEL.L", "Shell plc"),
    "hsbc": ("HSBA.L", "HSBC Holdings plc"),
    "bitcoin": ("BTC-USD", "Bitcoin USD"),
    "btc": ("BTC-USD", "Bitcoin USD"),
    "ethereum": ("ETH-USD", "Ethereum USD"),
    "eth": ("ETH-USD", "Ethereum USD"),
    "solana": ("SOL-USD", "Solana USD"),
    "gold": ("GLD", "SPDR Gold Shares"),
    "silver": ("SLV", "iShares Silver Trust"),
    "oil": ("USO", "United States Oil Fund"),
    "sp500": ("SPY", "SPDR S&P 500 ETF"),
    "s&p 500": ("SPY", "SPDR S&P 500 ETF"),
    "s&p": ("SPY", "SPDR S&P 500 ETF"),
    "nasdaq": ("QQQ", "Invesco QQQ Trust"),
    "dow": ("DIA", "SPDR Dow Jones Industrial Average"),
    "russell": ("IWM", "iShares Russell 2000 ETF"),
    "vix": ("^VIX", "CBOE Volatility Index"),
}

# Natural-language sector / theme intent expansion
_THEME_INTENTS: List[Tuple[Tuple[str, ...], str, List[Tuple[str, str]]]] = [
    (("electric car", "electric vehicle", "ev stock", "evs"), "EV & Mobility", [
        ("TSLA", "Tesla, Inc."), ("RIVN", "Rivian Automotive"), ("LCID", "Lucid Group"),
        ("NIO", "NIO Inc."), ("LI", "Li Auto Inc."), ("GM", "General Motors"), ("F", "Ford Motor Company"),
    ]),
    (("airline", "airlines", "aviation", "travel stock"), "Airlines & Aviation", [
        ("DAL", "Delta Air Lines"), ("UAL", "United Airlines"), ("AAL", "American Airlines"),
        ("LUV", "Southwest Airlines"), ("JBLU", "JetBlue Airways"), ("BA", "The Boeing Company"),
    ]),
    (("aerospace", "defense", "defence", "jets", "airplane", "planes", "military"), "Aerospace & Defense", [
        ("BA", "The Boeing Company"), ("LMT", "Lockheed Martin Corp."), ("RTX", "RTX Corporation"),
        ("NOC", "Northrop Grumman"), ("GD", "General Dynamics"), ("GE", "GE Aerospace"), ("AIR.PA", "Airbus SE"),
    ]),
    (("semiconductor", "semiconductors", "chips", "chipmaker", "gpu"), "Semiconductors", [
        ("NVDA", "NVIDIA Corporation"), ("AMD", "Advanced Micro Devices"), ("AVGO", "Broadcom Inc."),
        ("TSM", "Taiwan Semiconductor"), ("MU", "Micron Technology"), ("INTC", "Intel Corporation"), ("ASML.AS", "ASML Holding NV"),
    ]),
    (("ai stock", "artificial intelligence", "generative ai", "machine learning"), "AI Leaders", [
        ("NVDA", "NVIDIA Corporation"), ("MSFT", "Microsoft Corporation"), ("PLTR", "Palantir Technologies"),
        ("GOOGL", "Alphabet Inc."), ("META", "Meta Platforms Inc."), ("AMD", "Advanced Micro Devices"), ("SMCI", "Super Micro Computer"),
    ]),
    (("quantum", "quantum computing"), "Quantum Computing", [
        ("IONQ", "IonQ, Inc."), ("RGTI", "Rigetti Computing"), ("QBTS", "D-Wave Quantum"),
        ("QUBT", "Quantum Computing Inc."), ("IBM", "IBM Corporation"),
    ]),
    (("nuclear", "uranium", "smr", "atomic"), "Nuclear & Uranium", [
        ("CCJ", "Cameco Corporation"), ("VST", "Vistra Corp."), ("CEG", "Constellation Energy"),
        ("OKLO", "Oklo Inc."), ("SMR", "NuScale Power"), ("UEC", "Uranium Energy Corp."),
    ]),
    (("weight loss", "glp-1", "glp1", "diet drug", "obesity"), "GLP-1 & Metabolic", [
        ("NVO", "Novo Nordisk A/S"), ("LLY", "Eli Lilly and Company"), ("VKTX", "Viking Therapeutics"),
        ("AMGN", "Amgen Inc."), ("PFE", "Pfizer Inc."),
    ]),
    (("cybersecurity", "cyber", "security stock", "hack"), "Cybersecurity", [
        ("CRWD", "CrowdStrike Holdings"), ("PANW", "Palo Alto Networks"), ("ZS", "Zscaler, Inc."),
        ("FTNT", "Fortinet, Inc."), ("S", "SentinelOne, Inc."), ("OKTA", "Okta, Inc."),
    ]),
    (("cloud", "saas", "software"), "Cloud & Software", [
        ("MSFT", "Microsoft Corporation"), ("AMZN", "Amazon.com Inc."), ("ORCL", "Oracle Corporation"),
        ("CRM", "Salesforce Inc."), ("NOW", "ServiceNow, Inc."), ("SNOW", "Snowflake Inc."), ("DDOG", "Datadog, Inc."),
    ]),
    (("canadian bank", "canada bank", "tsx bank"), "Canadian Banks", [
        ("RY.TO", "Royal Bank of Canada"), ("TD.TO", "Toronto-Dominion Bank"), ("BNS.TO", "Bank of Nova Scotia"),
        ("BMO.TO", "Bank of Montreal"), ("CM.TO", "Canadian Imperial Bank"), ("NA.TO", "National Bank of Canada"),
    ]),
    (("bank", "banks", "banking", "financial"), "Major Banks", [
        ("JPM", "JPMorgan Chase & Co."), ("BAC", "Bank of America Corp."), ("WFC", "Wells Fargo & Co."),
        ("GS", "Goldman Sachs Group"), ("MS", "Morgan Stanley"), ("C", "Citigroup Inc."), ("XLF", "Financial Select Sector SPDR"),
    ]),
    (("space", "rocket", "satellite"), "Space & Satellites", [
        ("RKLB", "Rocket Lab USA"), ("ASTS", "AST SpaceMobile"), ("LUNR", "Intuitive Machines"),
        ("SPCE", "Virgin Galactic"), ("LMT", "Lockheed Martin Corp."),
    ]),
    (("crypto", "cryptocurrency", "digital asset", "blockchain"), "Crypto & Proxies", [
        ("BTC-USD", "Bitcoin USD"), ("ETH-USD", "Ethereum USD"), ("SOL-USD", "Solana USD"),
        ("COIN", "Coinbase Global Inc."), ("MSTR", "Strategy Inc."), ("MARA", "MARA Holdings"), ("RIOT", "Riot Platforms"),
    ]),
    (("energy", "oil", "crude", "gas", "petroleum"), "Energy & Oil", [
        ("XOM", "Exxon Mobil Corp."), ("CVX", "Chevron Corporation"), ("OXY", "Occidental Petroleum"),
        ("SLB", "Schlumberger"), ("COP", "ConocoPhillips"), ("USO", "United States Oil Fund"), ("XLE", "Energy Select Sector SPDR"),
    ]),
    (("solar", "clean energy", "renewable", "green energy"), "Clean Energy", [
        ("ENPH", "Enphase Energy"), ("FSLR", "First Solar, Inc."), ("SEDG", "SolarEdge Technologies"),
        ("PLUG", "Plug Power Inc."), ("ICLN", "iShares Global Clean Energy"),
    ]),
    (("gold", "silver", "precious metal", "miner", "mining"), "Metals & Mining", [
        ("GLD", "SPDR Gold Shares"), ("SLV", "iShares Silver Trust"), ("NEM", "Newmont Corporation"),
        ("GOLD", "Barrick Gold Corp."), ("GC=F", "Gold Futures (COMEX)"), ("SI=F", "Silver Futures"),
    ]),
    (("biotech", "pharma", "healthcare", "drug"), "Biotech & Pharma", [
        ("LLY", "Eli Lilly and Company"), ("NVO", "Novo Nordisk A/S"), ("UNH", "UnitedHealth Group"),
        ("JNJ", "Johnson & Johnson"), ("PFE", "Pfizer Inc."), ("MRNA", "Moderna, Inc."), ("XBI", "SPDR S&P Biotech ETF"),
    ]),
    (("dividend", "income", "yield", "reit", "real estate"), "Income & REITs", [
        ("SCHD", "Schwab US Dividend Equity ETF"), ("JEPI", "JPMorgan Equity Premium Income"),
        ("O", "Realty Income Corp."), ("VNQ", "Vanguard Real Estate ETF"), ("JNJ", "Johnson & Johnson"), ("KO", "The Coca-Cola Company"),
    ]),
    (("bond", "bonds", "treasury", "fixed income", "rates"), "Bonds & Treasuries", [
        ("TLT", "iShares 20+ Year Treasury Bond"), ("IEF", "iShares 7-10 Year Treasury Bond"),
        ("SHY", "iShares 1-3 Year Treasury Bond"), ("BND", "Vanguard Total Bond Market"), ("^TNX", "10-Year Treasury Yield"),
    ]),
    (("retail", "shopping", "ecommerce", "e-commerce"), "Retail & E-Commerce", [
        ("AMZN", "Amazon.com Inc."), ("WMT", "Walmart Inc."), ("COST", "Costco Wholesale"),
        ("HD", "The Home Depot"), ("TGT", "Target Corporation"), ("SHOP.TO", "Shopify Inc."),
    ]),
    (("fintech", "payments", "credit card"), "Fintech & Payments", [
        ("V", "Visa Inc."), ("MA", "Mastercard Inc."), ("PYPL", "PayPal Holdings"),
        ("SQ", "Block, Inc."), ("SOFI", "SoFi Technologies"), ("HOOD", "Robinhood Markets"),
    ]),
    (("gaming", "streaming", "media", "entertainment"), "Media & Gaming", [
        ("NFLX", "Netflix Inc."), ("DIS", "The Walt Disney Company"), ("SPOT", "Spotify Technology"),
        ("RBLX", "Roblox Corporation"), ("TTWO", "Take-Two Interactive"), ("EA", "Electronic Arts"),
    ]),
    (("china", "chinese stock"), "China ADRs", [
        ("BABA", "Alibaba Group Holding"), ("JD", "JD.com, Inc."), ("PDD", "PDD Holdings"),
        ("BIDU", "Baidu, Inc."), ("NIO", "NIO Inc."), ("KWEB", "KraneShares CSI China Internet"),
    ]),
    (("penny", "small cap", "micro cap"), "High-Beta Small Caps", [
        ("SOUN", "SoundHound AI"), ("BBAI", "BigBear.ai"), ("PLUG", "Plug Power Inc."),
        ("SNDL", "SNDL Inc."), ("PSEC", "Prospect Capital Corp"), ("IWM", "iShares Russell 2000 ETF"),
    ]),
    (("robotics", "automation", "robot"), "Robotics & Automation", [
        ("ISRG", "Intuitive Surgical"), ("SYM", "Symbotic Inc."), ("ROK", "Rockwell Automation"),
        ("TSLA", "Tesla, Inc."), ("BOTZ", "Global X Robotics & AI ETF"),
    ]),
]

_TYPE_PENALTY = {
    "EQUITY": 0.0,
    "ETF": 0.12,
    "INDEX": 0.25,
    "CRYPTOCURRENCY": 0.30,
    "MUTUALFUND": 0.75,
    "CURRENCY": 0.85,
    "FUTURE": 2.4,
    "OPTION": 4.0,
    "WARRANT": 4.0,
}


def damerau_levenshtein(a: str, b: str) -> int:
    s = a.upper()
    t = b.upper()
    n, m = len(s), len(t)
    if n == 0:
        return m
    if m == 0:
        return n
    d = [[0] * (m + 1) for _ in range(n + 1)]
    for i in range(n + 1):
        d[i][0] = i
    for j in range(m + 1):
        d[0][j] = j
    for i in range(1, n + 1):
        for j in range(1, m + 1):
            cost = 0 if s[i - 1] == t[j - 1] else 1
            val = min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost)
            if i > 1 and j > 1 and s[i - 1] == t[j - 2] and s[i - 2] == t[j - 1]:
                val = min(val, d[i - 2][j - 2] + 1)
            d[i][j] = val
    return d[n][m]


def clean_natural_query(raw: str) -> str:
    """Strips filler words ('stock price', 'buy', 'inc') while preserving tickers & punctuation."""
    s = (raw or "").strip()[:MAX_QUERY_LEN]
    # Keep direct ticker symbols like BRK-B, SHOP.TO, GC=F, ^GSPC, BTC-USD untouched
    if re.match(r"^[A-Za-z0-9.\-=^]{1,12}$", s) and s.lower() not in _NOISE_WORDS:
        return s
    tokens = re.findall(r"[A-Za-z0-9.\-=^&]+", s)
    kept = [tok for tok in tokens if tok.lower() not in _NOISE_WORDS]
    cleaned = " ".join(kept).strip()
    return cleaned if cleaned else s


def infer_currency_and_exchange(sym: str, fallback_exch: str = "") -> Tuple[str, str]:
    s = sym.upper()
    if s.endswith((".TO", ".V")):
        curr, def_exch = "CAD", "TSX"
    elif s.endswith(".L"):
        curr, def_exch = "GBP", "LSE"
    elif s.endswith((".AS", ".PA", ".DE", ".MI", ".MC", ".BR")):
        curr, def_exch = "EUR", "EU"
    elif s.endswith(".T"):
        curr, def_exch = "JPY", "TSE"
    elif s.endswith(".HK"):
        curr, def_exch = "HKD", "HKEX"
    elif s.endswith(".AX"):
        curr, def_exch = "AUD", "ASX"
    elif s.endswith(".KS") or s.endswith(".KQ"):
        curr, def_exch = "KRW", "KRX"
    elif s.endswith(".NS") or s.endswith(".BO"):
        curr, def_exch = "INR", "NSE"
    elif s.endswith(".SW"):
        curr, def_exch = "CHF", "SIX"
    else:
        curr, def_exch = "USD", "US"
    return curr, (fallback_exch or def_exch)


def resolve_alias_or_typo(cleaned_query: str) -> Optional[Tuple[str, str, str]]:
    """Returns (ticker, display_name, match_type) if exact or close typo match exists."""
    low = cleaned_query.strip().lower()
    if not low:
        return None
    if low in _TYPO_ALIASES:
        sym, name = _TYPO_ALIASES[low]
        mtype = "EXACT" if low == sym.lower() else "TYPO_FIX"
        return sym, name, mtype

    # Only fuzzy-match word-like queries >= 4 chars
    if len(low) >= 4 and re.match(r"^[a-z\s]+$", low):
        best_sym, best_name, best_dist = None, None, 99
        for key, (sym, name) in _TYPO_ALIASES.items():
            if len(key) < 4:
                continue
            if abs(len(key) - len(low)) > 2:
                continue
            dist = damerau_levenshtein(low, key)
            max_allowed = 1 if len(low) <= 5 else 2
            if dist <= max_allowed and dist < best_dist:
                best_dist = dist
                best_sym, best_name = sym, name
        if best_sym and best_name:
            return best_sym, best_name, "TYPO_FIX"
    return None


def detect_theme_intents(raw_query: str) -> List[Tuple[str, List[Tuple[str, str]]]]:
    low = (raw_query or "").strip().lower()
    hits: List[Tuple[str, List[Tuple[str, str]]]] = []
    if len(low) < 2:
        return hits
    for keywords, label, items in _THEME_INTENTS:
        if any(kw in low for kw in keywords):
            hits.append((label, items))
    return hits[:2]


def _query_yahoo_global_search(term: str, quotes_count: int = 25) -> List[Dict[str, Any]]:
    t = (term or "").strip()
    if not t:
        return []
    url = (
        "https://query2.finance.yahoo.com/v1/finance/search"
        f"?q={urllib.parse.quote(t)}&quotesCount={int(clamp(quotes_count, 5, 30))}&newsCount=0&enableFuzzyQuery=true&quotesQueryId=tss_match_phrase_query"
    )
    req = urllib.request.Request(
        url,
        headers={
            "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
            "Accept": "application/json",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=YAHOO_SEARCH_TIMEOUT_SEC) as resp:
            raw = resp.read(YAHOO_MAX_BYTES)
            data = json.loads(raw.decode("utf-8", errors="ignore"))
            quotes = data.get("quotes")
            return quotes if isinstance(quotes, list) else []
    except Exception:
        return []


def _cache_get(key: str) -> Optional[Dict[str, Any]]:
    now = time.time()
    with _CACHE_LOCK:
        item = _SEARCH_CACHE.get(key)
        if not item:
            return None
        ts, payload = item
        if now - ts > SEARCH_CACHE_TTL_SEC:
            _SEARCH_CACHE.pop(key, None)
            return None
        _SEARCH_CACHE.move_to_end(key)
        return payload


def _cache_set(key: str, payload: Dict[str, Any]) -> None:
    with _CACHE_LOCK:
        _SEARCH_CACHE[key] = (time.time(), payload)
        _SEARCH_CACHE.move_to_end(key)
        while len(_SEARCH_CACHE) > SEARCH_CACHE_MAX_ITEMS:
            _SEARCH_CACHE.popitem(last=False)


def search_equities_intelligent(
    raw_query: str,
    baseline_catalog: Optional[Dict[str, Dict[str, Any]]] = None,
    fetch_batch_quotes: Optional[Callable[[List[str]], Dict[str, Dict[str, Any]]]] = None,
    lse_fallback_fn: Optional[Callable[[str, int], Dict[str, Any]]] = None,
    limit: int = 16,
    enrich_live: bool = True,
    use_yahoo: bool = True,
) -> Dict[str, Any]:
    """
    Executes universal intelligent search across aliases, typos, natural-language themes,
    local metadata, and live Yahoo Finance global listings, enriched with real-time quotes.
    """
    original = (raw_query or "").strip()[:MAX_QUERY_LEN]
    if not original:
        return {
            "query": "",
            "cleanedQuery": "",
            "correctedQuery": None,
            "detectedThemes": [],
            "results": [],
            "quotes": [],
            "totalFound": 0,
        }

    cleaned = clean_natural_query(original)
    clean_upper = cleaned.upper()
    cache_key = f"{clean_upper}|{int(limit)}|{int(enrich_live)}|{int(use_yahoo)}"
    if use_yahoo and enrich_live:
        cached = _cache_get(cache_key)
        if cached is not None:
            return cached

    candidates: Dict[str, Dict[str, Any]] = {}

    def add_candidate(
        sym: str,
        name: str,
        prio: float,
        exch: str = "",
        quote_type: str = "EQUITY",
        match_type: str = "LIVE_GLOBAL",
        match_reason: str = "Live global market listing",
        match_score: int = 80,
    ) -> None:
        s = str(sym or "").strip().upper()
        if not s or not re.match(r"^[A-Z0-9.\-=^]{1,20}$", s):
            return
        curr, resolved_exch = infer_currency_and_exchange(s, exch)
        score = int(clamp(match_score, 10, 100))
        if s not in candidates:
            candidates[s] = {
                "_prio": prio,
                "symbol": s,
                "ticker": s,
                "name": name or s,
                "shortname": name or s,
                "quoteType": quote_type,
                "currency": curr,
                "exchange": resolved_exch,
                "matchType": match_type,
                "matchReason": match_reason,
                "matchScore": score,
            }
        else:
            existing = candidates[s]
            if prio < existing["_prio"]:
                existing["_prio"] = prio
                existing["matchType"] = match_type
                existing["matchReason"] = match_reason
            if score > existing["matchScore"]:
                existing["matchScore"] = score
            if name and (existing["name"] == s or len(name) > len(existing["name"])):
                existing["name"] = name
                existing["shortname"] = name
            if exch and existing["exchange"] in ("US", ""):
                existing["exchange"] = exch

    # 1. Theme / natural-language sector intent detection
    themes = detect_theme_intents(original)
    theme_labels = [lbl for lbl, _ in themes]
    for lbl, items in themes:
        for idx, (sym, name) in enumerate(items):
            add_candidate(
                sym,
                name,
                prio=0.45 + idx * 0.05,
                match_type="THEME",
                match_reason=f"Top {lbl} match",
                match_score=max(76, 94 - idx * 2),
            )

    # 2. Exact alias / typo correction
    alias_hit = resolve_alias_or_typo(cleaned)
    corrected_query: Optional[str] = None
    if alias_hit:
        sym, name, mtype = alias_hit
        if mtype == "TYPO_FIX" and sym != clean_upper:
            corrected_query = f"{sym} ({name})"
        add_candidate(
            sym,
            name,
            prio=0.0 if mtype == "EXACT" else 0.08,
            match_type=mtype,
            match_reason=("Exact symbol match" if mtype == "EXACT" else f"Auto-corrected from \"{original}\""),
            match_score=100 if mtype == "EXACT" else 97,
        )

    # 3. Local baseline catalog name/symbol matches (metadata only — never static prices)
    if baseline_catalog:
        low_clean = cleaned.lower()
        for k, v in baseline_catalog.items():
            sym_u = str(k).upper()
            name_s = str(v.get("name") or sym_u)
            if clean_upper == sym_u:
                add_candidate(sym_u, name_s, 0.0, match_type="EXACT", match_reason="Exact ticker match", match_score=100)
            elif sym_u.startswith(clean_upper) and len(clean_upper) >= 1:
                add_candidate(sym_u, name_s, 0.55, match_type="PREFIX", match_reason=f"Ticker starts with {clean_upper}", match_score=91)
            elif low_clean and (low_clean in name_s.lower() or low_clean in sym_u.lower()):
                add_candidate(sym_u, name_s, 0.85, match_type="SUBSTRING", match_reason=f"Matches \"{cleaned}\"", match_score=86)

    # 4. Live global Yahoo Finance search (covers virtually every listed equity worldwide)
    if use_yahoo:
        yahoo_quotes = _query_yahoo_global_search(cleaned, quotes_count=25)
        # If typo/noise query returned sparse results, retry with corrected symbol/name or original text
        if len(yahoo_quotes) < 3 and alias_hit:
            yahoo_quotes = yahoo_quotes + _query_yahoo_global_search(alias_hit[1].split()[0], quotes_count=15)
        if len(yahoo_quotes) < 3 and cleaned != original:
            yahoo_quotes = yahoo_quotes + _query_yahoo_global_search(original, quotes_count=15)

        seen_y = set()
        for idx_y, item in enumerate(yahoo_quotes):
            if not isinstance(item, dict):
                continue
            sym = str(item.get("symbol") or "").strip().upper()
            if not sym or sym in seen_y:
                continue
            seen_y.add(sym)
            qtype = str(item.get("quoteType") or "EQUITY").upper()
            type_pen = _TYPE_PENALTY.get(qtype, 1.5)
            name_str = str(item.get("shortname") or item.get("longname") or sym)
            low_name = name_str.lower()
            low_q = cleaned.lower()
            if sym == clean_upper:
                base_prio, mtype, mreason, mscore = 0.0, "EXACT", "Exact global symbol match", 100
            elif sym.startswith(clean_upper):
                base_prio, mtype, mreason, mscore = 0.35, "PREFIX", f"Global symbol starts with {clean_upper}", 93
            elif low_q and low_q in low_name:
                base_prio, mtype, mreason, mscore = 0.65, "LIVE_GLOBAL", f"Company matches \"{cleaned}\"", 90
            else:
                base_prio, mtype, mreason, mscore = 1.25, "LIVE_GLOBAL", "Live global search match", max(65, 86 - idx_y)

            add_candidate(
                sym,
                name_str,
                prio=base_prio + type_pen + (idx_y * 0.01),
                exch=str(item.get("exchDisp") or item.get("exchange") or ""),
                quote_type=qtype,
                match_type=mtype,
                match_reason=mreason,
                match_score=mscore,
            )

    # 5. Direct ticker passthrough for any plausible ticker symbol (even brand-new IPOs)
    if re.match(r"^[A-Z0-9.\-=^]{1,8}$", clean_upper) and clean_upper not in candidates:
        add_candidate(
            clean_upper,
            clean_upper,
            prio=0.6,
            match_type="DIRECT_LOOKUP",
            match_reason="Direct live symbol lookup",
            match_score=84,
        )

    # 6. Sparse fallback via London Strategic Edge fuzzy index
    if len(candidates) < 5 and lse_fallback_fn:
        try:
            lse_res = lse_fallback_fn(cleaned, 6)
            for m in (lse_res or {}).get("matches", []):
                m_sym = str(m.get("ticker") or "").upper()
                if m_sym and not m_sym.startswith("US."):
                    add_candidate(
                        m_sym,
                        str(m.get("name") or m_sym),
                        prio=2.8,
                        exch=str(m.get("exchange") or ""),
                        match_type="FUZZY",
                        match_reason="Closest fuzzy instrument match",
                        match_score=72,
                    )
        except Exception:
            pass

    ordered = sorted(candidates.values(), key=lambda x: x["_prio"])[: int(clamp(limit, 1, 25))]
    syms = [c["symbol"] for c in ordered]

    live_quotes: Dict[str, Dict[str, Any]] = {}
    if enrich_live and fetch_batch_quotes and syms:
        try:
            live_quotes = fetch_batch_quotes(syms) or {}
        except Exception:
            live_quotes = {}

    results: List[Dict[str, Any]] = []
    for c in ordered:
        sym = c["symbol"]
        c.pop("_prio", None)
        q_live = live_quotes.get(sym)
        if q_live and safe_float(q_live.get("currentPrice")) > 0:
            live_p = safe_float(q_live["currentPrice"])
            c["price"] = live_p
            c["currentPrice"] = live_p
            c["previousClose"] = safe_float(q_live.get("previousClose"), live_p)
            c["change"] = safe_float(q_live.get("change"), 0.0)
            c["changePercent"] = safe_float(q_live.get("changePercent"), 0.0)
            c["volume"] = int(safe_float(q_live.get("volume"), 0.0))
            c["high"] = safe_float(q_live.get("high"), live_p)
            c["low"] = safe_float(q_live.get("low"), live_p)
            c["source"] = str(q_live.get("source") or "Live Multi-API")
            if q_live.get("companyName") and c["name"] == sym:
                c["name"] = str(q_live["companyName"])
                c["shortname"] = c["name"]
            results.append(c)
        elif not enrich_live:
            results.append(c)
        elif baseline_catalog and sym in baseline_catalog:
            # Keep result listed with clear offline flag only when live quotes unavailable
            b = baseline_catalog[sym]
            c["price"] = safe_float(b.get("price"), 0.0)
            c["currentPrice"] = c["price"]
            c["change"] = safe_float(b.get("change"), 0.0)
            c["changePercent"] = safe_float(b.get("changePercent"), 0.0)
            c["source"] = "OfflinePrior"
            results.append(c)
        elif c["matchType"] in ("LIVE_GLOBAL", "EXACT", "PREFIX", "TYPO_FIX", "THEME"):
            # Still return valid global symbols even if a real-time quote times out
            c["source"] = "GlobalCatalog"
            results.append(c)

    payload = {
        "query": original,
        "cleanedQuery": cleaned,
        "correctedQuery": corrected_query,
        "detectedThemes": theme_labels,
        "results": results,
        "quotes": results,
        "totalFound": len(results),
    }

    if use_yahoo and enrich_live and results:
        _cache_set(cache_key, payload)

    return payload
