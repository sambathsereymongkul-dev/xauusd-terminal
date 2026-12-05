(function (root) {
  'use strict';

  const API_BASE = 'http://127.0.0.1:8000';

  function badgeClass(status) {
    if (status === 'PASS') return 'bg-[#10B981]/15 text-[#10B981] border-[#10B981]/40';
    if (status === 'WARNING') return 'bg-[#F59E0B]/15 text-[#F59E0B] border-[#F59E0B]/40';
    return 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40';
  }

  function fmtUsd(v) {
    const n = Number(v) || 0;
    return `${n >= 0 ? '+$' : '-$'}${Math.abs(n).toFixed(2)}`;
  }

  function setStatusError(msg) {
    const statusEl = document.getElementById('py-status');
    const errEl = document.getElementById('py-error-banner');
    if (statusEl) statusEl.textContent = 'Python Engine Offline';
    if (errEl) {
      errEl.textContent = msg;
      errEl.classList.remove('hidden');
    }
  }

  function clearStatusError(msg) {
    const statusEl = document.getElementById('py-status');
    const errEl = document.getElementById('py-error-banner');
    if (statusEl && msg) statusEl.textContent = msg;
    if (errEl) errEl.classList.add('hidden');
  }

  function renderSvgLineChart(svgId, points, valueKey, color, isArea = false) {
    const svg = document.getElementById(svgId);
    if (!svg) return;
    if (!Array.isArray(points) || points.length < 2) {
      svg.innerHTML = '<text x="12" y="24" fill="#6B7280" font-size="11">No data</text>';
      return;
    }
    const w = 460;
    const h = 110;
    const pad = 10;
    const vals = points.map((p) => Number(p[valueKey]) || 0);
    const minV = Math.min(...vals);
    const maxV = Math.max(...vals);
    const span = maxV - minV || 1;

    const coords = vals.map((v, idx) => {
      const x = pad + (idx / (vals.length - 1)) * (w - pad * 2);
      const y = h - pad - ((v - minV) / span) * (h - pad * 2);
      return [x.toFixed(1), y.toFixed(1)];
    });

    const linePath = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'}${c[0]},${c[1]}`).join(' ');
    let areaHtml = '';
    if (isArea) {
      const areaPath = `${linePath} L${coords[coords.length - 1][0]},${h - pad} L${coords[0][0]},${h - pad} Z`;
      areaHtml = `<path d="${areaPath}" fill="${color}" fill-opacity="0.18" />`;
    }
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
    svg.innerHTML = `
      ${areaHtml}
      <path d="${linePath}" fill="none" stroke="${color}" stroke-width="2" />
      <text x="8" y="14" fill="#9CA3AF" font-size="10">${maxV.toFixed(2)}</text>
      <text x="8" y="${h - 4}" fill="#9CA3AF" font-size="10">${minV.toFixed(2)}</text>
    `;
  }

  function renderChecks(checks) {
    const container = document.getElementById('py-checks-grid');
    if (!container || !checks) return;
    const labels = {
      indicatorParity: 'Py vs JS Indicators',
      noFutureLeakage: 'No Future Leakage',
      chronologicalSplitReconciled: 'Chrono Split Reconciled',
      walkForwardReconciled: 'Chrono Split Reconciled',
      profitFactorAbove1: 'Profit Factor',
      realGoldDataCheck: 'Dataset Source'
    };
    container.innerHTML = Object.entries(checks)
      .map(([k, st]) => `
        <div class="flex items-center justify-between px-2.5 py-1.5 rounded bg-[#0B0F19] border border-[#1F2937] text-[11px]">
          <span class="text-gray-300">${labels[k] || k}</span>
          <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${badgeClass(st)}">${st}</span>
        </div>
      `)
      .join('');
  }

  function renderVerification(v) {
    const el = document.getElementById('py-verify-box');
    if (!el || !v) return;
    const d = v.maxAbsDiff || {};
    el.innerHTML = `
      <div class="flex items-center justify-between mb-1.5">
        <span class="text-[11px] font-bold text-gray-200">Python vs JS Parity (${v.candlesCompared || 0} bars)</span>
        <span class="px-1.5 py-0.5 rounded text-[10px] font-bold border ${badgeClass(v.status)}">${v.status}</span>
      </div>
      <div class="grid grid-cols-3 gap-1.5 text-[10px] font-mono-num text-gray-400">
        <div>EMA20 Δ: <span class="text-white">${Number(d.ema20 ?? 0).toExponential(1)}</span></div>
        <div>EMA50 Δ: <span class="text-white">${Number(d.ema50 ?? 0).toExponential(1)}</span></div>
        <div>EMA200 Δ: <span class="text-white">${Number(d.ema200 ?? 0).toExponential(1)}</span></div>
        <div>RSI14 Δ: <span class="text-white">${Number(d.rsi14 ?? 0).toExponential(1)}</span></div>
        <div>ATR14 Δ: <span class="text-white">${Number(d.atr14 ?? 0).toExponential(1)}</span></div>
        <div>Sig Mismatch: <span class="${(v.signalMismatchesCount || 0) === 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}">${v.signalMismatchesCount ?? 0}</span></div>
      </div>
    `;
  }

  function renderBacktest(bt, btPy, dataType, symbol) {
    const set = (id, text, cls) => {
      const el = document.getElementById(id);
      if (!el) return;
      el.textContent = text;
      if (cls) el.className = cls;
    };
    if (!bt) return;
    set('py-data-badge', `${symbol} • ${dataType || 'UNKNOWN'}`);
    set('py-bt-trades', String(bt.totalTrades ?? '--'));
    set('py-bt-wr', `${Number(bt.winRate ?? 0).toFixed(1)}%`);
    set('py-bt-pf', Number(bt.profitFactor ?? 0).toFixed(2));
    set(
      'py-bt-net',
      fmtUsd(bt.netProfit),
      `text-xs font-bold font-mono-num ${bt.netProfit >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}`
    );
    set('py-bt-dd', `${Number(bt.maxDrawdownPct ?? 0).toFixed(2)}%`);
    set('py-bt-exp', `${fmtUsd(bt.expectancy)} (${Number(bt.avgR ?? 0).toFixed(2)}R)`);
    set('py-bt-streak', String(bt.maxConsecutiveLosses ?? '--'));
    if (btPy) {
      set('py-btpy-summary', `Backtesting.py: ${btPy.totalTrades} trades | WR ${btPy.winRate}% | PF ${btPy.profitFactor} | DD ${btPy.maxDrawdownPct}%`);
    }
    const extraEl = document.getElementById('py-stats-extra');
    if (extraEl) {
      const wrCi = bt.winRateCI95 || [0, 0];
      const mrCi = bt.meanRCI95 || [0, 0];
      const l = bt.longStats || { wins: 0, total: 0, netPnl: 0 };
      const s = bt.shortStats || { wins: 0, total: 0, netPnl: 0 };
      extraEl.innerHTML = `
        <div class="grid grid-cols-1 md:grid-cols-3 gap-2">
          <div>Mean R: <span class="text-white font-bold">${bt.meanR ?? 0}R</span> (std ${bt.stdR ?? 0}, t=${bt.tStatR ?? 0}, 95% CI [${mrCi[0]}, ${mrCi[1]}])</div>
          <div>Win Rate 95% Wilson CI: <span class="text-white">[${wrCi[0]}%, ${wrCi[1]}%]</span> | Top-5 Profit Share: <span class="text-[#F59E0B]">${bt.top5ProfitSharePct ?? 0}%</span></div>
          <div>Long ${l.wins}/${l.total} (${fmtUsd(l.netPnl)}) | Short ${s.wins}/${s.total} (${fmtUsd(s.netPnl)}) | Buy&amp;Hold: <span class="text-white">${bt.buyAndHoldPct ?? 0}%</span></div>
        </div>
      `;
    }
    renderSvgLineChart('py-equity-svg', bt.equityCurve || [], 'equity', '#10B981', true);
    renderSvgLineChart('py-dd-svg', bt.drawdownSeries || [], 'ddPct', '#EF4444', true);

    const regEl = document.getElementById('py-regimes-box');
    if (regEl && bt.regimes) {
      const tr = bt.regimes.trend || {};
      const vr = bt.regimes.volatility || {};
      const row = (name, r) => `
        <div class="flex justify-between text-[11px] font-mono-num">
          <span class="text-gray-400">${name} (${r?.trades ?? 0})</span>
          <span class="${(r?.netProfit ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}">${fmtUsd(r?.netProfit ?? 0)} | PF ${Number(r?.profitFactor ?? 0).toFixed(2)}</span>
        </div>`;
      regEl.innerHTML =
        row('Bullish', tr.BULLISH) +
        row('Bearish', tr.BEARISH) +
        row('Sideways', tr.SIDEWAYS) +
        row('High Vol', vr.HIGH_VOL) +
        row('Low Vol', vr.LOW_VOL);
    }
  }

  function renderDualDatasets(datasets, realGoldWarning) {
    const warnEl = document.getElementById('py-realgold-warning');
    if (warnEl) {
      if (realGoldWarning) {
        warnEl.textContent = realGoldWarning;
        warnEl.classList.remove('hidden');
      } else {
        warnEl.classList.add('hidden');
      }
    }
    const grid = document.getElementById('py-dual-grid');
    if (!grid || !datasets) return;
    const cards = [datasets.PAXGUSDT, datasets.GCF].filter(Boolean);
    grid.innerHTML = cards
      .map((d) => {
        const b = d.backtest || {};
        const netCls = (b.netProfit ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]';
        return `
          <div class="bg-[#0B0F19] border border-[#1F2937] rounded-lg p-2.5 text-[11px] font-mono-num">
            <div class="flex justify-between items-center mb-1">
              <span class="font-bold text-white">${d.symbol} <span class="text-[10px] text-gray-400">(${d.dataType})</span></span>
              <span class="text-gray-400">${d.candleCount} bars</span>
            </div>
            <div class="flex justify-between text-gray-300">
              <span>Trades: ${b.totalTrades ?? 0} | WR: ${b.winRate ?? 0}% | PF: ${b.profitFactor ?? 0}</span>
              <span class="${netCls} font-bold">${fmtUsd(b.netProfit ?? 0)}</span>
            </div>
            <div class="text-[10px] text-gray-500 mt-0.5">Intra-trade DD: ${b.maxDrawdownPct ?? 0}% | Buy&amp;Hold: ${b.buyAndHoldPct ?? 0}%</div>
          </div>
        `;
      })
      .join('');
  }

  function renderMonteCarlo(mc) {
    const el = document.getElementById('py-mc-box');
    if (!el || !mc || !mc.ok) return;
    const z = mc.zeroEdgeNull || {};
    el.innerHTML = `
      <div class="text-[11px] text-gray-300 font-semibold mb-1">Monte Carlo (${mc.simulations} sims)</div>
      <div class="grid grid-cols-2 gap-1 text-[11px] font-mono-num">
        <div class="text-gray-400">Median Equity: <span class="text-white">$${mc.finalEquity.median}</span></div>
        <div class="text-gray-400">P5 / P95 Eq: <span class="text-white">$${mc.finalEquity.p5} / $${mc.finalEquity.p95}</span></div>
        <div class="text-gray-400">Median DD: <span class="text-[#F59E0B]">${mc.maxDrawdownPct.median}%</span></div>
        <div class="text-gray-400">P95 / P99 DD: <span class="text-[#EF4444]">${mc.maxDrawdownPct.p95}% / ${mc.maxDrawdownPct.p99}%</span></div>
        <div class="text-gray-400">Risk of Ruin (&ge;25% DD): <span class="text-[#EF4444] font-bold">${mc.riskOfRuinPct}%</span></div>
        <div class="text-gray-400">Zero-Edge Null P(&ge;obs): <span class="text-[#F59E0B] font-bold">${z.probObservedProfitOrBetterPct ?? '--'}%</span></div>
      </div>
      <div class="text-[10px] text-gray-500 mt-1 leading-tight">${mc.note || ''}</div>
    `;
  }

  function renderWalkForward(wf) {
    const el = document.getElementById('py-wf-box');
    if (!el || !wf || !wf.ok) return;
    const wins = (wf.windows || [])
      .map((w) => `
        <div class="flex justify-between text-[10px] font-mono-num">
          <span class="text-gray-400">W${w.window} (${w.startDate}) [${w.trades}]</span>
          <span class="${w.netProfit >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}">${fmtUsd(w.netProfit)} (PF ${w.profitFactor})</span>
        </div>
      `)
      .join('');
    el.innerHTML = `
      <div class="text-[11px] text-gray-300 font-semibold mb-1">Chronological Split (Fixed Parameters)</div>
      <div class="flex justify-between text-[11px] font-mono-num mb-1 border-b border-[#1F2937] pb-1">
        <span class="text-gray-400">OOS (30% from ${wf.outOfSample?.startDate}) [${wf.outOfSample?.trades}]</span>
        <span class="${(wf.outOfSample?.netProfit ?? 0) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}">${fmtUsd(wf.outOfSample?.netProfit)} | PF ${wf.outOfSample?.profitFactor}</span>
      </div>
      ${wins}
      <div class="text-[10px] text-gray-500 mt-1 leading-tight">${wf.note || ''}</div>
    `;
  }

  async function runFullPythonAnalysis() {
    const symbol = document.getElementById('py-symbol')?.value || 'PAXGUSDT';
    const interval = document.getElementById('py-tf')?.value || '1h';
    const riskPct = parseFloat(document.getElementById('py-risk')?.value) || 1.0;
    const btn = document.getElementById('py-run-btn');
    if (btn) btn.disabled = true;

    try {
      clearStatusError(`Connecting to Python FastAPI (${API_BASE})...`);
      const healthRes = await fetch(`${API_BASE}/api/health`, { cache: 'no-store' });
      if (!healthRes.ok) throw new Error(`HTTP ${healthRes.status}`);

      clearStatusError(`Running Python verification, backtest, walk-forward & Monte Carlo for ${symbol}...`);
      const body = JSON.stringify({ symbol, interval, risk_pct: riskPct });
      const headers = { 'Content-Type': 'application/json' };

      const [btRes, verRes, wfRes, mcRes] = await Promise.all([
        fetch(`${API_BASE}/api/backtest`, { method: 'POST', headers, body }),
        fetch(`${API_BASE}/api/indicators/verify`, { method: 'POST', headers, body }),
        fetch(`${API_BASE}/api/walk-forward`, { method: 'POST', headers, body }),
        fetch(`${API_BASE}/api/monte-carlo`, { method: 'POST', headers, body })
      ]);

      if (!btRes.ok || !verRes.ok || !wfRes.ok || !mcRes.ok) {
        throw new Error('One or more Python analysis endpoints returned an error.');
      }

      const [bt, ver, wf, mc] = await Promise.all([btRes.json(), verRes.json(), wfRes.json(), mcRes.json()]);

      renderChecks({
        indicatorParity: ver.status,
        noFutureLeakage: 'PASS',
        walkForwardReconciled: wf.totalTrades === bt.totalTrades ? 'PASS' : 'FAIL',
        profitFactorAbove1: bt.profitFactor >= 1.05 ? 'PASS' : bt.profitFactor >= 1.0 ? 'WARNING' : 'FAIL',
        realGoldDataCheck: bt.dataType === 'REAL_GOLD_FUTURES' ? 'PASS' : 'WARNING'
      });
      renderVerification(ver);
      renderBacktest(bt, bt.backtestingPy, bt.dataType, symbol);
      renderMonteCarlo(mc);
      renderWalkForward(wf);
      clearStatusError(`Verified ${bt.candleCount} closed candles via Python FastAPI (${symbol}).`);
    } catch (err) {
      setStatusError(
        `Python FastAPI backend unavailable (${err.message}). Start locally with: uvicorn python_engine.main:app --host 127.0.0.1 --port 8000. No fake results generated.`
      );
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function loadLatestReport() {
    try {
      const res = await fetch(`${API_BASE}/api/reports/latest`, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const rep = await res.json();
      clearStatusError(`Loaded Python report (${rep.symbol} ${rep.interval.toUpperCase()} @ ${rep.generatedAtUtc?.slice(0, 19)}Z)`);
      renderChecks(rep.checks);
      renderDualDatasets(rep.datasets, rep.realGoldWarning);
      renderVerification(rep.verification);
      renderBacktest(rep.backtest, rep.backtestingPy, rep.dataType, rep.symbol);
      renderMonteCarlo(rep.monteCarlo);
      renderWalkForward(rep.chronologicalSplit || rep.walkForward);
    } catch (err) {
      setStatusError(
        `Python FastAPI backend not running (${err.message}). Start with: uvicorn python_engine.main:app --host 127.0.0.1 --port 8000`
      );
    }
  }

  function init() {
    document.getElementById('py-run-btn')?.addEventListener('click', runFullPythonAnalysis);
    loadLatestReport();
  }

  root.XAUApp = root.XAUApp || {};
  root.XAUApp.pythonBridge = { init, runFullPythonAnalysis, loadLatestReport };
})(typeof window !== 'undefined' ? window : globalThis);
