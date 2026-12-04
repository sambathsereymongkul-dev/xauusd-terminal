'use strict';

const quant = require('../js/quant.js');
const backtest = require('../js/backtest.js');

function evalWithFilter(closedCandles, filterMode) {
  if (closedCandles.length < 205) return { valid: false, signal: 'WAIT' };
  const closes = closedCandles.map((c) => c.close);
  const e20 = quant.calcEMASeries(closes, 20);
  const e50 = quant.calcEMASeries(closes, 50);
  const e200 = quant.calcEMASeries(closes, 200);
  const idx = closedCandles.length - 1;
  const ema20 = e20[idx], ema50 = e50[idx], ema200 = e200[idx];
  const rsi = quant.calcRSI(closes, 14);
  const atr = quant.calcATR(closedCandles, 14);
  if (ema20 === null || ema50 === null || ema200 === null || rsi === null || atr === null || atr <= 0) {
    return { valid: false, signal: 'WAIT' };
  }

  const last = closedCandles[idx];
  const struct = quant.detectMarketStructure(closedCandles);
  const emaBull = ema20 > ema50 && ema50 > ema200;
  const emaBear = ema20 < ema50 && ema50 < ema200;
  const rsiBull = rsi > 50 && rsi < 70;
  const rsiBear = rsi < 50 && rsi > 30;
  const candleBull = last.close > ema20 && last.close > last.open;
  const candleBear = last.close < ema20 && last.close < last.open;
  const structBull = struct.bos === 'BULLISH_BOS' || struct.mss === 'BULLISH_MSS' || Boolean(struct.bullFvg);
  const structBear = struct.bos === 'BEARISH_BOS' || struct.mss === 'BEARISH_MSS' || Boolean(struct.bearFvg);
  const notSideways = Math.abs(ema20 - ema50) / atr >= 0.15;

  let signal = 'WAIT';
  if (filterMode === 'A') {
    if (emaBull) signal = 'BUY';
    else if (emaBear) signal = 'SELL';
  } else if (filterMode === 'B') {
    if (emaBull && rsiBull) signal = 'BUY';
    else if (emaBear && rsiBear) signal = 'SELL';
  } else if (filterMode === 'C') {
    if (emaBull && rsiBull && candleBull) signal = 'BUY';
    else if (emaBear && rsiBear && candleBear) signal = 'SELL';
  } else if (filterMode === 'D') {
    if (emaBull && rsiBull && structBull) signal = 'BUY';
    else if (emaBear && rsiBear && structBear) signal = 'SELL';
  } else if (filterMode === 'E') {
    if (notSideways && emaBull && rsiBull && candleBull && structBull) signal = 'BUY';
    else if (notSideways && emaBear && rsiBear && candleBear && structBear) signal = 'SELL';
  } else if (filterMode === 'PULLBACK_ATR') {
    // Only enter when price is not over-extended (> 1.0 ATR from EMA20)
    const distFromEma20 = Math.abs(last.close - ema20);
    if (notSideways && emaBull && rsiBull && candleBull && distFromEma20 <= atr * 1.0) signal = 'BUY';
    else if (notSideways && emaBear && rsiBear && candleBear && distFromEma20 <= atr * 1.0) signal = 'SELL';
  }

  return { valid: true, signal, atr, ema20, ema50, ema200, rsi };
}

