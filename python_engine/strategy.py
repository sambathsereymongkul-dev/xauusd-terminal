"""
Canonical XAU/USD strategy & market structure engine matching js/quant.js.

Preserves the exact original rules:
- EMA20, EMA50, EMA200 alignment
- Price vs EMA20 + confirmed bullish/bearish closed candle
- RSI(14) momentum bounds: 50 < RSI < 70 for BUY, 30 < RSI < 50 for SELL
- Sideways guard: abs(EMA20 - EMA50) / ATR(14) < 0.15 -> WAIT
- Market structure (BOS, CHoCH, MSS, FVG) & 0-100 Technical Confluence Score
"""

from __future__ import annotations

from typing import Any, Dict, List, Optional

from .indicators import (
    calc_atr,
    calc_bb,
    calc_ema_series,
    calc_rsi,
)


def detect_market_structure(closed_candles: List[Dict[str, Any]]) -> Dict[str, Any]:
    n = len(closed_candles)
    if n < 25:
        return {
            "bos": None,
            "choch": None,
            "mss": None,
            "bullFvg": None,
            "bearFvg": None,
            "priorSwingHigh": None,
            "priorSwingLow": None,
        }

    last = closed_candles[n - 1]
    prev_window = closed_candles[n - 25 : n - 5]
    recent_window = closed_candles[n - 5 : n - 1]

    prior_swing_high = max(float(c["high"]) for c in prev_window)
    prior_swing_low = min(float(c["low"]) for c in prev_window)
    recent_high = max(float(c["high"]) for c in recent_window)
    recent_low = min(float(c["low"]) for c in recent_window)

    last_close = float(last["close"])
    bos = None
    if last_close > prior_swing_high:
        bos = "BULLISH_BOS"
    elif last_close < prior_swing_low:
        bos = "BEARISH_BOS"

    prior_bullish = recent_high > prior_swing_high and recent_low > prior_swing_low
    prior_bearish = recent_high < prior_swing_high and recent_low < prior_swing_low

    choch = None
    mss = None
    if prior_bearish and last_close > recent_high:
        choch = "BULLISH_CHOCH"
        mss = "BULLISH_MSS"
    elif prior_bullish and last_close < recent_low:
        choch = "BEARISH_CHOCH"
        mss = "BEARISH_MSS"

    bull_fvg: Optional[float] = None
    bear_fvg: Optional[float] = None
    for i in range(max(2, n - 8), n):
        if float(closed_candles[i]["low"]) > float(closed_candles[i - 2]["high"]):
            bull_fvg = (float(closed_candles[i]["low"]) + float(closed_candles[i - 2]["high"])) / 2.0
        if float(closed_candles[i]["high"]) < float(closed_candles[i - 2]["low"]):
            bear_fvg = (float(closed_candles[i]["high"]) + float(closed_candles[i - 2]["low"])) / 2.0

    return {
        "bos": bos,
        "choch": choch,
        "mss": mss,
        "bullFvg": bull_fvg,
        "bearFvg": bear_fvg,
        "priorSwingHigh": prior_swing_high,
        "priorSwingLow": prior_swing_low,
    }


