"""
Canonical technical indicators & candle validation matching js/quant.js.

Every indicator is strictly causal (uses only closed candles up to index i)
and uses identical initialization to js/quant.js so Python vs JS parity
can be verified candle-by-candle.
"""

from __future__ import annotations

import json
import math
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import numpy as np
import pandas as pd
import requests

INTERVAL_MS: Dict[str, int] = {
    "15m": 15 * 60 * 1000,
    "1h": 60 * 60 * 1000,
    "4h": 4 * 60 * 60 * 1000,
    "1d": 24 * 60 * 60 * 1000,
}

DATA_DIR = Path(__file__).resolve().parent.parent / "data" / "historical"


def calc_ema_series(values: List[float], period: int) -> List[Optional[float]]:
    """SMA-seeded EMA matching js/quant.js calcEMASeries."""
    if not values or period <= 0:
        return []
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if n < period:
        return out

    init_slice = values[:period]
    if any(v is None or not math.isfinite(float(v)) for v in init_slice):
        return out

    ema = sum(float(v) for v in init_slice) / period
    out[period - 1] = ema
    k = 2.0 / (period + 1)

    for i in range(period, n):
        v = values[i]
        if v is None or not math.isfinite(float(v)):
            out[i] = None
        else:
            ema = float(v) * k + ema * (1.0 - k)
            out[i] = ema
    return out


def calc_ema(values: List[float], period: int) -> Optional[float]:
    series = calc_ema_series(values, period)
    for val in reversed(series):
        if val is not None and math.isfinite(val):
            return val
    return None


def calc_bb(values: List[float], period: int = 20, mult: float = 2.0) -> Optional[Dict[str, float]]:
    """Bollinger Bands (population std ddof=0) matching js/quant.js calcBB."""
    if not values or len(values) < period:
        return None
    sl = [float(v) for v in values[-period:]]
    if any(not math.isfinite(v) for v in sl):
        return None
    mean = sum(sl) / period
    variance = sum((v - mean) ** 2 for v in sl) / period
    std = math.sqrt(variance)
    return {"mid": mean, "upper": mean + mult * std, "lower": mean - mult * std}


def calc_rsi_series(values: List[float], period: int = 14) -> List[Optional[float]]:
    """Wilder RSI series matching js/quant.js calcRSI at every bar."""
    n = len(values)
    out: List[Optional[float]] = [None] * n
    if n <= period:
        return out

    gains = 0.0
    losses = 0.0
    for i in range(1, period + 1):
        diff = float(values[i]) - float(values[i - 1])
        if not math.isfinite(diff):
            return out
        if diff >= 0:
            gains += diff
        else:
            losses -= diff

    avg_gain = gains / period
    avg_loss = losses / period
    out[period] = 100.0 if avg_loss == 0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)

    for i in range(period + 1, n):
        diff = float(values[i]) - float(values[i - 1])
        if not math.isfinite(diff):
            return out
        gain = diff if diff >= 0 else 0.0
        loss = -diff if diff < 0 else 0.0
        avg_gain = (avg_gain * (period - 1) + gain) / period
        avg_loss = (avg_loss * (period - 1) + loss) / period
        out[i] = 100.0 if avg_loss == 0 else 100.0 - 100.0 / (1.0 + avg_gain / avg_loss)

    return out


def calc_rsi(values: List[float], period: int = 14) -> Optional[float]:
    series = calc_rsi_series(values, period)
    return series[-1] if series else None


def calc_atr_series(candles: List[Dict[str, Any]], period: int = 14) -> List[Optional[float]]:
    """Wilder ATR series matching js/quant.js calcATR at every bar."""
    n = len(candles)
    out: List[Optional[float]] = [None] * n
    if n <= period:
        return out

    trs: List[float] = []
    for i in range(1, n):
        c = candles[i]
        prev_close = float(candles[i - 1]["close"])
        tr = max(
            float(c["high"]) - float(c["low"]),
            abs(float(c["high"]) - prev_close),
            abs(float(c["low"]) - prev_close),
        )
        if not math.isfinite(tr):
            return out
        trs.append(tr)

    if len(trs) < period:
        return out

    atr = sum(trs[:period]) / period
    out[period] = atr
    for i in range(period, len(trs)):
        atr = (atr * (period - 1) + trs[i]) / period
        out[i + 1] = atr

    return out


def calc_atr(candles: List[Dict[str, Any]], period: int = 14) -> Optional[float]:
    series = calc_atr_series(candles, period)
    return series[-1] if series else None


