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
    import data_quality_and_math as dqm
    from common_utils import safe_float as _safe_float, utc_now_iso as _utc_now_iso
except ImportError:
    from python import intraday_microstructure as micro  # type: ignore
    from python import data_quality_and_math as dqm  # type: ignore
    from python.common_utils import safe_float as _safe_float, utc_now_iso as _utc_now_iso  # type: ignore

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
OUTCOMES_FILE = os.path.join(DATA_DIR, "scan_outcomes.json")
MAX_STORED_RECORDS = 500
MAX_CAL_HISTORY = 100
PRIOR_WEIGHT = 12.0  # Bayesian shrinkage weight toward heuristic prior

_LOCK = threading.Lock()


def _utc_now() -> datetime:
    return datetime.now(timezone.utc)


def _load_store_unlocked() -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    if not os.path.exists(OUTCOMES_FILE):
        return [], []
    try:
        with open(OUTCOMES_FILE, "r", encoding="utf-8") as fh:
            data = json.load(fh)
            if isinstance(data, list):
                return data, []
            if isinstance(data, dict):
                recs = data.get("records") if isinstance(data.get("records"), list) else []
                hist = data.get("calibrationHistory") if isinstance(data.get("calibrationHistory"), list) else []
                return recs, hist
    except Exception:
        pass
    return [], []


def _load_records_unlocked() -> List[Dict[str, Any]]:
    recs, _ = _load_store_unlocked()
    return recs


def _save_store_unlocked(records: List[Dict[str, Any]], cal_history: Optional[List[Dict[str, Any]]] = None) -> None:
    os.makedirs(DATA_DIR, exist_ok=True)
    trimmed = records[-MAX_STORED_RECORDS:]
    if cal_history is None:
        _, existing_hist = _load_store_unlocked()
        cal_history = existing_hist
    trimmed_hist = (cal_history or [])[-MAX_CAL_HISTORY:]
    tmp_path = OUTCOMES_FILE + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        json.dump(
            {
                "updatedAt": _utc_now_iso(),
                "records": trimmed,
                "calibrationHistory": trimmed_hist,
            },
            fh,
            indent=2,
        )
    os.replace(tmp_path, OUTCOMES_FILE)


def _save_records_unlocked(records: List[Dict[str, Any]]) -> None:
    _save_store_unlocked(records, None)


