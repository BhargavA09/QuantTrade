#!/usr/bin/env python3
"""
Institutional AI Finance Analyst Engine
=======================================
Powers three core buy-side / hedge fund workflows with real market data,
official SEC EDGAR filings & XBRL accounting facts, and deterministic NLP/MPT math:
  1. Earnings Call Analyzer (Loughran-McDonald sentiment, Prepared vs Q&A delta, SEC 8-K/10-Q)
  2. Natural-Language Portfolio Rebalancer (Real 252D OHLCV covariance, tracking error, share trades)
  3. MD&A Forensic Fraud Detector (SEC EDGAR 10-K/10-Q MD&A extraction, Beneish M-Score, Sloan Accruals, Altman Z-Score)
"""

from html.parser import HTMLParser
import json
import math
import re
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

import quant_portfolio_suite
import sec_edgar_engine

SEC_HEADERS = {
    "User-Agent": sec_edgar_engine.SEC_USER_AGENT,
    "Accept-Encoding": "gzip, deflate",
}

YF_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json",
}

ACCESSION_RE = re.compile(r"^[0-9]{10}-[0-9]{2}-[0-9]{6}$|^[0-9]{18}$")
DOC_NAME_RE = re.compile(r"^[a-zA-Z0-9._\-]{1,120}\.(?:htm|html|txt)$", re.IGNORECASE)

_SUBMISSIONS_CACHE: Dict[str, Tuple[float, Dict[str, Any]]] = {}
_FILING_TEXT_CACHE: Dict[str, Tuple[float, str]] = {}
_LOCK = threading.Lock()


# ==============================================================================
# LOUGHRAN-MCDONALD FINANCIAL SENTIMENT & FORENSIC LEXICONS
# ==============================================================================
LM_POSITIVE = {
    "accelerate", "accelerated", "accelerating", "achieve", "achieved", "achievement",
    "advantage", "advantaged", "beat", "benefited", "benefit", "breakthrough", "confident",
    "constructive", "deliver", "delivered", "disciplined", "durable", "efficiency",
    "efficient", "enhance", "enhanced", "exceed", "exceeded", "exceeding", "exceptional",
    "expand", "expanded", "expanding", "expansion", "favorable", "gain", "gained",
    "gains", "grow", "growing", "growth", "healthy", "high", "higher", "improve",
    "improved", "improvement", "improving", "innovation", "innovative", "leadership",
    "leading", "margin", "momentum", "outperform", "outperformed", "outperforming",
    "positive", "profitable", "profitability", "record", "resilient", "resilience",
    "robust", "solid", "strength", "strengthen", "strengthened", "strong", "stronger",
    "strongest", "success", "successful", "successfully", "superior", "tailwind",
    "tailwinds", "upside", "visibility", "win", "winning",
}

LM_NEGATIVE = {
    "adverse", "adversely", "challenge", "challenged", "challenges", "challenging",
    "caution", "cautious", "compress", "compressed", "compression", "concern",
    "concerned", "concerns", "contraction", "cut", "cuts", "decline", "declined",
    "declines", "declining", "decrease", "decreased", "decreasing", "deficit",
    "delay", "delayed", "delays", "deteriorate", "deteriorated", "deteriorating",
    "difficult", "difficulty", "disappoint", "disappointed", "disappointing",
    "disruption", "downturn", "drop", "dropped", "erosion", "fail", "failed",
    "failure", "headwind", "headwinds", "impairment", "loss", "losses", "lower",
    "miss", "missed", "negative", "pressure", "pressured", "pressures", "pullback",
    "recession", "reduce", "reduced", "reduction", "restructuring", "risk", "risks",
    "shortfall", "slow", "slowdown", "slower", "slowing", "soft", "soften",
    "softening", "softness", "strain", "strained", "volatility", "volatile",
    "weak", "weaken", "weakened", "weakening", "weakness", "writeoff", "writedown",
}

LM_UNCERTAINTY = {
    "anticipate", "appear", "appears", "approximate", "approximately", "assume",
    "assuming", "assumption", "believe", "conditional", "contingent", "could",
    "depend", "depends", "dependent", "doubt", "estimate", "estimated", "estimates",
    "fluctuate", "fluctuation", "forecast", "indefinite", "intend", "likely", "may",
    "maybe", "might", "pending", "perhaps", "possible", "possibly", "potential",
    "potentially", "predict", "preliminary", "probable", "probably", "project",
    "projected", "risk", "speculative", "subject", "tentative", "uncertain",
    "uncertainties", "uncertainty", "unclear", "unpredictable", "variable", "vary",
}

LM_HEDGING_WEAK_MODAL = {
    "almost", "could", "may", "might", "perhaps", "possible", "possibly", "seem",
    "seems", "somewhat", "suggest", "suggests", "tend", "tends", "try", "trying",
}

LM_CONVICTION_STRONG_MODAL = {
    "always", "clearly", "committed", "definitely", "deliver", "demonstrate",
    "ensure", "must", "never", "proven", "undoubtedly", "will", "zero",
}

LM_LITIGIOUS = {
    "allegation", "allegations", "allege", "alleged", "arbitration", "audit",
    "claim", "claims", "compliance", "consent", "court", "covenant", "default",
    "defendant", "enforcement", "fiduciary", "fine", "fines", "fraud", "inquiry",
    "investigation", "lawsuit", "lawsuits", "legal", "liability", "litigation",
    "penalty", "penalties", "plaintiff", "probe", "regulatory", "sanction",
    "settlement", "statute", "subpoena", "violation", "violations", "whistleblower",
}

GUIDANCE_WORDS = {
    "guidance", "outlook", "expect", "expects", "forecast", "target", "full-year",
    "quarter", "q1", "q2", "q3", "q4", "fy", "raise", "raised", "lowered",
    "reaffirm", "reaffirmed", "margin", "capex", "backlog", "pipeline",
}

FRAUD_PATTERNS: List[Dict[str, Any]] = [
    {
        "category": "Off-Balance-Sheet & Cash Engineering",
        "severity": "HIGH",
        "weight": 14,
        "regex": re.compile(
            r"\b(escrow|trustee account|special purpose entit|variable interest entit|"
            r"off[- ]balance[- ]sheet|factoring|reverse factoring|supply chain financ|"
            r"third[- ]party acquirer|unconsolidated|fiduciary account)\b",
            re.IGNORECASE,
        ),
        "rationale": "Cash or working capital routed through escrow/trustee structures or off-balance-sheet financing can mask true liquidity or leverage.",
    },
    {
        "category": "Internal Controls & Auditor Flags",
        "severity": "HIGH",
        "weight": 16,
        "regex": re.compile(
            r"\b(material weakness|significant deficienc|auditor.{0,25}(resign|dismiss|chang|replace)|"
            r"unable to rely|restat(e|ement)|revis(e|ion) of prior|going concern|qualified opinion|"
            r"scope limitation|delay(ed)? filing)\b",
            re.IGNORECASE,
        ),
        "rationale": "Internal control breakdowns, delayed filings, or auditor turnover are primary leading indicators of accounting restatements.",
    },
    {
        "category": "Revenue Recognition & Timing Risk",
        "severity": "HIGH",
        "weight": 13,
        "regex": re.compile(
            r"\b(bill[- ]and[- ]hold|channel inventory|channel stuffing|unbilled receivable|"
            r"percentage[- ]of[- ]completion|side letter|barter|round[- ]trip|"
            r"change in revenue recognition|pull[- ]forward|deferred revenue.*reclass)\b",
            re.IGNORECASE,
        ),
        "rationale": "Pull-forward recognition, unbilled receivables, or bill-and-hold arrangements often inflate near-term top-line growth.",
    },
    {
        "category": "Regulatory, Subpoena & Legal Probes",
        "severity": "HIGH",
        "weight": 15,
        "regex": re.compile(
            r"\b(subpoena|sec investigation|department of justice|doj|whistleblower|"
            r"forensic audit|special committee|regulatory inquiry|civil investigative demand|"
            r"enforcement action|accounting irregularit)\b",
            re.IGNORECASE,
        ),
        "rationale": "Active regulatory inquiries, subpoenas, or special forensic board committees signal elevated tail downside.",
    },
    {
        "category": "Capitalization & Reserve Manipulation",
        "severity": "MEDIUM",
        "weight": 9,
        "regex": re.compile(
            r"\b(capitaliz(ed|ation) of|extended (the )?useful li(fe|ves)|"
            r"change in accounting estimate|reserve release|allowance for doubtful|"
            r"reclassif(y|ied|ication)|non[- ]recurring.*(again|recurring)|impairment.*defer)\b",
            re.IGNORECASE,
        ),
        "rationale": "Shifting operating expenses onto the balance sheet or extending asset depreciation lives artificially boosts GAAP EBITDA and net income.",
    },
    {
        "category": "Related-Party & Governance Exposure",
        "severity": "MEDIUM",
        "weight": 10,
        "regex": re.compile(
            r"\b(related[- ]part(y|ies)|affiliated entit|executive loan|pledg(e|ed) shares|"
            r"consulting agreement.*officer|family member|joint venture.*affiliate)\b",
            re.IGNORECASE,
        ),
        "rationale": "Opaque related-party transactions can transfer economic value out of minority shareholder equity or manufacture artificial revenue.",
    },
    {
        "category": "Aggressive Non-GAAP & Obfuscation",
        "severity": "WATCH",
        "weight": 6,
        "regex": re.compile(
            r"\b(adjusted ebitda|core earnings|pro[- ]forma|normalized|excluding.*stock[- ]based|"
            r"certain unusual|management believes.*non[- ]gaap|custom metric)\b",
            re.IGNORECASE,
        ),
        "rationale": "Heavy reliance on bespoke non-GAAP adjustments widens the gap between reported economic earnings and GAAP cash generation.",
    },
]


