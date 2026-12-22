#!/usr/bin/env python3
"""
=============================================================================
QuantLab Global Live Financial & Government News Scanner + Stock Noise Filter
- Concurrently ingests live RSS/Atom wires across the globe (no API keys):
  * Bloomberg (Markets, Politics, Economics, Technology)
  * Government & Central Banks (Federal Reserve, SEC, CFTC, ECB, Bank of England)
  * Global Financial Wires (Financial Times, CNBC, MarketWatch, BBC Business, Yahoo Finance)
  * Regional Business Editions (US, UK, Europe, Singapore/Asia, India, Canada, Australia)
- Classifies each headline into Market Noise vs. True Stock Catalyst so users
  can separate routine daily headline noise from fundamental/policy impact.
=============================================================================
"""

import html
import json
import os
import re
import threading
import time
import uuid
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor, as_completed, wait
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from typing import Any, Dict, List, Optional, Tuple


USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36 "
    "QuantTradeResearch/2.0"
)

GLOBAL_LIVE_FEEDS: List[Dict[str, str]] = [
    # Bloomberg Global Wires
    {
        "name": "Bloomberg Markets",
        "url": "https://feeds.bloomberg.com/markets/news.rss",
        "source_group": "BLOOMBERG",
        "source_type": "Bloomberg",
        "region": "Global",
        "limit": "10",
    },
    {
        "name": "Bloomberg Politics",
        "url": "https://feeds.bloomberg.com/politics/news.rss",
        "source_group": "BLOOMBERG",
        "source_type": "Bloomberg",
        "region": "Global",
        "limit": "8",
    },
    {
        "name": "Bloomberg Economics",
        "url": "https://feeds.bloomberg.com/economics/news.rss",
        "source_group": "BLOOMBERG",
        "source_type": "Bloomberg",
        "region": "Global",
        "limit": "8",
    },
    {
        "name": "Bloomberg Technology",
        "url": "https://feeds.bloomberg.com/technology/news.rss",
        "source_group": "BLOOMBERG",
        "source_type": "Bloomberg",
        "region": "Global",
        "limit": "8",
    },
    # Official Government & Central Bank Wires
    {
        "name": "Federal Reserve",
        "url": "https://www.federalreserve.gov/feeds/press_all.xml",
        "source_group": "GOV_CENTRAL_BANK",
        "source_type": "Central Bank",
        "region": "North America",
        "limit": "8",
    },
    {
        "name": "U.S. SEC",
        "url": "https://www.sec.gov/news/pressreleases.rss",
        "source_group": "GOV_CENTRAL_BANK",
        "source_type": "Government / Regulator",
        "region": "North America",
        "limit": "8",
    },
    {
        "name": "U.S. CFTC",
        "url": "https://www.cftc.gov/RSS/RSSGP/rssgp.xml",
        "source_group": "GOV_CENTRAL_BANK",
        "source_type": "Government / Regulator",
        "region": "North America",
        "limit": "6",
    },
    {
        "name": "European Central Bank",
        "url": "https://www.ecb.europa.eu/rss/press.html",
        "source_group": "GOV_CENTRAL_BANK",
        "source_type": "Central Bank",
        "region": "Europe",
        "limit": "8",
    },
    {
        "name": "Bank of England",
        "url": "https://www.bankofengland.co.uk/rss/news",
        "source_group": "GOV_CENTRAL_BANK",
        "source_type": "Central Bank",
        "region": "Europe",
        "limit": "8",
    },
    {
        "name": "Global Gov & Central Banks Wire",
        "url": "https://news.google.com/rss/search?q=(%22Federal+Reserve%22+OR+%22White+House%22+OR+%22Treasury%22+OR+%22tariff%22+OR+%22central+bank%22+OR+%22Ministry+of+Finance%22)+when:2d&hl=en-US&gl=US&ceid=US:en",
        "source_group": "GOV_CENTRAL_BANK",
        "source_type": "Government / Regulator",
        "region": "Global",
        "limit": "10",
    },
    # Global Financial Wires
    {
        "name": "Financial Times Markets",
        "url": "https://www.ft.com/markets?format=rss",
        "source_group": "FINANCIAL_WIRE",
        "source_type": "Financial Wire",
        "region": "Europe",
        "limit": "8",
    },
    {
        "name": "CNBC Top News",
        "url": "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100003114",
        "source_group": "FINANCIAL_WIRE",
        "source_type": "Financial Wire",
        "region": "North America",
        "limit": "8",
    },
    {
        "name": "CNBC World",
        "url": "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=100727362",
        "source_group": "FINANCIAL_WIRE",
        "source_type": "Financial Wire",
        "region": "Global",
        "limit": "8",
    },
    {
        "name": "CNBC Economy",
        "url": "https://search.cnbc.com/rs/search/combinedcms/view.xml?partnerId=wrss01&id=20910258",
        "source_group": "FINANCIAL_WIRE",
        "source_type": "Financial Wire",
        "region": "North America",
        "limit": "6",
    },
    {
        "name": "MarketWatch",
        "url": "https://feeds.content.dowjones.io/public/rss/mw_topstories",
        "source_group": "FINANCIAL_WIRE",
        "source_type": "Financial Wire",
        "region": "North America",
        "limit": "8",
    },
    {
        "name": "BBC Business",
        "url": "https://feeds.bbci.co.uk/news/business/rss.xml",
        "source_group": "FINANCIAL_WIRE",
        "source_type": "Financial Wire",
        "region": "Europe",
        "limit": "8",
    },
    {
        "name": "Yahoo Finance",
        "url": "https://feeds.finance.yahoo.com/rss/2.0/headline?s=SPY,QQQ,NVDA,AAPL,TSLA,MSFT,GLD,USO,BTC-USD",
        "source_group": "FINANCIAL_WIRE",
        "source_type": "Financial Wire",
        "region": "North America",
        "limit": "10",
    },
    # Regional Global Market Editions
    {
        "name": "Google Business US",
        "url": "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-US&gl=US&ceid=US:en",
        "source_group": "GLOBAL_REGIONAL",
        "source_type": "Financial Wire",
        "region": "North America",
        "limit": "6",
    },
    {
        "name": "Google Business UK & EU",
        "url": "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-GB&gl=GB&ceid=GB:en",
        "source_group": "GLOBAL_REGIONAL",
        "source_type": "Financial Wire",
        "region": "Europe",
        "limit": "6",
    },
    {
        "name": "Google Business Asia-Pacific",
        "url": "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-SG&gl=SG&ceid=SG:en",
        "source_group": "GLOBAL_REGIONAL",
        "source_type": "Financial Wire",
        "region": "Asia-Pacific",
        "limit": "6",
    },
    {
        "name": "Google Business India",
        "url": "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-IN&gl=IN&ceid=IN:en",
        "source_group": "GLOBAL_REGIONAL",
        "source_type": "Financial Wire",
        "region": "Asia-Pacific",
        "limit": "5",
    },
    {
        "name": "Google Business Australia",
        "url": "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-AU&gl=AU&ceid=AU:en",
        "source_group": "GLOBAL_REGIONAL",
        "source_type": "Financial Wire",
        "region": "Asia-Pacific",
        "limit": "5",
    },
    {
        "name": "Google Business Canada",
        "url": "https://news.google.com/rss/headlines/section/topic/BUSINESS?hl=en-CA&gl=CA&ceid=CA:en",
        "source_group": "GLOBAL_REGIONAL",
        "source_type": "Financial Wire",
        "region": "North America",
        "limit": "5",
    },
]

