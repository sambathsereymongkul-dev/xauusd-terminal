(function (root) {
  'use strict';

  /**
   * Runs a historical backtest on `candles` using the exact same `evaluateClosedCandles`
   * signal engine as live trading, with zero look-ahead bias.
   */
  function runBacktestOnCandles(candles, options = {}, quantApi = null) {
    const quant =
      quantApi ||
      (typeof window !== 'undefined' && window.XAUApp?.quant) ||
      (typeof require !== 'undefined' ? require('./quant.js') : null);

    if (!quant || !Array.isArray(candles) || candles.length < 220) {
      return {
        ok: false,
        error: 'Insufficient historical candles (minimum 220 bars required for EMA200 warm-up).'
      };
    }

    const interval = options.interval || '1h';
    const initialBalance = Number(options.initialBalance) || 10000;
    const riskPct = Number(options.riskPct) || 1.0;
    const slDist = Number(options.slDist) || 10.0;
    const atrSlMult = Number(options.atrSlMult) > 0 ? Number(options.atrSlMult) : null;
    const rrRatio = Number(options.rrRatio) || 2.5;
    const spread = Number(options.spread) >= 0 ? Number(options.spread) : 0.4;
    const feePerLot = Number(options.feePerLot) >= 0 ? Number(options.feePerLot) : 7.0;

    let equity = initialBalance;
    let peakEquity = initialBalance;
    let maxDrawdownUsd = 0;
    let maxDrawdownPct = 0;

    const trades = [];
    let i = 205;

    while (i < candles.length - 2) {
      // Strictly slice up to bar i (no future candle leakage)
      const slice = candles.slice(0, i + 1);
      const evalRes = quant.evaluateClosedCandles(slice, interval);

      if (!evalRes.valid || (evalRes.signal !== 'BUY' && evalRes.signal !== 'SELL')) {
        i += 1;
        continue;
      }

      // Enter on NEXT candle's open (no look-ahead bias)
      const entryBar = candles[i + 1];
      const dir = evalRes.signal;
      const tradeSlDist = atrSlMult ? Math.max(8.0, evalRes.atr * atrSlMult) : slDist;
      const tradeTpDist = tradeSlDist * rrRatio;
      const entryPrice = dir === 'BUY' ? entryBar.open + spread / 2 : entryBar.open - spread / 2;
      const slPrice = dir === 'BUY' ? entryPrice - tradeSlDist : entryPrice + tradeSlDist;
      const tpPrice = dir === 'BUY' ? entryPrice + tradeTpDist : entryPrice - tradeTpDist;

      const dollarRisk = equity * (riskPct / 100);
      const lots = tradeSlDist > 0 ? dollarRisk / (tradeSlDist * 100) : 0.01;
      const commission = lots * feePerLot;

      let exitReason = 'OPEN_END';
      let exitPrice = candles[candles.length - 1].close;
      let exitIdx = candles.length - 1;

      for (let j = i + 1; j < candles.length; j++) {
        const bar = candles[j];
        if (dir === 'BUY') {
          // Conservative: check SL first if both hit in same bar
          if (bar.low <= slPrice) {
            exitReason = 'SL';
            exitPrice = slPrice;
            exitIdx = j;
            break;
          }
          if (bar.high >= tpPrice) {
            exitReason = 'TP';
            exitPrice = tpPrice;
            exitIdx = j;
            break;
          }
        } else {
          if (bar.high >= slPrice) {
            exitReason = 'SL';
            exitPrice = slPrice;
            exitIdx = j;
            break;
          }
          if (bar.low <= tpPrice) {
            exitReason = 'TP';
            exitPrice = tpPrice;
            exitIdx = j;
            break;
          }
        }
      }

      if (exitReason === 'OPEN_END') {
        break; // Do not count unclosed trade at end of sample
      }

      const priceDiff = dir === 'BUY' ? exitPrice - entryPrice : entryPrice - exitPrice;
      const grossPnl = priceDiff * lots * 100;
      const netPnl = grossPnl - commission;
      const rMultiple = dollarRisk > 0 ? netPnl / dollarRisk : 0;

      equity += netPnl;
      if (equity > peakEquity) peakEquity = equity;
      const ddUsd = peakEquity - equity;
      const ddPct = peakEquity > 0 ? (ddUsd / peakEquity) * 100 : 0;
      if (ddUsd > maxDrawdownUsd) maxDrawdownUsd = ddUsd;
      if (ddPct > maxDrawdownPct) maxDrawdownPct = ddPct;

      trades.push({
        dir,
        entryTime: entryBar.time,
        exitTime: candles[exitIdx].time,
        entryPrice,
        exitPrice,
        exitReason,
        lots,
        netPnl,
        rMultiple
      });

      // Advance past trade exit bar to prevent overlapping duplicate trades
      i = exitIdx + 1;
    }

    const totalTrades = trades.length;
    const wins = trades.filter((t) => t.netPnl > 0);
    const losses = trades.filter((t) => t.netPnl <= 0);
    const winRate = totalTrades > 0 ? (wins.length / totalTrades) * 100 : 0;
    const netProfit = equity - initialBalance;

    const grossWins = wins.reduce((s, t) => s + t.netPnl, 0);
    const grossLosses = Math.abs(losses.reduce((s, t) => s + t.netPnl, 0));
    const profitFactor = grossLosses > 0 ? grossWins / grossLosses : grossWins > 0 ? Infinity : 0;

    const avgR =
      totalTrades > 0 ? trades.reduce((s, t) => s + t.rMultiple, 0) / totalTrades : 0;

    const longTrades = trades.filter((t) => t.dir === 'BUY');
    const shortTrades = trades.filter((t) => t.dir === 'SELL');
    const longWins = longTrades.filter((t) => t.netPnl > 0).length;
    const shortWins = shortTrades.filter((t) => t.netPnl > 0).length;
    const longPnl = longTrades.reduce((s, t) => s + t.netPnl, 0);
    const shortPnl = shortTrades.reduce((s, t) => s + t.netPnl, 0);

    return {
      ok: true,
      interval,
      candleCount: candles.length,
      totalTrades,
      winningTrades: wins.length,
      losingTrades: losses.length,
      winRate,
      netProfit,
      profitFactor,
      maxDrawdownUsd,
      maxDrawdownPct,
      avgR,
      longStats: { total: longTrades.length, wins: longWins, netPnl: longPnl },
      shortStats: { total: shortTrades.length, wins: shortWins, netPnl: shortPnl },
      trades
    };
  }

  async function runLiveHistoricalBacktest() {
    const tf = document.getElementById('bt-tf')?.value || '1h';
    const riskPct = parseFloat(document.getElementById('bt-risk')?.value) || 1.0;
    const slModeVal = document.getElementById('bt-sl')?.value || '10';
    const atrSlMult = slModeVal === 'ATR_1_5' ? 1.5 : null;
    const slDist = atrSlMult ? 10.0 : parseFloat(slModeVal) || 10.0;
    const rrRatio = parseFloat(document.getElementById('bt-rr')?.value) || 2.5;
    const spread = parseFloat(document.getElementById('bt-spread')?.value) || 0.4;
    const feePerLot = parseFloat(document.getElementById('bt-fee')?.value) || 7.0;

    const statusEl = document.getElementById('bt-status');
    const btn = document.getElementById('bt-run-btn');
    if (btn) btn.disabled = true;
    if (statusEl) statusEl.textContent = `Fetching 1000 real ${tf.toUpperCase()} PAXGUSDT candles...`;

    const quant = window.XAUApp.quant;
    const res = await quant.fetchKlines(tf, 1000);
    if (!res.ok) {
      if (statusEl) statusEl.textContent = `DATA UNAVAILABLE: ${res.error}`;
      if (btn) btn.disabled = false;
      return;
    }

    const split = quant.validateAndSplitCandles(res.candles, tf);
    if (!split.valid) {
      if (statusEl) statusEl.textContent = `DATA UNAVAILABLE: ${split.reason}`;
      if (btn) btn.disabled = false;
      return;
    }

    const report = runBacktestOnCandles(
      split.closed,
      { interval: tf, initialBalance: 10000, riskPct, slDist, atrSlMult, rrRatio, spread, feePerLot },
      quant
    );

    if (!report.ok) {
      if (statusEl) statusEl.textContent = report.error;
    } else {
      renderBacktestReport(report);
      if (statusEl) {
        statusEl.textContent = `Tested ${report.candleCount} closed ${tf.toUpperCase()} PAXGUSDT candles (no look-ahead).`;
      }
    }

    if (btn) btn.disabled = false;
  }

  function renderBacktestReport(r) {
    const set = (id, val, cls) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = val;
      if (cls) el.className = cls;
    };

    set('bt-out-total', String(r.totalTrades));
    set('bt-out-wl', `${r.winningTrades}W / ${r.losingTrades}L`);
    set('bt-out-wr', `${r.winRate.toFixed(1)}%`);

    const pnlSign = r.netProfit >= 0 ? '+' : '-';
    set(
      'bt-out-pnl',
      `${pnlSign}$${Math.abs(r.netProfit).toFixed(2)}`,
      `text-sm font-bold font-mono-num ${r.netProfit >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}`
    );

    const pfStr = r.profitFactor === Infinity ? '∞' : r.profitFactor.toFixed(2);
    set('bt-out-pf', pfStr);
    set('bt-out-dd', `-$${r.maxDrawdownUsd.toFixed(2)} (${r.maxDrawdownPct.toFixed(1)}%)`);
    set('bt-out-avgr', `${r.avgR >= 0 ? '+' : ''}${r.avgR.toFixed(2)}R`);
    set(
      'bt-out-long',
      `${r.longStats.wins}/${r.longStats.total} (${r.longStats.netPnl >= 0 ? '+' : '-'}$${Math.abs(r.longStats.netPnl).toFixed(0)})`
    );
    set(
      'bt-out-short',
      `${r.shortStats.wins}/${r.shortStats.total} (${r.shortStats.netPnl >= 0 ? '+' : '-'}$${Math.abs(r.shortStats.netPnl).toFixed(0)})`
    );
  }

  function init() {
    document.getElementById('bt-run-btn')?.addEventListener('click', runLiveHistoricalBacktest);
  }

  const api = { runBacktestOnCandles, runLiveHistoricalBacktest, init };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  }
  if (root) {
    root.XAUApp = root.XAUApp || {};
    root.XAUApp.backtest = api;
  }
})(typeof window !== 'undefined' ? window : null);
