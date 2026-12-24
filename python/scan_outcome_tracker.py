"""
Scan Outcome Logger & Empirical Probability Calibration (Pure Python 3 Stdlib)
===============================================================================
Logs top market-wide intraday scan picks to disk and evaluates them against
subsequent real 5-minute intraday highs/lows so win-rate and EV% estimates
self-calibrate from actual TP1 / TP2 / Stop outcomes instead of pure heuristics.
"""

from __future__ import annotations

import json
import math
import os
import threading
import time
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple

try:
    import intraday_microstructure as micro
    from common_utils import safe_float as _safe_float, utc_now_iso as _utc_now_iso
except ImportError:
    from python import intraday_microstructure as micro  # type: ignore
    from python.common_utils import safe_float as _safe_float, utc_now_iso as _utc_now_iso  # type: ignore

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
OUTCOMES_FILE = os.path.join(DATA_DIR, "scan_outcomes.json")
MAX_STORED_RECORDS = 500
PRIOR_WEIGHT = 12.0  # Bayesian shrinkage weight toward heuristic prior

_LOCK = threading.Lock()


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _load_records_unlocked() -> List[Dict[str, Any]]:
    if not os.path.exists(OUTCOMES_FILE):
        return []
    try:
        with open(OUTCOMES_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
            if isinstance(data, list):
                return data
            if isinstance(data, dict) and isinstance(data.get("records"), list):
                return data["records"]
    except Exception:
        pass
    return []


def _save_records_unlocked(records: List[Dict[str, Any]]) -> None:
    os.makedirs(DATA_DIR, exist_ok=True)
    trimmed = records[-MAX_STORED_RECORDS:]
    tmp_path = OUTCOMES_FILE + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump({"updatedAt": _utc_now_iso(), "records": trimmed}, fh, indent=2)
    os.replace(tmp_path, OUTCOMES_FILE)


def log_scan_picks(picks: List[Dict[str, Any]], market_regime: str = "NEUTRAL", max_log: int = 8) -> int:
    """Persists top actionable scan picks for forward out-of-sample evaluation."""
    if not picks:
        return 0
    now_dt = _utc_now()
    date_str = now_dt.strftime("%Y-%m-%d")
    logged_ts = int(now_dt.timestamp())
    added = 0

    with _LOCK:
        records = _load_records_unlocked()
        existing_keys = {
            f"{r.get('ticker')}|{r.get('date')}|{r.get('setupType')}|{r.get('direction')}"
            for r in records
        }
        for p in picks[:max_log]:
            sym = str(p.get("ticker") or "").strip().upper()
            setup = str(p.get("setupType") or "MOMENTUM_WATCH").upper()
            direction = str(p.get("direction") or "LONG").upper()
            entry = _safe_float(p.get("suggestedBuyEntry") or p.get("currentPrice"))
            tp1 = _safe_float(p.get("scalpTrimCap"))
            tp2 = _safe_float(p.get("outPriceCap"))
            sl = _safe_float(p.get("hardStopLoss"))
            if not sym or entry <= 0 or sl <= 0 or tp1 <= 0:
                continue
            key = f"{sym}|{date_str}|{setup}|{direction}"
            if key in existing_keys:
                continue
            rec = {
                "id": f"{sym}_{date_str}_{setup}_{direction}",
                "date": date_str,
                "loggedAt": _utc_now_iso(),
                "loggedTs": logged_ts,
                "ticker": sym,
                "direction": direction,
                "setupType": setup,
                "capTier": str(p.get("capTier") or "MID_CAP"),
                "regimeAtScan": market_regime,
                "entryPrice": round(entry, 4),
                "tp1Price": round(tp1, 4),
                "tp2Price": round(tp2, 4),
                "stopPrice": round(sl, 4),
                "roundtripCostPct": _safe_float(p.get("roundtripCostPct"), 0.14),
                "predictedScore": int(p.get("recommendationScore") or 50),
                "predictedWinProbPct": _safe_float(p.get("winProbEstPct"), 50.0),
                "predictedEvPct": _safe_float(p.get("expectedValuePct"), 0.0),
                "status": "OPEN",  # OPEN | TP1_HIT | TP2_HIT | STOP_HIT | EXPIRED
                "tp1Hit": False,
                "realizedReturnPct": None,
                "outcomePrice": None,
                "evaluatedAt": None,
            }
            records.append(rec)
            existing_keys.add(key)
            added += 1

        if added > 0:
            _save_records_unlocked(records)
    return added


def _compute_stats(records: List[Dict[str, Any]]) -> Dict[str, Any]:
    resolved = [r for r in records if r.get("status") in ("TP1_HIT", "TP2_HIT", "STOP_HIT", "EXPIRED")]
    open_cnt = sum(1 for r in records if r.get("status") == "OPEN")

    def _agg(bucket: List[Dict[str, Any]]) -> Dict[str, Any]:
        n = len(bucket)
        if n == 0:
            return {
                "samples": 0,
                "wins": 0,
                "losses": 0,
                "winRatePct": None,
                "tp1HitRatePct": None,
                "avgReturnPct": None,
                "avgWinPct": None,
                "avgLossPct": None,
                "profitFactor": None,
                "avgPredictedEvPct": None,
                "expectancyGapPct": None,
                "brierScore": None,
            }
        wins = 0
        tp1_hits = 0
        ret_sum = 0.0
        win_rets: List[float] = []
        loss_rets: List[float] = []
        ev_sum = 0.0
        brier_sum = 0.0
        for r in bucket:
            ret = _safe_float(r.get("realizedReturnPct"), 0.0)
            is_win = ret > 0.0 or r.get("status") in ("TP1_HIT", "TP2_HIT")
            if is_win:
                wins += 1
                win_rets.append(max(0.0, ret))
            else:
                loss_rets.append(min(0.0, ret))
            if r.get("tp1Hit") or r.get("status") in ("TP1_HIT", "TP2_HIT"):
                tp1_hits += 1
            ret_sum += ret
            ev_sum += _safe_float(r.get("predictedEvPct"), 0.0)
            p_pred = max(0.01, min(0.99, _safe_float(r.get("predictedWinProbPct"), 50.0) / 100.0))
            y_obs = 1.0 if is_win else 0.0
            brier_sum += (p_pred - y_obs) ** 2
        avg_ret = ret_sum / n
        avg_ev = ev_sum / n
        gross_win = sum(win_rets)
        gross_loss = abs(sum(loss_rets))
        pf = round(gross_win / gross_loss, 2) if gross_loss > 1e-6 else (round(gross_win, 2) if gross_win > 0 else 0.0)
        return {
            "samples": n,
            "wins": wins,
            "losses": n - wins,
            "winRatePct": round((wins / n) * 100.0, 1),
            "tp1HitRatePct": round((tp1_hits / n) * 100.0, 1),
            "avgReturnPct": round(avg_ret, 2),
            "avgWinPct": round(sum(win_rets) / len(win_rets), 2) if win_rets else 0.0,
            "avgLossPct": round(sum(loss_rets) / len(loss_rets), 2) if loss_rets else 0.0,
            "profitFactor": pf,
            "avgPredictedEvPct": round(avg_ev, 2),
            "expectancyGapPct": round(avg_ret - avg_ev, 2),
            "brierScore": round(brier_sum / n, 3),
        }

    by_setup: Dict[str, List[Dict[str, Any]]] = {}
    by_regime: Dict[str, List[Dict[str, Any]]] = {}
    by_cap: Dict[str, List[Dict[str, Any]]] = {}
    for r in resolved:
        by_setup.setdefault(str(r.get("setupType") or "OTHER"), []).append(r)
        by_regime.setdefault(str(r.get("regimeAtScan") or "NEUTRAL"), []).append(r)
        by_cap.setdefault(str(r.get("capTier") or "MID_CAP"), []).append(r)

    setup_agg = {k: _agg(v) for k, v in sorted(by_setup.items())}
    ranked_setups = [
        (k, st) for k, st in setup_agg.items()
        if st["samples"] >= 2 and st["avgReturnPct"] is not None
    ]
    ranked_setups.sort(key=lambda item: float(item[1]["avgReturnPct"] or 0.0), reverse=True)
    best_setup = (
        {"setupType": ranked_setups[0][0], **ranked_setups[0][1]}
        if ranked_setups
        else None
    )

    return {
        "totalLogged": len(records),
        "openCount": open_cnt,
        "resolvedCount": len(resolved),
        "overall": _agg(resolved),
        "bestSetup": best_setup,
        "bySetup": setup_agg,
        "byRegime": {k: _agg(v) for k, v in sorted(by_regime.items())},
        "byCapTier": {k: _agg(v) for k, v in sorted(by_cap.items())},
        "recentOutcomes": list(reversed(records[-15:])),
    }


def evaluate_open_outcomes(max_symbols: int = 20) -> Dict[str, Any]:
    """
    Re-evaluates OPEN logged scan picks against live Yahoo Finance 5m intraday bars.
    Tracks first-touch order (TP1 -> breakeven/TP2 vs Stop Loss) and expiry after 48h.
    """
    now_ts = int(time.time())
    with _LOCK:
        records = _load_records_unlocked()
        open_indices = [i for i, r in enumerate(records) if r.get("status") == "OPEN"]

    # Fetch 5m bars for up to max_symbols unique tickers outside lock
    tickers = list(dict.fromkeys([records[i]["ticker"] for i in open_indices]))[:max_symbols]
    bar_map: Dict[str, Dict[str, Any]] = {}
    for sym in tickers:
        try:
            bar_map[sym] = micro.fetch_intraday_bars(sym, interval="5m", range_str="5d")
        except Exception:
            continue

    changed = 0
    with _LOCK:
        records = _load_records_unlocked()
        for r in records:
            if r.get("status") != "OPEN":
                continue
            sym = r.get("ticker")
            bar_res = bar_map.get(sym)
            if not bar_res or not bar_res.get("ok"):
                continue
            bars = [b for b in (bar_res.get("bars") or []) if int(b.get("ts") or 0) >= int(r.get("loggedTs") or 0)]
            if not bars:
                continue

            direction = str(r.get("direction") or "LONG").upper()
            entry = _safe_float(r.get("entryPrice"))
            tp1 = _safe_float(r.get("tp1Price"))
            tp2 = _safe_float(r.get("tp2Price"))
            sl = _safe_float(r.get("stopPrice"))
            cost = _safe_float(r.get("roundtripCostPct"), 0.14)
            tp1_hit = bool(r.get("tp1Hit"))

            new_status: Optional[str] = None
            exit_price: Optional[float] = None

            for b in bars:
                hi = _safe_float(b.get("high"))
                lo = _safe_float(b.get("low"))
                if direction == "LONG":
                    if not tp1_hit and lo <= sl:
                        new_status = "STOP_HIT"
                        exit_price = sl
                        break
                    if not tp1_hit and hi >= tp1:
                        tp1_hit = True
                        r["tp1Hit"] = True
                        changed += 1
                    if tp1_hit and hi >= tp2:
                        new_status = "TP2_HIT"
                        exit_price = 0.5 * tp1 + 0.5 * tp2
                        break
                    if tp1_hit and lo <= entry:
                        # Breakeven stop after TP1 trim
                        new_status = "TP1_HIT"
                        exit_price = 0.5 * tp1 + 0.5 * entry
                        break
                else:
                    if not tp1_hit and hi >= sl:
                        new_status = "STOP_HIT"
                        exit_price = sl
                        break
                    if not tp1_hit and lo <= tp1:
                        tp1_hit = True
                        r["tp1Hit"] = True
                        changed += 1
                    if tp1_hit and lo <= tp2:
                        new_status = "TP2_HIT"
                        exit_price = 0.5 * tp1 + 0.5 * tp2
                        break
                    if tp1_hit and hi >= entry:
                        new_status = "TP1_HIT"
                        exit_price = 0.5 * tp1 + 0.5 * entry
                        break

            # Expire unresolved picks after 48 hours
            if new_status is None and (now_ts - int(r.get("loggedTs") or now_ts)) >= 172800:
                last_c = _safe_float(bars[-1].get("close"), entry)
                if tp1_hit:
                    new_status = "TP1_HIT"
                    exit_price = 0.5 * tp1 + 0.5 * last_c
                else:
                    new_status = "EXPIRED"
                    exit_price = last_c

            if new_status and exit_price is not None and entry > 0:
                raw_ret = ((exit_price - entry) / entry) * 100.0 if direction == "LONG" else ((entry - exit_price) / entry) * 100.0
                r["status"] = new_status
                r["outcomePrice"] = round(exit_price, 4)
                r["realizedReturnPct"] = round(raw_ret - cost, 2)
                r["evaluatedAt"] = _utc_now_iso()
                changed += 1

        if changed > 0:
            _save_records_unlocked(records)
        summary = _compute_stats(records)
        summary["updatedCount"] = changed
        return summary


def get_outcomes_summary() -> Dict[str, Any]:
    with _LOCK:
        records = _load_records_unlocked()
    return _compute_stats(records)


def get_calibrated_win_prob(setup_type: str, heuristic_p: float) -> Tuple[float, Dict[str, Any]]:
    """
    Applies Bayesian shrinkage combining heuristic win probability with empirical
    resolved outcome win-rate for that setupType. Returns (calibrated_p, meta).
    """
    with _LOCK:
        records = _load_records_unlocked()
    resolved = [
        r for r in records
        if r.get("setupType") == setup_type
        and r.get("status") in ("TP1_HIT", "TP2_HIT", "STOP_HIT", "EXPIRED")
    ]
    n = len(resolved)
    if n < 3:
        return heuristic_p, {"calibrated": False, "empiricalSamples": n, "empiricalWinRatePct": None}

    wins = sum(
        1 for r in resolved
        if _safe_float(r.get("realizedReturnPct"), 0.0) > 0.0 or r.get("status") in ("TP1_HIT", "TP2_HIT")
    )
    emp_rate = wins / n
    blended = (PRIOR_WEIGHT * heuristic_p + n * emp_rate) / (PRIOR_WEIGHT + n)
    blended = max(0.32, min(0.68, blended))
    return blended, {
        "calibrated": True,
        "empiricalSamples": n,
        "empiricalWinRatePct": round(emp_rate * 100.0, 1),
    }


if __name__ == "__main__":
    print(json.dumps(get_outcomes_summary(), indent=2))