def evaluate_closed_candles(
    closed_candles: List[Dict[str, Any]],
    interval: str = "1h",
    ema_fast: int = 20,
    ema_mid: int = 50,
    ema_slow: int = 200,
) -> Dict[str, Any]:
    """
    Evaluate strictly closed candles [0..idx] with zero future-data leakage.
    Default EMA periods (20, 50, 200) match js/quant.js evaluateClosedCandles.
    """
    min_bars = max(205, ema_slow + 5)
    if not closed_candles or len(closed_candles) < min_bars:
        return {
            "valid": False,
            "signal": "WAIT",
            "reason": f"Warm-up insufficient ({len(closed_candles) if closed_candles else 0}/{min_bars} closed candles needed)",
            "confluenceScore": 0,
        }

    closes = [float(c["close"]) for c in closed_candles]
    ema20_series = calc_ema_series(closes, ema_fast)
    ema50_series = calc_ema_series(closes, ema_mid)
    ema200_series = calc_ema_series(closes, ema_slow)

    idx = len(closed_candles) - 1
    ema20 = ema20_series[idx]
    ema50 = ema50_series[idx]
    ema200 = ema200_series[idx]
    bb = calc_bb(closes, 20, 2.0)
    rsi = calc_rsi(closes, 14)
    atr = calc_atr(closed_candles, 14)

    if ema20 is None or ema50 is None or ema200 is None or bb is None or rsi is None or atr is None or atr <= 0:
        return {
            "valid": False,
            "signal": "WAIT",
            "reason": "Indicator calculation returned null/NaN",
            "confluenceScore": 0,
        }

    last = closed_candles[idx]
    last_close = float(last["close"])
    last_open = float(last["open"])
    structure = detect_market_structure(closed_candles)

    ema_bull_aligned = ema20 > ema50 and ema50 > ema200
    ema_bear_aligned = ema20 < ema50 and ema50 < ema200
    price_bull = last_close > ema20
    price_bear = last_close < ema20
    bullish_candle = last_close > last_open
    bearish_candle = last_close < last_open
    rsi_bull = 50.0 < rsi < 70.0
    rsi_bear = 30.0 < rsi < 50.0
    trend_separation = abs(ema20 - ema50) / atr
    is_sideways = trend_separation < 0.15

    confluence_score = 0
    reasons: List[str] = []

    if ema_bull_aligned or ema_bear_aligned:
        confluence_score += 25
        reasons.append(
            "EMA20 > EMA50 > EMA200 (Bullish)" if ema_bull_aligned else "EMA20 < EMA50 < EMA200 (Bearish)"
        )
    else:
        reasons.append("Mixed EMA20/50/200 alignment (Wait)")

    if (ema_bull_aligned and rsi_bull) or (ema_bear_aligned and rsi_bear):
        confluence_score += 20
        reasons.append(f"RSI(14) {rsi:.1f} confirms momentum")
    elif rsi >= 70.0 or rsi <= 30.0:
        reasons.append(f"RSI(14) {rsi:.1f} in extreme zone (Exhaustion risk)")
    else:
        reasons.append(f"RSI(14) {rsi:.1f} conflicts with EMA trend")

    if (ema_bull_aligned and price_bull and bullish_candle) or (ema_bear_aligned and price_bear and bearish_candle):
        confluence_score += 20
        reasons.append(f"Closed candle confirms {'bullish' if bullish_candle else 'bearish'} close vs EMA20")
    else:
        reasons.append("Closed candle does not confirm trend direction")

    bull_struct = structure["bos"] == "BULLISH_BOS" or structure["mss"] == "BULLISH_MSS" or bool(structure["bullFvg"])
    bear_struct = structure["bos"] == "BEARISH_BOS" or structure["mss"] == "BEARISH_MSS" or bool(structure["bearFvg"])
    if (ema_bull_aligned and bull_struct) or (ema_bear_aligned and bear_struct):
        confluence_score += 20
        tag = structure["mss"] or structure["bos"] or ("Bullish FVG" if bull_struct else "Bearish FVG")
        reasons.append(f"Structure confirmed: {tag}")

    if not is_sideways:
        confluence_score += 15
        reasons.append(f"Trend separation {trend_separation:.2f}× ATR")
    else:
        reasons.append("Market ranging/sideways (EMA20/50 compressed)")

    signal = "WAIT"
    if not is_sideways and ema_bull_aligned and price_bull and bullish_candle and rsi_bull:
        signal = "BUY"
    elif not is_sideways and ema_bear_aligned and price_bear and bearish_candle and rsi_bear:
        signal = "SELL"

    return {
        "valid": True,
        "interval": interval,
        "signal": signal,
        "confluenceScore": confluence_score,
        "reasons": reasons,
        "candleTime": int(last["time"]),
        "candleCloseTime": int(last.get("closeTime", last["time"])),
        "price": last_close,
        "ema20": ema20,
        "ema50": ema50,
        "ema200": ema200,
        "bb": bb,
        "rsi": rsi,
        "atr": atr,
        "structure": structure,
        "isSideways": is_sideways,
    }
