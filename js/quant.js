window.XAUApp = window.XAUApp || {};

window.XAUApp.quant = (() => {
  async function fetchKlines(interval, limit = 220) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const url = `https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=${interval}&limit=${limit}`;
      const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (!res.ok) return null;
      const raw = await res.json();
      if (!Array.isArray(raw) || raw.length < 30) return null;
      return raw.map((k) => {
        const volume = parseFloat(k[5]) || 0;
        const buyVolume = parseFloat(k[9]) || 0;
        const sellVolume = Math.max(0, volume - buyVolume);
        return {
          time: k[0],
          open: parseFloat(k[1]),
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close: parseFloat(k[4]),
          volume,
          buyVolume,
          sellVolume
        };
      });
    } catch (_) {
      clearTimeout(timer);
      return null;
    }
  }

  function calcEMA(values, period) {
    if (values.length < period) return values[values.length - 1] || 0;
    const k = 2 / (period + 1);
    let ema = values.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < values.length; i++) {
      ema = values[i] * k + ema * (1 - k);
    }
    return ema;
  }

  function calcBB(values, period = 20, mult = 2) {
    const slice = values.slice(-period);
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
    if (values.length <= period) return 50;
    let gains = 0;
    let losses = 0;
    for (let i = 1; i <= period; i++) {
      const diff = values[i] - values[i - 1];
      if (diff >= 0) gains += diff;
      else losses -= diff;
    }
    let avgGain = gains / period;
    let avgLoss = losses / period;
    for (let i = period + 1; i < values.length; i++) {
      const diff = values[i] - values[i - 1];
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
    if (candles.length <= period) return 8.0;
    const trs = [];
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i];
      const prevClose = candles[i - 1].close;
      const tr = Math.max(
        c.high - c.low,
        Math.abs(c.high - prevClose),
        Math.abs(c.low - prevClose)
      );
      trs.push(tr);
    }
    let atr = trs.slice(0, period).reduce((a, b) => a + b, 0) / period;
    for (let i = period; i < trs.length; i++) {
      atr = (atr * (period - 1) + trs[i]) / period;
    }
    return atr;
  }

  function detectPatterns(candles, bb) {
    const n = candles.length;
    const last = candles[n - 1];
    const lookback = candles.slice(-20, -2);
    const priorHigh = Math.max(...lookback.map((c) => c.high));
    const priorLow = Math.min(...lookback.map((c) => c.low));

    // Liquidity Sweeps on recent 3 candles
    let bslSweep = false;
    let sslSweep = false;
    for (let i = n - 3; i < n; i++) {
      if (candles[i].high > priorHigh && candles[i].close < priorHigh) bslSweep = true;
      if (candles[i].low < priorLow && candles[i].close > priorLow) sslSweep = true;
    }

    // Fair Value Gap (FVG) in last 10 candles
    let bullFvg = null;
    let bearFvg = null;
    for (let i = n - 10; i < n; i++) {
      if (i < 2) continue;
      if (candles[i].low > candles[i - 2].high) {
        bullFvg = (candles[i].low + candles[i - 2].high) / 2;
      }
      if (candles[i].high < candles[i - 2].low) {
        bearFvg = (candles[i].high + candles[i - 2].low) / 2;
      }
    }

    // BBMA Extreme / Re-Entry check
    const recentClosedBelowBB = candles.slice(-6, -1).some((c) => c.close < bb.lower);
    const recentClosedAboveBB = candles.slice(-6, -1).some((c) => c.close > bb.upper);
    const bbmaBullReEntry = recentClosedBelowBB && last.close >= bb.lower;
    const bbmaBearReEntry = recentClosedAboveBB && last.close <= bb.upper;

    // Swing Structure (A-B-C)
    const firstHalf = candles.slice(-24, -12);
    const secondHalf = candles.slice(-12);
    const hh = Math.max(...secondHalf.map((c) => c.high)) > Math.max(...firstHalf.map((c) => c.high));
    const hl = Math.min(...secondHalf.map((c) => c.low)) > Math.min(...firstHalf.map((c) => c.low));
    const lh = Math.max(...secondHalf.map((c) => c.high)) < Math.max(...firstHalf.map((c) => c.high));
    const ll = Math.min(...secondHalf.map((c) => c.low)) < Math.min(...firstHalf.map((c) => c.low));

    return {
      priorHigh,
      priorLow,
      bslSweep,
      sslSweep,
      bullFvg,
      bearFvg,
      bbmaBullReEntry,
      bbmaBearReEntry,
      bullStructure: hh && hl,
      bearStructure: lh && ll
    };
  }

  function analyzeTimeframe(candles, liveSpot) {
    if (!candles || candles.length < 30) return null;

    // Calibrate PAXGUSDT candles to exact live XAU/USD spot price
    const rawLastClose = candles[candles.length - 1].close;
    const offset = liveSpot - rawLastClose;
    const calibrated = candles.map((c) => ({
      ...c,
      open: c.open + offset,
      high: c.high + offset,
      low: c.low + offset,
      close: c.close + offset
    }));

    const closes = calibrated.map((c) => c.close);
    const price = closes[closes.length - 1];
    const ema20 = calcEMA(closes, 20);
    const ema50 = calcEMA(closes, 50);
    const ema200 = calcEMA(closes, 200);
    const bb = calcBB(closes, 20, 2);
    const rsi = calcRSI(closes, 14);
    const atr = calcATR(calibrated, 14);
    const pat = detectPatterns(calibrated, bb);

    // Compute Buy vs Sell Volume Pressure over recent 5 candles
    const volSlice = calibrated.slice(-5);
    const totalVol = volSlice.reduce((s, c) => s + (c.volume || 0), 0);
    const buyVol = volSlice.reduce((s, c) => s + (c.buyVolume || 0), 0);
    const sellVol = volSlice.reduce((s, c) => s + (c.sellVolume || 0), 0);
    const buyPct = totalVol > 0 ? (buyVol / totalVol) * 100 : 50;
    const sellPct = 100 - buyPct;
    const netDelta = buyVol - sellVol;

    let score = 0;

    // 6. Taker Order-Flow Delta Confirmation (±15)
    if (buyPct >= 55) score += 15;
    else if (sellPct >= 55) score -= 15;

    // 1. Price vs EMA 20 & EMA 50 Trend (±25) — responsive to Price reclaiming EMA 20
    if (price > ema20 && ema20 > ema50) score += 25;
    else if (price > ema20) score += 18;
    else if (price < ema20 && ema20 < ema50) score -= 25;
    else if (price < ema20) score -= 18;

    // 2. RSI(14) Momentum (±20) — avoid chasing oversold SELLs or overbought BUYs
    if (rsi >= 55 && rsi <= 68) score += 20;
    else if (rsi > 68) score -= 18; // Overbought: do NOT chase BUY at the top
    else if (rsi <= 45 && rsi >= 34) score -= 20;
    else if (rsi < 34) score += 18; // Oversold: do NOT chase SELL at the bottom

    // 3. BBMA / Mid-BB Position (±20)
    if (pat.bbmaBullReEntry) score += 20;
    else if (pat.bbmaBearReEntry) score -= 20;
    else if (price > bb.mid) score += 10;
    else if (price < bb.mid) score -= 10;

    // 4. ICT Sweep / FVG (±25)
    if (pat.sslSweep) score += 25;
    else if (pat.bullFvg) score += 15;
    if (pat.bslSweep) score -= 25;
    else if (pat.bearFvg) score -= 15;

    // 5. Swing Structure (±10)
    if (pat.bullStructure) score += 10;
    if (pat.bearStructure) score -= 10;

    const bias = score >= 0 ? 'BUY' : 'SELL';

    // Select strongest matching strategy from real candle triggers
    let strategyName = 'A-B-C Market Structure Shift';
    if (bias === 'BUY') {
      if (pat.sslSweep) strategyName = 'ICT SSL Sweep + Reclaim';
      else if (pat.bbmaBullReEntry) strategyName = 'BBMA Extreme Re-Entry';
      else if (pat.bullFvg) strategyName = 'ICT Bullish FVG';
      else if (pat.bullStructure) strategyName = 'A-B-C Market Structure Shift';
      else strategyName = 'Range Support Bounce';
    } else {
      if (pat.bslSweep) strategyName = 'ICT BSL Sweep Rejection';
      else if (pat.bbmaBearReEntry) strategyName = 'BBMA Extreme Re-Entry';
      else if (pat.bearFvg) strategyName = 'ICT Bearish FVG';
      else if (pat.bearStructure) strategyName = 'A-B-C Market Structure Shift';
      else strategyName = 'Range Resistance Fade';
    }

    return {
      price,
      ema20,
      ema50,
      ema200,
      bb,
      rsi,
      atr,
      pat,
      score,
      bias,
      strategyName,
      candles: calibrated,
      volumeStats: {
        totalVol,
        buyVol,
        sellVol,
        buyPct,
        sellPct,
        netDelta
      }
    };
  }

  async function runMultiTimeframeQuant(liveSpot) {
    const [c15, c1h, c4h] = await Promise.all([
      fetchKlines('15m', 220),
      fetchKlines('1h', 220),
      fetchKlines('4h', 220)
    ]);

    if (!c15 && !c1h && !c4h) return null;

    return {
      '15M': analyzeTimeframe(c15, liveSpot),
      '1H': analyzeTimeframe(c1h, liveSpot),
      '4H': analyzeTimeframe(c4h, liveSpot)
    };
  }

  async function fetchPaxgTakerDelta() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    try {
      const url = 'https://api.binance.com/api/v3/klines?symbol=PAXGUSDT&interval=1h&limit=5';
      const res = await fetch(url, { signal: controller.signal, cache: 'no-store' });
      clearTimeout(timer);
      if (!res.ok) return null;
      const raw = await res.json();
      if (!Array.isArray(raw) || raw.length === 0) return null;

      let buyVol = 0;
      let sellVol = 0;
      raw.forEach((k) => {
        const total = parseFloat(k[5]) || 0;
        const takerBuy = parseFloat(k[9]) || 0;
        const takerSell = Math.max(0, total - takerBuy);
        buyVol += takerBuy;
        sellVol += takerSell;
      });

      const totalVol = buyVol + sellVol;
      const buyPct = totalVol > 0 ? (buyVol / totalVol) * 100 : 50;
      const sellPct = 100 - buyPct;
      const takerDelta = buyVol - sellVol;

      return { buyVol, sellVol, buyPct, sellPct, takerDelta, source: 'PAXG TAKER DELTA (BINANCE)' };
    } catch (_) {
      clearTimeout(timer);
      return null;
    }
  }

  return { runMultiTimeframeQuant, fetchPaxgTakerDelta, fetchKlines };
})();
