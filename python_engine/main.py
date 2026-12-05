"""
FastAPI Backend & Verification Report Generator for XAU/USD Trading Terminal.

Endpoints:
- GET  /api/health
- POST /api/backtest
- POST /api/indicators/verify
- GET  /api/reports/latest
- POST /api/monte-carlo
- POST /api/walk-forward
"""

from __future__ import annotations

import argparse
import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from fastapi import FastAPI, HTTPException
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from .backtest import (
    check_no_future_leakage,
    run_backtest,
    run_backtesting_py_verification,
    run_parameter_sensitivity,
)
from .indicators import (
    calc_atr_series,
    calc_ema_series,
    calc_rsi_series,
    fetch_paxg_klines,
    fetch_yahoo_gold_klines,
    load_cached_candles,
    load_csv_candles,
)
from .monte_carlo import run_monte_carlo
from .strategy import evaluate_closed_candles
from .walk_forward import run_walk_forward

ROOT_DIR = Path(__file__).resolve().parent.parent
REPORTS_DIR = ROOT_DIR / "reports"
REPORTS_DIR.mkdir(parents=True, exist_ok=True)
LATEST_REPORT_PATH = REPORTS_DIR / "latest_report.json"

app = FastAPI(title="XAU/USD Python Verification & Backtest Engine", version="1.0.0")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


class BacktestRequest(BaseModel):
    symbol: str = "PAXGUSDT"  # "PAXGUSDT" (crypto-gold proxy) or "GC=F" (real gold futures)
    interval: str = "1h"
    bars: int = 3000
    initial_balance: float = 10000.0
    risk_pct: float = 1.0
    atr_sl_mult: float = 1.5
    rr_ratio: float = 2.5
    spread: float = 0.40
    slippage: float = 0.0
    fee_per_lot: float = 7.0
    swap_long_night: float = -8.0
    swap_short_night: float = -4.0
    max_open_positions: int = 1
    daily_loss_limit_pct: Optional[float] = 3.0
    candles: Optional[List[Dict[str, Any]]] = None


class VerifyRequest(BaseModel):
    symbol: str = "PAXGUSDT"
    interval: str = "1h"
    bars: int = 1000
    candles: Optional[List[Dict[str, Any]]] = None


class MonteCarloRequest(BaseModel):
    symbol: str = "PAXGUSDT"
    interval: str = "1h"
    simulations: int = 1000
    ruin_drawdown_pct: float = 25.0
    risk_pct: float = 1.0