class _CleanTextExtractor(HTMLParser):
    def __init__(self):
        super().__init__()
        self._skip_depth = 0
        self._chunks: List[str] = []

    def handle_starttag(self, tag, attrs):
        t = tag.lower()
        if t in ("script", "style", "noscript", "ix:header", "xbrli:context"):
            self._skip_depth += 1
        elif t in ("p", "div", "tr", "li", "h1", "h2", "h3", "h4", "br", "section"):
            self._chunks.append("\n")

    def handle_endtag(self, tag):
        t = tag.lower()
        if t in ("script", "style", "noscript", "ix:header", "xbrli:context"):
            self._skip_depth = max(0, self._skip_depth - 1)
        elif t in ("p", "div", "tr", "li", "h1", "h2", "h3", "h4", "section"):
            self._chunks.append("\n")

    def handle_data(self, data):
        if self._skip_depth == 0 and data:
            self._chunks.append(data)

    def get_text(self) -> str:
        joined = "".join(self._chunks)
        joined = re.sub(r"[ \t\r\f\v]+", " ", joined)
        joined = re.sub(r"\n{3,}", "\n\n", joined)
        return joined.strip()


def _http_get_text(url: str, headers: Dict[str, str], timeout: float = 10.0) -> str:
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read(2_500_000)  # cap at 2.5MB
        if raw[:2] == b"\x1f\x8b":
            import gzip
            raw = gzip.decompress(raw)
        return raw.decode("utf-8", errors="replace")


def _tokenize_words(text: str) -> List[str]:
    return re.findall(r"[a-zA-Z][a-zA-Z\-]{1,}", text.lower())


def _split_sentences(text: str) -> List[str]:
    normalized = re.sub(r"\s+", " ", text or "").strip()
    if not normalized:
        return []
    parts = re.split(r"(?<=[.!?])\s+(?=[A-Z0-9\"])", normalized)
    return [p.strip() for p in parts if len(p.strip()) >= 25]


def _syllable_count(word: str) -> int:
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return 1
    if len(w) <= 3:
        return 1
    w = re.sub(r"(?:[^laeiouy]es|ed|[^laeiouy]e)$", "", w)
    w = re.sub(r"^y", "", w)
    vowels = re.findall(r"[aeiouy]{1,2}", w)
    return max(1, len(vowels))


def _gunning_fog(text: str, words: List[str], sentences: List[str]) -> float:
    if not words or not sentences:
        return 12.0
    sample = words[:2500]
    sent_count = max(1, min(len(sentences), max(1, round(len(sentences) * (len(sample) / max(1, len(words)))))))
    complex_words = sum(1 for w in sample if _syllable_count(w) >= 3)
    avg_sentence_len = len(sample) / sent_count
    pct_complex = (complex_words / len(sample)) * 100.0
    return round(0.4 * (avg_sentence_len + pct_complex), 2)


# ==============================================================================
# PROJECT 1: BUY-SIDE EARNINGS CALL ANALYZER
# ==============================================================================

def _split_prepared_and_qa(text: str) -> Tuple[str, str]:
    pattern = re.compile(
        r"\b(question[- ]and[- ]answer|questions?\s+and\s+answers?|q\s*&\s*a\s+session|operator\s*:|"
        r"first\s+question\s+comes\s+from|we\s+will\s+now\s+begin\s+the\s+question)\b",
        re.IGNORECASE,
    )
    match = pattern.search(text)
    if not match or match.start() < 40 or match.start() > len(text) - 40:
        return text, ""
    return text[: match.start()].strip(), text[match.start() :].strip()


def _score_loughran_mcdonald(text: str) -> Dict[str, Any]:
    words = _tokenize_words(text)
    n = len(words)
    if n == 0:
        return {
            "wordCount": 0,
            "positiveCount": 0,
            "negativeCount": 0,
            "uncertaintyCount": 0,
            "litigiousCount": 0,
            "hedgingCount": 0,
            "convictionCount": 0,
            "netToneScore": 0.0,
            "uncertaintyPer1k": 0.0,
            "hedgingToConvictionRatio": 0.0,
        }

    pos = sum(1 for w in words if w in LM_POSITIVE)
    neg = sum(1 for w in words if w in LM_NEGATIVE)
    unc = sum(1 for w in words if w in LM_UNCERTAINTY)
    lit = sum(1 for w in words if w in LM_LITIGIOUS)
    hed = sum(1 for w in words if w in LM_HEDGING_WEAK_MODAL)
    conv = sum(1 for w in words if w in LM_CONVICTION_STRONG_MODAL)

    denom = max(1, pos + neg)
    polarity = (pos - neg) / denom  # [-1, +1]
    density_scale = min(1.0, (pos + neg) / max(15.0, n * 0.04))
    net_tone = round(polarity * 100.0 * (0.45 + 0.55 * density_scale), 1)
    unc_per_1k = round((unc / n) * 1000.0, 2)
    hedge_ratio = round(hed / max(1, conv), 2)

    return {
        "wordCount": n,
        "positiveCount": pos,
        "negativeCount": neg,
        "uncertaintyCount": unc,
        "litigiousCount": lit,
        "hedgingCount": hed,
        "convictionCount": conv,
        "netToneScore": net_tone,
        "uncertaintyPer1k": unc_per_1k,
        "hedgingToConvictionRatio": hedge_ratio,
    }


def get_sec_submissions(ticker: str) -> Optional[Dict[str, Any]]:
    info = sec_edgar_engine.resolve_sec_cik(ticker)
    if not info:
        return None
    cik = info["cik"]
    now = time.time()
    with _LOCK:
        cached = _SUBMISSIONS_CACHE.get(cik)
        if cached and (now - cached[0]) < 1800:
            return cached[1]
    try:
        url = f"https://data.sec.gov/submissions/CIK{cik}.json"
        data = sec_edgar_engine._http_get_json(
            url,
            {
                "User-Agent": sec_edgar_engine.SEC_USER_AGENT,
                "Accept-Encoding": "gzip, deflate",
                "Host": "data.sec.gov",
            },
            timeout=8.0,
        )
        if isinstance(data, dict) and "filings" in data:
            with _LOCK:
                _SUBMISSIONS_CACHE[cik] = (now, data)
            return data
    except Exception:
        pass
    return None