GLOBAL_MARKET_TAXONOMY = {
    "SEMICONDUCTORS": {
        "keywords": ["tsmc", "nvidia", "nvda", "asml", "semiconductor", "chip", "wafer", "gpu", "ai ", "broadcom", "avgo", "amd", "intel", "intc", "micron"],
        "tickers": ["NVDA", "TSM", "ASML", "AMD", "AVGO", "INTC", "MU"],
    },
    "ENERGY_AND_COMMODITIES": {
        "keywords": ["opec", "crude", "oil", "brent", "wti", "natural gas", "refinery", "uranium", "lng", "aramco", "gold", "silver", "copper", "wheat", "metals", "energy"],
        "tickers": ["XOM", "CVX", "USO", "GLD", "SLV", "UNG"],
    },
    "CENTRAL_BANKS_MACRO": {
        "keywords": ["federal reserve", "fed ", "jerome powell", "rate cut", "rate hike", "interest rate", "cpi", "inflation", "ecb", "bank of england", "treasury", "yield", "basis points", "recession", "gdp", "jobs", "unemployment", "central bank", "monetary policy", "tariff"],
        "tickers": ["SPY", "QQQ", "TLT", "GLD", "IWM"],
    },
    "MARITIME_SUPPLY_CHAIN": {
        "keywords": ["suez", "panama canal", "red sea", "freight", "shipping", "port", "maersk", "container", "supply chain", "logistics"],
        "tickers": ["ZIM", "MATX", "UPS", "FDX"],
    },
    "EV_AND_CLEAN_TECH": {
        "keywords": ["tesla", "electric vehicle", "ev ", "byd", "lithium", "battery", "solar", "autonomous", "robotaxi", "clean energy"],
        "tickers": ["TSLA", "RIVN", "ALB", "ENPH", "FSLR"],
    },
    "GLOBAL_EQUITIES": {
        "keywords": ["apple", "microsoft", "google", "alphabet", "amazon", "meta", "earnings", "nasdaq", "dow", "s&p", "wall street", "stocks", "ftse", "nikkei", "shares", "ipo", "merger", "acquisition"],
        "tickers": ["SPY", "AAPL", "MSFT", "AMZN", "GOOGL", "META"],
    },
}