function runCustomBacktest(candles, { interval = '1h', filterMode = 'BASE', slDist = 10.0, atrSlMult = null, rrRatio = 2.5, spread = 0.4, feePerLot = 7.0, riskPct = 1.0, initialBalance = 10000 }) {
  let equity = initialBalance;
  let peak = initialBalance;
  let maxDdUsd = 0, maxDdPct = 0;
  const trades = [];
  let i = 205;

  while (i < candles.length - 2) {
    const slice = candles.slice(0, i + 1);
    const ev = filterMode === 'BASE' ? quant.evaluateClosedCandles(slice, interval) : evalWithFilter(slice, filterMode);
    if (!ev.valid || (ev.signal !== 'BUY' && ev.signal !== 'SELL')) {
      i += 1;
      continue;
    }

    const entryBar = candles[i + 1];
    const dir = ev.signal;
    const tradeSlDist = atrSlMult ? Math.max(8.0, ev.atr * atrSlMult) : slDist;
    const tradeTpDist = tradeSlDist * rrRatio;
    const entryPrice = dir === 'BUY' ? entryBar.open + spread / 2 : entryBar.open - spread / 2;
    const slPrice = dir === 'BUY' ? entryPrice - tradeSlDist : entryPrice + tradeSlDist;
    const tpPrice = dir === 'BUY' ? entryPrice + tradeTpDist : entryPrice - tradeTpDist;

    const dollarRisk = equity * (riskPct / 100);
    const lots = dollarRisk / (tradeSlDist * 100);
    const commission = lots * feePerLot;

    let exitReason = 'OPEN_END', exitPrice = entryPrice, exitIdx = candles.length - 1;
    for (let j = i + 1; j < candles.length; j++) {
      const b = candles[j];
      if (dir === 'BUY') {
        if (b.low <= slPrice) { exitReason = 'SL'; exitPrice = slPrice; exitIdx = j; break; }
        if (b.high >= tpPrice) { exitReason = 'TP'; exitPrice = tpPrice; exitIdx = j; break; }
      } else {
        if (b.high >= slPrice) { exitReason = 'SL'; exitPrice = slPrice; exitIdx = j; break; }
        if (b.low <= tpPrice) { exitReason = 'TP'; exitPrice = tpPrice; exitIdx = j; break; }
      }
    }
    if (exitReason === 'OPEN_END') break;

    const diff = dir === 'BUY' ? exitPrice - entryPrice : entryPrice - exitPrice;
    const netPnl = diff * lots * 100 - commission;
    const rMult = netPnl / dollarRisk;
    equity += netPnl;
    if (equity > peak) peak = equity;
    const ddUsd = peak - equity;
    const ddPct = (ddUsd / peak) * 100;
    if (ddUsd > maxDdUsd) maxDdUsd = ddUsd;
    if (ddPct > maxDdPct) maxDdPct = ddPct;

    trades.push({
      dir, entryTime: entryBar.time, exitTime: candles[exitIdx].time,
      barsHeld: exitIdx - i, atrAtEntry: ev.atr, distFromEma20: Math.abs(slice[slice.length - 1].close - ev.ema20),
      rsiAtEntry: ev.rsi, entryPrice, slPrice, tpPrice, exitPrice, exitReason, lots, dollarRisk, commission, netPnl, rMult
    });
    i = exitIdx + 1;
  }

  const wins = trades.filter((t) => t.netPnl > 0);
  const losses = trades.filter((t) => t.netPnl <= 0);
  const grossW = wins.reduce((s, t) => s + t.netPnl, 0);
  const grossL = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
  const avgWin = wins.length ? grossW / wins.length : 0;
  const avgLoss = losses.length ? -grossL / losses.length : 0;
  const expectancy = trades.length ? (equity - initialBalance) / trades.length : 0;
  const longs = trades.filter((t) => t.dir === 'BUY');
  const shorts = trades.filter((t) => t.dir === 'SELL');

  return {
    totalTrades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: trades.length ? Number(((wins.length / trades.length) * 100).toFixed(2)) : 0,
    netPnl: Number((equity - initialBalance).toFixed(2)),
    profitFactor: grossL > 0 ? Number((grossW / grossL).toFixed(2)) : (grossW > 0 ? 'Inf' : 0),
    maxDdPct: Number(maxDdPct.toFixed(2)),
    avgWin: Number(avgWin.toFixed(2)),
    avgLoss: Number(avgLoss.toFixed(2)),
    expectancy: Number(expectancy.toFixed(2)),
    longPerf: `${longs.filter((t) => t.netPnl > 0).length}/${longs.length} ($${longs.reduce((s, t) => s + t.netPnl, 0).toFixed(2)})`,
    shortPerf: `${shorts.filter((t) => t.netPnl > 0).length}/${shorts.length} ($${shorts.reduce((s, t) => s + t.netPnl, 0).toFixed(2)})`,
    trades
  };
}