def log_prediction(
    *,
    ticker: str,
    direction: str = "LONG",
    setup_type: str = "COMPOSITE_BRAIN",
    regime: str = "NEUTRAL",
    entry_price: float,
    stop_price: float,
    tp1_price: float,
    tp2_price: Optional[float] = None,
    predicted_win_prob_pct: float = 50.0,
    predicted_ev_pct: float = 0.0,
    predicted_score: int = 50,
    thresholds_json: Optional[Dict[str, Any]] = None,
    data_provenance: str = "SIMULATION",
    fees_bps: float = 5.0,
    slippage_bps: float = 5.0,
    spread_bps: float = 5.0,
    horizon_sec: int = 172800,
    source: str = "BOT_SIM",
    cap_tier: str = "MID_CAP",
    decision_action: str = "LOGGED",
    decision_reason: str = "",
    date_override: Optional[str] = None,
    logged_ts_override: Optional[int] = None,
) -> Dict[str, Any]:
    """
    Append-only, deduplicated theoretical prediction recorder.
    Records prediction BEFORE its outcome is known; unresolved rows never affect calibration.
    """
    sym = str(ticker or "").strip().upper()
    setup = str(setup_type or "COMPOSITE_BRAIN").upper()
    dir_u = str(direction or "LONG").upper()
    entry = _safe_float(entry_price)
    sl = _safe_float(stop_price)
    tp1 = _safe_float(tp1_price)
    tp2 = _safe_float(tp2_price, tp1)
    if not sym or entry <= 0 or sl <= 0 or tp1 <= 0:
        return {"added": False, "reason": "Invalid ticker or price levels"}

    now_dt = _utc_now()
    date_str = date_override or now_dt.strftime("%Y-%m-%d")
    logged_ts = int(logged_ts_override if logged_ts_override is not None else now_dt.timestamp())
    src_u = str(source or "BOT_SIM").upper()
    dedup_key = f"{src_u}|{sym}|{date_str}|{setup}|{dir_u}"
    roundtrip_cost_pct = round(((max(0.0, fees_bps) + max(0.0, slippage_bps) + max(0.0, spread_bps)) * 2.0) / 100.0, 4)

    with _LOCK:
        records, cal_hist = _load_store_unlocked()
        existing_keys = {
            f"{str(r.get('source') or 'SCANNER').upper()}|{r.get('ticker')}|{r.get('date')}|{r.get('setupType')}|{r.get('direction')}"
            for r in records
        }
        # Also preserve legacy key format (without source prefix) for deduplication
        legacy_keys = {
            f"{r.get('ticker')}|{r.get('date')}|{r.get('setupType')}|{r.get('direction')}"
            for r in records
        }
        legacy_key = f"{sym}|{date_str}|{setup}|{dir_u}"
        if dedup_key in existing_keys or (src_u == "SCANNER" and legacy_key in legacy_keys):
            return {"added": False, "duplicate": True, "id": dedup_key}

        rec = {
            "id": dedup_key,
            "source": src_u,
            "dataMode": "THEORETICAL_SIMULATION",
            "date": date_str,
            "loggedAt": _utc_now_iso(),
            "loggedTs": logged_ts,
            "horizonSec": max(60, int(horizon_sec)),
            "ticker": sym,
            "direction": dir_u,
            "setupType": setup,
            "capTier": str(cap_tier or "MID_CAP"),
            "regimeAtScan": str(regime or "NEUTRAL"),
            "entryPrice": round(entry, 4),
            "tp1Price": round(tp1, 4),
            "tp2Price": round(tp2, 4),
            "stopPrice": round(sl, 4),
            "feesBps": round(max(0.0, fees_bps), 2),
            "slippageBps": round(max(0.0, slippage_bps), 2),
            "spreadBps": round(max(0.0, spread_bps), 2),
            "roundtripCostPct": roundtrip_cost_pct,
            "dataProvenance": str(data_provenance or "SIMULATION"),
            "thresholds": thresholds_json or {},
            "decisionAction": str(decision_action or "LOGGED"),
            "decisionReason": str(decision_reason or ""),
            "predictedScore": int(predicted_score),
            "predictedWinProbPct": round(max(1.0, min(99.0, _safe_float(predicted_win_prob_pct, 50.0))), 2),
            "predictedEvPct": round(_safe_float(predicted_ev_pct, 0.0), 3),
            "status": "OPEN",  # OPEN | TP1_HIT | TP2_HIT | STOP_HIT | EXPIRED
            "tp1Hit": False,
            "realizedReturnPct": None,
            "outcomePrice": None,
            "evaluatedAt": None,
        }
        records.append(rec)
        _save_store_unlocked(records, cal_hist)
        return {"added": True, "record": rec}


def log_scan_picks(picks: List[Dict[str, Any]], market_regime: str = "NEUTRAL", max_log: int = 8) -> int:
    """Persists top actionable scan picks for forward out-of-sample evaluation."""
    if not picks:
        return 0
    now_dt = _utc_now()
    date_str = now_dt.strftime("%Y-%m-%d")
    logged_ts = int(now_dt.timestamp())
    added = 0

    with _LOCK:
        records, cal_hist = _load_store_unlocked()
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
                "source": "SCANNER",
                "dataMode": "THEORETICAL_SIMULATION",
                "date": date_str,
                "loggedAt": _utc_now_iso(),
                "loggedTs": logged_ts,
                "horizonSec": 172800,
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
                "dataProvenance": str(p.get("dataSource") or "FREE_PUBLIC_FEED"),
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
            _save_store_unlocked(records, cal_hist)
    return added


