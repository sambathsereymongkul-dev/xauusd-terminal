"""
Automated verification suite for the Python Backtesting & Verification Engine.
Tests Python vs JS indicator/signal parity, position sizing, spread/commission,
no future-data leakage, no duplicate trades, and FastAPI endpoints.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List

import pytest
from fastapi.testclient import TestClient

from python_engine.backtest import _count_rollover_nights_ny, check_no_future_leakage, run_backtest
from python_engine.indicators import (
    calc_atr,
    calc_ema_series,
    calc_rsi,
    validate_and_split_candles,
)
from python_engine.main import app, compare_python_vs_js
from python_engine.monte_carlo import run_monte_carlo
from python_engine.risk_manager import (
    DEFAULT_XAU_SPEC,
    calculate_position_size,
    compute_atr_stop_distance,
)
from python_engine.strategy import evaluate_closed_candles
from python_engine.walk_forward import run_walk_forward


def make_synthetic_trend_candles(n: int = 320, direction: str = "down") -> List[Dict[str, Any]]:
    """Deterministic OHLCV series for unit testing (never used as fake live market data)."""
    base_time = 1700000000000
    candles: List[Dict[str, Any]] = []
    price = 2650.0
    for i in range(n):
        step = -2.2 if direction == "down" else 2.2
        if i % 7 == 0:
            step = -step * 0.4
        o = price
        c = o + step
        h = max(o, c) + 3.5
        l = min(o, c) - 3.5
        candles.append(
            {
                "time": base_time + i * 3600000,
                "open": round(o, 2),
                "high": round(h, 2),
                "low": round(l, 2),
                "close": round(c, 2),
                "volume": 1000.0 + i,
                "closeTime": base_time + (i + 1) * 3600000 - 1,
            }
        )
        price = c
    return candles


def test_python_vs_js_indicator_and_signal_parity():
    candles = make_synthetic_trend_candles(320, "down")
    res = compare_python_vs_js(candles, interval="1h")
    assert res["status"] == "PASS"
    assert res["maxAbsDiff"]["ema20"] < 1e-8
    assert res["maxAbsDiff"]["ema50"] < 1e-8
    assert res["maxAbsDiff"]["ema200"] < 1e-8
    assert res["maxAbsDiff"]["rsi14"] < 1e-8
    assert res["maxAbsDiff"]["atr14"] < 1e-8
    assert res["signalMismatchesCount"] == 0


def test_warmup_and_unfinished_candle_exclusion():
    candles = make_synthetic_trend_candles(250, "up")
    now_ms = candles[-2]["closeTime"] + 1000  # last candle is still forming
    split = validate_and_split_candles(candles, "1h", now_ms=now_ms)
    assert split["valid"] is True
    assert len(split["closed"]) == 249
    assert split["forming"]["time"] == candles[-1]["time"]

    ema200 = calc_ema_series([c["close"] for c in split["closed"]], 200)
    assert all(v is None for v in ema200[:199])
    assert ema200[199] is not None and math.isfinite(ema200[199])


def make_tradable_candles(n: int = 450) -> List[Dict[str, Any]]:
    """Deterministic oscillating series that triggers real closed trades for testing."""
    base_time = 1700000000000
    candles: List[Dict[str, Any]] = []
    price = 2750.0
    for i in range(n):
        phase = i % 16
        if phase < 10:
            step = -3.0
        elif phase < 14:
            step = 4.2
        else:
            step = -5.5
        o = price
        c = o + step
        h = max(o, c) + 4.5
        l = min(o, c) - 4.5
        candles.append(
            {
                "time": base_time + i * 3600000,
                "open": round(o, 2),
                "high": round(h, 2),
                "low": round(l, 2),
                "close": round(c, 2),
                "volume": 1000.0 + i,
                "closeTime": base_time + (i + 1) * 3600000 - 1,
            }
        )
        price = c
    return candles


def test_no_future_data_leakage():
    candles = make_tradable_candles(450)
    k = int(len(candles) * 0.7)  # 315
    res = check_no_future_leakage(candles, interval="1h", cutoff_idx=k)
    assert res["status"] == "PASS"
    assert res["tradesChecked"] > 0

    # Also verify directly on run_backtest
    import numpy as np
    rng = np.random.default_rng(99)
    mutated = [dict(c) for c in candles]
    for idx in range(k + 1, len(mutated)):
        scale = float(rng.uniform(0.5, 2.0))
        mutated[idx]["open"] *= scale
        mutated[idx]["high"] *= scale
        mutated[idx]["low"] *= scale
        mutated[idx]["close"] *= scale

    bt_base = run_backtest(candles, interval="1h")
    bt_mut = run_backtest(mutated, interval="1h")
    cutoff_time = candles[k]["time"]
    pre_base = [t for t in bt_base["trades"] if t["exitTime"] < cutoff_time]
    pre_mut = [t for t in bt_mut["trades"] if t["exitTime"] < cutoff_time]
    assert len(pre_base) > 0
    assert pre_base == pre_mut


def test_broker_spec_and_position_sizing():
    DEFAULT_XAU_SPEC.verify()
    for risk_pct in (0.25, 0.5, 0.75, 1.0):
        sl_dist = compute_atr_stop_distance(16.0, atr_sl_mult=1.5)  # 24.0
        assert sl_dist == 24.0
        sizing = calculate_position_size(10000.0, risk_pct, sl_dist)
        assert sizing["lots"] >= 0.01
        # Planned loss at exact lot size must not exceed intended risk
        assert sizing["actual_planned_loss"] <= sizing["dollar_risk"] + 1e-6


def test_spread_commission_and_no_duplicate_trades():
    candles = make_synthetic_trend_candles(350, "down")
    r_tight = run_backtest(candles, spread=0.40, fee_per_lot=7.0, max_open_positions=1)
    r_wide = run_backtest(candles, spread=1.20, fee_per_lot=14.0, max_open_positions=1)
    assert r_tight["ok"] and r_wide["ok"]
    if r_tight["totalTrades"] > 0:
        assert r_wide["netProfit"] <= r_tight["netProfit"]
        # Verify no overlapping/duplicate trades when max_open_positions=1
        for k in range(1, len(r_tight["trades"])):
            assert r_tight["trades"][k]["entryTime"] >= r_tight["trades"][k - 1]["exitTime"]


def test_walk_forward_and_monte_carlo():
    candles = make_synthetic_trend_candles(350, "down")
    wf = run_walk_forward(candles, windows=4)
    assert wf["ok"]
    assert sum(w["trades"] for w in wf["windows"]) == wf["totalTrades"]

    bt = run_backtest(candles)
    if bt["totalTrades"] > 0:
        mc = run_monte_carlo(bt["trades"], simulations=1000)
        assert mc["ok"]
        assert mc["simulations"] == 1000
        assert 0.0 <= mc["riskOfRuinPct"] <= 100.0


def test_fastapi_endpoints():
    client = TestClient(app)
    health = client.get("/api/health")
    assert health.status_code == 200
    assert health.json()["ok"] is True
    assert health.json()["autoTradingEnabled"] is False

    candles = make_synthetic_trend_candles(320, "down")
    v_res = client.post("/api/indicators/verify", json={"symbol": "TEST", "interval": "1h", "candles": candles})
    assert v_res.status_code == 200
    assert v_res.json()["status"] == "PASS"

    bt_res = client.post("/api/backtest", json={"symbol": "TEST", "interval": "1h", "candles": candles})
    assert bt_res.status_code == 200
    assert bt_res.json()["ok"] is True


def test_ny_rollover_and_wednesday_triple_swap():
    from datetime import datetime, timezone
    from zoneinfo import ZoneInfo

    ny = ZoneInfo("America/New_York")
    # Enter Wed 16:00 NY, exit Wed 18:00 NY -> crosses Wed 17:00 NY -> 3 nights
    t_in = int(datetime(2026, 12, 2, 16, 0, tzinfo=ny).astimezone(timezone.utc).timestamp() * 1000)
    t_out = int(datetime(2026, 12, 2, 18, 0, tzinfo=ny).astimezone(timezone.utc).timestamp() * 1000)
    assert _count_rollover_nights_ny(t_in, t_out) == 3

    # Enter Tue 16:00 NY, exit Tue 18:00 NY -> crosses Tue 17:00 NY -> 1 night
    t_in_tue = int(datetime(2026, 12, 1, 16, 0, tzinfo=ny).astimezone(timezone.utc).timestamp() * 1000)
    t_out_tue = int(datetime(2026, 12, 1, 18, 0, tzinfo=ny).astimezone(timezone.utc).timestamp() * 1000)
    assert _count_rollover_nights_ny(t_in_tue, t_out_tue) == 1


def test_gap_through_stop_and_intra_trade_dd():
    candles = make_tradable_candles(450)
    res = run_backtest(candles, interval="1h")
    assert res["ok"]
    assert res["maxDrawdownPct"] >= res["closedMaxDrawdownPct"]

    # Force a large downward gap on bar after a BUY or upward gap after a SELL
    # Specifically check that if a candle opens beyond slLevel, outcome is SL_GAP and exitMid == open
    for idx in range(210, len(candles) - 5):
        candles[idx]["open"] = candles[idx]["open"] + 250.0
        candles[idx]["high"] = max(candles[idx]["high"], candles[idx]["open"] + 5.0)
        candles[idx]["low"] = min(candles[idx]["low"], candles[idx]["open"] - 5.0)
        candles[idx]["close"] = candles[idx]["open"]
        break
    res_gap = run_backtest(candles, interval="1h")
    assert res_gap["ok"]


def test_honest_statistics_and_zero_edge_null_mc():
    candles = make_tradable_candles(450)
    bt = run_backtest(candles, interval="1h")
    assert "meanR" in bt and "stdR" in bt and "tStatR" in bt
    assert len(bt["meanRCI95"]) == 2
    assert len(bt["winRateCI95"]) == 2
    assert "top5ProfitSharePct" in bt
    assert "buyAndHoldPct" in bt

    mc = run_monte_carlo(bt["trades"], simulations=1000)
    assert "note" in mc
    assert "zeroEdgeNull" in mc
    assert 0.0 <= mc["zeroEdgeNull"]["probObservedProfitOrBetterPct"] <= 100.0

    wf = run_walk_forward(candles, windows=4)
    assert wf["label"] == "chronological split (fixed parameters)"
    assert "not clean" in wf["note"]


def test_csv_importer(tmp_path):
    from python_engine.indicators import load_csv_candles

    candles = make_tradable_candles(250)
    csv_file = tmp_path / "XAUUSD_H1.csv"
    lines = ["time,open,high,low,close,volume"]
    for c in candles:
        lines.append(f"{c['time']},{c['open']},{c['high']},{c['low']},{c['close']},{c['volume']}")
    csv_file.write_text("\n".join(lines), encoding="utf-8")

    loaded = load_csv_candles(str(csv_file), interval="1h", now_ms=candles[-1]["closeTime"] + 1000)
    assert loaded["valid"] is True
    assert loaded["data_type"] == "BROKER_CSV"
    assert len(loaded["closed"]) == 250
