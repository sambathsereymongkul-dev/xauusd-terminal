'use strict';

const quant = require('../js/quant.js');
const backtest = require('../js/backtest.js');

function independentEMA(values, period) {
  const out = new Array(values.length).fill(null);
  if (values.length < period) return out;
  let sum = 0;
  for (let i = 0; i < period; i++) sum += values[i];
  let prev = sum / period;
  out[period - 1] = prev;
  const k = 2 / (period + 1);
  for (let i = period; i < values.length; i++) {
    prev = values[i] * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

function fmtUtc(ms) {
  return new Date(ms).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}

async function main() {
  const res1h = await quant.fetchKlines('1h', 500);
  if (!res1h.ok) {
    console.error('API_ERROR:', res1h.error);
    process.exit(1);
  }
  const split1h = quant.validateAndSplitCandles(res1h.candles, '1h');
  const closed1h = split1h.closed;
  const closes1h = closed1h.map((c) => c.close);

  const q20 = quant.calcEMASeries(closes1h, 20);
  const q50 = quant.calcEMASeries(closes1h, 50);
  const q200 = quant.calcEMASeries(closes1h, 200);

  const r20 = independentEMA(closes1h, 20);
  const r50 = independentEMA(closes1h, 50);
  const r200 = independentEMA(closes1h, 200);

  console.log('=== 1. EMA20 / EMA50 / EMA200 INDEPENDENT COMPARISON (LAST 5 CLOSED 1H CANDLES) ===');
  for (let i = closed1h.length - 5; i < closed1h.length; i++) {
    const d20 = Math.abs(q20[i] - r20[i]);
    const d50 = Math.abs(q50[i] - r50[i]);
    const d200 = Math.abs(q200[i] - r200[i]);
    console.log(
      `${fmtUtc(closed1h[i].time)} | Close=${closes1h[i].toFixed(2)} | ` +
      `EMA20: quant=${q20[i].toFixed(6)} ref=${r20[i].toFixed(6)} diff=${d20.toExponential(1)} | ` +
      `EMA50: quant=${q50[i].toFixed(6)} ref=${r50[i].toFixed(6)} diff=${d50.toExponential(1)} | ` +
      `EMA200: quant=${q200[i].toFixed(6)} ref=${r200[i].toFixed(6)} diff=${d200.toExponential(1)}`
    );
  }

  // Collect 20 real historical BUY / SELL / WAIT cases across 1H closed candles
  const buys = [];
  const sells = [];
  const waits = [];
  for (let i = 205; i < closed1h.length; i++) {
    const ev = quant.evaluateClosedCandles(closed1h.slice(0, i + 1), '1h');
    const row = {
      time: fmtUtc(ev.candleTime),
      signal: ev.signal,
      score: ev.confluenceScore,
      close: ev.price.toFixed(2),
      rsi: ev.rsi.toFixed(1),
      cond: ev.reasons.slice(0, 3).join('; ')
    };
    if (ev.signal === 'BUY' && buys.length < 7) buys.push(row);
    else if (ev.signal === 'SELL' && sells.length < 7) sells.push(row);
    else if (ev.signal === 'WAIT' && waits.length < 6) waits.push(row);
  }

  // Also scan 15m if needed to fill 20 cases
  if (buys.length + sells.length + waits.length < 20) {
    const res15 = await quant.fetchKlines('15m', 500);
    if (res15.ok) {
      const closed15 = quant.validateAndSplitCandles(res15.candles, '15m').closed;
      for (let i = 205; i < closed15.length; i++) {
        const ev = quant.evaluateClosedCandles(closed15.slice(0, i + 1), '15m');
        const row = {
          time: fmtUtc(ev.candleTime) + ' (15m)',
          signal: ev.signal,
          score: ev.confluenceScore,
          close: ev.price.toFixed(2),
          rsi: ev.rsi.toFixed(1),
          cond: ev.reasons.slice(0, 3).join('; ')
        };
        if (ev.signal === 'BUY' && buys.length < 7) buys.push(row);
        else if (ev.signal === 'SELL' && sells.length < 7) sells.push(row);
        else if (ev.signal === 'WAIT' && waits.length < 6) waits.push(row);
      }
    }
  }

  const cases20 = [...buys, ...sells, ...waits].slice(0, 20);
  console.log(`\n=== 2. ${cases20.length} REAL HISTORICAL SIGNAL TEST CASES (BUY=${buys.length}, SELL=${sells.length}, WAIT=${waits.length}) ===`);
  cases20.forEach((c, idx) => {
    console.log(`${idx + 1}. [${c.signal}] ${c.time} | Close=$${c.close} | RSI=${c.rsi} | Score=${c.score}/100 | ${c.cond}`);
  });

  // 3. Real 1000-candle 1H historical backtest
  const resBt = await quant.fetchKlines('1h', 1000);
  if (resBt.ok) {
    const closedBt = quant.validateAndSplitCandles(resBt.candles, '1h').closed;
    const bt = backtest.runBacktestOnCandles(
      closedBt,
      { interval: '1h', initialBalance: 10000, riskPct: 1.0, slDist: 10.0, rrRatio: 2.5, spread: 0.4, feePerLot: 7.0 },
      quant
    );
    console.log('\n=== 3. REAL 1H HISTORICAL BACKTEST (1000 PAXGUSDT CANDLES) ===');
    console.log(JSON.stringify({
      candleCount: bt.candleCount,
      totalTrades: bt.totalTrades,
      winningTrades: bt.winningTrades,
      losingTrades: bt.losingTrades,
      winRate: Number(bt.winRate.toFixed(2)),
      netProfit: Number(bt.netProfit.toFixed(2)),
      profitFactor: bt.profitFactor === Infinity ? 'Infinity' : Number(bt.profitFactor.toFixed(2)),
      maxDrawdownUsd: Number(bt.maxDrawdownUsd.toFixed(2)),
      maxDrawdownPct: Number(bt.maxDrawdownPct.toFixed(2)),
      avgR: Number(bt.avgR.toFixed(2)),
      longStats: bt.longStats,
      shortStats: bt.shortStats
    }, null, 2));
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