def get_sec_filings_list(ticker: str, limit: int = 12) -> Dict[str, Any]:
    clean = sec_edgar_engine.validate_ticker(ticker)
    info = sec_edgar_engine.resolve_sec_cik(clean)
    if not info:
        return {
            "success": True,
            "ticker": clean,
            "hasSecFilings": False,
            "cik": None,
            "entityName": clean,
            "filings": [],
            "xbrlForensics": None,
            "message": f"{clean} is not matched to a domestic SEC EDGAR corporate filer.",
        }

    cik = info["cik"]
    int_cik = str(int(cik))
    subs = get_sec_submissions(clean)
    filings: List[Dict[str, Any]] = []
    if subs:
        recent = subs.get("filings", {}).get("recent", {})
        forms = recent.get("form", [])
        dates = recent.get("filingDate", [])
        report_dates = recent.get("reportDate", [])
        accessions = recent.get("accessionNumber", [])
        docs = recent.get("primaryDocument", [])
        descs = recent.get("primaryDocDescription", [])

        for i in range(min(len(forms), len(accessions), len(docs))):
            form = str(forms[i] or "")
            if form not in ("10-K", "10-Q", "8-K", "10-K/A", "10-Q/A"):
                continue
            acc = str(accessions[i] or "")
            doc = str(docs[i] or "")
            if not ACCESSION_RE.match(acc) or not doc:
                continue
            acc_nodash = acc.replace("-", "")
            filings.append({
                "form": form,
                "filingDate": str(dates[i] if i < len(dates) else ""),
                "reportDate": str(report_dates[i] if i < len(report_dates) else ""),
                "accessionNumber": acc,
                "primaryDocument": doc,
                "description": str(descs[i] if i < len(descs) else form),
                "secUrl": f"https://www.sec.gov/Archives/edgar/data/{int_cik}/{acc_nodash}/{doc}",
            })
            if len(filings) >= limit:
                break

    xbrl_forensics = compute_xbrl_forensic_ratios(clean)

    return {
        "success": True,
        "ticker": clean,
        "hasSecFilings": len(filings) > 0,
        "cik": cik,
        "entityName": subs.get("name") if subs else info.get("title", clean),
        "sicDescription": subs.get("sicDescription") if subs else None,
        "filings": filings,
        "xbrlForensics": xbrl_forensics,
    }


def fetch_sec_filing_mda(ticker: str, accession: str, doc: str, max_chars: int = 18000) -> Dict[str, Any]:
    clean = sec_edgar_engine.validate_ticker(ticker)
    acc = (accession or "").strip()
    document = (doc or "").strip()

    if not ACCESSION_RE.match(acc):
        raise ValueError("Invalid SEC accession number format")
    if not DOC_NAME_RE.match(document) or "/" in document or "\\" in document or ".." in document:
        raise ValueError("Invalid SEC filing document name")

    info = sec_edgar_engine.resolve_sec_cik(clean)
    if not info:
        raise ValueError(f"SEC CIK not found for {clean}")

    int_cik = str(int(info["cik"]))
    acc_nodash = acc.replace("-", "")
    cache_key = f"{int_cik}:{acc_nodash}:{document}"
    now = time.time()
    plain_text = ""

    with _LOCK:
        cached = _FILING_TEXT_CACHE.get(cache_key)
        if cached and (now - cached[0]) < 3600:
            plain_text = cached[1]

    sec_url = f"https://www.sec.gov/Archives/edgar/data/{int_cik}/{acc_nodash}/{document}"
    if not plain_text:
        raw_html = _http_get_text(sec_url, SEC_HEADERS, timeout=12.0)
        parser = _CleanTextExtractor()
        parser.feed(raw_html)
        parser.close()
        plain_text = parser.get_text()
        with _LOCK:
            _FILING_TEXT_CACHE[cache_key] = (now, plain_text)

    # Locate Item 7 (10-K MD&A), Item 2 (10-Q MD&A), or Item 2.02 (8-K Earnings Release)
    section_name = "Full Filing Excerpt"
    excerpt = plain_text
    patterns = [
        ("Item 7. Management's Discussion and Analysis (10-K)", re.compile(r"item\s+7[\.\:\s\-]+management.{0,12}discussion", re.IGNORECASE)),
        ("Item 2. Management's Discussion and Analysis (10-Q)", re.compile(r"item\s+2[\.\:\s\-]+management.{0,12}discussion", re.IGNORECASE)),
        ("Item 2.02 Results of Operations (8-K)", re.compile(r"item\s+2\.02|results\s+of\s+operations\s+and\s+financial\s+condition", re.IGNORECASE)),
    ]
    for label, pat in patterns:
        matches = list(pat.finditer(plain_text))
        # Skip Table of Contents match (usually very early with dotted leaders); prefer second occurrence if available
        if matches:
            chosen = matches[1] if len(matches) > 1 and matches[0].start() < 20000 else matches[0]
            start_idx = chosen.start()
            excerpt = plain_text[start_idx : start_idx + max_chars]
            section_name = label
            break

    if len(excerpt) > max_chars:
        excerpt = excerpt[:max_chars]

    return {
        "success": True,
        "ticker": clean,
        "accessionNumber": acc,
        "document": document,
        "sectionExtracted": section_name,
        "charCount": len(excerpt),
        "secUrl": sec_url,
        "text": excerpt,
    }


def get_earnings_context(ticker: str) -> Dict[str, Any]:
    clean = sec_edgar_engine.validate_ticker(ticker)
    bars = quant_portfolio_suite._fetch_ohlcv_bars(clean, range_arg="3mo", interval="1d")
    spot = bars[-1]["close"] if bars else 0.0
    fund = sec_edgar_engine.compute_authentic_fundamentals(clean, spot, historical_bars=bars)
    sec_info = get_sec_filings_list(clean, limit=8)

    # Fetch recent Yahoo Finance company news
    news_items: List[Dict[str, Any]] = []
    try:
        url = f"https://query2.finance.yahoo.com/v1/finance/search?q={urllib.parse.quote(clean)}&newsCount=8&quotesCount=0"
        raw = sec_edgar_engine._http_get_json(url, YF_HEADERS, timeout=5.0)
        for item in (raw or {}).get("news", [])[:8]:
            ts = item.get("providerPublishTime")
            pub_str = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC") if ts else ""
            news_items.append({
                "title": str(item.get("title") or ""),
                "publisher": str(item.get("publisher") or ""),
                "publishedAt": pub_str,
                "link": str(item.get("link") or ""),
            })
    except Exception:
        pass

    earnings_filings = [f for f in sec_info.get("filings", []) if f.get("form") in ("10-Q", "10-K", "8-K")][:6]

    return {
        "success": True,
        "ticker": clean,
        "spotPrice": round(spot, 2) if spot else None,
        "companyName": fund.get("name") or sec_info.get("entityName") or clean,
        "fundamentals": {
            "revenue": fund.get("revenue"),
            "revenueGrowthPct": fund.get("revenueGrowthPct"),
            "netIncome": fund.get("netIncome"),
            "eps": fund.get("eps"),
            "grossMargin": fund.get("grossMargin"),
            "operatingMargin": fund.get("operatingMargin"),
            "profitMargin": fund.get("profitMargin"),
            "freeCashFlow": fund.get("freeCashFlow"),
            "filingDate": fund.get("filingDate"),
            "dataSource": fund.get("dataSource"),
        },
        "recentFilings": earnings_filings,
        "recentNews": news_items,
    }