def validate_and_split_candles(
    candles: List[Dict[str, Any]],
    interval: str = "1h",
    now_ms: Optional[int] = None,
) -> Dict[str, Any]:
    """Validate OHLC integrity, detect gaps, and exclude unfinished forming candle."""
    if not isinstance(candles, list) or len(candles) == 0:
        return {
            "valid": False,
            "reason": "No candle data returned",
            "closed": [],
            "forming": None,
            "invalidCount": 0,
            "gapCount": 0,
            "stale": True,
        }

    if now_ms is None:
        now_ms = int(time.time() * 1000)

    expected_ms = INTERVAL_MS.get(interval, 60 * 60 * 1000)
    clean: List[Dict[str, Any]] = []
    invalid_count = 0
    gap_count = 0

    for c in candles:
        try:
            t = float(c["time"])
            o = float(c["open"])
            h = float(c["high"])
            l = float(c["low"])
            cl = float(c["close"])
            valid_bar = (
                math.isfinite(t)
                and math.isfinite(o)
                and math.isfinite(h)
                and math.isfinite(l)
                and math.isfinite(cl)
                and o > 0
                and h >= l
                and h >= max(o, cl)
                and l <= min(o, cl)
            )
        except (KeyError, TypeError, ValueError):
            valid_bar = False

        if not valid_bar:
            invalid_count += 1
            continue

        if clean:
            dt = float(c["time"]) - float(clean[-1]["time"])
            if dt <= 0:
                invalid_count += 1
                continue
            if dt > expected_ms * 1.5:
                gap_count += round(dt / expected_ms) - 1

        clean.append(dict(c))

    if len(clean) < 30:
        return {
            "valid": False,
            "reason": f"Insufficient valid candles ({len(clean)})",
            "closed": [],
            "forming": None,
            "invalidCount": invalid_count,
            "gapCount": gap_count,
            "stale": True,
        }

    closed: List[Dict[str, Any]] = []
    forming: Optional[Dict[str, Any]] = None
    for c in clean:
        ct = c.get("closeTime")
        close_time = int(ct) if ct is not None and math.isfinite(float(ct)) else int(c["time"]) + expected_ms - 1
        item = {**c, "closeTime": close_time}
        if close_time <= now_ms:
            closed.append(item)
        else:
            forming = item

    if len(closed) < 30:
        return {
            "valid": False,
            "reason": "Insufficient closed candles",
            "closed": [],
            "forming": forming,
            "invalidCount": invalid_count,
            "gapCount": gap_count,
            "stale": True,
        }

    last_closed = closed[-1]
    stale = (forming is None) and (now_ms - last_closed["closeTime"] > expected_ms * 2.5)

    return {
        "valid": True,
        "invalidCount": invalid_count,
        "gapCount": gap_count,
        "stale": stale,
        "closed": closed,
        "forming": forming,
        "lastClosedTime": last_closed["time"],
        "lastClosedCloseTime": last_closed["closeTime"],
    }


def candles_to_dataframe(candles: List[Dict[str, Any]]) -> pd.DataFrame:
    df = pd.DataFrame(candles)
    df["timestamp"] = pd.to_datetime(df["time"], unit="ms", utc=True)
    return df


def fetch_paxg_klines(interval: str = "1h", total_bars: int = 3000, save_cache: bool = True) -> Dict[str, Any]:
    """Fetch real PAXGUSDT (crypto-gold proxy) historical candles from Binance Spot API."""
    all_bars: List[Dict[str, Any]] = []
    end_time: Optional[int] = None
    pages = math.ceil(total_bars / 1000)

    for _ in range(pages):
        url = f"https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval={interval}&limit=1000"
        if end_time is not None:
            url += f"&endTime={end_time}"
        res = requests.get(url, timeout=10)
        res.raise_for_status()
        raw = res.json()
        if not isinstance(raw, list) or len(raw) == 0:
            break
        batch = []
        for k in raw:
            vol = float(k[5] or 0.0)
            buy_vol = float(k[9] or 0.0)
            batch.append(
                {
                    "time": int(k[0]),
                    "open": float(k[1]),
                    "high": float(k[2]),
                    "low": float(k[3]),
                    "close": float(k[4]),
                    "volume": vol,
                    "closeTime": int(k[6]),
                    "buyVolume": buy_vol,
                    "sellVolume": max(0.0, vol - buy_vol),
                }
            )
        all_bars = batch + all_bars
        end_time = batch[0]["time"] - 1

    split = validate_and_split_candles(all_bars, interval)
    if save_cache and split["valid"]:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        out_path = DATA_DIR / f"PAXGUSDT_{interval}.json"
        out_path.write_text(json.dumps(split["closed"]), encoding="utf-8")

    return {
        "symbol": "PAXGUSDT",
        "data_type": "CRYPTO_GOLD_PROXY",
        "interval": interval,
        **split,
    }


