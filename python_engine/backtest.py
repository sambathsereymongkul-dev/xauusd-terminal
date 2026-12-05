"""
Independent Python Backtesting Engine:
1. Realistic Bid/Ask + Commission + Slippage + Swap + RiskGuardrails simulator.
2. Independent Backtesting.py library verification runner.
"""

from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
from backtesting import Backtest, Strategy

from .indicators import calc_atr_series, calc_ema_series, calc_rsi_series
from .risk_manager import (
    DEFAULT_XAU_SPEC,
    BrokerSpec,
    calculate_position_size,
    compute_atr_stop_distance,
)
from .statistics import analyze_market_regimes, compute_backtest_statistics
from .strategy import evaluate_closed_candles


NY_TZ = ZoneInfo("America/New_York")


def _count_rollover_nights_ny(
    entry_ms: int,
    exit_ms: int,
    rollover_hour_ny: int = 17,
    triple_swap_weekday: int = 2,
) -> int:
    """
    Count swap rollover nights using 17:00 America/New_York rollover,
    applying triple swap (3 nights) on Wednesday nights (weekday=2).
    """
    if exit_ms <= entry_ms:
        return 0
    entry_ny = datetime.fromtimestamp(entry_ms / 1000.0, tz=timezone.utc).astimezone(NY_TZ)
    exit_ny = datetime.fromtimestamp(exit_ms / 1000.0, tz=timezone.utc).astimezone(NY_TZ)
    entry_roll_date = (entry_ny - timedelta(hours=rollover_hour_ny)).date()
    exit_roll_date = (exit_ny - timedelta(hours=rollover_hour_ny)).date()

    nights = 0
    cur = entry_roll_date + timedelta(days=1)
    while cur <= exit_roll_date:
        nights += 3 if cur.weekday() == triple_swap_weekday else 1
        cur += timedelta(days=1)
    return nights