async function main() {
  const [r15, r1h, r4h] = await Promise.all([
    quant.fetchKlines('15m', 1000),
    quant.fetchKlines('1h', 1000),
    quant.fetchKlines('4h', 1000)
  ]);

  const c15 = quant.validateAndSplitCandles(r15.candles, '15m').closed;
  const c1h = quant.validateAndSplitCandles(r1h.candles, '1h').closed;
  const c4h = quant.validateAndSplitCandles(r4h.candles, '4h').closed;

  console.log('=== 1. TIMEFRAME BACKTESTS (SEPARATE, $10 SL, 1:2.5 RR, $0.40 SPREAD, $7/LOT FEE) ===');
  const bt15 = runCustomBacktest(c15, { interval: '15m' });
  const bt1h = runCustomBacktest(c1h, { interval: '1h' });
  const bt4h = runCustomBacktest(c4h, { interval: '4h' });
  console.log('15M:', { ...bt15, trades: undefined });
  console.log('1H :', { ...bt1h, trades: undefined });
  console.log('4H :', { ...bt4h, trades: undefined });

  // Diagnose 1H BUY losses
  const h1Longs = bt1h.trades.filter((t) => t.dir === 'BUY');
  const h1LongLosses = h1Longs.filter((t) => t.netPnl <= 0);
  const avgAtrLongLoss = h1LongLosses.reduce((s, t) => s + t.atrAtEntry, 0) / (h1LongLosses.length || 1);
  const avgBarsLongLoss = h1LongLosses.reduce((s, t) => s + t.barsHeld, 0) / (h1LongLosses.length || 1);
  const avgDistEma20Loss = h1LongLosses.reduce((s, t) => s + t.distFromEma20, 0) / (h1LongLosses.length || 1);
  console.log('\n=== 2. 1H BUY LOSS DIAGNOSIS ===');
  console.log({
    longTotal: h1Longs.length,
    longWins: h1Longs.length - h1LongLosses.length,
    longLosses: h1LongLosses.length,
    avgAtrAtLossEntry: Number(avgAtrLongLoss.toFixed(2)),
    avgBarsHeldBeforeSL: Number(avgBarsLongLoss.toFixed(2)),
    avgDistFromEma20AtEntry: Number(avgDistEma20Loss.toFixed(2)),
    sampleLongTradeMath: h1Longs[0]
  });

  console.log('\n=== 3. STRATEGY FILTER ABLATION (1H, $10 SL, 1:2.5 RR) ===');
  for (const f of ['A', 'B', 'C', 'D', 'E']) {
    const res = runCustomBacktest(c1h, { interval: '1h', filterMode: f });
    console.log(`Filter ${f}:`, { ...res, trades: undefined });
  }

  console.log('\n=== 4. IN-SAMPLE (FIRST 60%) vs OUT-OF-SAMPLE (LAST 40%) ON 1H ===');
  const splitIdx = Math.floor(c1h.length * 0.6); // 599 bars IS, 400 bars OOS (with 205 warmup overlap for OOS indicators)
  const isCandles = c1h.slice(0, splitIdx);
  const oosCandlesWithWarmup = c1h.slice(splitIdx - 205); // Strictly evaluate entries >= splitIdx

  const configs = [
    { name: 'Baseline ($10 SL, 1:2.5 RR)', opts: { interval: '1h', filterMode: 'BASE', slDist: 10, rrRatio: 2.5 } },
    { name: 'Filter E (Full + Structure, $10 SL)', opts: { interval: '1h', filterMode: 'E', slDist: 10, rrRatio: 2.5 } },
    { name: 'Pullback <= 1.0 ATR ($10 SL)', opts: { interval: '1h', filterMode: 'PULLBACK_ATR', slDist: 10, rrRatio: 2.5 } },
    { name: 'ATR-Safe SL (1.5x ATR, 1:2.0 RR)', opts: { interval: '1h', filterMode: 'BASE', atrSlMult: 1.5, rrRatio: 2.0 } },
    { name: 'ATR-Safe SL (1.5x ATR, 1:2.5 RR)', opts: { interval: '1h', filterMode: 'BASE', atrSlMult: 1.5, rrRatio: 2.5 } }
  ];

  for (const cfg of configs) {
    const isRes = runCustomBacktest(isCandles, cfg.opts);
    const oosRes = runCustomBacktest(oosCandlesWithWarmup, cfg.opts);
    console.log(`\nConfig: ${cfg.name}`);
    console.log('  IN-SAMPLE :', { ...isRes, trades: undefined });
    console.log('  OUT-SAMPLE:', { ...oosRes, trades: undefined });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