def fetch_yahoo_gold_klines(interval: str = "1h", range_str: str = "3mo", save_cache: bool = True) -> Dict[str, Any]:
    """Fetch real COMEX Gold Futures (GC=F) historical candles from Yahoo Finance."""
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF?interval={interval}&range={range_str}"
    res = requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=10)
    res.raise_for_status()
    data = res.json()
    result = (data.get("chart") or {}).get("result", [None])[0]
    if not result or not isinstance(result.get("timestamp"), list):
        raise ValueError("GC=F returned empty chart result")

    q = ((result.get("indicators") or {}).get("quote") or [{}])[0]
    timestamps = result["timestamp"]
    opens = q.get("open", [])
    highs = q.get("high", [])
    lows = q.get("low", [])
    closes = q.get("close", [])
    vols = q.get("volume", [])

    step_ms = INTERVAL_MS.get(interval, 60 * 60 * 1000)
    raw_bars: List[Dict[str, Any]] = []
    for i, ts in enumerate(timestamps):
        o, h, l, c = opens[i], highs[i], lows[i], closes[i]
        v = vols[i] if i < len(vols) and vols[i] is not None else 0.0
        if o is None or h is None or l is None or c is None:
            continue
        t_ms = int(ts) * 1000
        raw_bars.append(
            {
                "time": t_ms,
                "open": float(o),
                "high": float(h),
                "low": float(l),
                "close": float(c),
                "volume": float(v),
                "closeTime": t_ms + step_ms - 1,
                "buyVolume": float(v) * 0.5,
                "sellVolume": float(v) * 0.5,
            }
        )

    split = validate_and_split_candles(raw_bars, interval)
    if save_cache and split["valid"]:
        DATA_DIR.mkdir(parents=True, exist_ok=True)
        out_path = DATA_DIR / f"GCF_{interval}.json"
        out_path.write_text(json.dumps(split["closed"]), encoding="utf-8")

    return {
        "symbol": "GC=F",
        "data_type": "REAL_GOLD_FUTURES",
        "interval": interval,
        **split,
    }


def load_cached_candles(symbol: str = "PAXGUSDT", interval: str = "1h") -> Optional[List[Dict[str, Any]]]:
    fname = f"{'GCF' if symbol == 'GC=F' else symbol}_{interval}.json"
    p = DATA_DIR / fname
    if p.exists():
        return json.loads(p.read_text(encoding="utf-8"))
    return None


def load_csv_candles(csv_path: str, interval: str = "1h", now_ms: Optional[int] = None) -> Dict[str, Any]:
    """
    Import MT5 / broker CSV exports (columns: time, open, high, low, close, volume)
    and validate with validate_and_split_candles.
    Supports epoch ms/s or datetime strings (e.g. '2024.01.02 01:00' or ISO-8601).
    """
    p = Path(csv_path)
    if not p.exists():
        raise FileNotFoundError(f"CSV file not found: {csv_path}")

    df = pd.read_csv(p, sep=None, engine="python")
    df.columns = [str(c).strip().lower() for c in df.columns]

    required = {"time", "open", "high", "low", "close"}
    if not required.issubset(set(df.columns)):
        raise ValueError(f"CSV must contain columns {sorted(required)}; found {list(df.columns)}")

    step_ms = INTERVAL_MS.get(interval, 60 * 60 * 1000)
    raw_bars: List[Dict[str, Any]] = []

    for _, row in df.iterrows():
        raw_t = row["time"]
        t_ms: Optional[int] = None
        if isinstance(raw_t, (int, float)) and math.isfinite(float(raw_t)):
            t_val = float(raw_t)
            t_ms = int(t_val if t_val > 1e11 else t_val * 1000.0)
        else:
            s = str(raw_t).strip()
            if s.replace(".", "", 1).isdigit():
                t_val = float(s)
                t_ms = int(t_val if t_val > 1e11 else t_val * 1000.0)
            else:
                dt = pd.to_datetime(s.replace(".", "-", 2), utc=True, errors="coerce")
                if not pd.isna(dt):
                    t_ms = int(dt.timestamp() * 1000)

        if t_ms is None:
            continue

        vol = float(row["volume"]) if "volume" in df.columns and pd.notna(row["volume"]) else 0.0
        raw_bars.append(
            {
                "time": t_ms,
                "open": float(row["open"]),
                "high": float(row["high"]),
                "low": float(row["low"]),
                "close": float(row["close"]),
                "volume": vol,
                "closeTime": t_ms + step_ms - 1,
                "buyVolume": vol * 0.5,
                "sellVolume": vol * 0.5,
            }
        )

    split = validate_and_split_candles(raw_bars, interval=interval, now_ms=now_ms)
    return {
        "symbol": p.stem,
        "data_type": "BROKER_CSV",
        "interval": interval,
        **split,
    }
