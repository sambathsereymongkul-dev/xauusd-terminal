"""
Monte Carlo trade-sequence randomization, Risk of Ruin, and Zero-Edge Null test.
"""

from __future__ import annotations

from typing import Any, Dict, List

import numpy as np


def _simulate_bootstrap(
    pnls: np.ndarray,
    initial_balance: float,
    simulations: int,
    ruin_drawdown_pct: float,
    rng: np.random.Generator,
) -> Dict[str, Any]:
    n_trades = len(pnls)
    final_equities = np.empty(simulations, dtype=float)
    max_drawdowns_pct = np.empty(simulations, dtype=float)
    ruin_hits = 0

    for s in range(simulations):
        sampled = rng.choice(pnls, size=n_trades, replace=True)
        eq_curve = initial_balance + np.cumsum(sampled)
        eq_with_start = np.concatenate(([initial_balance], eq_curve))
        peaks = np.maximum.accumulate(eq_with_start)
        dds = np.where(peaks > 0, (peaks - eq_with_start) / peaks * 100.0, 0.0)
        max_dd = float(np.max(dds))
        max_drawdowns_pct[s] = max_dd
        final_equities[s] = float(eq_curve[-1])
        if max_dd >= ruin_drawdown_pct or np.min(eq_curve) <= initial_balance * (1.0 - ruin_drawdown_pct / 100.0):
            ruin_hits += 1

    return {
        "finalEquities": final_equities,
        "maxDrawdownsPct": max_drawdowns_pct,
        "ruinHits": ruin_hits,
    }


def run_monte_carlo(
    trades: List[Dict[str, Any]],
    initial_balance: float = 10000.0,
    simulations: int = 1000,
    ruin_drawdown_pct: float = 25.0,
    seed: int = 42,
) -> Dict[str, Any]:
    """
    Randomize trade sequence >= 1,000 times (empirical bootstrap) AND run a
    zero-edge null simulation (mean-centered R/P&L) to show how likely the
    observed profit is under zero edge.
    """
    if not trades:
        return {
            "ok": False,
            "error": "No trades available for Monte Carlo simulation.",
        }

    simulations = max(1000, int(simulations))
    pnls = np.array([float(t["netPnl"]) for t in trades], dtype=float)
    observed_profit = float(np.sum(pnls))
    rng = np.random.default_rng(seed)

    emp = _simulate_bootstrap(pnls, initial_balance, simulations, ruin_drawdown_pct, rng)
    fe = emp["finalEquities"]
    dd = emp["maxDrawdownsPct"]

    # Zero-edge null: subtract mean R (and mean P&L) so expected return per trade is 0
    r_vals = np.array([float(t.get("rMultiple", 0.0)) for t in trades], dtype=float)
    mean_r = float(np.mean(r_vals))
    centered_pnls = np.array(
        [
            (float(t.get("rMultiple", 0.0)) - mean_r) * (float(t["netPnl"]) / float(t["rMultiple"]))
            if abs(float(t.get("rMultiple", 0.0))) > 1e-9
            else float(t["netPnl"]) - float(np.mean(pnls))
            for t in trades
        ],
        dtype=float,
    )
    centered_pnls = centered_pnls - np.mean(centered_pnls)
    null_sim = _simulate_bootstrap(centered_pnls, initial_balance, simulations, ruin_drawdown_pct, rng)
    null_profits = null_sim["finalEquities"] - initial_balance
    prob_ge_observed = float(np.mean(null_profits >= observed_profit) * 100.0)

    return {
        "ok": True,
        "simulations": simulations,
        "tradesPerSim": len(pnls),
        "note": "Empirical bootstrap resamples the same observed trades and therefore assumes the historical edge is real.",
        "assumptions": {
            "method": "Empirical P&L Bootstrap (with replacement)",
            "initialBalance": initial_balance,
            "ruinThresholdDrawdownPct": ruin_drawdown_pct,
        },
        "finalEquity": {
            "p5": round(float(np.percentile(fe, 5)), 2),
            "median": round(float(np.percentile(fe, 50)), 2),
            "p95": round(float(np.percentile(fe, 95)), 2),
            "mean": round(float(np.mean(fe)), 2),
        },
        "maxDrawdownPct": {
            "median": round(float(np.percentile(dd, 50)), 2),
            "p95": round(float(np.percentile(dd, 95)), 2),
            "p99": round(float(np.percentile(dd, 99)), 2),
            "worst": round(float(np.max(dd)), 2),
        },
        "riskOfRuinPct": round((emp["ruinHits"] / simulations) * 100.0, 2),
        "probProfitablePct": round(float(np.mean(fe > initial_balance) * 100.0), 2),
        "zeroEdgeNull": {
            "note": "Mean-R subtracted (zero-edge null): shows how likely the observed profit is by chance under no edge.",
            "observedProfit": round(observed_profit, 2),
            "probObservedProfitOrBetterPct": round(prob_ge_observed, 2),
            "p95NullProfit": round(float(np.percentile(null_profits, 95)), 2),
            "p95NullDrawdownPct": round(float(np.percentile(null_sim["maxDrawdownsPct"], 95)), 2),
        },
    }