POSITIVE_LEXICON = {
    "surge", "surges", "record", "jump", "jumps", "beat", "beats", "rally", "rallies",
    "gain", "gains", "profit", "boost", "boosts", "upgrade", "upgrades", "expand", "expands",
    "soar", "soars", "bull", "bullish", "outpace", "raise", "raises", "breakthrough",
    "strong", "growth", "outperform", "optimistic", "climb", "climbs", "rebound", "bounce",
    "approve", "approved", "deal", "easing",
}

NEGATIVE_LEXICON = {
    "drop", "drops", "plunge", "plunges", "slump", "slumps", "loss", "losses", "tumble",
    "tumbles", "cut", "cuts", "fall", "falls", "miss", "misses", "risk", "risks",
    "warning", "slip", "slips", "sanction", "sanctions", "drag", "fear", "downgrade",
    "downgrades", "default", "lawsuit", "decline", "declines", "bear", "bearish", "weak",
    "weakness", "probe", "probing", "deficit", "inflation", "tighten", "halt", "crash",
    "charges", "charged", "fraud", "tariff", "tariffs", "ban", "sell-off", "selloff",
}

# Keywords that indicate genuine structural/policy/fundamental catalyst vs routine headline noise
CATALYST_KEYWORDS = {
    "rate decision", "rate cut", "rate hike", "basis points", "fomc", "monetary policy",
    "sec charges", "sec issues", "sec adopts", "enforcement", "settlement", "cftc",
    "tariff", "tariffs", "sanction", "sanctions", "export control", "ban ", "probe", "probing",
    "antitrust", "subpoena", "indictment", "bankruptcy", "default", "acquisition", "merger",
    "buyout", "guidance", "earnings beat", "earnings miss", "quarterly results", "guidance cut",
    "raises guidance", "profit warning", "dividend cut", "stock split", "fda approval",
    "clinical trial", "opec", "emergency", "crisis", "stress test", "dlt", "rule change",
}

NOISE_KEYWORDS = {
    "markets wrap", "futures", "bounce", "rebound", "investors await", "what to watch",
    "what will it take", "stock market today", "highlights", "opinion", "editorial",
    "should you buy", "why ", "how ", "podcast", "newsletter", "challenge winners",
    "college fed", "conference", "agenda for", "roundtable", "rebel against",
    "rumors", "prediction", "could ", "might ", "may ", "analysts say", "wall street calls",
    "set to", "eyes ", "malls ", "lifestyle", "health benefits",
}

KNOWN_TICKERS = {
    "NVDA", "AAPL", "MSFT", "TSLA", "AMZN", "GOOGL", "META", "SPY", "QQQ",
    "GLD", "SLV", "USO", "UNG", "TSM", "ASML", "BABA", "PLTR", "AMD", "AVGO",
    "INTC", "MU", "BTC", "ETH", "TLT", "XOM", "CVX", "JPM", "BAC", "GS",
    "NFLX", "UBER", "ZIM", "IWM", "DIA",
}

COMPANY_TO_TICKER = {
    "nvidia": "NVDA",
    "apple": "AAPL",
    "microsoft": "MSFT",
    "tesla": "TSLA",
    "amazon": "AMZN",
    "alphabet": "GOOGL",
    "google": "GOOGL",
    "meta": "META",
    "broadcom": "AVGO",
    "micron": "MU",
    "intel": "INTC",
    "taiwan semiconductor": "TSM",
    "tsmc": "TSM",
    "exxon": "XOM",
    "chevron": "CVX",
    "jpmorgan": "JPM",
    "goldman": "GS",
    "bitcoin": "BTC-USD",
}


def _strip_html(text: str) -> str:
    if not text:
        return ""
    unescaped = html.unescape(text)
    cleaned = re.sub(r"<[^>]+>", " ", unescaped)
    return re.sub(r"\s+", " ", cleaned).strip()