def _compute_stats(records: List[Dict[str, Any]], cal_history: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    # Deduplicate resolved records deterministically so duplicates can never skew calibration/Bayes
    seen_ids = set()
    resolved: List[Dict[str, Any]] = []
    open_cnt = 0
    for r in records:
        st = r.get("status")
        if st == "OPEN":
            open_cnt += 1
            continue
        if st in ("TP1_HIT", "TP2_HIT", "STOP_HIT", "EXPIRED"):
            rid = str(r.get("id") or f"{r.get('ticker','')}|{r.get('date','')}|{r.get('setupType','')}|{r.get('direction','')}")
            if rid in seen_ids:
                continue
            seen_ids.add(rid)
            resolved.append(r)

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
    by_source: Dict[str, List[Dict[str, Any]]] = {}
    for r in resolved:
        by_setup.setdefault(str(r.get("setupType") or "OTHER"), []).append(r)
        by_regime.setdefault(str(r.get("regimeAtScan") or "NEUTRAL"), []).append(r)
        by_cap.setdefault(str(r.get("capTier") or "MID_CAP"), []).append(r)
        by_source.setdefault(str(r.get("source") or "SCANNER"), []).append(r)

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

    # Full calibration report & hierarchical Bayesian posteriors strictly over RESOLVED, DEDUPLICATED outcomes
    cal_pairs: List[Tuple[float, int]] = []
    bayes_outcomes: List[Dict[str, Any]] = []
    for r in resolved:
        ret = _safe_float(r.get("realizedReturnPct"), 0.0)
        is_win = ret > 0.0 or r.get("status") in ("TP1_HIT", "TP2_HIT")
        p_pred = max(0.01, min(0.99, _safe_float(r.get("predictedWinProbPct"), 50.0) / 100.0))
        cal_pairs.append((p_pred, 1 if is_win else 0))
        bayes_outcomes.append({
            "id": r.get("id") or f"{r.get('ticker','')}|{r.get('date','')}|{r.get('setupType','')}|{r.get('direction','')}",
            "is_win": is_win,
            "returnPct": ret,
            "setup": r.get("setupType") or "OTHER",
            "regime": r.get("regimeAtScan") or "NEUTRAL",
        })

    calibration = dqm.evaluate_probability_calibration(cal_pairs, n_bins=5, min_samples_shrink=3, min_samples_platt=20)
    bayesian = dqm.hierarchical_bayesian_posteriors(bayes_outcomes, prior_alpha=2.0, prior_beta=2.0, group_prior_strength=6.0)
    overall_agg = _agg(resolved)
    overall_agg["calibrationStatus"] = calibration["calibrationStatus"]
    overall_agg["logLoss"] = calibration["logLoss"]
    overall_agg["ece"] = calibration["ece"]
    overall_agg["brierSkillScore"] = calibration["brierSkillScore"]
    overall_agg["wilson95"] = calibration["overallWilson95"]

    # Plain-language explanation of what the model learned / changed
    if len(resolved) < 3:
        what_changed = (
            f"Waiting for resolved outcomes ({len(resolved)}/3 minimum, {open_cnt} open). "
            "No probabilities have been shifted yet — model remains on its documented uncalibrated prior."
        )
    elif len(resolved) < 20:
        g_post = (bayesian or {}).get("globalPosterior") or {}
        what_changed = (
            f"Applied Beta-Binomial shrinkage across {len(resolved)} deduplicated resolved outcomes "
            f"(posterior win rate {round(_safe_float(g_post.get('posteriorMean'), 0.5) * 100.0, 1)}% vs 50% prior). "
            f"Platt logistic scaling remains locked until 20 resolved samples."
        )
    else:
        what_changed = (
            f"Calibrated using {len(resolved)} deduplicated resolved outcomes "
            f"(status: {calibration['calibrationStatus']}, Brier: {overall_agg['brierScore']}, ECE: {calibration['ece']})."
        )

    return {
        "disclaimer": "THEORETICAL / SIMULATED — no real money, no orders placed. Learning updates only from resolved, deduplicated historical outcomes.",
        "totalLogged": len(records),
        "openCount": open_cnt,
        "resolvedCount": len(resolved),
        "overall": overall_agg,
        "calibration": calibration,
        "calibrationHistory": list(cal_history or []),
        "whatModelLearned": what_changed,
        "bayesian": bayesian,
        "bestSetup": best_setup,
        "bySetup": setup_agg,
        "byRegime": {k: _agg(v) for k, v in sorted(by_regime.items())},
        "byCapTier": {k: _agg(v) for k, v in sorted(by_cap.items())},
        "bySource": {k: _agg(v) for k, v in sorted(by_source.items())},
        "recentOutcomes": list(reversed(records[-25:])),
    }


def evaluate_open_outcomes(max_symbols: int = 20, bar_map_override: Optional[Dict[str, Dict[str, Any]]] = None, now_ts_override: Optional[int] = None) -> Dict[str, Any]:
    """
    Re-evaluates OPEN logged predictions strictly against real subsequent intraday bars.
    Tracks first-touch order (TP1 -> breakeven/TP2 vs Stop Loss) and expiry after horizonSec.
    Only resolved, deduplicated records affect calibrationHistory & Bayesian posteriors.
    """
    now_ts = int(now_ts_override if now_ts_override is not None else time.time())
    with _LOCK:
        records, _ = _load_store_unlocked()
        open_indices = [i for i, r in enumerate(records) if r.get("status") == "OPEN"]

    # Fetch 5m bars for up to max_symbols unique tickers outside lock
    if bar_map_override is not None:
        bar_map = bar_map_override
    else:
        tickers = list(dict.fromkeys([records[i]["ticker"] for i in open_indices]))[:max_symbols]
        bar_map = {}
        for sym in tickers:
            try:
                bar_map[sym] = micro.fetch_intraday_bars(sym, interval="5m", range_str="5d")
            except Exception:
                continue

    changed = 0
    newly_resolved = 0
    with _LOCK:
        records, cal_hist = _load_store_unlocked()
        prev_resolved = sum(1 for r in records if r.get("status") in ("TP1_HIT", "TP2_HIT", "STOP_HIT", "EXPIRED"))
        for r in records:
            if r.get("status") != "OPEN":
                continue
            sym = r.get("ticker")
            bar_res = bar_map.get(sym)
            if not bar_res or not bar_res.get("ok"):
                continue
            # Strictly subsequent bars only (no look-ahead)
            logged_ts = int(r.get("loggedTs") or 0)
            bars = [b for b in (bar_res.get("bars") or []) if int(b.get("ts") or 0) > logged_ts]
            if not bars:
                continue

            direction = str(r.get("direction") or "LONG").upper()
            entry = _safe_float(r.get("entryPrice"))
            tp1 = _safe_float(r.get("tp1Price"))
            tp2 = _safe_float(r.get("tp2Price"))
            sl = _safe_float(r.get("stopPrice"))
            cost = _safe_float(r.get("roundtripCostPct"), 0.14)
            horizon_sec = max(60, int(r.get("horizonSec") or 172800))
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

            # Expire unresolved picks strictly after horizon passes
            if new_status is None and (now_ts - logged_ts) >= horizon_sec:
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
                newly_resolved += 1

        summary = _compute_stats(records, cal_hist)
        new_resolved_total = summary["resolvedCount"]
        if newly_resolved > 0 or (new_resolved_total > prev_resolved):
            cal_hist.append({
                "timestamp": _utc_now_iso(),
                "resolvedCount": new_resolved_total,
                "openCount": summary["openCount"],
                "brierScore": summary["overall"].get("brierScore"),
                "ece": summary["overall"].get("ece"),
                "logLoss": summary["overall"].get("logLoss"),
                "winRatePct": summary["overall"].get("winRatePct"),
                "calibrationStatus": summary["overall"].get("calibrationStatus"),
            })
            summary["calibrationHistory"] = cal_hist[-MAX_CAL_HISTORY:]
        if changed > 0 or newly_resolved > 0:
            _save_store_unlocked(records, cal_hist)
        summary["updatedCount"] = changed
        summary["newlyResolvedCount"] = newly_resolved
        return summary


def get_outcomes_summary() -> Dict[str, Any]:
    with _LOCK:
        records, cal_hist = _load_store_unlocked()
    return _compute_stats(records, cal_hist)


def get_calibrated_win_prob(setup_type: str, heuristic_p: float) -> Tuple[float, Dict[str, Any]]:
    """
    Applies Beta-Binomial Bayesian updating (anchored on heuristic prior with PRIOR_WEIGHT)
    against deduplicated resolved outcomes for setup_type. Falls back honestly to the
    uncalibrated prior when fewer than 3 resolved outcomes exist.
    Returns (calibrated_p, meta).
    """
    h_p = max(0.05, min(0.95, float(heuristic_p)))
    prior_a = max(0.5, PRIOR_WEIGHT * h_p)
    prior_b = max(0.5, PRIOR_WEIGHT * (1.0 - h_p))

    with _LOCK:
        records = _load_records_unlocked()
    seen = set()
    resolved: List[Dict[str, Any]] = []
    for r in records:
        if r.get("setupType") != setup_type:
            continue
        if r.get("status") not in ("TP1_HIT", "TP2_HIT", "STOP_HIT", "EXPIRED"):
            continue
        rid = str(r.get("id") or f"{r.get('ticker','')}|{r.get('date','')}|{r.get('direction','')}")
        if rid in seen:
            continue
        seen.add(rid)
        resolved.append(r)

    n = len(resolved)
    if n < 3:
        return h_p, {
            "calibrated": False,
            "calibrationStatus": "UNCALIBRATED_PRIOR",
            "isMeasuredProbability": False,
            "empiricalSamples": n,
            "empiricalWinRatePct": None,
            "priorMeanPct": round(h_p * 100.0, 1),
            "credibleInterval95": None,
            "note": f"Insufficient resolved samples ({n}/3 minimum). Showing uncalibrated heuristic prior.",
        }

    wins = sum(
        1 for r in resolved
        if _safe_float(r.get("realizedReturnPct"), 0.0) > 0.0 or r.get("status") in ("TP1_HIT", "TP2_HIT")
    )
    losses = n - wins
    post = dqm.bayesian_win_rate_update(wins=wins, losses=losses, prior_alpha=prior_a, prior_beta=prior_b)
    emp_rate = wins / n
    blended = max(0.32, min(0.68, float(post["posteriorMean"])))
    wilson = dqm.wilson_confidence_interval(wins, n)
    return blended, {
        "calibrated": True,
        "calibrationStatus": "BAYESIAN_SHRUNK",
        "isMeasuredProbability": True,
        "empiricalSamples": n,
        "empiricalWins": wins,
        "empiricalLosses": losses,
        "empiricalWinRatePct": round(emp_rate * 100.0, 1),
        "priorMeanPct": round(post["priorMean"] * 100.0, 1),
        "posteriorMeanPct": round(post["posteriorMean"] * 100.0, 1),
        "credibleInterval95": post["credibleInterval95"],
        "wilson95": [wilson["ciLow"], wilson["ciHigh"]],
        "note": f"Beta-Binomial posterior (prior weight {PRIOR_WEIGHT:.0f}) over {n} deduplicated outcomes.",
    }


if __name__ == "__main__":
    print(json.dumps(get_outcomes_summary(), indent=2))

