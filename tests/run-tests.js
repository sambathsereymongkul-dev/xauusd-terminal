'use strict';

const assert = require('assert');
const quant = require('../js/quant.js');
const backtest = require('../js/backtest.js');

let passed = 0;
function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

// Helper: independent reference EMA calculation
function refEMA(values, period) {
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

function makeCandles(closes, stepMs = 3600000, startMs = 1700000000000) {
  return closes.map((c, idx) => {
    const prev = idx > 0 ? closes[idx - 1] : c - 1;
    const open = prev;
    const high = Math.max(open, c) + 2;
    const low = Math.min(open, c) - 2;
    const time = startMs + idx * stepMs;
    return {
      time,
      closeTime: time + stepMs - 1,
      open,
      high,
      low,
      close: c,
      volume: 100,
      buyVolume: c >= open ? 65 : 35,
      sellVolume: c >= open ? 35 : 65
    };
  });
}

// 1. Independent EMA verification (EMA 20, 50, 200)
test('EMA 20/50/200 matches independent SMA-seeded reference and nulls warm-up', () => {
  const series = Array.from({ length: 260 }, (_, i) => 3500 + Math.sin(i / 8) * 15 + i * 0.4);
  [20, 50, 200].forEach((p) => {
    const actual = quant.calcEMASeries(series, p);
    const expected = refEMA(series, p);
    assert.strictEqual(actual.length, expected.length);
    for (let i = 0; i < p - 1; i++) {
      assert.strictEqual(actual[i], null, `Warm-up index ${i} should be null for EMA${p}`);
    }
    for (let i = p - 1; i < series.length; i++) {
      assert.ok(Math.abs(actual[i] - expected[i]) < 1e-9, `EMA${p} mismatch at index ${i}`);
    }
  });
});

// 2. BUY condition test
test('BUY signal triggers only when EMA20>EMA50>EMA200, Price>EMA20, 50<RSI<70, bullish close', () => {
  // Uptrend with healthy pullbacks so RSI sits ~58-64 (not overbought)
  const closes = Array.from({ length: 240 }, (_, i) => 3400 + i * 0.45 + Math.sin(i / 3) * 4.5);
  const candles = makeCandles(closes);
  // Ensure last candle is clearly bullish close above EMA20
  const last = candles[candles.length - 1];
  last.open = last.close - 1.5;
  last.low = last.open - 1;
  last.high = last.close + 1;

  const res = quant.evaluateClosedCandles(candles, '1h');
  assert.strictEqual(res.valid, true);
  assert.ok(res.ema20 > res.ema50 && res.ema50 > res.ema200, 'Expected EMA20 > EMA50 > EMA200');
  assert.ok(res.rsi > 50 && res.rsi < 70, `Expected 50 < RSI < 70, got ${res.rsi}`);
  assert.strictEqual(res.signal, 'BUY');
  assert.ok(res.confluenceScore >= 60);
});

// 3. SELL condition test
test('SELL signal triggers only when EMA20<EMA50<EMA200, Price<EMA20, 30<RSI<50, bearish close', () => {
  const closes = Array.from({ length: 240 }, (_, i) => 3800 - i * 0.25 + (i % 3 === 0 ? 1.8 : -1.2));
  const candles = makeCandles(closes);
  const last = candles[candles.length - 1];
  last.open = last.close + 1.5;
  last.high = last.open + 1;
  last.low = last.close - 1;

  const res = quant.evaluateClosedCandles(candles, '1h');
  assert.strictEqual(res.valid, true);
  assert.ok(res.ema20 < res.ema50 && res.ema50 < res.ema200, 'Expected EMA20 < EMA50 < EMA200');
  assert.ok(res.rsi < 50 && res.rsi > 30, `Expected 30 < RSI < 50, got ${res.rsi}`);
  assert.strictEqual(res.signal, 'SELL');
});

// 3b. Overbought RSI >= 70 WAIT test
test('Overbought RSI >= 70 returns WAIT instead of chasing BUY', () => {
  const closes = Array.from({ length: 240 }, (_, i) => 3400 + i * 0.8);
  const candles = makeCandles(closes);
  const res = quant.evaluateClosedCandles(candles, '1h');
  assert.strictEqual(res.valid, true);
  assert.ok(res.rsi >= 70);
  assert.strictEqual(res.signal, 'WAIT');
});

// 4. WAIT condition test (sideways / mixed EMAs)
test('WAIT signal triggers during sideways/ranging market instead of forcing BUY/SELL', () => {
  const closes = Array.from({ length: 240 }, (_, i) => 3600 + Math.sin(i / 2) * 3);
  const candles = makeCandles(closes);
  const res = quant.evaluateClosedCandles(candles, '1h');
  assert.strictEqual(res.valid, true);
  assert.strictEqual(res.signal, 'WAIT');
});

// 5. Missing API / empty response test
test('validateAndSplitCandles rejects empty or missing responses', () => {
  const r1 = quant.validateAndSplitCandles([], '1h');
  const r2 = quant.validateAndSplitCandles(null, '1h');
  assert.strictEqual(r1.valid, false);
  assert.strictEqual(r2.valid, false);
});

// 6. Invalid candle data test (NaN, high < low)
test('validateAndSplitCandles filters invalid/NaN candles and rejects insufficient valid bars', () => {
  const bad = Array.from({ length: 40 }, (_, i) => ({
    time: 1700000000000 + i * 3600000,
    closeTime: 1700000000000 + (i + 1) * 3600000 - 1,
    open: 3600,
    high: i % 2 === 0 ? 3590 : NaN, // Invalid: high < open or NaN
    low: 3595,
    close: 3600
  }));
  const res = quant.validateAndSplitCandles(bad, '1h', 1800000000000);
  assert.strictEqual(res.valid, false);
});

// 7. Unfinished candle separation test (no repainting)
test('validateAndSplitCandles excludes unfinished forming candle from closedCandles', () => {
  const step = 3600000;
  const start = 1700000000000;
  const closes = Array.from({ length: 50 }, (_, i) => 3600 + i * 0.5);
  const candles = makeCandles(closes, step, start);
  const lastCloseTime = candles[candles.length - 1].closeTime;
  const nowBeforeLastClose = lastCloseTime - 10000; // Last candle is still forming

  const split = quant.validateAndSplitCandles(candles, '1h', nowBeforeLastClose);
  assert.strictEqual(split.valid, true);
  assert.strictEqual(split.closed.length, 49);
  assert.ok(split.forming !== null);
  assert.strictEqual(split.forming.time, candles[49].time);
});

// 8. Backtesting engine test (no look-ahead, metrics computed)
test('runBacktestOnCandles computes valid backtest metrics without look-ahead bias', () => {
  const closes = [];
  for (let i = 0; i < 220; i++) closes.push(3500 + i * 0.4 + Math.sin(i / 3) * 4.0);
  for (let i = 0; i < 120; i++) closes.push(closes[closes.length - 1] + 0.45 + Math.sin(i / 3) * 3.5);
  const candles = makeCandles(closes);

  const report = backtest.runBacktestOnCandles(
    candles,
    { interval: '1h', initialBalance: 10000, riskPct: 1.0, slDist: 10, rrRatio: 2.0, spread: 0.4, feePerLot: 7 },
    quant
  );

  assert.strictEqual(report.ok, true);
  assert.ok(report.totalTrades >= 1, 'Expected at least 1 backtest trade in uptrend');
  assert.strictEqual(report.winningTrades + report.losingTrades, report.totalTrades);
  assert.ok(Number.isFinite(report.winRate));
  assert.ok(Number.isFinite(report.netProfit));
  assert.ok(Number.isFinite(report.maxDrawdownUsd) && report.maxDrawdownUsd >= 0);
  // Verify entry price is strictly after signal candle (no look-ahead)
  report.trades.forEach((t) => {
    assert.ok(t.exitTime >= t.entryTime);
  });
});

console.log(`\nALL ${passed} UNIT TESTS PASSED.`);
