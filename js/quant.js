(function (root) {
  'use strict';

  const INTERVAL_MS = {
    '15m': 15 * 60 * 1000,
    '1h': 60 * 60 * 1000,
    '4h': 4 * 60 * 60 * 1000,
    '1d': 24 * 60 * 60 * 1000
  };

  /**
   * Canonical SMA-seeded Exponential Moving Average series.
   * Returns an array aligned with `values` where indices < period - 1 are `null`
   * (warm-up period) to prevent uninitialized or NaN values.
   */
  function calcEMASeries(values, period) {
    if (!Array.isArray(values) || values.length === 0 || period <= 0) return [];
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;

    let sum = 0;
    for (let i = 0; i < period; i++) {
      const v = Number(values[i]);
      if (!Number.isFinite(v)) return out;
      sum += v;
    }

    let ema = sum / period;
    out[period - 1] = ema;

    const k = 2 / (period + 1);
    for (let i = period; i < values.length; i++) {
      const v = Number(values[i]);
      if (!Number.isFinite(v)) {
        out[i] = null;
      } else {
        ema = v * k + ema * (1 - k);
        out[i] = ema;
      }
    }
    return out;
  }

  function calcEMA(values, period) {
    const series = calcEMASeries(values, period);
    for (let i = series.length - 1; i >= 0; i--) {
      if (series[i] !== null && Number.isFinite(series[i])) return series[i];
    }
    return null;
  }

  function calcBB(values, period = 20, mult = 2) {
    if (!Array.isArray(values) || values.length < period) return null;
    const slice = values.slice(-period);
    if (slice.some((v) => !Number.isFinite(v))) return null;
    const mean = slice.reduce((a, b) => a + b, 0) / slice.length;
    const variance = slice.reduce((a, v) => a + Math.pow(v - mean, 2), 0) / slice.length;
    const std = Math.sqrt(variance);
    return {
      mid: mean,
      upper: mean + mult * std,
      lower: mean - mult * std
    };
  }

  function calcRSI(values, period = 14) {
    if (!Array.isArray(values) || values.length <= period) return null;
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i++) {
      const diff = values[i] - values[i - 1];
      if (!Number.isFinite(diff)) return null;
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    for (let i = period + 1; i < values.length; i++) {
      const diff = values[i] - values[i - 1];
      if (!Number.isFinite(diff)) return null;
      const gain = diff >= 0 ? diff : 0;
      const loss = diff < 0 ? -diff : 0;
      avgGain = (avgGain * (period - 1) + gain) / period;
      avgLoss = (avgLoss * (period - 1) + loss) / period;
    }
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
  }

  function calcATR(candles, period = 14) {
    if (!Array.isArray(candles) || candles.length <= period) return null;
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i];
      const prevClose = candles[i - 1].close;
      const tr = Math.max(
        c.high - c.low,
        Math.abs(c.high - prevClose),
        Math.abs(c.low - prevClose)
      );
      if (!Number.isFinite(tr)) return null;
      trs.push(tr);
    }
    if (trs.length < period) return null;
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < trs.length; i++) {
      atr = (atr * (period - 1) + trs[i]) / period;
    }
    return atr;
  }

  /**
   * Validates OHLCV candle array integrity, detects gaps/NaNs, and separates
   * confirmed closed candles from any currently forming (unfinished) candle.
   */
  function validateAndSplitCandles(candles, interval, nowMs = Date.now()) {
    if (!Array.isArray(candles) || candles.length === 0) {
      return { valid: false, reason: 'No candle data returned', closed: [], forming: null, gapCount: 0, stale: true };
    }

    const expectedMs = INTERVAL_MS[interval] || 60 * 60 * 1000;
    const clean = [];
    let invalidCount = 0;
    let gapCount = 0;

    for (let i = 0; i < candles.length; i++) {
      const c = candles[i];
      const validBar =
        c &&
        Number.isFinite(c.time) &&
        Number.isFinite(c.open) &&
        Number.isFinite(c.high) &&
        Number.isFinite(c.low) &&
        Number.isFinite(c.close) &&
        c.open > 0 &&
        c.high >= c.low &&
        c.high >= Math.max(c.open, c.close) &&
        c.low <= Math.min(c.open, c.close);

      if (!validBar) {
        invalidCount += 1;
        continue;
      }

      if (clean.length > 0) {
        const dt = c.time - clean[clean.length - 1].time;
        if (dt <= 0) {
          invalidCount += 1;
          continue;
        }
        if (dt > expectedMs * 1.5) {
          gapCount += Math.round(dt / expectedMs) - 1;
        }
      }
      clean.push(c);
    }

    if (clean.length < 30) {
      return {
        valid: false,
        reason: `Insufficient valid candles (${clean.length})`,
        closed: [],
        forming: null,
        gapCount,
        stale: true
      };
    }

    // Separate unfinished candle (where closeTime > nowMs)
    const closed = [];
    let forming = null;
    for (let i = 0; i < clean.length; i++) {
      const c = clean[i];
      const closeTime = Number.isFinite(c.closeTime) ? c.closeTime : c.time + expectedMs - 1;
      if (closeTime <= nowMs) {
        closed.push({ ...c, closeTime });
      } else {
        forming = { ...c, closeTime };
      }
    }

    if (closed.length < 30) {
      return {
        valid: false,
        reason: 'Insufficient closed candles',
        closed: [],
        forming,
        gapCount,
        stale: true
      };
    }

    const lastClosed = closed[closed.length - 1];
    // Stale if last closed candle ended more than 2.5 intervals ago (excluding weekend gap if forming exists)
    const stale = !forming && nowMs - lastClosed.closeTime > expectedMs * 2.5;

    return {
      valid: true,
      invalidCount,
      gapCount,
      stale,
      closed,
      forming,
      lastClosedTime: lastClosed.time,
      lastClosedCloseTime: lastClosed.closeTime
    };
  }

  /**
   * Detects deterministic market structure (BOS, CHoCH, MSS) and Fair Value Gaps (FVG)
   * strictly on confirmed closed candles.
   */
  function detectMarketStructure(closedCandles) {
    const n = closedCandles.length;
    if (n < 25) {
      return {
        bos: null,
        choch: null,
        mss: null,
        bullFvg: null,
        bearFvg: null,
        priorSwingHigh: null,
        priorSwingLow: null
      };
    }

    const last = closedCandles[n - 1];
    const prevWindow = closedCandles.slice(n - 25, n - 5);
    const recentWindow = closedCandles.slice(n - 5, n - 1);

    const priorSwingHigh = Math.max(...prevWindow.map((c) => c.high));
    const priorSwingLow = Math.min(...prevWindow.map((c) => c.low));
    const recentHigh = Math.max(...recentWindow.map((c) => c.high));
    const recentLow = Math.min(...recentWindow.map((c) => c.low));

    // BOS: closing break above prior swing high (bullish) or below prior swing low (bearish)
    let bos = null;
    if (last.close > priorSwingHigh) bos = 'BULLISH_BOS';
    else if (last.close < priorSwingLow) bos = 'BEARISH_BOS';

    // CHoCH / MSS: prior half bearish (LH/LL) shifting to bullish close above recent high, or vice versa
    const priorBullish = recentHigh > priorSwingHigh && recentLow > priorSwingLow;
    const priorBearish = recentHigh < priorSwingHigh && recentLow < priorSwingLow;

    let choch = null;
    let mss = null;
    if (priorBearish && last.close > recentHigh) {
      choch = 'BULLISH_CHOCH';
      mss = 'BULLISH_MSS';
    } else if (priorBullish && last.close < recentLow) {
      choch = 'BEARISH_CHOCH';
      mss = 'BEARISH_MSS';
    }

    // Fair Value Gap (FVG) in last 8 closed candles
    let bullFvg = null;
    let bearFvg = null;
    for (let i = Math.max(2, n - 8); i < n; i++) {
      if (closedCandles[i].low > closedCandles[i - 2].high) {
        bullFvg = (closedCandles[i].low + closedCandles[i - 2].high) / 2;
      }
      if (closedCandles[i].high < closedCandles[i - 2].low) {
        bearFvg = (closedCandles[i].high + closedCandles[i - 2].low) / 2;
      }
    }

    return {
      bos,
      choch,
      mss,
      bullFvg,
      bearFvg,
      priorSwingHigh,
      priorSwingLow
    };
  }

  /**
   * Core non-repainting signal evaluation using ONLY confirmed closed candles.
   * Implements strict BUY / SELL / WAIT conditions and a 0-100 Technical Confluence Score.
   */
  function evaluateClosedCandles(closedCandles, interval) {
    if (!Array.isArray(closedCandles) || closedCandles.length < 205) {
      return {
        valid: false,
        signal: 'WAIT',
        signalStrength: 'NONE',
        reason: `Warm-up insufficient (${closedCandles ? closedCandles.length : 0}/205 closed candles needed for EMA200)`,
        confluenceScore: 0
      };
    }

    const closes = closedCandles.map((c) => c.close);
    const ema20Series = calcEMASeries(closes, 20);
    const ema50Series = calcEMASeries(closes, 50);
    const ema200Series = calcEMASeries(closes, 200);

    const idx = closedCandles.length - 1;
    const ema20 = ema20Series[idx];
    const ema50 = ema50Series[idx];
    const ema200 = ema200Series[idx];
    const bb = calcBB(closes, 20, 2);
    const rsi = calcRSI(closes, 14);
    const atr = calcATR(closedCandles, 14);

    if (
      ema20 === null ||
      ema50 === null ||
      ema200 === null ||
      !bb ||
      rsi === null ||
      atr === null ||
      atr <= 0
    ) {
      return {
        valid: false,
        signal: 'WAIT',
        signalStrength: 'NONE',
        reason: 'Indicator calculation returned null/NaN',
        confluenceScore: 0
      };
    }

    const last = closedCandles[idx];
    const structure = detectMarketStructure(closedCandles);

    const emaBullAligned = ema20 > ema50 && ema50 > ema200;
    const emaBearAligned = ema20 < ema50 && ema50 < ema200;
    const priceBull = last.close > ema20;
    const priceBear = last.close < ema20;
    const bullishCandle = last.close > last.open;
    const bearishCandle = last.close < last.open;
    const rsiBull = rsi > 50 && rsi < 70;
    const rsiBear = rsi < 50 && rsi > 30;
    const trendSeparation = Math.abs(ema20 - ema50) / atr;
    const isSideways = trendSeparation < 0.15;

    // Technical Confluence Score (0 - 100)
    let confluenceScore = 0;
    const reasons = [];

    // 1. EMA Alignment (25 pts)
    if (emaBullAligned || emaBearAligned) {
      confluenceScore += 25;
      reasons.push(emaBullAligned ? 'EMA20 > EMA50 > EMA200 (Bullish)' : 'EMA20 < EMA50 < EMA200 (Bearish)');
    } else {
      reasons.push('Mixed EMA20/50/200 alignment (Wait)');
    }

    // 2. RSI Confirmation (20 pts)
    if ((emaBullAligned && rsiBull) || (emaBearAligned && rsiBear)) {
      confluenceScore += 20;
      reasons.push(`RSI(14) ${rsi.toFixed(1)} confirms momentum`);
    } else if (rsi >= 70 || rsi <= 30) {
      reasons.push(`RSI(14) ${rsi.toFixed(1)} in extreme zone (Exhaustion risk)`);
    } else {
      reasons.push(`RSI(14) ${rsi.toFixed(1)} conflicts with EMA trend`);
    }

    // 3. Confirmed Closed Candle (20 pts)
    if ((emaBullAligned && priceBull && bullishCandle) || (emaBearAligned && priceBear && bearishCandle)) {
      confluenceScore += 20;
      reasons.push(`Closed candle confirms ${bullishCandle ? 'bullish' : 'bearish'} close vs EMA20`);
    } else {
      reasons.push('Closed candle does not confirm trend direction');
    }

    // 4. Market Structure (20 pts)
    const bullStruct = structure.bos === 'BULLISH_BOS' || structure.mss === 'BULLISH_MSS' || Boolean(structure.bullFvg);
    const bearStruct = structure.bos === 'BEARISH_BOS' || structure.mss === 'BEARISH_MSS' || Boolean(structure.bearFvg);
    if ((emaBullAligned && bullStruct) || (emaBearAligned && bearStruct)) {
      confluenceScore += 20;
      const tag = structure.mss || structure.bos || (bullStruct ? 'Bullish FVG' : 'Bearish FVG');
      reasons.push(`Structure confirmed: ${tag}`);
    }

    // 5. Trend Strength (15 pts)
    if (!isSideways) {
      confluenceScore += 15;
      reasons.push(`Trend separation ${(trendSeparation).toFixed(2)}× ATR`);
    } else {
      reasons.push('Market ranging/sideways (EMA20/50 compressed)');
    }

    // Strict BUY / SELL / WAIT decision (never force BUY/SELL)
    let signal = 'WAIT';
    if (!isSideways && emaBullAligned && priceBull && bullishCandle && rsiBull) {
      signal = 'BUY';
    } else if (!isSideways && emaBearAligned && priceBear && bearishCandle && rsiBear) {
      signal = 'SELL';
    }

    const signalStrength =
      signal === 'WAIT' ? 'NONE' : confluenceScore >= 85 ? 'STRONG' : 'STANDARD';

    // Recent 5 closed candles taker volume stats
    const volSlice = closedCandles.slice(-5);
    const totalVol = volSlice.reduce((s, c) => s + (c.volume || 0), 0);
    const buyVol = volSlice.reduce((s, c) => s + (c.buyVolume || 0), 0);
    const sellVol = volSlice.reduce((s, c) => s + (c.sellVolume || 0), 0);
    const buyPct = totalVol > 0 ? (buyVol / totalVol) * 100 : 50;
    const sellPct = 100 - buyPct;

    return {
      valid: true,
      interval,
      signal,
      signalStrength,
      confluenceScore,
      reasons,
      candleTime: last.time,
      candleCloseTime: last.closeTime,
      price: last.close,
      ema20,
      ema50,
      ema200,
      ema20Series,
      ema50Series,
      ema200Series,
      bb,
      rsi,
      atr,
      structure,
      isSideways,
      candles: closedCandles,
      volumeStats: {
        totalVol,
        buyVol,
        sellVol,
        buyPct,
        sellPct,
        netDelta: buyVol - sellVol
      }
    };
  }

  async function fetchKlines(interval, limit = 500) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const url = `https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=${interval}&limit=${limit}`;
      const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (!res.ok) return { ok: false, error: `HTTP ${res.status}`, candles: [] };
      const raw = await res.json();
      if (!Array.isArray(raw)) return { ok: false, error: 'Malformed klines response', candles: [] };

      const candles = raw.map((k) => {
        const volume = parseFloat(k[5]) || 0;
        const buyVolume = parseFloat(k[9]) || 0;
        const sellVolume = Math.max(0, volume - buyVolume);
        return {
          time: Number(k[0]),
          open: parseFloat(k[1]),
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close: parseFloat(k[4]),
          volume,
          closeTime: Number(k[6]),
          buyVolume,
          sellVolume
        };
      });
      return { ok: true, error: null, candles };
    } catch (err) {
      clearTimeout(timer);
      return { ok: false, error: err?.message || 'Network error', candles: [] };
    }
  }

  async function fetchPaxgTakerDelta() {
    const res = await fetchKlines('1h', 6);
    if (!res.ok) return null;
    const split = validateAndSplitCandles(res.candles, '1h');
    // Use up to last 5 closed candles (or available closed candles)
    const closed = split.closed.length > 0 ? split.closed.slice(-5) : res.candles.slice(0, -1);
    if (closed.length === 0) return null;

    let buyVol = 0;
    let sellVol = 0;
    closed.forEach((k) => {
      buyVol += k.buyVolume || 0;
      sellVol += k.sellVolume || 0;
    });

    const totalVol = buyVol + sellVol;
    const buyPct = totalVol > 0 ? (buyVol / totalVol) * 100 : 50;
    const sellPct = 100 - buyPct;
    const takerDelta = buyVol - sellVol;

    return { buyVol, sellVol, buyPct, sellPct, takerDelta, source: 'PAXG TAKER DELTA (BINANCE)' };
  }

  function calibrateCandles(candles, liveSpot) {
    if (!candles || candles.length === 0 || !Number.isFinite(liveSpot)) return { calibrated: candles, offset: 0 };
    const rawLastClose = candles[candles.length - 1].close;
    const offset = liveSpot - rawLastClose;
    const calibrated = candles.map((c) => ({
      ...c,
      open: c.open + offset,
      high: c.high + offset,
      low: c.low + offset,
      close: c.close + offset
    }));
    return { calibrated, offset };
  }

  async function runMultiTimeframeQuant(liveSpot) {
    if (!Number.isFinite(liveSpot) || liveSpot <= 0) return null;

    const [r15, r1h, r4h] = await Promise.all([
      fetchKlines('15m', 500),
      fetchKlines('1h', 500),
      fetchKlines('4h', 500)
    ]);

    const processTf = (res, interval) => {
      if (!res.ok) return { valid: false, signal: 'WAIT', reason: res.error, confluenceScore: 0 };
      const split = validateAndSplitCandles(res.candles, interval);
      if (!split.valid || split.stale) {
        return {
          valid: false,
          signal: 'WAIT',
          reason: split.stale ? 'Stale candle data' : split.reason,
          confluenceScore: 0
        };
      }
      const { calibrated, offset } = calibrateCandles(split.closed, liveSpot);
      const evaluation = evaluateClosedCandles(calibrated, interval);
      return {
        ...evaluation,
        formingCandle: split.forming,
        gapCount: split.gapCount,
        calibrationOffset: offset
      };
    };

    return {
      '15M': processTf(r15, '15m'),
      '1H': processTf(r1h, '1h'),
      '4H': processTf(r4h, '4h')
    };
  }

  const api = {
    calcEMASeries,
    calcEMA,
    calcBB,
    calcRSI,
    calcATR,
    validateAndSplitCandles,
    detectMarketStructure,
    evaluateClosedCandles,
    calibrateCandles,
    fetchKlines,
    fetchPaxgTakerDelta,
    runMultiTimeframeQuant
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.XAUApp = root.XAUApp || {};
    root.XAUApp.quant = api;
  }
})(typeof window !== 'undefined' ? window : null);