def analyze_earnings_call(ticker: str, transcript_text: str, quarter_label: str = "Latest Quarter") -> Dict[str, Any]:
    clean = sec_edgar_engine.validate_ticker(ticker)
    text = (transcript_text or "").strip()
    if len(text) < 80:
        raise ValueError("Please provide at least 80 characters of earnings call transcript or SEC 8-K/10-Q text.")

    prepared_text, qa_text = _split_prepared_and_qa(text)
    full_scores = _score_loughran_mcdonald(text)
    prepared_scores = _score_loughran_mcdonald(prepared_text)
    qa_scores = _score_loughran_mcdonald(qa_text) if qa_text else None

    tone_delta = round((qa_scores["netToneScore"] - prepared_scores["netToneScore"]), 1) if qa_scores else None
    hedge_delta = round((qa_scores["hedgingToConvictionRatio"] - prepared_scores["hedgingToConvictionRatio"]), 2) if qa_scores else None

    # Pillar breakdown & sentence evidence
    sentences = _split_sentences(text)
    highlights: List[Dict[str, Any]] = []
    pillar_counts = {
        "Guidance & Outlook": {"pos": 0, "neg": 0},
        "Margins & Costs": {"pos": 0, "neg": 0},
        "Demand & Pipeline": {"pos": 0, "neg": 0},
        "Capex & Balance Sheet": {"pos": 0, "neg": 0},
    }

    margin_kw = {"margin", "gross", "operating", "cost", "costs", "pricing", "inflation", "efficiency", "mix"}
    demand_kw = {"demand", "orders", "backlog", "pipeline", "customer", "customers", "bookings", "adoption", "share"}
    capex_kw = {"capex", "capital", "cash", "buyback", "repurchase", "dividend", "debt", "liquidity", "fcf"}

    for idx, sent in enumerate(sentences[:350]):
        toks = set(_tokenize_words(sent))
        p_hits = len(toks & LM_POSITIVE)
        n_hits = len(toks & LM_NEGATIVE)
        u_hits = len(toks & LM_UNCERTAINTY)
        g_hits = len(toks & GUIDANCE_WORDS)

        if toks & GUIDANCE_WORDS:
            pillar_counts["Guidance & Outlook"]["pos"] += p_hits
            pillar_counts["Guidance & Outlook"]["neg"] += n_hits
        if toks & margin_kw:
            pillar_counts["Margins & Costs"]["pos"] += p_hits
            pillar_counts["Margins & Costs"]["neg"] += n_hits
        if toks & demand_kw:
            pillar_counts["Demand & Pipeline"]["pos"] += p_hits
            pillar_counts["Demand & Pipeline"]["neg"] += n_hits
        if toks & capex_kw:
            pillar_counts["Capex & Balance Sheet"]["pos"] += p_hits
            pillar_counts["Capex & Balance Sheet"]["neg"] += n_hits

        salience = p_hits + n_hits + u_hits + g_hits
        if salience >= 2 and (p_hits > 0 or n_hits > 0 or u_hits >= 2):
            polarity = "BULLISH" if p_hits > (n_hits + 0.5 * u_hits) else ("CAUTIOUS" if (n_hits + u_hits) > p_hits else "MIXED")
            highlights.append({
                "sentenceIndex": idx + 1,
                "polarity": polarity,
                "isGuidance": g_hits > 0,
                "salience": salience,
                "text": sent[:340],
            })

    highlights.sort(key=lambda h: (1 if h["isGuidance"] else 0, h["salience"]), reverse=True)

    pillars = []
    for name, counts in pillar_counts.items():
        tot = counts["pos"] + counts["neg"]
        score = round(((counts["pos"] - counts["neg"]) / tot) * 100.0, 1) if tot > 0 else 0.0
        pillars.append({
            "pillar": name,
            "positiveHits": counts["pos"],
            "negativeHits": counts["neg"],
            "score": score,
        })

    stance = "CONSTRUCTIVE" if full_scores["netToneScore"] >= 18 else ("CAUTIOUS" if full_scores["netToneScore"] <= -12 else "NEUTRAL / MIXED")

    return {
        "success": True,
        "ticker": clean,
        "quarterLabel": quarter_label or "Latest Quarter",
        "stance": stance,
        "hasQaSplit": qa_scores is not None,
        "fullMetrics": full_scores,
        "preparedMetrics": prepared_scores,
        "qaMetrics": qa_scores,
        "qaPreparedToneDelta": tone_delta,
        "qaPreparedHedgeDelta": hedge_delta,
        "pillars": pillars,
        "sentenceHighlights": highlights[:12],
        "methodology": "Loughran-McDonald Financial Sentiment Dictionary + Prepared vs Q&A Divergence",
    }


# ==============================================================================
# PROJECT 2: NATURAL-LANGUAGE PORTFOLIO REBALANCER
# ==============================================================================

def parse_constraints_nl(constraints_text: str, current_tickers: List[str]) -> Dict[str, Any]:
    text = (constraints_text or "").strip()
    lower = text.lower()

    parsed: Dict[str, Any] = {
        "maxWeightPct": 35.0,
        "minWeightPct": 0.0,
        "maxBeta": None,
        "targetCashPct": 0.0,
        "maxTurnoverPct": 100.0,
        "objective": "min_tracking_error",
        "benchmark": "SPY",
        "excludeTickers": [],
        "reduceTickers": {},
        "minTickerWeights": {},
        "maxTickerWeights": {},
        "addTickers": [],
        "recognizedRules": [],
    }

    if "qqq" in lower:
        parsed["benchmark"] = "QQQ"
    elif "spy" in lower or "s&p" in lower:
        parsed["benchmark"] = "SPY"

    if any(k in lower for k in ["max sharpe", "tangency", "maximize sharpe"]):
        parsed["objective"] = "max_sharpe"
        parsed["recognizedRules"].append("Objective: Maximize Sharpe Ratio")
    elif any(k in lower for k in ["min variance", "minimum variance", "lowest volatility", "low vol", "defensive"]):
        parsed["objective"] = "min_variance"
        parsed["recognizedRules"].append("Objective: Minimum Portfolio Variance")
    elif "risk parity" in lower or "equal risk" in lower:
        parsed["objective"] = "risk_parity"
        parsed["recognizedRules"].append("Objective: Equal Risk Contribution (Risk Parity)")
    elif "equal weight" in lower:
        parsed["objective"] = "equal_weight"
        parsed["recognizedRules"].append("Objective: Equal Weight")
    else:
        parsed["objective"] = "min_tracking_error"
        parsed["recognizedRules"].append(f"Objective: Minimize Active Tracking Error vs {parsed['benchmark']}")

    # Max single position weight
    m_max = re.search(
        r"(?:cap|max(?:imum)?|limit|no)\s+(?:any\s+|a\s+)?(?:single\s+)?(?:stock|asset|position|holding|weight)?\s*(?:size|weight)?\s*(?:at|to|below|under|<=|of)?\s*(\d{1,2}(?:\.\d+)?)\s*%",
        lower,
    )
    if not m_max:
        m_max = re.search(r"(\d{1,2}(?:\.\d+)?)\s*%\s*(?:max|cap)\b", lower)
    if m_max:
        w = max(5.0, min(80.0, float(m_max.group(1))))
        parsed["maxWeightPct"] = w
        parsed["recognizedRules"].append(f"Single-Asset Cap <= {w:.1f}%")

    # Min single position weight
    m_min = re.search(r"(?:min(?:imum)?\s*(?:weight|position)\s*(?:of|at|>=)?)\s*(\d{1,2}(?:\.\d+)?)\s*%", lower)
    if m_min:
        w = max(0.0, min(25.0, float(m_min.group(1))))
        parsed["minWeightPct"] = w
        parsed["recognizedRules"].append(f"Minimum Position Floor >= {w:.1f}%")

    # Max portfolio beta
    m_beta = re.search(r"beta\s*(?:under|below|less\s+than|max|<=|<|capped\s+at|at)\s*(\d(?:\.\d+)?)", lower)
    if not m_beta:
        m_beta = re.search(r"(?:max|cap)\s*beta\s*(?:at|of)?\s*(\d(?:\.\d+)?)", lower)
    if m_beta:
        b = max(0.2, min(2.0, float(m_beta.group(1))))
        parsed["maxBeta"] = b
        parsed["recognizedRules"].append(f"Portfolio Beta <= {b:.2f}")

    # Target cash %
    m_cash = re.search(r"(?:keep|hold|maintain|target|raise)?\s*(\d{1,2}(?:\.\d+)?)\s*%\s*(?:in\s+)?cash", lower)
    if m_cash:
        c = max(0.0, min(60.0, float(m_cash.group(1))))
        parsed["targetCashPct"] = c
        parsed["recognizedRules"].append(f"Target Cash Reserve = {c:.1f}%")

    # Max turnover %
    m_turn = re.search(r"turnover\s*(?:under|below|<=|<|max|capped\s+at)?\s*(\d{1,3}(?:\.\d+)?)\s*%", lower)
    if m_turn:
        t = max(5.0, min(100.0, float(m_turn.group(1))))
        parsed["maxTurnoverPct"] = t
        parsed["recognizedRules"].append(f"One-Way Turnover <= {t:.1f}%")

    # Ticker-specific rules: exclude / remove, reduce by half, add/min X% in TICKER
    known_extra = ["TLT", "GLD", "QQQ", "SPY", "SHY", "IEF", "NVDA", "AAPL", "MSFT", "AMZN", "GOOGL", "META", "TSLA", "AMD", "AVGO", "BRK-B", "JNJ", "XLE"]
    candidate_syms = set(current_tickers) | set(known_extra)
    # Also scan uppercase tokens in original text
    for tok in re.findall(r"\b[A-Z]{2,5}(?:\-[A-Z])?\b", text):
        if tok not in {"SPY", "BETA", "CASH", "MIN", "MAX", "VAR", "MPT", "ETF", "USD"}:
            candidate_syms.add(tok)

    for sym in sorted(candidate_syms):
        s_esc = re.escape(sym.lower())
        if re.search(rf"\b(?:exclude|remove|sell\s+all|exit|drop)\s+{s_esc}\b", lower):
            parsed["excludeTickers"].append(sym)
            parsed["recognizedRules"].append(f"Exclude {sym} (0.0%)")
        elif re.search(rf"\b(?:reduce|cut|trim)\s+{s_esc}\b.*?\b(?:half|50%)\b", lower):
            parsed["reduceTickers"][sym] = 0.5
            parsed["recognizedRules"].append(f"Trim {sym} by 50%")
        m_add = re.search(rf"\b(?:at\s+least|min(?:imum)?|add|allocate|hold|keep)\s+(\d{{1,2}}(?:\.\d+)?)\s*%\s*(?:in|to)?\s*{s_esc}\b", lower)
        if m_add:
            pct = max(1.0, min(50.0, float(m_add.group(1))))
            parsed["minTickerWeights"][sym] = pct
            if sym not in current_tickers:
                parsed["addTickers"].append(sym)
            parsed["recognizedRules"].append(f"Target Floor {sym} >= {pct:.1f}%")
        m_cap_sym = re.search(rf"\b(?:cap|max(?:imum)?)\s+{s_esc}\s*(?:at|<=|to)?\s*(\d{{1,2}}(?:\.\d+)?)\s*%", lower)
        if m_cap_sym:
            pct = max(0.0, min(80.0, float(m_cap_sym.group(1))))
            parsed["maxTickerWeights"][sym] = pct
            parsed["recognizedRules"].append(f"Cap {sym} <= {pct:.1f}%")

    return parsed


