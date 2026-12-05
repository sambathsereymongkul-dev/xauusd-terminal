"""
Trade statistics, confidence intervals, equity curve, drawdown series,
and market regime analysis.
"""

from __future__ import annotations

import math
from typing import Any, Dict, List

import numpy as np


def wilson_ci_95(wins: int, total: int) -> List[float]:
    """Wilson score 95% confidence interval for win rate (in %)."""
    if total <= 0:
        return [0.0, 0.0]
    z = 1.959963984540054
    p = wins / total
    denom = 1.0 + (z * z) / total
    center = (p + (z * z) / (2.0 * total)) / denom
    half = (z * math.sqrt((p * (1.0 - p) + (z * z) / (4.0 * total)) / total)) / denom
    return [round(max(0.0, (center - half) * 100.0), 2), round(min(100.0, (center + half) * 100.0), 2)]


def bootstrap_mean_r_ci_95(r_values: List[float], n_boot: int = 2000, seed: int = 42) -> List[float]:
    """95% bootstrap confidence interval for mean R."""
    if not r_values:
        return [0.0, 0.0]
    arr = np.array(r_values, dtype=float)
    rng = np.random.default_rng(seed)
    idx = rng.integers(0, len(arr), size=(n_boot, len(arr)))
    means = np.mean(arr[idx], axis=1)
    return [round(float(np.percentile(means, 2.5)), 3), round(float(np.percentile(means, 97.5)), 3)]


def compute_backtest_statistics(
    trades: List[Dict[str, Any]],
    initial_balance: float = 10000.0,
) -> Dict[str, Any]:
    total_trades = len(trades)
    wins = [t for t in trades if t["netPnl"] > 0]
    losses = [t for t in trades if t["netPnl"] <= 0]

    gross_win = sum(t["netPnl"] for t in wins)
    gross_loss = abs(sum(t["netPnl"] for t in losses))
    net_profit = sum(t["netPnl"] for t in trades)
    final_equity = initial_balance + net_profit

    win_rate = (len(wins) / total_trades * 100.0) if total_trades > 0 else 0.0
    win_rate_ci95 = wilson_ci_95(len(wins), total_trades)
    profit_factor = (gross_win / gross_loss) if gross_loss > 0 else (999.0 if gross_win > 0 else 0.0)
    expectancy = (net_profit / total_trades) if total_trades > 0 else 0.0

    r_vals = [float(t["rMultiple"]) for t in trades]
    mean_r = (sum(r_vals) / total_trades) if total_trades > 0 else 0.0
    std_r = float(np.std(r_vals, ddof=1)) if total_trades > 1 else 0.0
    t_stat_r = (mean_r / (std_r / math.sqrt(total_trades))) if (total_trades > 1 and std_r > 0) else 0.0
    mean_r_ci95 = bootstrap_mean_r_ci_95(r_vals)

    top5_sum = sum(sorted((float(t["netPnl"]) for t in trades), reverse=True)[:5])
    top5_profit_share_pct = round((top5_sum / net_profit) * 100.0, 2) if net_profit > 0 else 0.0

    avg_hold_hours = (
        sum((t["exitTime"] - t["entryTime"]) / 3600000.0 for t in trades) / total_trades
        if total_trades > 0
        else 0.0
    )

    equity = initial_balance
    peak = initial_balance
    max_dd_usd = 0.0
    max_dd_pct = 0.0
    max_consec_losses = 0
    cur_consec_losses = 0
    equity_curve: List[Dict[str, Any]] = []
    drawdown_series: List[Dict[str, Any]] = []

    for idx, t in enumerate(trades):
        equity += t["netPnl"]
        if equity > peak:
            peak = equity
        dd_usd = peak - equity
        dd_pct = (dd_usd / peak * 100.0) if peak > 0 else 0.0
        if dd_usd > max_dd_usd:
            max_dd_usd = dd_usd
        if dd_pct > max_dd_pct:
            max_dd_pct = dd_pct

        if t["netPnl"] <= 0:
            cur_consec_losses += 1
            if cur_consec_losses > max_consec_losses:
                max_consec_losses = cur_consec_losses
        else:
            cur_consec_losses = 0

        equity_curve.append({"trade": idx + 1, "time": t["exitTime"], "equity": round(equity, 2)})
        drawdown_series.append({"trade": idx + 1, "time": t["exitTime"], "ddPct": round(dd_pct, 2)})

    long_trades = [t for t in trades if t["dir"] == "BUY"]
    short_trades = [t for t in trades if t["dir"] == "SELL"]

    return {
        "totalTrades": total_trades,
        "winningTrades": len(wins),
        "losingTrades": len(losses),
        "winRate": round(win_rate, 2),
        "winRateCI95": win_rate_ci95,
        "netProfit": round(net_profit, 2),
        "finalEquity": round(final_equity, 2),
        "profitFactor": round(profit_factor, 2),
        "avgR": round(mean_r, 3),
        "meanR": round(mean_r, 3),
        "stdR": round(std_r, 3),
        "tStatR": round(t_stat_r, 3),
        "meanRCI95": mean_r_ci95,
        "top5ProfitSharePct": top5_profit_share_pct,
        "expectancy": round(expectancy, 2),
        "maxDrawdownUsd": round(max_dd_usd, 2),
        "maxDrawdownPct": round(max_dd_pct, 2),
        "maxConsecutiveLosses": max_consec_losses,
        "avgHoldingHours": round(avg_hold_hours, 2),
        "longStats": {
            "total": len(long_trades),
            "wins": sum(1 for t in long_trades if t["netPnl"] > 0),
            "netPnl": round(sum(t["netPnl"] for t in long_trades), 2),
        },
        "shortStats": {
            "total": len(short_trades),
            "wins": sum(1 for t in short_trades if t["netPnl"] > 0),
            "netPnl": round(sum(t["netPnl"] for t in short_trades), 2),
        },
        "equityCurve": equity_curve,
        "drawdownSeries": drawdown_series,
    }


def analyze_market_regimes(trades: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Summarize performance by mutually exclusive trend regime and causal volatility regime."""
    trend_buckets: Dict[str, List[Dict[str, Any]]] = {"BULLISH": [], "BEARISH": [], "SIDEWAYS": []}
    vol_buckets: Dict[str, List[Dict[str, Any]]] = {"HIGH_VOL": [], "LOW_VOL": []}

    for t in trades:
        reg = t.get("regime", "SIDEWAYS")
        trend_buckets.setdefault(reg, []).append(t)
        vreg = t.get("volRegime", "HIGH_VOL")
        vol_buckets.setdefault(vreg, []).append(t)

    def summarize(bucket: List[Dict[str, Any]]) -> Dict[str, Any]:
        s = compute_backtest_statistics(bucket, initial_balance=10000.0)
        return {
            "trades": s["totalTrades"],
            "winRate": s["winRate"],
            "profitFactor": s["profitFactor"],
            "netProfit": s["netProfit"],
        }

    return {
        "trend": {k: summarize(v) for k, v in trend_buckets.items()},
        "volatility": {k: summarize(v) for k, v in vol_buckets.items()},
    }