def _parse_pub_timestamp(raw_date: str) -> Tuple[float, str]:
    if not raw_date:
        now = datetime.now(timezone.utc)
        return now.timestamp(), now.isoformat()
    raw = raw_date.strip()
    try:
        dt = parsedate_to_datetime(raw)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp(), dt.astimezone(timezone.utc).isoformat()
    except Exception:
        pass
    try:
        iso_str = raw.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso_str)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.timestamp(), dt.astimezone(timezone.utc).isoformat()
    except Exception:
        now = datetime.now(timezone.utc)
        return now.timestamp(), now.isoformat()


class GlobalNewsScanner:
    """
    Autonomous Global Financial & Government News Scanner with Stock Noise Classification.
    """

    _cache_lock = threading.Lock()
    _global_cache: Dict[str, Any] = {"ts": 0.0, "raw_items": [], "sources_active": []}
    _CACHE_TTL_SECONDS = 120.0
    _TICKER_CACHE_TTL_SECONDS = 60.0
    _ticker_cache: Dict[str, Dict[str, Any]] = {}
    _global_refresh_in_flight = False

    def __init__(self, gemini_api_key: Optional[str] = None):
        self.api_key = gemini_api_key or os.getenv("GEMINI_API_KEY")
        self.scan_history: List[Dict[str, Any]] = []

    def _fetch_single_feed(self, feed: Dict[str, str], timeout: float = 4.5) -> Tuple[str, List[Dict[str, Any]]]:
        items: List[Dict[str, Any]] = []
        url = feed["url"]
        limit = int(feed.get("limit", "8"))
        try:
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                xml_data = resp.read()
                root = ET.fromstring(xml_data)

                # Standard RSS <item>
                rss_items = root.findall(".//item")
                if rss_items:
                    for item in rss_items[:limit]:
                        title_el = item.find("title")
                        link_el = item.find("link")
                        pub_el = item.find("pubDate")
                        src_el = item.find("source")
                        desc_el = item.find("description")

                        raw_title = title_el.text if title_el is not None and title_el.text else ""
                        clean_title = _strip_html(raw_title)
                        if not clean_title:
                            continue

                        source_name = (
                            _strip_html(src_el.text)
                            if src_el is not None and src_el.text
                            else feed["name"]
                        )
                        if " - " in clean_title and feed["source_group"] == "GLOBAL_REGIONAL":
                            parts = clean_title.rsplit(" - ", 1)
                            if len(parts) == 2 and 2 < len(parts[1]) < 40:
                                clean_title = parts[0].strip()
                                source_name = parts[1].strip()
                        elif " - " in clean_title and feed["name"].startswith("Global Gov"):
                            parts = clean_title.rsplit(" - ", 1)
                            if len(parts) == 2 and 2 < len(parts[1]) < 40:
                                clean_title = parts[0].strip()
                                source_name = f"{parts[1].strip()} (Gov/Macro)"

                        raw_pub = pub_el.text if pub_el is not None and pub_el.text else ""
                        ts_num, iso_pub = _parse_pub_timestamp(raw_pub)
                        link_val = (link_el.text or "").strip() if link_el is not None else ""
                        summary_val = _strip_html(desc_el.text if desc_el is not None and desc_el.text else "")

                        items.append({
                            "title": clean_title,
                            "summary": summary_val[:260],
                            "source": source_name,
                            "feed_name": feed["name"],
                            "source_group": feed["source_group"],
                            "source_type": feed["source_type"],
                            "region": feed["region"],
                            "link": link_val,
                            "pubDate": iso_pub,
                            "pub_ts": ts_num,
                            "is_live": True,
                        })
                else:
                    # Atom <entry>
                    ns = "{http://www.w3.org/2005/Atom}"
                    atom_entries = root.findall(f".//{ns}entry")
                    for entry in atom_entries[:limit]:
                        title_el = entry.find(f"{ns}title")
                        link_el = entry.find(f"{ns}link")
                        pub_el = entry.find(f"{ns}updated") or entry.find(f"{ns}published")
                        sum_el = entry.find(f"{ns}summary")

                        clean_title = _strip_html(title_el.text if title_el is not None and title_el.text else "")
                        if not clean_title:
                            continue

                        link_val = ""
                        if link_el is not None:
                            link_val = link_el.attrib.get("href", "") or (link_el.text or "")

                        raw_pub = pub_el.text if pub_el is not None and pub_el.text else ""
                        ts_num, iso_pub = _parse_pub_timestamp(raw_pub)
                        summary_val = _strip_html(sum_el.text if sum_el is not None and sum_el.text else "")

                        items.append({
                            "title": clean_title,
                            "summary": summary_val[:260],
                            "source": feed["name"],
                            "feed_name": feed["name"],
                            "source_group": feed["source_group"],
                            "source_type": feed["source_type"],
                            "region": feed["region"],
                            "link": link_val.strip(),
                            "pubDate": iso_pub,
                            "pub_ts": ts_num,
                            "is_live": True,
                        })
        except Exception:
            return feed["name"], []

        return feed["name"], items

    def fetch_live_rss_headlines(self, ticker: Optional[str] = None, force_refresh: bool = False) -> Tuple[List[Dict[str, Any]], List[str]]:
        """
        Concurrently fetches live global financial + government RSS headlines.
        Uses a short thread-safe TTL cache for global streams so filtering is instantaneous.
        """
        if ticker:
            clean_sym = ticker.strip().upper()
            if not re.fullmatch(r"[A-Z0-9.\-=^]{1,12}", clean_sym):
                return [], []

            now = time.time()
            with self._cache_lock:
                entry = self._ticker_cache.get(clean_sym)
                if not force_refresh and entry and (now - float(entry.get("ts", 0.0))) < self._TICKER_CACHE_TTL_SECONDS:
                    return list(entry.get("items", [])), list(entry.get("sources", []))

                global_items = list(self._global_cache.get("raw_items", []))
                active_sources = list(self._global_cache.get("sources_active", []))
                cached_ts = float(self._global_cache.get("ts", 0.0))
                needs_global_refresh = (not global_items or (now - cached_ts) >= self._CACHE_TTL_SECONDS)
                should_start_refresh = needs_global_refresh and not self.__class__._global_refresh_in_flight
                if should_start_refresh:
                    self.__class__._global_refresh_in_flight = True

            if should_start_refresh:
                threading.Thread(target=self._refresh_global_background, daemon=True).start()

            ticker_feeds = [
                {
                    "name": f"Yahoo Finance ({clean_sym})",
                    "url": f"https://feeds.finance.yahoo.com/rss/2.0/headline?s={urllib.parse.quote(clean_sym)}",
                    "source_group": "FINANCIAL_WIRE",
                    "source_type": "Financial Wire",
                    "region": "Global",
                    "limit": "12",
                },
                {
                    "name": f"Google Finance ({clean_sym})",
                    "url": f"https://news.google.com/rss/search?q={urllib.parse.quote(clean_sym)}+stock+OR+earnings+OR+SEC&hl=en-US&gl=US&ceid=US:en",
                    "source_group": "FINANCIAL_WIRE",
                    "source_type": "Financial Wire",
                    "region": "Global",
                    "limit": "10",
                },
            ]

            ticker_items: List[Dict[str, Any]] = []
            ex = ThreadPoolExecutor(max_workers=2)
            try:
                futures = [ex.submit(self._fetch_single_feed, f, 2.0) for f in ticker_feeds]
                done, _ = wait(futures, timeout=2.2)
                for fut in done:
                    try:
                        fname, rows = fut.result()
                    except Exception:
                        continue
                    if rows:
                        active_sources.append(fname)
                        ticker_items.extend(rows)
            finally:
                ex.shutdown(wait=False, cancel_futures=True)

            sym_lower = clean_sym.lower()
            matching_global = [
                it for it in global_items
                if re.search(rf"\b{re.escape(sym_lower)}\b", it["title"].lower())
                or any(k == sym_lower for k in [COMPANY_TO_TICKER.get(c, "").lower() for c in COMPANY_TO_TICKER if c in it["title"].lower()])
            ]
            combined = self._dedupe_and_sort(ticker_items + matching_global)
            deduped_sources = sorted(set(active_sources))
            if combined:
                with self._cache_lock:
                    self._ticker_cache[clean_sym] = {
                        "ts": time.time(),
                        "items": combined,
                        "sources": deduped_sources,
                    }
            return combined, deduped_sources

        return self._get_or_fetch_global(force_refresh=force_refresh)

    def _refresh_global_background(self) -> None:
        try:
            self._get_or_fetch_global(force_refresh=True)
        except Exception:
            pass
        finally:
            with self._cache_lock:
                self.__class__._global_refresh_in_flight = False

    def _get_or_fetch_global(self, force_refresh: bool = False) -> Tuple[List[Dict[str, Any]], List[str]]:
        now = time.time()
        with self._cache_lock:
            cached_ts = float(self._global_cache.get("ts", 0.0))
            cached_raw = self._global_cache.get("raw_items", [])
            cached_sources = self._global_cache.get("sources_active", [])
            if not force_refresh and cached_raw and (now - cached_ts) < self._CACHE_TTL_SECONDS:
                return list(cached_raw), list(cached_sources)

        all_items: List[Dict[str, Any]] = []
        active_sources: List[str] = []
        ex = ThreadPoolExecutor(max_workers=12)
        try:
            futures = [ex.submit(self._fetch_single_feed, feed, 3.8) for feed in GLOBAL_LIVE_FEEDS]
            done, _ = wait(futures, timeout=4.5)
            for fut in done:
                try:
                    fname, rows = fut.result()
                except Exception:
                    continue
                if rows:
                    active_sources.append(fname)
                    all_items.extend(rows)
        finally:
            ex.shutdown(wait=False, cancel_futures=True)

        deduped = self._dedupe_and_sort(all_items)

        if deduped:
            with self._cache_lock:
                self._global_cache["ts"] = time.time()
                self._global_cache["raw_items"] = deduped
                self._global_cache["sources_active"] = sorted(set(active_sources))

        return deduped, sorted(set(active_sources))

    @staticmethod
    def _dedupe_and_sort(items: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        seen_titles = set()
        unique: List[Dict[str, Any]] = []
        for it in items:
            norm = re.sub(r"[^a-zA-Z0-9]", "", it.get("title", "")).lower()
            if not norm or norm in seen_titles:
                continue
            seen_titles.add(norm)
            unique.append(it)
        unique.sort(key=lambda x: float(x.get("pub_ts", 0.0)), reverse=True)

        # Ensure balanced global coverage across Bloomberg, Gov/Central Banks, Financial Wires, and Regions
        per_group_cap = 35
        group_counts: Dict[str, int] = {}
        balanced: List[Dict[str, Any]] = []
        for it in unique:
            sg = it.get("source_group", "FINANCIAL_WIRE")
            if group_counts.get(sg, 0) < per_group_cap:
                group_counts[sg] = group_counts.get(sg, 0) + 1
                balanced.append(it)
        return balanced[:120]

    def classify_and_score_headline(
        self,
        title: str,
        default_source: str = "Live Wire",
        source_group: str = "FINANCIAL_WIRE",
        source_type: str = "Financial Wire",
        summary: str = "",
    ) -> Dict[str, Any]:
        """
        Classifies sector, sentiment, impacted equities, AND explicitly separates
        short-term headline noise from true stock-moving catalysts.
        """
        combined_text = f"{title} {summary}".strip()
        lower = combined_text.lower()
        title_lower = title.lower()

        # 1. Determine Category & Impacted Tickers
        matched_cat = "CENTRAL_BANKS_MACRO" if source_group == "GOV_CENTRAL_BANK" else "GLOBAL_EQUITIES"
        best_count = 0
        impacted_tickers: List[str] = []

        for cat, data in GLOBAL_MARKET_TAXONOMY.items():
            count = sum(1 for kw in data["keywords"] if kw in lower)
            if count > best_count:
                best_count = count
                matched_cat = cat
                impacted_tickers = list(data["tickers"])

        # Company name matches -> insert at front
        for cname, csym in COMPANY_TO_TICKER.items():
            if cname in lower and csym not in impacted_tickers:
                impacted_tickers.insert(0, csym)

        # Explicit uppercase ticker matches
        explicit_tickers = re.findall(r"\b[A-Z]{2,5}\b", title)
        for t in explicit_tickers:
            if t in KNOWN_TICKERS and t not in impacted_tickers:
                impacted_tickers.insert(0, t)

        if not impacted_tickers:
            impacted_tickers = GLOBAL_MARKET_TAXONOMY.get(matched_cat, GLOBAL_MARKET_TAXONOMY["GLOBAL_EQUITIES"])["tickers"][:3]

        # 2. Sentiment Scoring (-1.0 to +1.0)
        words = set(re.findall(r"\b[a-z]+\b", title_lower))
        pos_hits = len(words.intersection(POSITIVE_LEXICON))
        neg_hits = len(words.intersection(NEGATIVE_LEXICON))

        if pos_hits > neg_hits:
            sentiment = min(0.95, round(0.22 + (pos_hits * 0.20), 2))
        elif neg_hits > pos_hits:
            sentiment = max(-0.95, round(-0.22 - (neg_hits * 0.20), 2))
        else:
            sentiment = 0.0

        # 3. Stock Noise vs. Structural Catalyst Scoring
        catalyst_hits = sum(1 for kw in CATALYST_KEYWORDS if kw in lower)
        noise_hits = sum(1 for kw in NOISE_KEYWORDS if kw in title_lower)

        # Base assumption: financial news is mostly noise (around 78%) unless backed by structural catalyst
        noise_score = 78

        if noise_hits > 0:
            noise_score += min(16, noise_hits * 8)

        # Official government/central bank actions carry higher policy weight unless procedural
        if source_group == "GOV_CENTRAL_BANK":
            if any(p in title_lower for p in ["college", "challenge", "roundtable", "agenda", "speech", "remarks"]):
                noise_score = 84
            elif any(p in lower for p in ["rate", "policy", "charges", "enforcement", "rule", "proposal", "stress test", "tariff", "dlt", "sanction", "liquidity"]):
                noise_score -= 34
            else:
                noise_score -= 14

        if catalyst_hits > 0:
            noise_score -= min(42, catalyst_hits * 18)

        # Specific company mention with concrete catalyst reduces noise; broad wrap commentary stays noise
        has_specific_company = any(c in lower for c in COMPANY_TO_TICKER) or any(t in explicit_tickers for t in KNOWN_TICKERS)
        if has_specific_company and catalyst_hits > 0:
            noise_score -= 10
        elif not has_specific_company and catalyst_hits == 0:
            noise_score += 8

        noise_score = max(12, min(95, int(noise_score)))
        signal_score = 100 - noise_score
        is_noise = noise_score >= 60

        if noise_score >= 70:
            signal_class = "MARKET_NOISE"
            impact_horizon = "Fades Intraday (Noise)"
        elif noise_score >= 50:
            signal_class = "SECTOR_NOISE"
            impact_horizon = "1-3 Day Drift"
        else:
            signal_class = "CATALYST_SIGNAL"
            impact_horizon = "Multi-Week Structural"

        # Plain-English verdict reinforcing the "news is noise for stocks" lens
        primary_sym = impacted_tickers[0] if impacted_tickers else "SPY"
        if signal_class == "MARKET_NOISE":
            if source_group == "GOV_CENTRAL_BANK":
                noise_verdict = (
                    f"Procedural or routine policy headline ({noise_score}% noise) — does not alter interest-rate paths or {primary_sym} cash flows."
                )
            else:
                noise_verdict = (
                    f"Short-term commentary / market wrap ({noise_score}% noise) — priced in quickly with minimal lasting impact on {primary_sym} fundamentals."
                )
        elif signal_class == "SECTOR_NOISE":
            noise_verdict = (
                f"Moderate backdrop headline ({noise_score}% noise) — may create 1–3 day volatility around {primary_sym}, but watch earnings & price levels before acting."
            )
        else:
            noise_verdict = (
                f"Material {source_type.lower()} catalyst ({signal_score}% signal) — directly touches regulation, rates, tariffs, or revenue outlook for {', '.join(impacted_tickers[:2])}."
            )

        # 4. Urgency & Trade Bias
        if signal_class == "CATALYST_SIGNAL" and (abs(sentiment) >= 0.45 or source_group == "GOV_CENTRAL_BANK"):
            urgency = "CRITICAL" if abs(sentiment) >= 0.65 else "HIGH"
        elif signal_class == "SECTOR_NOISE":
            urgency = "HIGH" if abs(sentiment) >= 0.5 else "MODERATE"
        else:
            urgency = "LOW"

        trade_bias = "BULLISH" if sentiment > 0.18 else ("BEARISH" if sentiment < -0.18 else "NEUTRAL")
        suggested_action = (
            "IGNORE HEADLINE NOISE"
            if signal_class == "MARKET_NOISE"
            else (
                f"WATCH {primary_sym} TREND"
                if signal_class == "SECTOR_NOISE"
                else (
                    f"BULLISH CATALYST ({primary_sym})"
                    if sentiment > 0.18
                    else (f"RISK-OFF CATALYST ({primary_sym})" if sentiment < -0.18 else f"POLICY SHIFT ({primary_sym})")
                )
            )
        )

        return {
            "category": matched_cat,
            "source_group": source_group,
            "source_type": source_type,
            "sentiment_score": sentiment,
            "trade_bias": trade_bias,
            "urgency": urgency,
            "impacted_tickers": impacted_tickers[:4],
            "suggested_action": suggested_action,
            "market_thesis": noise_verdict,
            "volatility_impact": round(abs(sentiment) * 1.4 + (0.9 if not is_noise else 0.25), 2),
            "signal_class": signal_class,
            "noise_score": noise_score,
            "signal_score": signal_score,
            "is_noise": is_noise,
            "impact_horizon": impact_horizon,
            "noise_verdict": noise_verdict,
        }

    def scan_all(self, ticker: Optional[str] = None, force_refresh: bool = False) -> List[Dict[str, Any]]:
        """
        Returns live global financial & government news items enriched with
        noise-vs-catalyst classification.
        """
        raw_items, _ = self.fetch_live_rss_headlines(ticker=ticker, force_refresh=force_refresh)
        results: List[Dict[str, Any]] = []

        for idx, item in enumerate(raw_items[:120]):
            title = item["title"]
            analysis = self.classify_and_score_headline(
                title=title,
                default_source=item.get("source", "Live Wire"),
                source_group=item.get("source_group", "FINANCIAL_WIRE"),
                source_type=item.get("source_type", "Financial Wire"),
                summary=item.get("summary", ""),
            )
            event_id = f"LIVE-NEWS-{int(time.time())}-{idx:02d}-{uuid.uuid4().hex[:6]}"
            results.append({
                "id": event_id,
                "title": title,
                "summary": item.get("summary", ""),
                "source": item.get("source", "Live Financial Wire"),
                "feed_name": item.get("feed_name", item.get("source", "Live Wire")),
                "link": item.get("link", ""),
                "pubDate": item.get("pubDate", datetime.now(timezone.utc).isoformat()),
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "region": item.get("region", "Global"),
                "is_live_feed": True,
                **analysis,
            })

        self.scan_history = results[:120]
        return results

    def get_scan_payload(self, ticker: Optional[str] = None, force_refresh: bool = False) -> Dict[str, Any]:
        """
        Full structured response for API consumers with global wire items
        plus an explicit noise-vs-catalyst summary.
        """
        raw_items, active_sources = self.fetch_live_rss_headlines(ticker=ticker, force_refresh=force_refresh)
        events: List[Dict[str, Any]] = []
        for idx, item in enumerate(raw_items[:120]):
            analysis = self.classify_and_score_headline(
                title=item["title"],
                default_source=item.get("source", "Live Wire"),
                source_group=item.get("source_group", "FINANCIAL_WIRE"),
                source_type=item.get("source_type", "Financial Wire"),
                summary=item.get("summary", ""),
            )
            event_id = f"LIVE-NEWS-{int(time.time())}-{idx:02d}-{uuid.uuid4().hex[:6]}"
            events.append({
                "id": event_id,
                "title": item["title"],
                "summary": item.get("summary", ""),
                "source": item.get("source", "Live Financial Wire"),
                "feed_name": item.get("feed_name", item.get("source", "Live Wire")),
                "link": item.get("link", ""),
                "pubDate": item.get("pubDate", datetime.now(timezone.utc).isoformat()),
                "timestamp": datetime.now(timezone.utc).isoformat(),
                "region": item.get("region", "Global"),
                "is_live_feed": True,
                **analysis,
            })

        total = len(events)
        noise_events = [e for e in events if e["is_noise"]]
        catalyst_events = [e for e in events if not e["is_noise"]]
        noise_ratio_pct = round((len(noise_events) / total) * 100) if total > 0 else 80

        by_group: Dict[str, int] = {}
        by_region: Dict[str, int] = {}
        for ev in events:
            sg = ev.get("source_group", "FINANCIAL_WIRE")
            reg = ev.get("region", "Global")
            by_group[sg] = by_group.get(sg, 0) + 1
            by_region[reg] = by_region.get(reg, 0) + 1

        self.scan_history = events
        return {
            "success": True,
            "count": total,
            "is_live_wire": total > 0,
            "sources_active": active_sources,
            "noise_summary": {
                "total_headlines": total,
                "noise_count": len(noise_events),
                "catalyst_count": len(catalyst_events),
                "noise_ratio_pct": noise_ratio_pct,
                "signal_ratio_pct": max(0, 100 - noise_ratio_pct),
                "by_source_group": by_group,
                "by_region": by_region,
                "core_principle": "Daily headlines are mostly short-term volatility noise; only policy, regulatory, or fundamental shifts move intrinsic stock value.",
            },
            "events": events,
        }


def main():
    scanner = GlobalNewsScanner()
    payload = scanner.get_scan_payload()
    print(json.dumps({
        "success": payload["success"],
        "count": payload["count"],
        "sources_active_count": len(payload["sources_active"]),
        "noise_summary": payload["noise_summary"],
        "sample_events": payload["events"][:3],
    }, indent=2))


if __name__ == "__main__":
    main()