def run_backtest(
    candles: List[Dict[str, Any]],
    interval: str = "1h",
    initial_balance: float = 10000.0,
    risk_pct: float = 1.0,
    atr_sl_mult: Optional[float] = 1.5,
    fixed_sl_dist: float = 10.0,
    rr_ratio: float = 2.5,
    spread: float = 0.40,
    slippage: float = 0.0,
    fee_per_lot: float = 7.0,
    swap_long_night: float = -8.0,
    swap_short_night: float = -4.0,
    rollover_hour_ny: int = 17,
    triple_swap_weekday: int = 2,
    max_open_positions: int = 1,
    daily_loss_limit_pct: Optional[float] = 3.0,
    ema_fast: int = 20,
    ema_mid: int = 50,
    ema_slow: int = 200,
    spec: BrokerSpec = DEFAULT_XAU_SPEC,
) -> Dict[str, Any]:
    """
    Run deterministic, non-repainting backtest using strictly closed candles.
    Evaluates signal on closed candles [0..i], enters on bar[i+1] open.
    """
    min_bars = max(220, ema_slow + 15)
    if not candles or len(candles) < min_bars:
        return {
            "ok": False,
            "error": f"Insufficient historical candles ({len(candles) if candles else 0} < {min_bars}).",
        }

    spec.verify()
    equity = float(initial_balance)
    peak_equity = float(initial_balance)
    intra_max_dd_usd = 0.0
    intra_max_dd_pct = 0.0
    open_positions: List[Dict[str, Any]] = []
    closed_trades: List[Dict[str, Any]] = []

    cur_day: Optional[str] = None
    day_start_equity = equity
    daily_halted = False
    skipped_daily = 0
    skipped_max_pos = 0
    hist_atrs: List[float] = []

    start_idx = max(205, ema_slow + 5)

    def close_pos(pos: Dict[str, Any], exit_bar: Dict[str, Any], exit_mid: float, outcome: str) -> None:
        nonlocal equity, daily_halted, peak_equity, intra_max_dd_usd, intra_max_dd_pct
        exit_fill = (
            exit_mid - spread / 2.0 - slippage
            if pos["dir"] == "BUY"
            else exit_mid + spread / 2.0 + slippage
        )
        gross_per_oz = (exit_fill - pos["entryFill"]) if pos["dir"] == "BUY" else (pos["entryFill"] - exit_fill)
        gross_pnl = gross_per_oz * pos["lots"] * spec.contract_size
        commission = pos["lots"] * fee_per_lot
        nights = _count_rollover_nights_ny(
            pos["entryTime"],
            int(exit_bar["time"]),
            rollover_hour_ny=rollover_hour_ny,
            triple_swap_weekday=triple_swap_weekday,
        )
        swap_rate = swap_long_night if pos["dir"] == "BUY" else swap_short_night
        swap = nights * pos["lots"] * swap_rate
        net_pnl = gross_pnl - commission + swap
        r_mult = net_pnl / pos["dollarRisk"] if pos["dollarRisk"] > 0 else 0.0

        equity += net_pnl
        if equity > peak_equity:
            peak_equity = equity
        dd_usd = peak_equity - equity
        dd_pct = (dd_usd / peak_equity * 100.0) if peak_equity > 0 else 0.0
        if dd_usd > intra_max_dd_usd:
            intra_max_dd_usd = dd_usd
        if dd_pct > intra_max_dd_pct:
            intra_max_dd_pct = dd_pct
        exit_day = datetime.fromtimestamp(int(exit_bar["time"]) / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")
        if exit_day == cur_day and daily_loss_limit_pct is not None:
            day_dd_pct = ((day_start_equity - equity) / day_start_equity) * 100.0 if day_start_equity > 0 else 0.0
            if day_dd_pct >= daily_loss_limit_pct:
                daily_halted = True

        closed_trades.append(
            {
                "id": len(closed_trades) + 1,
                "dir": pos["dir"],
                "entryTime": pos["entryTime"],
                "exitTime": int(exit_bar["time"]),
                "entryMid": round(pos["entryMid"], 2),
                "entryFill": round(pos["entryFill"], 2),
                "exitMid": round(exit_mid, 2),
                "exitFill": round(exit_fill, 2),
                "slLevel": round(pos["slLevel"], 2),
                "tpLevel": round(pos["tpLevel"], 2),
                "slDist": round(pos["slDist"], 2),
                "tpDist": round(pos["tpDist"], 2),
                "lots": pos["lots"],
                "commission": round(commission, 2),
                "swap": round(swap, 2),
                "netPnl": round(net_pnl, 2),
                "rMultiple": round(r_mult, 3),
                "outcome": outcome,
                "regime": pos["regime"],
                "volRegime": pos["volRegime"],
                "entryIdx": pos["entryIdx"],
            }
        )

    for i in range(start_idx, len(candles) - 1):
        bar = candles[i]
        day_key = datetime.fromtimestamp(int(bar["time"]) / 1000.0, tz=timezone.utc).strftime("%Y-%m-%d")
        if day_key != cur_day:
            cur_day = day_key
            day_start_equity = equity
            daily_halted = False

        # 1. Check exits on open positions (with gap-through-stop fills at bar open)
        for p_idx in range(len(open_positions) - 1, -1, -1):
            pos = open_positions[p_idx]
            if i < pos["entryIdx"]:
                continue
            eff_open = (float(bar["open"]) - spread / 2.0) if pos["dir"] == "BUY" else (float(bar["open"]) + spread / 2.0)
            eff_low = (float(bar["low"]) - spread / 2.0) if pos["dir"] == "BUY" else (float(bar["low"]) + spread / 2.0)
            eff_high = (float(bar["high"]) - spread / 2.0) if pos["dir"] == "BUY" else (float(bar["high"]) + spread / 2.0)

            if pos["dir"] == "BUY":
                if eff_open <= pos["slLevel"]:
                    close_pos(pos, bar, float(bar["open"]), "SL_GAP")
                    open_positions.pop(p_idx)
                elif eff_low <= pos["slLevel"]:
                    close_pos(pos, bar, pos["slLevel"] + spread / 2.0, "SL")
                    open_positions.pop(p_idx)
                elif eff_high >= pos["tpLevel"]:
                    close_pos(pos, bar, pos["tpLevel"] + spread / 2.0, "TP")
                    open_positions.pop(p_idx)
            else:
                if eff_open >= pos["slLevel"]:
                    close_pos(pos, bar, float(bar["open"]), "SL_GAP")
                    open_positions.pop(p_idx)
                elif eff_high >= pos["slLevel"]:
                    close_pos(pos, bar, pos["slLevel"] - spread / 2.0, "SL")
                    open_positions.pop(p_idx)
                elif eff_low <= pos["tpLevel"]:
                    close_pos(pos, bar, pos["tpLevel"] - spread / 2.0, "TP")
                    open_positions.pop(p_idx)

        # Intra-trade worst-case equity drawdown on still-open positions
        if open_positions:
            worst_unrealized = 0.0
            for pos in open_positions:
                if i < pos["entryIdx"]:
                    continue
                if pos["dir"] == "BUY":
                    worst_fill = float(bar["low"]) - spread / 2.0
                    worst_unrealized += (worst_fill - pos["entryFill"]) * pos["lots"] * spec.contract_size
                else:
                    worst_fill = float(bar["high"]) + spread / 2.0
                    worst_unrealized += (pos["entryFill"] - worst_fill) * pos["lots"] * spec.contract_size
            intra_eq = equity + worst_unrealized
            intra_dd_usd = peak_equity - intra_eq
            intra_dd_pct = (intra_dd_usd / peak_equity * 100.0) if peak_equity > 0 else 0.0
            if intra_dd_usd > intra_max_dd_usd:
                intra_max_dd_usd = intra_dd_usd
            if intra_dd_pct > intra_max_dd_pct:
                intra_max_dd_pct = intra_dd_pct

        if i >= len(candles) - 2:
            continue

        # 2. Evaluate signal strictly on closed slice [0..i]
        ev = evaluate_closed_candles(
            candles[: i + 1],
            interval=interval,
            ema_fast=ema_fast,
            ema_mid=ema_mid,
            ema_slow=ema_slow,
        )
        if ev.get("valid") and ev.get("atr"):
            hist_atrs.append(float(ev["atr"]))

        if not ev.get("valid") or ev.get("signal") not in ("BUY", "SELL"):
            continue

        if daily_halted:
            skipped_daily += 1
            continue
        if len(open_positions) >= max_open_positions:
            skipped_max_pos += 1
            continue

        entry_bar = candles[i + 1]
        direction = ev["signal"]
        sl_dist = (
            compute_atr_stop_distance(ev["atr"], atr_sl_mult)
            if atr_sl_mult and atr_sl_mult > 0
            else fixed_sl_dist
        )
        tp_dist = sl_dist * rr_ratio

        entry_mid = float(entry_bar["open"])
        entry_fill = (
            entry_mid + spread / 2.0 + slippage
            if direction == "BUY"
            else entry_mid - spread / 2.0 - slippage
        )
        sl_level = (entry_mid - sl_dist) if direction == "BUY" else (entry_mid + sl_dist)
        tp_level = (entry_mid + tp_dist) if direction == "BUY" else (entry_mid - tp_dist)

        sizing = calculate_position_size(equity, risk_pct, sl_dist, spec)
        if sizing["lots"] <= 0:
            continue

        trend_regime = (
            "SIDEWAYS"
            if ev["isSideways"]
            else ("BULLISH" if ev["ema20"] > ev["ema50"] > ev["ema200"] else "BEARISH")
        )
        med_atr = float(np.median(hist_atrs)) if len(hist_atrs) >= 20 else float(ev["atr"])
        vol_regime = "HIGH_VOL" if float(ev["atr"]) >= med_atr else "LOW_VOL"

        open_positions.append(
            {
                "dir": direction,
                "entryTime": int(entry_bar["time"]),
                "entryMid": entry_mid,
                "entryFill": entry_fill,
                "slLevel": sl_level,
                "tpLevel": tp_level,
                "slDist": sl_dist,
                "tpDist": tp_dist,
                "lots": sizing["lots"],
                "dollarRisk": sizing["dollar_risk"],
                "entryIdx": i + 1,
                "regime": trend_regime,
                "volRegime": vol_regime,
            }
        )

    stats = compute_backtest_statistics(closed_trades, initial_balance=initial_balance)
    stats["closedMaxDrawdownUsd"] = stats["maxDrawdownUsd"]
    stats["closedMaxDrawdownPct"] = stats["maxDrawdownPct"]
    stats["maxDrawdownUsd"] = round(max(stats["maxDrawdownUsd"], intra_max_dd_usd), 2)
    stats["maxDrawdownPct"] = round(max(stats["maxDrawdownPct"], intra_max_dd_pct), 2)

    bh_start = float(candles[start_idx]["close"])
    bh_end = float(candles[-1]["close"])
    bh_pct = ((bh_end - bh_start) / bh_start * 100.0) if bh_start > 0 else 0.0
    stats["buyAndHoldPct"] = round(bh_pct, 2)
    stats["buyAndHoldUsd"] = round(initial_balance * (bh_pct / 100.0), 2)

    regimes = analyze_market_regimes(closed_trades)

    return {
        "ok": True,
        "interval": interval,
        "candleCount": len(candles),
        "skippedDailyLimit": skipped_daily,
        "skippedMaxPositions": skipped_max_pos,
        **stats,
        "regimes": regimes,
        "trades": closed_trades,
    }


def run_backtesting_py_verification(
    candles: List[Dict[str, Any]],
    initial_balance: float = 10000.0,
    atr_sl_mult: float = 1.5,
    rr_ratio: float = 2.5,
    commission_pct: float = 0.0001,
) -> Dict[str, Any]:
    """
    Independent verification using Backtesting.py library on the same closed candles.
    """
    df = pd.DataFrame(candles)
    df["Date"] = pd.to_datetime(df["time"], unit="ms", utc=True)
    df = df.set_index("Date")
    bt_df = pd.DataFrame(
        {
            "Open": df["open"].astype(float),
            "High": df["high"].astype(float),
            "Low": df["low"].astype(float),
            "Close": df["close"].astype(float),
            "Volume": df["volume"].astype(float),
        },
        index=df.index,
    )

    closes = [float(c["close"]) for c in candles]
    ema20 = np.array([v if v is not None else np.nan for v in calc_ema_series(closes, 20)], dtype=float)
    ema50 = np.array([v if v is not None else np.nan for v in calc_ema_series(closes, 50)], dtype=float)
    ema200 = np.array([v if v is not None else np.nan for v in calc_ema_series(closes, 200)], dtype=float)
    rsi = np.array([v if v is not None else np.nan for v in calc_rsi_series(closes, 14)], dtype=float)
    atr = np.array([v if v is not None else np.nan for v in calc_atr_series(candles, 14)], dtype=float)

    class XauEmaAtrStrategy(Strategy):
        def init(self):
            self.ema20 = self.I(lambda: ema20, name="EMA20")
            self.ema50 = self.I(lambda: ema50, name="EMA50")
            self.ema200 = self.I(lambda: ema200, name="EMA200")
            self.rsi = self.I(lambda: rsi, name="RSI14")
            self.atr = self.I(lambda: atr, name="ATR14")

        def next(self):
            if self.position:
                return
            e20, e50, e200 = self.ema20[-1], self.ema50[-1], self.ema200[-1]
            r, a = self.rsi[-1], self.atr[-1]
            c, o = self.data.Close[-1], self.data.Open[-1]
            if any(np.isnan(x) for x in (e20, e50, e200, r, a)) or a <= 0:
                return
            if abs(e20 - e50) / a < 0.15:
                return
            sl_d = max(8.0, a * atr_sl_mult)
            tp_d = sl_d * rr_ratio
            if e20 > e50 > e200 and c > e20 and c > o and 50 < r < 70:
                self.buy(sl=c - sl_d, tp=c + tp_d)
            elif e20 < e50 < e200 and c < e20 and c < o and 30 < r < 50:
                self.sell(sl=c + sl_d, tp=c - tp_d)

    bt = Backtest(bt_df, XauEmaAtrStrategy, cash=initial_balance, commission=commission_pct, exclusive_orders=True)
    stats = bt.run()

    return {
        "engine": "Backtesting.py",
        "totalTrades": int(stats["# Trades"]),
        "winRate": round(float(stats["Win Rate [%]"]) if not pd.isna(stats["Win Rate [%]"]) else 0.0, 2),
        "profitFactor": round(float(stats["Profit Factor"]) if not pd.isna(stats["Profit Factor"]) else 0.0, 2),
        "returnPct": round(float(stats["Return [%]"]), 2),
        "maxDrawdownPct": round(abs(float(stats["Max. Drawdown [%]"])), 2),
        "sharpeRatio": round(float(stats["Sharpe Ratio"]) if not pd.isna(stats["Sharpe Ratio"]) else 0.0, 2),
    }


def run_parameter_sensitivity(
    candles: List[Dict[str, Any]],
    interval: str = "1h",
) -> List[Dict[str, Any]]:
    """Test sensitivity across ATR SL mult, R:R ratio, EMA sets, and Risk % without overfitting."""
    configs = [
        {"label": "Baseline (ATR 1.5x, RR 2.5, EMA 20/50/200, Risk 1.0%)", "atr_sl_mult": 1.5, "rr_ratio": 2.5, "ema": (20, 50, 200), "risk_pct": 1.0},
        {"label": "ATR SL 1.25x", "atr_sl_mult": 1.25, "rr_ratio": 2.5, "ema": (20, 50, 200), "risk_pct": 1.0},
        {"label": "ATR SL 2.0x", "atr_sl_mult": 2.0, "rr_ratio": 2.5, "ema": (20, 50, 200), "risk_pct": 1.0},
        {"label": "RR 2.0", "atr_sl_mult": 1.5, "rr_ratio": 2.0, "ema": (20, 50, 200), "risk_pct": 1.0},
        {"label": "RR 3.0", "atr_sl_mult": 1.5, "rr_ratio": 3.0, "ema": (20, 50, 200), "risk_pct": 1.0},
        {"label": "EMA 12/26/200", "atr_sl_mult": 1.5, "rr_ratio": 2.5, "ema": (12, 26, 200), "risk_pct": 1.0},
        {"label": "Risk 0.25%", "atr_sl_mult": 1.5, "rr_ratio": 2.5, "ema": (20, 50, 200), "risk_pct": 0.25},
        {"label": "Risk 0.50%", "atr_sl_mult": 1.5, "rr_ratio": 2.5, "ema": (20, 50, 200), "risk_pct": 0.50},
        {"label": "Risk 0.75%", "atr_sl_mult": 1.5, "rr_ratio": 2.5, "ema": (20, 50, 200), "risk_pct": 0.75},
    ]
    out: List[Dict[str, Any]] = []
    for cfg in configs:
        res = run_backtest(
            candles,
            interval=interval,
            risk_pct=cfg["risk_pct"],
            atr_sl_mult=cfg["atr_sl_mult"],
            rr_ratio=cfg["rr_ratio"],
            ema_fast=cfg["ema"][0],
            ema_mid=cfg["ema"][1],
            ema_slow=cfg["ema"][2],
        )
        out.append(
            {
                "label": cfg["label"],
                "trades": res.get("totalTrades", 0),
                "winRate": res.get("winRate", 0.0),
                "profitFactor": res.get("profitFactor", 0.0),
                "netProfit": res.get("netProfit", 0.0),
                "maxDrawdownPct": res.get("maxDrawdownPct", 0.0),
            }
        )
    return out


def check_no_future_leakage(
    candles: List[Dict[str, Any]],
    interval: str = "1h",
    cutoff_idx: Optional[int] = None,
    seed: int = 123,
) -> Dict[str, Any]:
    """
    Real future-data leakage check:
    Runs run_backtest on `candles`, then runs it again on a copy where every candle
    after index K has random-scaled OHLC. Every trade with exitTime < candles[K].time
    must be identical between both runs.
    """
    n = len(candles)
    k = cutoff_idx if cutoff_idx is not None else min(2000, int(n * 0.7))
    if k < 225 or k >= n - 2:
        return {"status": "FAIL", "reason": f"Invalid cutoff_idx {k} for {n} candles", "tradesChecked": 0}

    base = run_backtest(candles, interval=interval)
    if not base.get("ok"):
        return {"status": "FAIL", "reason": base.get("error", "Base backtest failed"), "tradesChecked": 0}

    rng = np.random.default_rng(seed)
    mutated = [dict(c) for c in candles]
    for idx in range(k + 1, n):
        scale = float(rng.uniform(0.55, 1.85))
        mutated[idx]["open"] = round(float(mutated[idx]["open"]) * scale, 4)
        mutated[idx]["high"] = round(float(mutated[idx]["high"]) * scale, 4)
        mutated[idx]["low"] = round(float(mutated[idx]["low"]) * scale, 4)
        mutated[idx]["close"] = round(float(mutated[idx]["close"]) * scale, 4)

    mut = run_backtest(mutated, interval=interval)
    if not mut.get("ok"):
        return {"status": "FAIL", "reason": mut.get("error", "Mutated backtest failed"), "tradesChecked": 0}

    cutoff_time = int(candles[k]["time"])
    base_pre = [t for t in base["trades"] if t["exitTime"] < cutoff_time]
    mut_pre = [t for t in mut["trades"] if t["exitTime"] < cutoff_time]

    identical = base_pre == mut_pre
    return {
        "status": "PASS" if identical else "FAIL",
        "cutoffIdx": k,
        "cutoffTime": cutoff_time,
        "tradesChecked": len(base_pre),
        "mutatedTradesCount": len(mut_pre),
    }
