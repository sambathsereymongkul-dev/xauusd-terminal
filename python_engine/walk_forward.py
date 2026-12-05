"""
Chronological Walk-Forward & Out-of-Sample validation without future optimization.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List

from .backtest import run_backtest
from .statistics import compute_backtest_statistics


def run_walk_forward(
    candles: List[Dict[str, Any]],
    interval: str = "1h",
    windows: int = 4,
    in_sample_ratio: float = 0.70,
    initial_balance: float = 10000.0,
    risk_pct: float = 1.0,
    atr_sl_mult: float = 1.5,
    rr_ratio: float = 2.5,
    spread: float = 0.40,
    fee_per_lot: float = 7.0,
) -> Dict[str, Any]:
    """
    Runs continuous baseline backtest and partitions trades strictly by entryIdx
    into In-Sample vs Out-of-Sample AND N chronological walk-forward windows
    so trades and P&L reconcile 100% with the continuous run.
    """
    base = run_backtest(
        candles,
        interval=interval,
        initial_balance=initial_balance,
        risk_pct=risk_pct,
        atr_sl_mult=atr_sl_mult,
        rr_ratio=rr_ratio,
        spread=spread,
        fee_per_lot=fee_per_lot,
    )
    if not base.get("ok"):
        return base

    start_idx = 205
    eval_bars = max(1, len(candles) - 1 - start_idx)
    oos_start = start_idx + int(eval_bars * in_sample_ratio)

    is_trades = [t for t in base["trades"] if t["entryIdx"] < oos_start]
    oos_trades = [t for t in base["trades"] if t["entryIdx"] >= oos_start]

    is_stats = compute_backtest_statistics(is_trades, initial_balance=initial_balance)
    oos_stats = compute_backtest_statistics(oos_trades, initial_balance=initial_balance)

    win_size = max(1, eval_bars // windows)
    wf_windows: List[Dict[str, Any]] = []
    for w in range(windows):
        w_start = start_idx + w * win_size
        w_end = (len(candles) - 1) if w == windows - 1 else (start_idx + (w + 1) * win_size - 1)
        w_trades = [t for t in base["trades"] if w_start <= t["entryIdx"] <= w_end]
        w_stats = compute_backtest_statistics(w_trades, initial_balance=initial_balance)
        wf_windows.append(
            {
                "window": w + 1,
                "startDate": datetime.fromtimestamp(candles[w_start]["time"] / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d"),
                "endDate": datetime.fromtimestamp(candles[w_end]["time"] / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d"),
                "trades": w_stats["totalTrades"],
                "winRate": w_stats["winRate"],
                "profitFactor": w_stats["profitFactor"],
                "netProfit": w_stats["netProfit"],
            }
        )

    return {
        "ok": True,
        "label": "chronological split (fixed parameters)",
        "note": "Parameters (1.5x ATR, 2.5R) were chosen after seeing the data, so the out-of-sample split is not clean.",
        "totalTrades": base["totalTrades"],
        "netProfit": base["netProfit"],
        "inSample": {
            "ratio": in_sample_ratio,
            "trades": is_stats["totalTrades"],
            "winRate": is_stats["winRate"],
            "profitFactor": is_stats["profitFactor"],
            "netProfit": is_stats["netProfit"],
        },
        "outOfSample": {
            "ratio": round(1.0 - in_sample_ratio, 2),
            "startDate": datetime.fromtimestamp(candles[oos_start]["time"] / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d"),
            "trades": oos_stats["totalTrades"],
            "winRate": oos_stats["winRate"],
            "profitFactor": oos_stats["profitFactor"],
            "netProfit": oos_stats["netProfit"],
        },
        "windows": wf_windows,
    }
