"""
Shared Pure-Python Stdlib Utilities for QuantLab Engines
========================================================
Centralizes numeric guards, UTC timestamps, and HTTPS JSON helpers so
scanner, microstructure, outcome tracker, and bot modules stay DRY.
"""

from __future__ import annotations

import json
import math
import urllib.request
from datetime import datetime, timezone
from typing import Any, Dict, Optional

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36"
)


def utc_now_iso() -> str:
    """Returns compact ISO-8601 UTC timestamp (YYYY-MM-DDTHH:MM:SSZ)."""
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z")


def utc_date_str() -> str:
    """Returns current UTC calendar date (YYYY-MM-DD)."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def safe_float(val: Any, default: float = 0.0) -> float:
    """Converts value to a finite float or returns default."""
    try:
        if val is None:
            return default
        num = float(val)
        return num if math.isfinite(num) else default
    except (TypeError, ValueError):
        return default


def safe_int(val: Any, default: int = 0) -> int:
    """Converts value to int safely via finite float coercion."""
    try:
        return int(round(safe_float(val, float(default))))
    except Exception:
        return default


def clamp(val: float, lo: float, hi: float) -> float:
    """Clamps val into the closed interval [lo, hi]."""
    return max(lo, min(hi, val))


def price_decimals(price: float) -> int:
    """Returns tick-appropriate display precision based on share price."""
    if 0 < price < 1.0:
        return 4
    if 0 < price < 5.0:
        return 3
    return 2


MAX_HTTP_RESPONSE_BYTES = 5_000_000


def _is_allowed_https_url(url: str) -> bool:
    """Allows only well-formed HTTPS URLs to prevent unexpected scheme access."""
    return isinstance(url, str) and url.startswith("https://") and len(url) <= 2048


def _read_bounded_json(resp: Any, max_bytes: int = MAX_HTTP_RESPONSE_BYTES) -> Optional[Dict[str, Any]]:
    raw = resp.read(max_bytes + 1)
    if len(raw) > max_bytes:
        return None
    return json.loads(raw.decode("utf-8", errors="ignore"))


def http_get_json(
    url: str,
    timeout: float = 6.5,
    headers: Optional[Dict[str, str]] = None,
    max_bytes: int = MAX_HTTP_RESPONSE_BYTES,
) -> Optional[Dict[str, Any]]:
    """Performs an HTTPS GET expecting JSON with bounded read size; returns None on failure."""
    if not _is_allowed_https_url(url):
        return None
    req_headers = {
        "Accept": "application/json",
        "User-Agent": USER_AGENT,
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, headers=req_headers, method="GET")
    try:
        with urllib.request.urlopen(req, timeout=max(1.0, min(timeout, 20.0))) as resp:
            return _read_bounded_json(resp, max_bytes=max_bytes)
    except Exception:
        return None


def http_post_json(
    url: str,
    payload: Dict[str, Any],
    timeout: float = 8.0,
    headers: Optional[Dict[str, str]] = None,
    max_bytes: int = MAX_HTTP_RESPONSE_BYTES,
) -> Optional[Dict[str, Any]]:
    """Performs an HTTPS POST with JSON body and bounded read size; returns None on failure."""
    if not _is_allowed_https_url(url):
        return None
    body = json.dumps(payload).encode("utf-8")
    if len(body) > max_bytes:
        return None
    req_headers = {
        "Accept": "application/json",
        "Content-Type": "application/json",
        "User-Agent": USER_AGENT,
    }
    if headers:
        req_headers.update(headers)
    req = urllib.request.Request(url, data=body, headers=req_headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=max(1.0, min(timeout, 20.0))) as resp:
            return _read_bounded_json(resp, max_bytes=max_bytes)
    except Exception:
        return None