def _resolve_candles(symbol: str, interval: str, bars: int = 3000, provided: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
    if provided and len(provided) >= 220:
        return {"symbol": symbol, "data_type": "CALLER_PROVIDED", "candles": provided}
    try:
        if symbol == "GC=F":
            res = fetch_yahoo_gold_klines(interval=interval, range_str="3mo")
        else:
            res = fetch_paxg_klines(interval=interval, total_bars=bars)
        if res.get("valid"):
            return {"symbol": symbol, "data_type": res["data_type"], "candles": res["closed"]}
    except Exception as exc:
        cached = load_cached_candles(symbol, interval)
        if cached and len(cached) >= 220:
            return {"symbol": symbol, "data_type": f"CACHED ({exc})", "candles": cached}
        raise HTTPException(status_code=503, detail=f"Market data unavailable for {symbol}: {exc}")
    raise HTTPException(status_code=503, detail=f"Insufficient valid closed candles for {symbol}")


def compare_python_vs_js(candles: List[Dict[str, Any]], interval: str = "1h") -> Dict[str, Any]:
    """
    Compare Python EMA20/50/200, RSI14, ATR14, and BUY/SELL/WAIT signals
    candle-by-candle against js/quant.js using Node.js on the exact same dataset.
    """
    node_script = """
    const fs = require('fs');
    const quant = require('./js/quant.js');
    const payload = JSON.parse(fs.readFileSync(0, 'utf8'));
    const candles = payload.candles;
    const interval = payload.interval;
    const closes = candles.map(c => c.close);
    const ema20 = quant.calcEMASeries(closes, 20);
    const ema50 = quant.calcEMASeries(closes, 50);
    const ema200 = quant.calcEMASeries(closes, 200);
    const signals = [];
    const rsis = [];
    const atrs = [];
    for (let i = 0; i < candles.length; i++) {
      if (i < 205) {
        signals.push('WARMUP');
        rsis.push(null);
        atrs.push(null);
      } else {
        const ev = quant.evaluateClosedCandles(candles.slice(0, i + 1), interval);
        signals.push(ev.signal);
        rsis.push(ev.rsi ?? null);
        atrs.push(ev.atr ?? null);
      }
    }
    process.stdout.write(JSON.stringify({ ema20, ema50, ema200, rsis, atrs, signals }));
    """
    proc = subprocess.run(
        ["node", "-e", node_script],
        input=json.dumps({"candles": candles, "interval": interval}),
        text=True,
        capture_output=True,
        cwd=str(ROOT_DIR),
        timeout=60,
    )
    if proc.returncode != 0:
        raise RuntimeError(f"Node.js comparison failed: {proc.stderr}")

    js_res = json.loads(proc.stdout)
    closes = [float(c["close"]) for c in candles]
    py_ema20 = calc_ema_series(closes, 20)
    py_ema50 = calc_ema_series(closes, 50)
    py_ema200 = calc_ema_series(closes, 200)
    py_rsi = calc_rsi_series(closes, 14)
    py_atr = calc_atr_series(candles, 14)

    def max_diff(py_arr: List[Optional[float]], js_arr: List[Optional[float]]) -> float:
        md = 0.0
        for p, j in zip(py_arr, js_arr):
            if p is None and j is None:
                continue
            if p is None or j is None:
                return float("inf")
            md = max(md, abs(float(p) - float(j)))
        return md

    sig_mismatches = []
    for i in range(205, len(candles)):
        py_ev = evaluate_closed_candles(candles[: i + 1], interval=interval)
        if py_ev["signal"] != js_res["signals"][i]:
            sig_mismatches.append(
                {
                    "index": i,
                    "time": candles[i]["time"],
                    "python": py_ev["signal"],
                    "js": js_res["signals"][i],
                }
            )

    ema20_diff = max_diff(py_ema20, js_res["ema20"])
    ema50_diff = max_diff(py_ema50, js_res["ema50"])
    ema200_diff = max_diff(py_ema200, js_res["ema200"])
    rsi_diff = max_diff(py_rsi[205:], js_res["rsis"][205:])
    atr_diff = max_diff(py_atr[205:], js_res["atrs"][205:])

    passed = (
        ema20_diff < 1e-8
        and ema50_diff < 1e-8
        and ema200_diff < 1e-8
        and rsi_diff < 1e-8
        and atr_diff < 1e-8
        and len(sig_mismatches) == 0
    )

    return {
        "status": "PASS" if passed else "FAIL",
        "candlesCompared": len(candles),
        "maxAbsDiff": {
            "ema20": ema20_diff,
            "ema50": ema50_diff,
            "ema200": ema200_diff,
            "rsi14": rsi_diff,
            "atr14": atr_diff,
        },
        "signalMismatchesCount": len(sig_mismatches),
        "signalMismatches": sig_mismatches[:20],
        "latestPython": evaluate_closed_candles(candles, interval=interval),
    }


def save_report_charts(bt_res: Dict[str, Any], mc_res: Dict[str, Any], symbol: str) -> None:
    eq = bt_res.get("equityCurve", [])
    dd = bt_res.get("drawdownSeries", [])
    if eq:
        fig, (ax1, ax2) = plt.subplots(2, 1, figsize=(10, 6), sharex=True)
        fig.patch.set_facecolor("#0B0F19")
        for ax in (ax1, ax2):
            ax.set_facecolor("#111827")
            ax.tick_params(colors="#9CA3AF")
        xs = [p["trade"] for p in eq]
        ax1.plot(xs, [p["equity"] for p in eq], color="#10B981", linewidth=2)
        ax1.set_title(f"{symbol} Equity Curve (Python Engine)", color="#F9FAFB")
        ax1.set_ylabel("Equity ($)", color="#9CA3AF")
        ax2.fill_between(xs, [p["ddPct"] for p in dd], color="#EF4444", alpha=0.4)
        ax2.set_title("Drawdown (%)", color="#F9FAFB")
        ax2.set_ylabel("DD (%)", color="#9CA3AF")
        ax2.set_xlabel("Trade #", color="#9CA3AF")
        plt.tight_layout()
        plt.savefig(REPORTS_DIR / "equity_drawdown.png", dpi=130)
        plt.close(fig)


def _summarize_dataset_run(ds: Dict[str, Any], interval: str) -> Dict[str, Any]:
    candles = ds["candles"]
    bt = run_backtest(candles, interval=interval)
    return {
        "symbol": ds["symbol"],
        "dataType": ds["data_type"],
        "candleCount": len(candles),
        "backtest": {k: v for k, v in bt.items() if k != "trades"},
    }


def generate_full_report(
    symbol: str = "PAXGUSDT",
    interval: str = "1h",
    bars: int = 3000,
    csv_path: Optional[str] = None,
) -> Dict[str, Any]:
    if csv_path:
        csv_res = load_csv_candles(csv_path, interval=interval)
        if not csv_res.get("valid"):
            raise ValueError(f"Invalid CSV data ({csv_path}): {csv_res.get('reason')}")
        ds = {"symbol": csv_res["symbol"], "data_type": csv_res["data_type"], "candles": csv_res["closed"]}
        symbol = csv_res["symbol"]
    else:
        ds = _resolve_candles(symbol, interval, bars)
    candles = ds["candles"]
    bt = run_backtest(candles, interval=interval)
    bt_py = run_backtesting_py_verification(candles)
    wf = run_walk_forward(candles, interval=interval)
    mc = run_monte_carlo(bt.get("trades", []), simulations=1000)
    sens = run_parameter_sensitivity(candles, interval=interval)
    verify = compare_python_vs_js(candles[-800:], interval=interval)
    leakage = check_no_future_leakage(candles, interval=interval)

    # Always run BOTH PAXGUSDT and GC=F for side-by-side comparison
    ds_paxg = ds if symbol == "PAXGUSDT" else _resolve_candles("PAXGUSDT", interval, bars)
    ds_gcf = ds if symbol == "GC=F" else _resolve_candles("GC=F", interval, bars)
    paxg_summary = _summarize_dataset_run(ds_paxg, interval)
    gcf_summary = _summarize_dataset_run(ds_gcf, interval)

    paxg_pf = paxg_summary["backtest"].get("profitFactor", 0.0)
    gcf_pf = gcf_summary["backtest"].get("profitFactor", 0.0)
    gcf_net = gcf_summary["backtest"].get("netProfit", 0.0)
    real_gold_warning = None
    if gcf_pf < paxg_pf or gcf_net < 0:
        real_gold_warning = (
            f"WARNING: Real Gold Futures (GC=F) is weaker than crypto-proxy PAXGUSDT "
            f"(GC=F PF={gcf_pf:.2f}, Net=${gcf_net:+.2f} vs PAXGUSDT PF={paxg_pf:.2f}, "
            f"Net=${paxg_summary['backtest'].get('netProfit', 0.0):+.2f})."
        )

    save_report_charts(bt, mc, symbol)

    checks = {
        "indicatorParity": verify["status"],
        "noFutureLeakage": leakage["status"],
        "chronologicalSplitReconciled": "PASS" if wf.get("ok") and wf["totalTrades"] == bt["totalTrades"] else "FAIL",
        "profitFactorAbove1": "PASS" if bt["profitFactor"] >= 1.05 else ("WARNING" if bt["profitFactor"] >= 1.0 else "FAIL"),
        "realGoldDataCheck": "WARNING" if real_gold_warning else ("PASS" if ds["data_type"] == "REAL_GOLD_FUTURES" else "WARNING"),
    }

    report = {
        "generatedAtUtc": datetime.now(timezone.utc).isoformat(),
        "symbol": symbol,
        "dataType": ds["data_type"],
        "interval": interval,
        "candleCount": len(candles),
        "realGoldWarning": real_gold_warning,
        "datasets": {
            "PAXGUSDT": paxg_summary,
            "GCF": gcf_summary,
        },
        "checks": checks,
        "leakageCheck": leakage,
        "verification": verify,
        "backtest": {k: v for k, v in bt.items() if k != "trades"},
        "recentTrades": bt.get("trades", [])[-25:],
        "backtestingPy": bt_py,
        "chronologicalSplit": wf,
        "monteCarlo": mc,
        "sensitivity": sens,
    }
    LATEST_REPORT_PATH.write_text(json.dumps(report, indent=2), encoding="utf-8")
    return report


@app.get("/api/health")
def api_health() -> Dict[str, Any]:
    return {
        "ok": True,
        "service": "XAU/USD Python Verification Engine",
        "autoTradingEnabled": False,
        "timeUtc": datetime.now(timezone.utc).isoformat(),
    }


@app.post("/api/backtest")
def api_backtest(req: BacktestRequest) -> Dict[str, Any]:
    ds = _resolve_candles(req.symbol, req.interval, req.bars, req.candles)
    bt = run_backtest(
        ds["candles"],
        interval=req.interval,
        initial_balance=req.initial_balance,
        risk_pct=req.risk_pct,
        atr_sl_mult=req.atr_sl_mult,
        rr_ratio=req.rr_ratio,
        spread=req.spread,
        slippage=req.slippage,
        fee_per_lot=req.fee_per_lot,
        swap_long_night=req.swap_long_night,
        swap_short_night=req.swap_short_night,
        max_open_positions=req.max_open_positions,
        daily_loss_limit_pct=req.daily_loss_limit_pct,
    )
    if not bt.get("ok"):
        raise HTTPException(status_code=400, detail=bt.get("error", "Backtest failed"))
    bt_py = run_backtesting_py_verification(ds["candles"], initial_balance=req.initial_balance, atr_sl_mult=req.atr_sl_mult, rr_ratio=req.rr_ratio)
    return {"symbol": req.symbol, "dataType": ds["data_type"], **bt, "backtestingPy": bt_py}


@app.post("/api/indicators/verify")
def api_verify_indicators(req: VerifyRequest) -> Dict[str, Any]:
    ds = _resolve_candles(req.symbol, req.interval, req.bars, req.candles)
    return {"symbol": req.symbol, "dataType": ds["data_type"], **compare_python_vs_js(ds["candles"], req.interval)}


@app.get("/api/reports/latest")
def api_latest_report() -> Dict[str, Any]:
    if not LATEST_REPORT_PATH.exists():
        return generate_full_report()
    return json.loads(LATEST_REPORT_PATH.read_text(encoding="utf-8"))


@app.post("/api/monte-carlo")
def api_monte_carlo(req: MonteCarloRequest) -> Dict[str, Any]:
    ds = _resolve_candles(req.symbol, req.interval, 3000)
    bt = run_backtest(ds["candles"], interval=req.interval, risk_pct=req.risk_pct)
    mc = run_monte_carlo(bt.get("trades", []), simulations=req.simulations, ruin_drawdown_pct=req.ruin_drawdown_pct)
    return {"symbol": req.symbol, "dataType": ds["data_type"], **mc}


@app.post("/api/walk-forward")
def api_walk_forward(req: BacktestRequest) -> Dict[str, Any]:
    ds = _resolve_candles(req.symbol, req.interval, req.bars, req.candles)
    wf = run_walk_forward(
        ds["candles"],
        interval=req.interval,
        initial_balance=req.initial_balance,
        risk_pct=req.risk_pct,
        atr_sl_mult=req.atr_sl_mult,
        rr_ratio=req.rr_ratio,
        spread=req.spread,
        fee_per_lot=req.fee_per_lot,
    )
    return {"symbol": req.symbol, "dataType": ds["data_type"], **wf}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--generate-report", action="store_true")
    parser.add_argument("--symbol", default="PAXGUSDT")
    parser.add_argument("--interval", default="1h")
    parser.add_argument("--csv", default=None, help="Path to MT5/broker CSV (time,open,high,low,close,volume)")
    args = parser.parse_args()
    if args.generate_report or args.csv:
        rep = generate_full_report(symbol=args.symbol, interval=args.interval, csv_path=args.csv)
        print(json.dumps({"checks": rep["checks"], "realGoldWarning": rep["realGoldWarning"], "backtest": rep["backtest"], "verification": {k: v for k, v in rep["verification"].items() if k != "latestPython"}}, indent=2))
