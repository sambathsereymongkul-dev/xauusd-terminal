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

  /**
   * Linearly Weighted Moving Average (LWMA) series for BBMA (MA 5/10 High & Low).
   */
  function calcLWMASeries(values, period) {
    if (!Array.isArray(values) || values.length === 0 || period <= 0) return [];
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    const weightSum = (period * (period + 1)) / 2;
    for (let i = period - 1; i < values.length; i++) {
      let sum = 0;
      let valid = true;
      for (let w = 0; w < period; w++) {
        const v = Number(values[i - period + 1 + w]);
        if (!Number.isFinite(v)) {
          valid = false;
          break;
        }
        sum += v * (w + 1);
      }
      if (valid) out[i] = sum / weightSum;
    }
    return out;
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
    const weekendClosed = isWeekendMarketClosed(nowMs);
    // Stale if last closed candle ended more than 2.5 intervals ago (unless Forex/Gold market is closed for the weekend)
    const stale = !forming && !weekendClosed && nowMs - lastClosed.closeTime > expectedMs * 2.5;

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
    const leftBars = 5;
    const rightBars = 5;

    // Symmetric TradingView ta.pivothigh(5, 5) / ta.pivotlow(5, 5) on closed candles
    let pivotHigh = null;
    let pivotLow = null;
    for (let p = n - 1 - rightBars; p >= leftBars; p--) {
      if (pivotHigh === null) {
        let isHigh = true;
        for (let l = 1; l <= leftBars; l++) {
          if (closedCandles[p].high < closedCandles[p - l].high) { isHigh = false; break; }
        }
        if (isHigh) {
          for (let r = 1; r <= rightBars; r++) {
            if (closedCandles[p].high <= closedCandles[p + r].high) { isHigh = false; break; }
          }
        }
        if (isHigh) pivotHigh = closedCandles[p].high;
      }
      if (pivotLow === null) {
        let isLow = true;
        for (let l = 1; l <= leftBars; l++) {
          if (closedCandles[p].low > closedCandles[p - l].low) { isLow = false; break; }
        }
        if (isLow) {
          for (let r = 1; r <= rightBars; r++) {
            if (closedCandles[p].low >= closedCandles[p + r].low) { isLow = false; break; }
          }
        }
        if (isLow) pivotLow = closedCandles[p].low;
      }
      if (pivotHigh !== null && pivotLow !== null) break;
    }

    const prevWindow = closedCandles.slice(n - 25, n - 5);
    const recentWindow = closedCandles.slice(n - 5, n - 1);

    const priorSwingHigh = pivotHigh !== null ? pivotHigh : Math.max(...prevWindow.map((c) => c.high));
    const priorSwingLow = pivotLow !== null ? pivotLow : Math.min(...prevWindow.map((c) => c.low));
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

    // Unmitigated Fair Value Gap (FVG) in last 12 closed candles
    let bullFvg = null;
    let bearFvg = null;
    for (let i = Math.max(2, n - 12); i < n; i++) {
      if (closedCandles[i].low > closedCandles[i - 2].high) {
        const lowEdge = closedCandles[i - 2].high;
        const mitigated = closedCandles.slice(i + 1).some((b) => b.close < lowEdge);
        if (!mitigated) bullFvg = (closedCandles[i].low + lowEdge) / 2;
      }
      if (closedCandles[i].high < closedCandles[i - 2].low) {
        const highEdge = closedCandles[i - 2].low;
        const mitigated = closedCandles.slice(i + 1).some((b) => b.close > highEdge);
        if (!mitigated) bearFvg = (closedCandles[i].high + highEdge) / 2;
      }
    }

    // Unmitigated Order Blocks (last opposing candle before strong displacement)
    let bullOb = null;
    let bearOb = null;
    for (let i = Math.max(1, n - 18); i < n - 1; i++) {
      const c = closedCandles[i];
      const next = closedCandles[i + 1];
      const nextBody = Math.abs(next.close - next.open);
      const nextRange = next.high - next.low;
      if (c.close < c.open && next.close > next.open && nextBody > nextRange * 0.55 && next.close > c.high) {
        const invalidated = closedCandles.slice(i + 2).some((b) => b.close < c.low);
        if (!invalidated) bullOb = { low: c.low, high: c.high, mid: (c.low + c.high) / 2 };
      }
      if (c.close > c.open && next.close < next.open && nextBody > nextRange * 0.55 && next.close < c.low) {
        const invalidated = closedCandles.slice(i + 2).some((b) => b.close > c.high);
        if (!invalidated) bearOb = { low: c.low, high: c.high, mid: (c.low + c.high) / 2 };
      }
    }

    // Recent Liquidity Sweep (last 5 bars wicked past priorSwingLow/High and closed back inside)
    const sweepSlice = closedCandles.slice(Math.max(0, n - 5));
    const bullSweep = sweepSlice.some((b) => b.low < priorSwingLow && b.close > priorSwingLow);
    const bearSweep = sweepSlice.some((b) => b.high > priorSwingHigh && b.close < priorSwingHigh);

    // 30-bar Dealing Range: Premium / Discount / OTE (62% - 79% retracement)
    const rangeSlice = closedCandles.slice(Math.max(0, n - 30));
    const rangeHigh = Math.max(...rangeSlice.map((c) => c.high));
    const rangeLow = Math.min(...rangeSlice.map((c) => c.low));
    const rangeSpan = rangeHigh - rangeLow;
    const equilibrium = rangeLow + rangeSpan * 0.5;
    const zone = last.close < equilibrium ? 'DISCOUNT' : last.close > equilibrium ? 'PREMIUM' : 'EQUILIBRIUM';
    const inBullOte =
      rangeSpan > 0 && last.close >= rangeLow + rangeSpan * 0.21 && last.close <= rangeLow + rangeSpan * 0.38;
    const inBearOte =
      rangeSpan > 0 && last.close >= rangeLow + rangeSpan * 0.62 && last.close <= rangeLow + rangeSpan * 0.79;

    return {
      bos,
      choch,
      mss,
      bullFvg,
      bearFvg,
      bullOb,
      bearOb,
      bullSweep,
      bearSweep,
      rangeHigh,
      rangeLow,
      equilibrium,
      zone,
      inBullOte,
      inBearOte,
      priorSwingHigh,
      priorSwingLow
    };
  }

  /**
   * ICT Optimal Trade Entry (OTE Zone: 61.8% - 78.6%, Sweet Spot 70.5%)
   * derived from the most recent confirmed pivot swing leg.
   */
  function computeOteZone(closedCandles, structure) {
    const n = Array.isArray(closedCandles) ? closedCandles.length : 0;
    if (n < 20) return null;

    const leftBars = 5;
    const rightBars = 5;
    let lastHigh = null;
    let lastLow = null;
    for (let p = n - 1 - rightBars; p >= leftBars; p--) {
      if (!lastHigh) {
        let isH = true;
        for (let l = 1; l <= leftBars; l++) if (closedCandles[p].high < closedCandles[p - l].high) { isH = false; break; }
        if (isH) for (let r = 1; r <= rightBars; r++) if (closedCandles[p].high <= closedCandles[p + r].high) { isH = false; break; }
        if (isH) lastHigh = { price: closedCandles[p].high, idx: p, time: closedCandles[p].time };
      }
      if (!lastLow) {
        let isL = true;
        for (let l = 1; l <= leftBars; l++) if (closedCandles[p].low > closedCandles[p - l].low) { isL = false; break; }
        if (isL) for (let r = 1; r <= rightBars; r++) if (closedCandles[p].low >= closedCandles[p + r].low) { isL = false; break; }
        if (isL) lastLow = { price: closedCandles[p].low, idx: p, time: closedCandles[p].time };
      }
      if (lastHigh && lastLow) break;
    }

    const slice = closedCandles.slice(Math.max(0, n - 50));
    const swingHigh = lastHigh ? lastHigh.price : Math.max(...slice.map((c) => c.high));
    const swingLow = lastLow ? lastLow.price : Math.min(...slice.map((c) => c.low));
    const span = swingHigh - swingLow;
    if (!Number.isFinite(span) || span <= 0) return null;

    // Determine active impulse direction
    let direction = 'BULL';
    if (structure?.bos === 'BEARISH_BOS' || structure?.mss === 'BEARISH_MSS') direction = 'BEAR';
    else if (structure?.bos === 'BULLISH_BOS' || structure?.mss === 'BULLISH_MSS') direction = 'BULL';
    else if (lastLow && lastHigh && lastLow.idx > lastHigh.idx) direction = 'BEAR';

    const price = closedCandles[n - 1].close;
    let eq, fib618, fib705, fib786, tp1, tp2, slInvalidation, inOte;

    if (direction === 'BULL') {
      eq = swingHigh - span * 0.5;
      fib618 = swingHigh - span * 0.618;
      fib705 = swingHigh - span * 0.705;
      fib786 = swingHigh - span * 0.786;
      tp1 = swingHigh;
      tp2 = swingHigh + span * 0.272;
      slInvalidation = swingLow;
      inOte = price <= fib618 && price >= fib786;
    } else {
      eq = swingLow + span * 0.5;
      fib618 = swingLow + span * 0.618;
      fib705 = swingLow + span * 0.705;
      fib786 = swingLow + span * 0.786;
      tp1 = swingLow;
      tp2 = swingLow - span * 0.272;
      slInvalidation = swingHigh;
      inOte = price >= fib618 && price <= fib786;
    }

    const nearSweetSpot = Math.abs(price - fib705) <= span * 0.06;
    return {
      direction,
      swingHigh: Number(swingHigh.toFixed(2)),
      swingLow: Number(swingLow.toFixed(2)),
      eq: Number(eq.toFixed(2)),
      fib618: Number(fib618.toFixed(2)),
      fib705: Number(fib705.toFixed(2)),
      fib786: Number(fib786.toFixed(2)),
      tp1: Number(tp1.toFixed(2)),
      tp2: Number(tp2.toFixed(2)),
      slInvalidation: Number(slInvalidation.toFixed(2)),
      inOte,
      nearSweetSpot,
      statusText: inOte
        ? `In ${nearSweetSpot ? '70.5%' : '61.8–78.6%'} OTE ($${fib705.toFixed(2)})`
        : 'Waiting for OTE Pullback'
    };
  }

  /**
   * Real Buy/Sell Order Flow Volume, Net Delta, CVD, and 1.3x Volume Spike filter.
   */
  function computeOrderFlowVolume(closedCandles, ote, orderbookSnapshot) {
    const n = Array.isArray(closedCandles) ? closedCandles.length : 0;
    if (n < 20) return null;

    const lookback = closedCandles.slice(-30);
    let cvd = 0;
    const perBar = lookback.map((c) => {
      const range = Math.max(1e-6, c.high - c.low);
      const hasRawSplit =
        Number.isFinite(c.buyVolume) &&
        Number.isFinite(c.sellVolume) &&
        c.buyVolume + c.sellVolume > 0 &&
        Math.abs(c.buyVolume - c.sellVolume) > 1e-6;
      let buyVol, sellVol;
      if (hasRawSplit) {
        buyVol = c.buyVolume;
        sellVol = c.sellVolume;
      } else {
        const baseVol = Number.isFinite(c.volume) && c.volume > 0 ? c.volume : range * 100;
        const buyRatio = Math.max(0, Math.min(1, (c.close - c.low) / range));
        buyVol = baseVol * buyRatio;
        sellVol = baseVol * (1 - buyRatio);
      }
      const total = buyVol + sellVol;
      const delta = buyVol - sellVol;
      cvd += delta;
      return { buyVol, sellVol, total, delta };
    });

    const lastBar = perBar[perBar.length - 1];
    const avgVol = perBar.slice(-21, -1).reduce((s, b) => s + b.total, 0) / 20;
    const volumeRatio = avgVol > 0 ? lastBar.total / avgVol : 1;
    const volumeSpike = volumeRatio >= 1.3;
    const buyPct = lastBar.total > 0 ? (lastBar.buyVol / lastBar.total) * 100 : 50;
    const sellPct = 100 - buyPct;

    // Cross-check OANDA Order Book buckets inside OTE zone if available
    let obBidWall = false;
    let obAskWall = false;
    if (ote && orderbookSnapshot?.ok && Array.isArray(orderbookSnapshot.orderBook?.buckets)) {
      const lo = Math.min(ote.fib618, ote.fib786);
      const hi = Math.max(ote.fib618, ote.fib786);
      const zoneBuckets = orderbookSnapshot.orderBook.buckets.filter((b) => b.price >= lo && b.price <= hi);
      const sumBid = zoneBuckets.reduce((s, b) => s + (Number(b.longCountPercent) || 0), 0);
      const sumAsk = zoneBuckets.reduce((s, b) => s + (Number(b.shortCountPercent) || 0), 0);
      obBidWall = sumBid > sumAsk * 1.1 && sumBid > 0;
      obAskWall = sumAsk > sumBid * 1.1 && sumAsk > 0;
    }

    const bullFlow = (lastBar.delta > 0 && buyPct > 55) || obBidWall;
    const bearFlow = (lastBar.delta < 0 && sellPct > 55) || obAskWall;

    return {
      buyVol: Number(lastBar.buyVol.toFixed(2)),
      sellVol: Number(lastBar.sellVol.toFixed(2)),
      netDelta: Number(lastBar.delta.toFixed(2)),
      cvd: Number(cvd.toFixed(2)),
      buyPct: Number(buyPct.toFixed(1)),
      sellPct: Number(sellPct.toFixed(1)),
      avgVol: Number(avgVol.toFixed(2)),
      volumeRatio: Number(volumeRatio.toFixed(2)),
      volumeSpike,
      obBidWall,
      obAskWall,
      bullFlow,
      bearFlow
    };
  }

  function getKillzoneLabel(utcMs) {
    if (!Number.isFinite(utcMs)) return 'OFF-PEAK';
    const utcH = new Date(utcMs).getUTCHours();
    if (utcH >= 7 && utcH < 11) return 'LDN KILLZONE';
    if (utcH >= 12 && utcH < 17) return 'NY KILLZONE';
    if (utcH >= 0 && utcH < 6) return 'ASIAN CONSOLIDATION';
    return 'TRANSITION';
  }

  function evaluateIctPillar(closedCandles, structure, direction) {
    const last = closedCandles[closedCandles.length - 1];
    const killzone = getKillzoneLabel(last?.time);
    const activeKz = killzone === 'LDN KILLZONE' || killzone === 'NY KILLZONE';

    const bullStruct =
      structure.bos === 'BULLISH_BOS' || structure.mss === 'BULLISH_MSS' || structure.choch === 'BULLISH_CHOCH';
    const bearStruct =
      structure.bos === 'BEARISH_BOS' || structure.mss === 'BEARISH_MSS' || structure.choch === 'BEARISH_CHOCH';
    const bullZone = structure.zone === 'DISCOUNT' || structure.inBullOte;
    const bearZone = structure.zone === 'PREMIUM' || structure.inBearOte;

    const tags = [];
    let aligned = false;
    if (direction === 'BUY') {
      const hasZone = Boolean(structure.bullFvg || structure.bullOb || structure.bullSweep);
      aligned = (bullStruct || hasZone) && (bullZone || structure.bullSweep);
      if (structure.bullSweep) tags.push('ICT: Liquidity Sweep');
      if (structure.bullFvg) tags.push('ICT: Unmitigated FVG');
      if (structure.bullOb) tags.push('ICT: Bullish OB');
      if (structure.inBullOte) tags.push('ICT: 62-79% OTE');
      else if (structure.zone === 'DISCOUNT') tags.push('ICT: Discount');
    } else if (direction === 'SELL') {
      const hasZone = Boolean(structure.bearFvg || structure.bearOb || structure.bearSweep);
      aligned = (bearStruct || hasZone) && (bearZone || structure.bearSweep);
      if (structure.bearSweep) tags.push('ICT: Liquidity Sweep');
      if (structure.bearFvg) tags.push('ICT: Unmitigated FVG');
      if (structure.bearOb) tags.push('ICT: Bearish OB');
      if (structure.inBearOte) tags.push('ICT: 62-79% OTE');
      else if (structure.zone === 'PREMIUM') tags.push('ICT: Premium');
    }
    if (activeKz && aligned) tags.push(`ICT: ${killzone}`);

    return {
      aligned,
      killzone,
      activeKillzone: activeKz,
      zone: structure.zone,
      inOte: direction === 'BUY' ? structure.inBullOte : structure.inBearOte,
      tags,
      invalidationBull: structure.bullOb?.low || structure.priorSwingLow,
      invalidationBear: structure.bearOb?.high || structure.priorSwingHigh
    };
  }

  function evaluateBbmaPillar(closedCandles, ema50, direction) {
    const n = closedCandles.length;
    const highs = closedCandles.map((c) => c.high);
    const lows = closedCandles.map((c) => c.low);
    const closes = closedCandles.map((c) => c.close);

    const lwma5H = calcLWMASeries(highs, 5);
    const lwma5L = calcLWMASeries(lows, 5);
    const lwma10H = calcLWMASeries(highs, 10);
    const lwma10L = calcLWMASeries(lows, 10);

    const idx = n - 1;
    const last = closedCandles[idx];
    const bbNow = calcBB(closes, 20, 2);
    if (!bbNow || lwma5H[idx] === null || lwma10L[idx] === null) {
      return { aligned: false, phase: 'NEUTRAL', tags: [] };
    }

    // Check recent 8 bars for Extreme & CSAK
    let recentLowExtreme = false;
    let recentHighExtreme = false;
    let recentBullCsak = false;
    let recentBearCsak = false;
    for (let k = Math.max(20, n - 8); k < n; k++) {
      const bbk = calcBB(closes.slice(0, k + 1), 20, 2);
      if (!bbk) continue;
      if (lwma5L[k] !== null && lwma5L[k] < bbk.lower) recentLowExtreme = true;
      if (lwma5H[k] !== null && lwma5H[k] > bbk.upper) recentHighExtreme = true;
      const ck = closedCandles[k];
      if (lwma5H[k] !== null && lwma10H[k] !== null && ck.close > bbk.mid && ck.close > lwma5H[k] && ck.close > lwma10H[k]) {
        recentBullCsak = true;
      }
      if (lwma5L[k] !== null && lwma10L[k] !== null && ck.close < bbk.mid && ck.close < lwma5L[k] && ck.close < lwma10L[k]) {
        recentBearCsak = true;
      }
    }

    let phase = 'NEUTRAL';
    const currBullCsak = last.close > bbNow.mid && last.close > lwma5H[idx] && last.close > lwma10H[idx];
    const currBearCsak = last.close < bbNow.mid && last.close < lwma5L[idx] && last.close < lwma10L[idx];
    const bullReentry =
      recentBullCsak && last.low <= Math.max(lwma5L[idx], lwma10L[idx]) && last.close > bbNow.mid && last.close > ema50;
    const bearReentry =
      recentBearCsak && last.high >= Math.min(lwma5H[idx], lwma10H[idx]) && last.close < bbNow.mid && last.close < ema50;

    if (bullReentry || bearReentry) phase = 'RE_ENTRY';
    else if (currBullCsak || currBearCsak) phase = 'CSAK';
    else if ((recentLowExtreme && last.close > bbNow.lower) || (recentHighExtreme && last.close < bbNow.upper)) {
      phase = 'MHV';
    } else if (lwma5H[idx] > bbNow.upper || lwma5L[idx] < bbNow.lower) {
      phase = 'EXTREME';
    }

    let aligned = false;
    const tags = [];
    if (direction === 'BUY') {
      aligned = bullReentry || currBullCsak || (recentLowExtreme && last.close > bbNow.mid);
      if (bullReentry) tags.push('BBMA: Re-entry');
      else if (currBullCsak) tags.push('BBMA: CSAK Bull');
      else if (recentLowExtreme && last.close > bbNow.lower) tags.push('BBMA: MHV');
    } else if (direction === 'SELL') {
      aligned = bearReentry || currBearCsak || (recentHighExtreme && last.close < bbNow.mid);
      if (bearReentry) tags.push('BBMA: Re-entry');
      else if (currBearCsak) tags.push('BBMA: CSAK Bear');
      else if (recentHighExtreme && last.close < bbNow.upper) tags.push('BBMA: MHV');
    }

    return {
      aligned,
      phase,
      tags,
      lwma5High: lwma5H[idx],
      lwma5Low: lwma5L[idx],
      lwma10High: lwma10H[idx],
      lwma10Low: lwma10L[idx]
    };
  }

  function evaluateOrderFlowPillar(closedCandles, atr, direction) {
    const n = closedCandles.length;
    const last = closedCandles[n - 1];
    const volLookback = closedCandles.slice(Math.max(0, n - 21), n - 1);
    const avgVol = volLookback.length > 0
      ? volLookback.reduce((s, c) => s + (c.volume || 0), 0) / volLookback.length
      : 0;
    const volumeSpike = avgVol > 0 && (last.volume || 0) >= avgVol * 1.2;
    const lastBody = Math.abs(last.close - last.open);
    const displacement = lastBody >= atr * 0.65;

    // Unmitigated Demand / Supply zone from impulsive move in last 25 bars
    let demandZone = null;
    let supplyZone = null;
    for (let i = Math.max(1, n - 25); i < n - 1; i++) {
      const imp = closedCandles[i + 1];
      const base = closedCandles[i];
      const impBody = Math.abs(imp.close - imp.open);
      if (imp.close > imp.open && impBody >= atr * 1.1) {
        const broken = closedCandles.slice(i + 2).some((b) => b.close < base.low);
        if (!broken) demandZone = { low: base.low, high: base.high };
      }
      if (imp.close < imp.open && impBody >= atr * 1.1) {
        const broken = closedCandles.slice(i + 2).some((b) => b.close > base.high);
        if (!broken) supplyZone = { low: base.low, high: base.high };
      }
    }

    const tags = [];
    let aligned = false;
    let zoneType = null;
    if (direction === 'BUY') {
      const inDemand = Boolean(demandZone && last.close >= demandZone.low);
      aligned = (inDemand || displacement) && (volumeSpike || (last.buyVolume || 0) >= (last.sellVolume || 0));
      if (inDemand) {
        zoneType = 'DEMAND';
        tags.push('OF: Demand Zone');
      }
      if (volumeSpike) tags.push('OF: Vol Spike');
      else if (displacement) tags.push('OF: Displacement');
    } else if (direction === 'SELL') {
      const inSupply = Boolean(supplyZone && last.close <= supplyZone.high);
      aligned = (inSupply || displacement) && (volumeSpike || (last.sellVolume || 0) >= (last.buyVolume || 0));
      if (inSupply) {
        zoneType = 'SUPPLY';
        tags.push('OF: Supply Zone');
      }
      if (volumeSpike) tags.push('OF: Vol Spike');
      else if (displacement) tags.push('OF: Displacement');
    }

    return { aligned, volumeSpike, displacement, zoneType, tags };
  }

  function evaluatePriceActionPillar(closedCandles, direction) {
    const n = closedCandles.length;
    if (n < 3) return { aligned: false, pattern: null, tags: [] };
    const last = closedCandles[n - 1];
    const prev = closedCandles[n - 2];
    const prev2 = closedCandles[n - 3];

    const body = Math.abs(last.close - last.open);
    const range = Math.max(1e-6, last.high - last.low);
    const lowerWick = Math.min(last.open, last.close) - last.low;
    const upperWick = last.high - Math.max(last.open, last.close);

    const bullEngulf = prev.close < prev.open && last.close > last.open && last.close >= prev.open && last.open <= prev.close;
    const bearEngulf = prev.close > prev.open && last.close < last.open && last.close <= prev.open && last.open >= prev.close;
    const bullPin = lowerWick >= body * 1.5 && lowerWick >= range * 0.4 && last.close >= last.low + range * 0.5;
    const bearPin = upperWick >= body * 1.5 && upperWick >= range * 0.4 && last.close <= last.low + range * 0.5;
    const insidePrev = prev.high <= prev2.high && prev.low >= prev2.low;
    const bullInsideBreak = insidePrev && last.close > prev.high;
    const bearInsideBreak = insidePrev && last.close < prev.low;
    const bullMomentumClose = last.close > last.open && last.close > prev.high && body >= range * 0.5;
    const bearMomentumClose = last.close < last.open && last.close < prev.low && body >= range * 0.5;

    let pattern = null;
    const tags = [];
    let aligned = false;

    if (direction === 'BUY') {
      if (bullEngulf) {
        pattern = 'BULLISH_ENGULFING';
        tags.push('PA: Bullish Engulfing');
      } else if (bullPin) {
        pattern = 'BULLISH_PIN_BAR';
        tags.push('PA: Rejection Pin Bar');
      } else if (bullInsideBreak) {
        pattern = 'INSIDE_BAR_BREAKOUT';
        tags.push('PA: Inside Bar Break');
      } else if (bullMomentumClose) {
        pattern = 'BULLISH_CLOSE';
        tags.push('PA: Momentum Close');
      }
      aligned = Boolean(pattern);
    } else if (direction === 'SELL') {
      if (bearEngulf) {
        pattern = 'BEARISH_ENGULFING';
        tags.push('PA: Bearish Engulfing');
      } else if (bearPin) {
        pattern = 'BEARISH_PIN_BAR';
        tags.push('PA: Rejection Pin Bar');
      } else if (bearInsideBreak) {
        pattern = 'INSIDE_BAR_BREAKOUT';
        tags.push('PA: Inside Bar Break');
      } else if (bearMomentumClose) {
        pattern = 'BEARISH_CLOSE';
        tags.push('PA: Momentum Close');
      }
      aligned = Boolean(pattern);
    }

    return { aligned, pattern, tags };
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
    const ote = computeOteZone(closedCandles, structure);
    const obSnap = typeof root !== 'undefined' && root?.XAUApp?.orderbook?.getLatestSnapshot
      ? root.XAUApp.orderbook.getLatestSnapshot()
      : null;
    const orderFlow = computeOrderFlowVolume(closedCandles, ote, obSnap);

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

    const oteAlignedBuy = Boolean(
      ote &&
        ote.direction === 'BULL' &&
        ote.inOte &&
        orderFlow?.bullFlow &&
        orderFlow?.volumeSpike
    );
    const oteAlignedSell = Boolean(
      ote &&
        ote.direction === 'BEAR' &&
        ote.inOte &&
        orderFlow?.bearFlow &&
        orderFlow?.volumeSpike
    );
    const oteOrderFlowGrade = oteAlignedBuy
      ? 'BUY (A+ OTE + Order Flow)'
      : oteAlignedSell
      ? 'SELL (A+ OTE + Order Flow)'
      : signal !== 'WAIT'
      ? `${signal} (Standard)`
      : 'WAIT';

    // 4-Pillar Multi-Strategy Confluence Evaluation
    const evalDir = signal !== 'WAIT' ? signal : emaBullAligned ? 'BUY' : emaBearAligned ? 'SELL' : 'WAIT';
    const ictPillar = evaluateIctPillar(closedCandles, structure, evalDir);
    const bbmaPillar = evaluateBbmaPillar(closedCandles, ema50, evalDir);
    const orderFlowPillar = evaluateOrderFlowPillar(closedCandles, atr, evalDir);
    const priceActionPillar = evaluatePriceActionPillar(closedCandles, evalDir);

    const pillars = {
      ict: ictPillar,
      bbma: bbmaPillar,
      orderFlow: orderFlowPillar,
      priceAction: priceActionPillar
    };
    const pillarCount =
      (ictPillar.aligned ? 1 : 0) +
      (bbmaPillar.aligned ? 1 : 0) +
      (orderFlowPillar.aligned ? 1 : 0) +
      (priceActionPillar.aligned ? 1 : 0);

    let grade = 'No Trade';
    if (signal !== 'WAIT') {
      if (pillarCount >= 3) grade = 'A+';
      else if (pillarCount === 2) grade = 'B';
      else grade = 'No Trade';
    }

    const strategyTags = [
      ...ictPillar.tags,
      ...bbmaPillar.tags,
      ...orderFlowPillar.tags,
      ...priceActionPillar.tags
    ];

    let invalidationLevel = null;
    if (evalDir === 'BUY') {
      invalidationLevel = Number(Math.min(ema50, ictPillar.invalidationBull || ema50).toFixed(2));
    } else if (evalDir === 'SELL') {
      invalidationLevel = Number(Math.max(ema50, ictPillar.invalidationBear || ema50).toFixed(2));
    }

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
      grade,
      pillarCount,
      pillars,
      strategyTags,
      invalidationLevel,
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
      lastRange: Number((last.high - last.low).toFixed(2)),
      structure,
      ote,
      orderFlow,
      oteOrderFlowGrade,
      oteAligned: oteAlignedBuy || oteAlignedSell,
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

  function isWeekendMarketClosed(utcMs) {
    if (!Number.isFinite(utcMs)) return false;
    const d = new Date(utcMs);
    const wd = d.getUTCDay(); // 0=Sun .. 5=Fri, 6=Sat
    const h = d.getUTCHours();
    if (wd === 5 && h >= 22) return true;
    if (wd === 6) return true;
    if (wd === 0 && h < 23) return true;
    return false;
  }

  async function fetchXausSpotFallback(interval) {
    const expectedMs = INTERVAL_MS[interval] || 60 * 60 * 1000;
    const [intraRes, spotRes] = await Promise.all([
      fetch('https://xaus.com/api/v1/intraday?symbol=xau&hours=48', { cache: 'no-store' }),
      fetch('https://xaus.com/api/v1/spot', { cache: 'no-store' }).catch(() => null)
    ]);
    if (!intraRes.ok) throw new Error(`xaus.com HTTP ${intraRes.status}`);
    const intraJson = await intraRes.json();
    const points = Array.isArray(intraJson?.points) ? intraJson.points : [];
    if (points.length === 0) throw new Error('xaus.com returned 0 intraday points');

    let spotPrice = null;
    if (spotRes && spotRes.ok) {
      const sj = await spotRes.json();
      const sp = parseFloat(sj?.spot_usd_oz ?? sj?.xau?.price);
      if (Number.isFinite(sp) && sp > 500) spotPrice = sp;
    }

    const buckets = new Map();
    points
      .filter((pt) => pt && Number.isFinite(pt.t) && Number.isFinite(pt.p) && pt.p > 500)
      .sort((a, b) => a.t - b.t)
      .forEach((pt) => {
        const tMs = pt.t * 1000;
        if (interval !== '1d' && isWeekendMarketClosed(tMs)) return;
        const bTime = Math.floor(tMs / expectedMs) * expectedMs;
        const px = Number(pt.p);
        const cur = buckets.get(bTime);
        if (!cur) {
          buckets.set(bTime, {
            time: bTime,
            open: px,
            high: px,
            low: px,
            close: px,
            volume: 10,
            closeTime: bTime + expectedMs - 1,
            buyVolume: 0,
            sellVolume: 0
          });
        } else {
          cur.high = Math.max(cur.high, px);
          cur.low = Math.min(cur.low, px);
          cur.close = px;
          cur.volume = Math.max(10, Number(((cur.high - cur.low) * 100).toFixed(2)));
        }
      });

    const candles = Array.from(buckets.values()).sort((a, b) => a.time - b.time);
    if (candles.length === 0) throw new Error('No valid XAU/USD candles aggregated');
    if (spotPrice !== null) {
      const last = candles[candles.length - 1];
      last.close = spotPrice;
      last.high = Math.max(last.high, spotPrice);
      last.low = Math.min(last.low, spotPrice);
    }
    return {
      ok: true,
      error: null,
      candles,
      spotPrice: spotPrice ?? candles[candles.length - 1].close,
      source: 'Keyless XAU/USD Spot (xaus.com)'
    };
  }

  async function fetchKlines(interval, limit = 500) {
    // 1. Primary: /api/klines (OANDA:XAUUSD when configured, or TwelveData / Spot-Aligned)
    let primaryErr = null;
    if (typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')) {
      try {
        const ctrlLocal = new AbortController();
        const tLocal = setTimeout(() => ctrlLocal.abort(), 15000);
        const localRes = await fetch(`/api/klines?interval=${encodeURIComponent(interval)}&limit=${encodeURIComponent(limit)}`, {
          signal: ctrlLocal.signal,
          cache: 'no-store'
        });
        clearTimeout(tLocal);
        if (localRes.ok) {
          const localJson = await localRes.json();
          if (localJson?.ok && Array.isArray(localJson.candles) && localJson.candles.length > 0) {
            return { ok: true, error: null, candles: localJson.candles, spotPrice: localJson.spotPrice, source: localJson.source || 'OANDA:XAUUSD' };
          }
          primaryErr = localJson?.error || 'Empty /api/klines response';
        } else {
          primaryErr = `/api/klines HTTP ${localRes.status}`;
        }
      } catch (err) {
        primaryErr = err?.message || '/api/klines network error';
      }
    }

    // 2. Automatic Keyless Spot XAU/USD Backup (CORS-enabled xaus.com, zero crypto)
    try {
      return await fetchXausSpotFallback(interval);
    } catch (fbErr) {
      return {
        ok: false,
        error: `${primaryErr || 'API unavailable'} • Keyless XAU/USD fallback failed: ${fbErr?.message || 'Network error'}`,
        candles: []
      };
    }
  }

  async function runMultiTimeframeQuant(liveSpot) {
    if (!Number.isFinite(liveSpot) || liveSpot <= 0) return null;

    const [r15, r1h, r4h, r1d] = await Promise.all([
      fetchKlines('15m', 500),
      fetchKlines('1h', 500),
      fetchKlines('4h', 500),
      fetchKlines('1d', 500)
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
      // Strictly use XAU/USD candles returned by /api/klines
      const evaluation = evaluateClosedCandles(split.closed, interval);
      return {
        ...evaluation,
        formingCandle: split.forming,
        gapCount: split.gapCount,
        dataSource: res.source || 'Real OHLC'
      };
    };

    return {
      '15M': processTf(r15, '15m'),
      '1H': processTf(r1h, '1h'),
      '4H': processTf(r4h, '4h'),
      '1D': processTf(r1d, '1d')
    };
  }

  const api = {
    calcEMASeries,
    calcEMA,
    calcLWMASeries,
    calcBB,
    calcRSI,
    calcATR,
    validateAndSplitCandles,
    detectMarketStructure,
    computeOteZone,
    computeOrderFlowVolume,
    evaluateClosedCandles,
    isWeekendMarketClosed,
    fetchKlines,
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