def _project_weights_with_bounds(weights: List[float], mins: List[float], maxs: List[float], target_sum: float = 1.0) -> List[float]:
    n = len(weights)
    if n == 0:
        return []
    w = [max(mins[i], min(maxs[i], weights[i])) for i in range(n)]
    for _ in range(40):
        cur_sum = sum(w)
        diff = target_sum - cur_sum
        if abs(diff) < 1e-6:
            break
        if diff > 0:
            adjustable = [i for i in range(n) if w[i] < maxs[i] - 1e-7]
        else:
            adjustable = [i for i in range(n) if w[i] > mins[i] + 1e-7]
        if not adjustable:
            break
        step = diff / len(adjustable)
        for i in adjustable:
            w[i] = max(mins[i], min(maxs[i], w[i] + step))
    total = sum(w)
    if total > 0:
        w = [x * (target_sum / total) for x in w]
    return w


def rebalance_portfolio(
    holdings: List[Dict[str, Any]],
    constraints_text: str,
    benchmark: str = "SPY",
    parsed_override: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if not holdings or not isinstance(holdings, list):
        raise ValueError("At least 2 portfolio holdings are required for rebalancing.")

    clean_holdings: List[Dict[str, Any]] = []
    for h in holdings:
        sym = sec_edgar_engine.validate_ticker(str(h.get("ticker", "")))
        shares = float(h.get("shares") or 0.0)
        val = float(h.get("marketValue") or 0.0)
        if shares <= 0 and val <= 0:
            continue
        clean_holdings.append({"ticker": sym, "shares": shares, "marketValue": val})

    if len(clean_holdings) < 2:
        raise ValueError("Provide at least 2 valid positions with positive shares or value.")

    current_syms = [h["ticker"] for h in clean_holdings]
    parsed = parse_constraints_nl(constraints_text, current_syms)
    if isinstance(parsed_override, dict):
        for k in ("maxWeightPct", "minWeightPct", "maxBeta", "targetCashPct", "maxTurnoverPct", "objective", "benchmark"):
            if parsed_override.get(k) is not None:
                parsed[k] = parsed_override[k]
        for k in ("excludeTickers", "addTickers", "recognizedRules"):
            if isinstance(parsed_override.get(k), list) and parsed_override[k]:
                parsed[k] = parsed_override[k]
        for k in ("reduceTickers", "minTickerWeights", "maxTickerWeights"):
            if isinstance(parsed_override.get(k), dict) and parsed_override[k]:
                parsed[k] = parsed_override[k]

    bench = sec_edgar_engine.validate_ticker(str(parsed.get("benchmark") or benchmark or "SPY"))

    # Merge any newly requested tickers (e.g., TLT, GLD) into universe
    universe_syms = list(current_syms)
    for extra in (parsed.get("addTickers") or []) + list((parsed.get("minTickerWeights") or {}).keys()):
        try:
            esym = sec_edgar_engine.validate_ticker(extra)
            if esym not in universe_syms:
                universe_syms.append(esym)
                clean_holdings.append({"ticker": esym, "shares": 0.0, "marketValue": 0.0})
        except Exception:
            pass

    # Fetch real 1Y historical OHLCV bars for all assets + benchmark
    all_fetch_syms = list(dict.fromkeys(universe_syms + [bench]))
    bars_map: Dict[str, List[Dict[str, Any]]] = {}
    for sym in all_fetch_syms:
        bars = quant_portfolio_suite._fetch_ohlcv_bars(sym, "1y", "1d")
        if len(bars) >= 35:
            bars_map[sym] = bars

    if bench not in bars_map:
        raise ValueError(f"Unable to load historical benchmark bars for {bench}.")

    valid_holdings = [h for h in clean_holdings if h["ticker"] in bars_map]
    if len(valid_holdings) < 2:
        raise ValueError("Insufficient live historical series returned for portfolio holdings.")

    syms = [h["ticker"] for h in valid_holdings]
    n = len(syms)

    # Align daily dates across assets & benchmark
    date_sets = [set(b["date"] for b in bars_map[s]) for s in syms] + [set(b["date"] for b in bars_map[bench])]
    common_dates = sorted(set.intersection(*date_sets))
    if len(common_dates) < 30:
        raise ValueError("Insufficient overlapping trading sessions across holdings and benchmark.")

    price_by_sym: Dict[str, Dict[str, float]] = {
        s: {b["date"]: b["close"] for b in bars_map[s]} for s in syms + [bench]
    }
    spots: List[float] = [bars_map[s][-1]["close"] for s in syms]
    bench_spot = bars_map[bench][-1]["close"]

    # Current portfolio valuation using LIVE market prices
    cur_values: List[float] = []
    cur_shares: List[float] = []
    for idx, h in enumerate(valid_holdings):
        px = spots[idx]
        if h["shares"] > 0:
            sh = h["shares"]
            v = sh * px
        else:
            v = h["marketValue"]
            sh = v / px if px > 0 else 0.0
        cur_shares.append(sh)
        cur_values.append(v)

    total_value = sum(cur_values)
    if total_value <= 0:
        raise ValueError("Total portfolio market value must be greater than zero.")

    w_cur = [v / total_value for v in cur_values]

    # Log returns matrix (T x n) and benchmark log returns (T)
    ret_cols: List[List[float]] = []
    for s in syms:
        pxs = [price_by_sym[s][d] for d in common_dates]
        ret_cols.append([math.log(pxs[i] / pxs[i - 1]) for i in range(1, len(pxs)) if pxs[i - 1] > 0 and pxs[i] > 0])
    bench_pxs = [price_by_sym[bench][d] for d in common_dates]
    bench_rets = [math.log(bench_pxs[i] / bench_pxs[i - 1]) for i in range(1, len(bench_pxs)) if bench_pxs[i - 1] > 0 and bench_pxs[i] > 0]

    T_obs = min(len(bench_rets), *(len(c) for c in ret_cols))
    ret_cols = [c[-T_obs:] for c in ret_cols]
    bench_rets = bench_rets[-T_obs:]

    means_ann = [(sum(c) / T_obs) * 252.0 for c in ret_cols]
    means_daily = [sum(c) / T_obs for c in ret_cols]
    bench_mean_d = sum(bench_rets) / T_obs
    bench_var_d = sum((r - bench_mean_d) ** 2 for r in bench_rets) / max(1, T_obs - 1)
    bench_ann_vol = math.sqrt(max(1e-9, bench_var_d * 252.0))

    cov_ann = [[0.0] * n for _ in range(n)]
    asset_vols: List[float] = []
    asset_betas: List[float] = []
    cov_with_bench_ann: List[float] = []

    for i in range(n):
        ci = ret_cols[i]
        mi = means_daily[i]
        cov_b = sum((ci[t] - mi) * (bench_rets[t] - bench_mean_d) for t in range(T_obs)) / max(1, T_obs - 1)
        cov_with_bench_ann.append(cov_b * 252.0)
        asset_betas.append(cov_b / bench_var_d if bench_var_d > 0 else 1.0)
        for j in range(i, n):
            cj = ret_cols[j]
            mj = means_daily[j]
            c_ij = (sum((ci[t] - mi) * (cj[t] - mj) for t in range(T_obs)) / max(1, T_obs - 1)) * 252.0
            cov_ann[i][j] = c_ij
            cov_ann[j][i] = c_ij
        asset_vols.append(math.sqrt(max(1e-9, cov_ann[i][i])))

    # Bounds construction for invested equity slice (1 - target_cash)
    target_cash_frac = max(0.0, min(0.60, float(parsed.get("targetCashPct") or 0.0) / 100.0))
    invested_target = max(0.40, 1.0 - target_cash_frac)

    default_max = max(0.05, min(0.90, float(parsed.get("maxWeightPct") or 35.0) / 100.0))
    default_min = max(0.0, min(0.25, float(parsed.get("minWeightPct") or 0.0) / 100.0))
    excluded_set = set(s.upper() for s in (parsed.get("excludeTickers") or []))
    reduce_map = {k.upper(): float(v) for k, v in (parsed.get("reduceTickers") or {}).items()}
    min_override = {k.upper(): float(v) / 100.0 for k, v in (parsed.get("minTickerWeights") or {}).items()}
    max_override = {k.upper(): float(v) / 100.0 for k, v in (parsed.get("maxTickerWeights") or {}).items()}

    mins: List[float] = []
    maxs: List[float] = []
    for i, s in enumerate(syms):
        if s in excluded_set:
            mins.append(0.0)
            maxs.append(0.0)
            continue
        lo = max(default_min, min_override.get(s, 0.0))
        hi = min(default_max, max_override.get(s, default_max))
        if s in reduce_map:
            capped_cur = w_cur[i] * (1.0 - reduce_map[s])
            hi = min(hi, max(0.0, capped_cur))
        hi = max(lo, hi)
        mins.append(lo)
        maxs.append(hi)

    # Ensure feasibility so sum(maxs) >= invested_target and sum(mins) <= invested_target
    if sum(maxs) < invested_target - 1e-6:
        scale_up = invested_target / max(1e-6, sum(maxs))
        maxs = [min(0.95, m * scale_up) for m in maxs]
    if sum(mins) > invested_target + 1e-6:
        scale_dn = invested_target / max(1e-6, sum(mins))
        mins = [m * scale_dn for m in mins]

    objective = str(parsed.get("objective") or "min_tracking_error")
    rf = 0.0425

    # Initial seed weights
    if objective == "risk_parity":
        inv_v = [0.0 if maxs[i] == 0 else (1.0 / max(0.05, asset_vols[i])) for i in range(n)]
        s_iv = sum(inv_v) or 1.0
        w = [invested_target * x / s_iv for x in inv_v]
    elif objective == "equal_weight":
        active_cnt = max(1, sum(1 for m in maxs if m > 0))
        w = [0.0 if maxs[i] == 0 else invested_target / active_cnt for i in range(n)]
    else:
        w = [w_cur[i] * invested_target for i in range(n)]

    w = _project_weights_with_bounds(w, mins, maxs, invested_target)
    max_beta = parsed.get("maxBeta")

    # Projected gradient optimization for selected institutional objective
    if objective in ("min_tracking_error", "min_variance", "max_sharpe"):
        lr = 0.04
        for step_idx in range(180):
            # Compute gradient depending on objective
            grad = [0.0] * n
            port_var = sum(w[i] * sum(cov_ann[i][j] * w[j] for j in range(n)) for i in range(n))
            port_vol = math.sqrt(max(1e-9, port_var))
            port_ret = sum(w[i] * means_ann[i] for i in range(n)) + target_cash_frac * rf
            port_beta = sum(w[i] * asset_betas[i] for i in range(n))

            for i in range(n):
                cov_wi = sum(cov_ann[i][j] * w[j] for j in range(n))
                if objective == "min_tracking_error":
                    # Minimize E[(Rp - Rb)^2] + tiny turnover regularization
                    grad[i] = 2.0 * (cov_wi - cov_with_bench_ann[i]) + 0.015 * (w[i] - w_cur[i] * invested_target)
                elif objective == "min_variance":
                    grad[i] = 2.0 * cov_wi
                elif objective == "max_sharpe":
                    # Ascend Sharpe -> descend negative Sharpe
                    d_sharpe = ((means_ann[i] - rf) * port_vol - (port_ret - rf) * (cov_wi / port_vol)) / max(1e-9, port_var)
                    grad[i] = -d_sharpe

                # Soft quadratic penalty if portfolio beta exceeds user's maxBeta
                if max_beta is not None and port_beta > float(max_beta):
                    grad[i] += 2.5 * (port_beta - float(max_beta)) * asset_betas[i]

            cur_lr = lr * (0.985 ** step_idx)
            w_next = [w[i] - cur_lr * grad[i] for i in range(n)]
            w = _project_weights_with_bounds(w_next, mins, maxs, invested_target)

    # Enforce turnover cap if strict constraint specified
    max_turn = float(parsed.get("maxTurnoverPct") or 100.0) / 100.0
    raw_turnover = sum(abs(w[i] - w_cur[i]) for i in range(n)) / 2.0
    if raw_turnover > max_turn and raw_turnover > 1e-6:
        blend = max_turn / raw_turnover
        w_blended = [w_cur[i] + blend * (w[i] - w_cur[i]) for i in range(n)]
        w = _project_weights_with_bounds(w_blended, mins, maxs, invested_target)

    def _calc_portfolio_metrics(w_vec: List[float], cash_w: float) -> Dict[str, float]:
        p_ret = sum(w_vec[i] * means_ann[i] for i in range(n)) + cash_w * rf
        p_var = sum(w_vec[i] * sum(cov_ann[i][j] * w_vec[j] for j in range(n)) for i in range(n))
        p_vol = math.sqrt(max(1e-9, p_var))
        p_sharpe = (p_ret - rf) / p_vol if p_vol > 0 else 0.0
        p_beta = sum(w_vec[i] * asset_betas[i] for i in range(n))
        # Ex-ante tracking error: sqrt(Var(Rp - Rb))
        te_var = max(
            1e-9,
            p_var + (bench_ann_vol ** 2) - 2.0 * sum(w_vec[i] * cov_with_bench_ann[i] for i in range(n)),
        )
        te_pct = math.sqrt(te_var) * 100.0
        hhi = sum((wi / max(1e-6, sum(w_vec))) ** 2 for wi in w_vec)
        eff_n = (1.0 / hhi) if hhi > 0 else float(n)
        daily_var95_pct = (1.64485 * (p_vol / math.sqrt(252.0))) * 100.0
        return {
            "expectedReturnPct": round(p_ret * 100.0, 2),
            "annualVolPct": round(p_vol * 100.0, 2),
            "sharpeRatio": round(p_sharpe, 2),
            "portfolioBeta": round(p_beta, 3),
            "trackingErrorPct": round(te_pct, 2),
            "effectiveN": round(eff_n, 2),
            "dailyVar95Pct": round(daily_var95_pct, 2),
            "dailyVar95Usd": round(total_value * (daily_var95_pct / 100.0), 2),
        }

    pre_metrics = _calc_portfolio_metrics(w_cur, 0.0)
    post_metrics = _calc_portfolio_metrics(w, target_cash_frac)
    turnover_pct = round((sum(abs(w[i] - w_cur[i]) for i in range(n)) / 2.0) * 100.0, 2)

    trades_rows: List[Dict[str, Any]] = []
    total_commission = 0.0
    for i, s in enumerate(syms):
        px = spots[i]
        cur_w_pct = w_cur[i] * 100.0
        tgt_w_pct = w[i] * 100.0
        cur_val = cur_values[i]
        tgt_val = total_value * w[i]
        delta_val = tgt_val - cur_val
        delta_shares = round(delta_val / px, 2) if px > 0 else 0.0
        action = "BUY" if delta_val > 25.0 else ("SELL" if delta_val < -25.0 else "HOLD")
        comm = abs(delta_val) * 0.0005 if action != "HOLD" else 0.0
        total_commission += comm
        trades_rows.append({
            "ticker": s,
            "livePrice": round(px, 2),
            "currentShares": round(cur_shares[i], 2),
            "targetShares": round(tgt_val / px, 2) if px > 0 else 0.0,
            "deltaShares": delta_shares,
            "currentValue": round(cur_val, 2),
            "targetValue": round(tgt_val, 2),
            "deltaNotional": round(delta_val, 2),
            "currentWeightPct": round(cur_w_pct, 2),
            "targetWeightPct": round(tgt_w_pct, 2),
            "weightDeltaPct": round(tgt_w_pct - cur_w_pct, 2),
            "action": action,
            "estCostUsd": round(comm, 2),
            "assetBeta": round(asset_betas[i], 2),
            "assetVolPct": round(asset_vols[i] * 100.0, 2),
        })

    # Constraint Audit
    constraint_audit: List[Dict[str, str]] = []
    max_realized_w = max(r["targetWeightPct"] for r in trades_rows) if trades_rows else 0.0
    cap_pct = float(parsed.get("maxWeightPct") or 35.0)
    constraint_audit.append({
        "rule": f"Single-Asset Cap <= {cap_pct:.1f}%",
        "realized": f"Max weight {max_realized_w:.1f}%",
        "status": "PASS" if max_realized_w <= cap_pct + 0.35 else "RELAXED",
    })
    if max_beta is not None:
        constraint_audit.append({
            "rule": f"Portfolio Beta <= {float(max_beta):.2f}",
            "realized": f"Post Beta {post_metrics['portfolioBeta']:.2f}",
            "status": "PASS" if post_metrics["portfolioBeta"] <= float(max_beta) + 0.04 else "BEST_FIT",
        })
    if target_cash_frac > 0:
        constraint_audit.append({
            "rule": f"Cash Buffer = {target_cash_frac * 100:.1f}%",
            "realized": f"Cash ${(total_value * target_cash_frac):,.0f} ({target_cash_frac * 100:.1f}%)",
            "status": "PASS",
        })
    if max_turn < 0.99:
        constraint_audit.append({
            "rule": f"One-Way Turnover <= {max_turn * 100:.1f}%",
            "realized": f"Turnover {turnover_pct:.1f}%",
            "status": "PASS" if turnover_pct <= max_turn * 100 + 0.5 else "BEST_FIT",
        })

    return {
        "success": True,
        "isRealMarketData": True,
        "dataSource": f"Yahoo Finance v8 OHLCV ({T_obs} aligned sessions vs {bench})",
        "benchmark": bench,
        "benchmarkPrice": round(bench_spot, 2),
        "totalPortfolioValue": round(total_value, 2),
        "targetCashUsd": round(total_value * target_cash_frac, 2),
        "targetCashPct": round(target_cash_frac * 100.0, 2),
        "turnoverPct": turnover_pct,
        "estimatedTotalFrictionUsd": round(total_commission, 2),
        "parsedConstraints": parsed,
        "constraintAudit": constraint_audit,
        "preTradeAnalytics": pre_metrics,
        "postTradeAnalytics": post_metrics,
        "trades": trades_rows,
    }


# ==============================================================================
# PROJECT 3: FORENSIC ACCOUNTING & MD&A FRAUD DETECTOR
# ==============================================================================

def _two_latest_annual_values(rows: List[Dict[str, Any]]) -> Tuple[Optional[float], Optional[float]]:
    if not rows:
        return None, None
    annual_rows: List[Dict[str, Any]] = []
    for r in rows:
        s, e = r.get("start"), r.get("end")
        if s and e:
            try:
                span = (datetime.strptime(e[:10], "%Y-%m-%d") - datetime.strptime(s[:10], "%Y-%m-%d")).days
                if 320 <= span <= 385:
                    annual_rows.append(r)
            except Exception:
                continue
        elif e and not s:
            # Instant balance sheet fact
            annual_rows.append(r)

    by_year: Dict[str, Dict[str, Any]] = {}
    for r in annual_rows:
        yr_k = str(r.get("end", ""))[:4]
        prev = by_year.get(yr_k)
        if not prev or str(r.get("filed", "")) > str(prev.get("filed", "")):
            by_year[yr_k] = r
    ordered = sorted(by_year.values(), key=lambda r: str(r.get("end", "")), reverse=True)
    v0 = float(ordered[0]["val"]) if len(ordered) >= 1 else None
    v1 = float(ordered[1]["val"]) if len(ordered) >= 2 else None
    return v0, v1


def compute_xbrl_forensic_ratios(ticker: str) -> Optional[Dict[str, Any]]:
    clean = sec_edgar_engine.validate_ticker(ticker)
    facts = sec_edgar_engine.fetch_sec_company_facts(clean)
    if not facts:
        return None

    def _pair(tags: List[str]) -> Tuple[Optional[float], Optional[float]]:
        rows, _ = sec_edgar_engine._extract_gaap_fact_series(facts, "us-gaap", tags, ("USD",))
        return _two_latest_annual_values(rows)

    rev_t, rev_t1 = _pair(["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"])
    gp_t, gp_t1 = _pair(["GrossProfit"])
    ni_t, ni_t1 = _pair(["NetIncomeLoss", "ProfitLoss"])
    ocf_t, _ = _pair(["NetCashProvidedByUsedInOperatingActivities"])
    rec_t, rec_t1 = _pair(["AccountsReceivableNetCurrent", "ReceivablesNetCurrent"])
    assets_t, assets_t1 = _pair(["Assets"])
    ca_t, ca_t1 = _pair(["AssetsCurrent"])
    cl_t, cl_t1 = _pair(["LiabilitiesCurrent"])
    ppe_t, ppe_t1 = _pair(["PropertyPlantAndEquipmentNet"])
    dep_t, dep_t1 = _pair(["DepreciationDepletionAndAmortization", "Depreciation"])
    sga_t, sga_t1 = _pair(["SellingGeneralAndAdministrativeExpense"])
    debt_t, debt_t1 = _pair(["LongTermDebt", "LongTermDebtNoncurrent"])
    liab_t, _ = _pair(["Liabilities"])
    re_t, _ = _pair(["RetainedEarningsAccumulatedDeficit"])
    ebit_t, _ = _pair(["OperatingIncomeLoss"])

    # Compute individual forensic components when available
    sloan_accrual = round(((ni_t - ocf_t) / assets_t) * 100.0, 2) if (ni_t is not None and ocf_t is not None and assets_t and assets_t > 0) else None
    cash_conversion = round((ocf_t / ni_t) * 100.0, 1) if (ocf_t is not None and ni_t and ni_t > 0) else None

    dsri = None
    if rec_t is not None and rec_t1 and rev_t and rev_t1 and rec_t1 > 0 and rev_t > 0:
        dsri = round((rec_t / rev_t) / (rec_t1 / rev_t1), 3)

    gmi = None
    if gp_t and gp_t1 and rev_t and rev_t1 and rev_t > 0 and rev_t1 > 0:
        gm0, gm1 = gp_t / rev_t, gp_t1 / rev_t1
        if gm0 > 0:
            gmi = round(gm1 / gm0, 3)

    sgi = round(rev_t / rev_t1, 3) if (rev_t and rev_t1 and rev_t1 > 0) else None

    aqi = None
    if assets_t and assets_t1 and ca_t is not None and ca_t1 is not None and ppe_t is not None and ppe_t1 is not None:
        aq0 = 1.0 - ((ca_t + ppe_t) / assets_t)
        aq1 = 1.0 - ((ca_t1 + ppe_t1) / assets_t1)
        if aq1 > 0:
            aqi = round(aq0 / aq1, 3)

    depi = None
    if dep_t and dep_t1 and ppe_t and ppe_t1:
        r0 = dep_t / (dep_t + ppe_t)
        r1 = dep_t1 / (dep_t1 + ppe_t1)
        if r0 > 0:
            depi = round(r1 / r0, 3)

    sgai = None
    if sga_t and sga_t1 and rev_t and rev_t1:
        r0 = sga_t / rev_t
        r1 = sga_t1 / rev_t1
        if r1 > 0:
            sgai = round(r0 / r1, 3)

    lvgi = None
    if debt_t is not None and debt_t1 is not None and cl_t is not None and cl_t1 is not None and assets_t and assets_t1:
        l0 = (debt_t + cl_t) / assets_t
        l1 = (debt_t1 + cl_t1) / assets_t1
        if l1 > 0:
            lvgi = round(l0 / l1, 3)

    tata = round((ni_t - ocf_t) / assets_t, 4) if (ni_t is not None and ocf_t is not None and assets_t and assets_t > 0) else None

    beneish_m = None
    if dsri is not None and sgi is not None and tata is not None:
        beneish_m = round(
            -4.84
            + 0.92 * dsri
            + 0.528 * (gmi if gmi is not None else 1.0)
            + 0.404 * (aqi if aqi is not None else 1.0)
            + 0.892 * sgi
            + 0.115 * (depi if depi is not None else 1.0)
            - 0.172 * (sgai if sgai is not None else 1.0)
            + 4.679 * tata
            - 0.327 * (lvgi if lvgi is not None else 1.0),
            3,
        )

    altman_z = None
    nasdaq = sec_edgar_engine.fetch_nasdaq_summary(clean)
    mcap = nasdaq.get("marketCap")
    if assets_t and assets_t > 0 and liab_t and liab_t > 0 and ca_t is not None and cl_t is not None and ebit_t is not None and rev_t is not None:
        wc = ca_t - cl_t
        re_val = re_t if re_t is not None else 0.0
        eq_val = float(mcap) if mcap else max(0.0, assets_t - liab_t)
        altman_z = round(
            1.2 * (wc / assets_t)
            + 1.4 * (re_val / assets_t)
            + 3.3 * (ebit_t / assets_t)
            + 0.6 * (eq_val / liab_t)
            + 1.0 * (rev_t / assets_t),
            2,
        )

    flags: List[str] = []
    if beneish_m is not None and beneish_m > -1.78:
        flags.append(f"Beneish M-Score ({beneish_m}) exceeds -1.78 manipulation threshold")
    if sloan_accrual is not None and sloan_accrual > 10.0:
        flags.append(f"Sloan Accrual Ratio ({sloan_accrual}%) indicates non-cash earnings bloat")
    if dsri is not None and dsri > 1.25:
        flags.append(f"Receivables growing faster than Revenue (DSRI {dsri}x)")
    if cash_conversion is not None and cash_conversion < 70.0:
        flags.append(f"Low OCF/Net Income cash conversion ({cash_conversion}%)")
    if altman_z is not None and altman_z < 1.81:
        flags.append(f"Altman Z-Score ({altman_z}) in financial distress zone (<1.81)")

    return {
        "ticker": clean,
        "beneishMScore": beneish_m,
        "beneishThreshold": -1.78,
        "sloanAccrualPct": sloan_accrual,
        "altmanZScore": altman_z,
        "cashConversionPct": cash_conversion,
        "components": {
            "dsri": dsri,
            "gmi": gmi,
            "aqi": aqi,
            "sgi": sgi,
            "depi": depi,
            "sgai": sgai,
            "lvgi": lvgi,
            "tata": tata,
        },
        "xbrlRiskFlags": flags,
        "dataSource": "SEC EDGAR CompanyFacts XBRL",
    }


def analyze_mda_fraud(ticker: str, mda_text: str, filing_label: str = "MD&A Filing") -> Dict[str, Any]:
    clean = sec_edgar_engine.validate_ticker(ticker)
    text = (mda_text or "").strip()
    if len(text) < 80:
        raise ValueError("Provide at least 80 characters of MD&A or financial report language to scan.")

    words = _tokenize_words(text)
    sentences = _split_sentences(text)
    fog = _gunning_fog(text, words, sentences)
    lm = _score_loughran_mcdonald(text)

    findings: List[Dict[str, Any]] = []
    category_counts: Dict[str, int] = {}
    linguistic_score = 0

    for rule in FRAUD_PATTERNS:
        cat = rule["category"]
        matched_sents: List[str] = []
        for sent in sentences[:500]:
            if rule["regex"].search(sent):
                matched_sents.append(sent[:360])
        if matched_sents:
            category_counts[cat] = len(matched_sents)
            linguistic_score += min(rule["weight"] * 1.5, rule["weight"] + (len(matched_sents) - 1) * 3)
            for s_excerpt in matched_sents[:3]:
                findings.append({
                    "category": cat,
                    "severity": rule["severity"],
                    "excerpt": s_excerpt,
                    "rationale": rule["rationale"],
                })

    # Add readability/hedging obfuscation check
    if fog >= 21.0 or lm["uncertaintyPer1k"] >= 22.0 or lm["litigiousCount"] >= 8:
        linguistic_score += 8
        findings.append({
            "category": "Linguistic Evasion & Obfuscation",
            "severity": "WATCH",
            "excerpt": f"Gunning Fog Index: {fog} | Uncertainty Density: {lm['uncertaintyPer1k']}/1k words | Litigious Terms: {lm['litigiousCount']}",
            "rationale": "Elevated syntactic complexity paired with high uncertainty/litigious wording often coincides with obfuscated bad news.",
        })

    xbrl = compute_xbrl_forensic_ratios(clean)
    xbrl_penalty = 0
    if xbrl:
        xbrl_penalty = len(xbrl.get("xbrlRiskFlags") or []) * 10

    total_risk_score = round(min(100.0, linguistic_score + xbrl_penalty), 1)
    risk_tier = "CRITICAL RED FLAGS" if total_risk_score >= 55 else ("ELEVATED SCRUTINY" if total_risk_score >= 25 else "CLEAN / LOW RISK")

    # Sort findings HIGH -> MEDIUM -> WATCH
    sev_rank = {"HIGH": 0, "MEDIUM": 1, "WATCH": 2}
    findings.sort(key=lambda f: sev_rank.get(f["severity"], 3))

    return {
        "success": True,
        "ticker": clean,
        "filingLabel": filing_label or "MD&A Filing",
        "forensicRiskScore": total_risk_score,
        "riskTier": risk_tier,
        "readabilityFogIndex": fog,
        "loughranMcDonald": lm,
        "categoryBreakdown": [{"category": k, "matches": v} for k, v in category_counts.items()],
        "flaggedFindings": findings[:18],
        "xbrlForensics": xbrl,
        "methodology": "Deterministic MD&A Short-Seller NLP + SEC EDGAR XBRL Beneish M-Score & Sloan Accruals",
    }
