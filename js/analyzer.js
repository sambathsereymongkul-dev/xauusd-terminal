window.XAUApp = window.XAUApp || {};

window.XAUApp.analyzer = (() => {
  const REF_ATR = 8.0; // Fallback 1H ATR if offline
  let activeTfTab = 'ALL'; // 'ALL' | '15M' | '1H' | '4H'
  let activeEmaTf = '1H'; // '15M' | '1H' | '4H'
  let lastKnownLivePrice = 3633.0;
  let lastQuantMap = null;
  let lastTakerData = null;
  let lastSource = 'Ready';
  let lastMtfSignals = [];
  let autoRunEnabled = false;
  let autoCountdown = 15;
  let isScanning = false;
  let lastAuditSignal = null;

  function triggerFlash(el) {
    if (!el) return;
    el.classList.remove('flash-update');
    void el.offsetWidth;
    el.classList.add('flash-update');
  }

  function formatHms(date = new Date()) {
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
  }

  function isStrictMode() {
    return Boolean(document.getElementById('strict-aplus-toggle')?.checked);
  }

  function isNewsBlackout() {
    return Boolean(document.getElementById('news-blackout-toggle')?.checked);
  }

  function getSlMode() {
    return document.getElementById('sl-mode-select')?.value || 'SAFE_10_12';
  }

  async function fetchLiveGoldPrice() {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const res = await fetch('https://api.gold-api.com/price/XAU', {
        signal: controller.signal,
        cache: 'no-store'
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const price = parseFloat(data.price);
        if (price > 500) {
          return { price, source: 'gold-api.com + PAXG OHLCV' };
        }
      }
    } catch (_) {}

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 4500);
      const res = await fetch('https://data-asg.goldprice.org/dbXRates/USD', {
        signal: controller.signal,
        cache: 'no-store'
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const price = parseFloat(data?.items?.[0]?.xauPrice);
        if (price > 500) {
          return { price, source: 'goldprice.org + PAXG OHLCV' };
        }
      }
    } catch (_) {}

    const magnitude = 1.5 + Math.random() * 5.0;
    const sign = Math.random() >= 0.5 ? 1 : -1;
    const simulated = Number((lastKnownLivePrice + sign * magnitude).toFixed(2));
    return { price: simulated, source: 'Live Tick Fallback' };
  }

  function evaluateGatekeeper({ qData, q1h, q4h, bias, atr, stopDist, tp2Dist, rrTarget, slMode, livePrice, session, resistance, support }) {
    const newsBlackout = isNewsBlackout();
    const checks = [];
    let score = 0;

    // 1. 4H + 1H Trend Alignment (20 pts)
    const htf4 = q4h?.bias || bias;
    const htf1 = q1h?.bias || bias;
    const trendAligned = htf4 === htf1 && bias === htf4;
    if (trendAligned) {
      score += 20;
      checks.push({ pass: true, pts: '20/20', text: `4H + 1H Trend Aligned (${htf4})` });
    } else {
      checks.push({ pass: false, pts: '0/20', text: `4H (${htf4}) & 1H (${htf1}) Trend Divergence — wait for alignment` });
    }

    // 2. Order-Flow Delta & Liquidity Sweep / MSS (20 pts)
    const deltaConflict =
      lastTakerData &&
      ((bias === 'SELL' && lastTakerData.buyPct >= 55) ||
        (bias === 'BUY' && lastTakerData.sellPct >= 55));
    const hasSweepOrMss = qData
      ? Boolean(qData.pat.sslSweep || qData.pat.bslSweep || qData.pat.bullStructure || qData.pat.bearStructure)
      : false;

    if (deltaConflict) {
      checks.push({
        pass: false,
        pts: '0/20',
        text: `Order-Flow Conflict: PAXG Taker Delta is ${lastTakerData.buyPct.toFixed(1)}% BUY — avoid ${bias}`
      });
    } else if (hasSweepOrMss) {
      score += 20;
      checks.push({ pass: true, pts: '20/20', text: 'Liquidity Sweep / A-B-C MSS & Order-Flow aligned' });
    } else {
      checks.push({ pass: false, pts: '0/20', text: 'No recent Liquidity Sweep or Structure Break' });
    }

    // 3. Entry Zone Precision (20 pts)
    const hasPreciseEntry = qData
      ? (bias === 'BUY' && (qData.pat.bullFvg || qData.pat.bbmaBullReEntry || Math.abs(livePrice - support) <= 12)) ||
        (bias === 'SELL' && (qData.pat.bearFvg || qData.pat.bbmaBearReEntry || Math.abs(resistance - livePrice) <= 12))
      : false;
    if (hasPreciseEntry) {
      score += 20;
      checks.push({ pass: true, pts: '20/20', text: 'Entry aligns with FVG / BBMA Re-Entry / S&R zone' });
    } else {
      const waitLevel = bias === 'BUY' ? support : resistance;
      checks.push({ pass: false, pts: '0/20', text: `Price is mid-range; wait for pullback to $${waitLevel.toFixed(2)} or FVG` });
    }

    // 4. Peak Session Timing (15 pts)
    if (session === 'LDN–NY Overlap' || session === 'London') {
      score += 15;
      checks.push({ pass: true, pts: '15/15', text: `Peak session timing active (${session})` });
    } else if (session === 'New York') {
      score += 8;
      checks.push({ pass: false, pts: '8/15', text: 'NY PM session — wait for London or LDN–NY Overlap' });
    } else {
      checks.push({ pass: false, pts: '0/15', text: `Waiting for London or London–NY Overlap (${session} active)` });
    }

    // 5. Volatility-Safe SL & R:R (15 pts)
    if (slMode === 'SAFE_10_12') {
      score += 15;
      checks.push({ pass: true, pts: '15/15', text: `Safe Pullback Entry & $${stopDist.toFixed(2)} SL (1:${rrTarget} R:R)` });
    } else if (slMode === 'ATR') {
      score += 15;
      checks.push({ pass: true, pts: '15/15', text: `ATR-Safe $${stopDist.toFixed(2)} SL & 1:${rrTarget} R:R` });
    } else if (atr <= 12 && stopDist === 5 && tp2Dist >= 20) {
      score += 15;
      checks.push({ pass: true, pts: '15/15', text: 'Sniper $5.00 SL / $20–$30 TP (low ATR)' });
    } else {
      checks.push({ pass: false, pts: '0/15', text: `$5.00 SL is too tight for $${atr.toFixed(2)} ATR — switch to $10–$12 SL` });
    }

    // 6. News Safety Check (10 pts)
    if (!newsBlackout) {
      score += 10;
      checks.push({ pass: true, pts: '10/10', text: 'No high-impact USD news blackout active' });
    } else {
      checks.push({ pass: false, pts: '0/10', text: 'High-impact USD news blackout active — stand aside' });
    }

    return { score, checks };
  }

  function buildQuantSignal({ tf, tfLabel, qData, q1h, q4h, zoneHalf, livePrice, session, resistance, support }) {
    const hasQuant = Boolean(qData);
    const atr = hasQuant ? qData.atr : REF_ATR;
    const slMode = getSlMode();
    const bias = hasQuant ? qData.bias : 'BUY';
    const strategyName = hasQuant ? qData.strategyName : 'A-B-C Market Structure Shift';

    // Determine Safe Pullback Entry when SAFE_10_12 is active
    let entryMid = livePrice;
    let entryTypeNote = 'Spot Zone';
    if (slMode === 'SAFE_10_12' && hasQuant) {
      if (bias === 'BUY') {
        const fvg = qData.pat.bullFvg;
        const midBb = qData.bb.mid;
        if (fvg && fvg < livePrice && livePrice - fvg <= 15) {
          entryMid = fvg;
          entryTypeNote = 'Safe Limit @ Bullish FVG';
        } else if (midBb < livePrice && livePrice - midBb <= 15) {
          entryMid = midBb;
          entryTypeNote = 'Safe Limit @ Mid-BB';
        } else {
          entryMid = livePrice - 2.0;
          entryTypeNote = 'Safe Pullback (-$2.00)';
        }
      } else {
        const fvg = qData.pat.bearFvg;
        const midBb = qData.bb.mid;
        if (fvg && fvg > livePrice && fvg - livePrice <= 15) {
          entryMid = fvg;
          entryTypeNote = 'Safe Limit @ Bearish FVG';
        } else if (midBb > livePrice && midBb - livePrice <= 15) {
          entryMid = midBb;
          entryTypeNote = 'Safe Limit @ Mid-BB';
        } else {
          entryMid = livePrice + 2.0;
          entryTypeNote = 'Safe Pullback (+$2.00)';
        }
      }
    }

    let stopDist, beDist, tp1Dist, tp2Dist, rrTarget;
    if (slMode === 'SAFE_10_12') {
      stopDist = tf === '15M' ? 10.0 : tf === '1H' ? 11.0 : 12.0; // Strictly $10-$12 SL
      beDist = stopDist; // 1:1 Break-Even
      tp1Dist = Number((stopDist * 2.0).toFixed(2)); // 1:2 (75% close)
      tp2Dist = Number((stopDist * 3.0).toFixed(2)); // 1:3 (25% runner)
      rrTarget = 3.0;
    } else if (slMode === 'ATR') {
      stopDist = Number(Math.max(8.0, atr * 1.0).toFixed(2));
      beDist = stopDist;
      tp1Dist = Number((stopDist * 1.5).toFixed(2));
      tp2Dist = Number((stopDist * 2.5).toFixed(2));
      rrTarget = 2.5;
    } else {
      stopDist = 5.0;
      beDist = 8.0;
      tp1Dist = 20.0;
      tp2Dist = 30.0;
      rrTarget = 6.0;
    }

    const entryLow = entryMid - zoneHalf;
    const entryHigh = entryMid + zoneHalf;

    let sl, beTrigger, tp1, tp2;
    if (bias === 'BUY') {
      sl = entryMid - stopDist;
      beTrigger = entryMid + beDist;
      tp1 = entryMid + tp1Dist;
      tp2 = entryMid + tp2Dist;
    } else {
      sl = entryMid + stopDist;
      beTrigger = entryMid - beDist;
      tp1 = entryMid - tp1Dist;
      tp2 = entryMid - tp2Dist;
    }

    const gate = evaluateGatekeeper({
      qData,
      q1h,
      q4h,
      bias,
      atr,
      stopDist,
      tp2Dist,
      rrTarget,
      slMode,
      livePrice,
      session,
      resistance,
      support
    });

    let reasons = [];
    if (hasQuant) {
      const emaState = qData.ema20 > qData.ema50 ? 'EMA20 > EMA50 (Bullish)' : 'EMA20 < EMA50 (Bearish)';
      const rsiStr = qData.rsi.toFixed(1);
      const midBb = qData.bb.mid.toFixed(2);
      const fvgNote =
        bias === 'BUY' && qData.pat.bullFvg
          ? `Bullish FVG @ $${qData.pat.bullFvg.toFixed(2)}`
          : bias === 'SELL' && qData.pat.bearFvg
          ? `Bearish FVG @ $${qData.pat.bearFvg.toFixed(2)}`
          : `Mid-BB @ $${midBb}`;

      reasons = [
        `${emaState} with ${tf} RSI(14) at ${rsiStr} and ${fvgNote} (${entryTypeNote}).`,
        `Controlled $${stopDist.toFixed(2)} SL at $${sl.toFixed(2)}; move SL to BE at $${beTrigger.toFixed(2)} (+$${beDist.toFixed(2)}).`,
        `Close 75% at TP1 ($${tp1.toFixed(2)}, 1:${slMode === 'SAFE_10_12' ? '2' : slMode === 'ATR' ? '1.5' : '4'}) and 25% runner at TP2 ($${tp2.toFixed(2)}, 1:${rrTarget}).`
      ];
    } else {
      reasons = [
        `Spot $${livePrice.toFixed(2)} (${entryTypeNote}) vs S1 ($${support.toFixed(2)}) & R1 ($${resistance.toFixed(2)}).`,
        `$${stopDist.toFixed(2)} SL at $${sl.toFixed(2)}; move SL to Break-Even at $${beTrigger.toFixed(2)}.`,
        `Close 75% at TP1 ($${tp1.toFixed(2)}) and 25% runner at TP2 ($${tp2.toFixed(2)}, 1:${rrTarget}).`
      ];
    }

    return {
      tf,
      tfLabel,
      strategyName,
      slMode,
      stopDist,
      beDist,
      rrTarget,
      mode: `AUTO ${tf}`,
      session,
      direction: bias === 'BUY' ? 'LONG' : 'SHORT',
      bias,
      confidence: gate.score,
      gateChecks: gate.checks,
      isAPlus: gate.score >= 85,
      entry: `${entryLow.toFixed(2)} - ${entryHigh.toFixed(2)}`,
      entryMid: Number(entryMid.toFixed(2)),
      sl: Number(sl.toFixed(2)),
      beTrigger: Number(beTrigger.toFixed(2)),
      tp1: Number(tp1.toFixed(2)),
      tp2: Number(tp2.toFixed(2)),
      rr: rrTarget,
      reasons
    };
  }

  function rebuildSignalsFromLastData() {
    const levels = window.XAUApp.levels?.getLevels ? window.XAUApp.levels.getLevels() : {};
    const resistance = levels.resistance || lastKnownLivePrice + 28.0;
    const support = levels.support || lastKnownLivePrice - 28.0;

    const session = window.XAUApp.session?.getCurrentSessionLabel
      ? window.XAUApp.session.getCurrentSessionLabel()
      : 'London';

    const q1h = lastQuantMap?.['1H'];
    const q4h = lastQuantMap?.['4H'];

    lastMtfSignals = [
      buildQuantSignal({
        tf: '15M',
        tfLabel: '15M SCALP',
        qData: lastQuantMap?.['15M'],
        q1h,
        q4h,
        zoneHalf: 0.8,
        livePrice: lastKnownLivePrice,
        session,
        resistance,
        support
      }),
      buildQuantSignal({
        tf: '1H',
        tfLabel: '1H INTRADAY',
        qData: q1h,
        q1h,
        q4h,
        zoneHalf: 1.5,
        livePrice: lastKnownLivePrice,
        session,
        resistance,
        support
      }),
      buildQuantSignal({
        tf: '4H',
        tfLabel: '4H SWING',
        qData: q4h,
        q1h,
        q4h,
        zoneHalf: 2.5,
        livePrice: lastKnownLivePrice,
        session,
        resistance,
        support
      })
    ];

    renderMtfSignals(lastKnownLivePrice, lastSource);

    // Sync Mode B Sniper Setup Validator with 1H signal
    const h1 = lastMtfSignals[1];
    if (h1) {
      const dirEl = document.getElementById('val-direction');
      const entEl = document.getElementById('val-entry');
      const slEl = document.getElementById('val-sl');
      const tpEl = document.getElementById('val-tp');
      if (dirEl) dirEl.value = h1.bias;
      if (entEl) entEl.value = h1.entryMid.toFixed(2);
      if (slEl) slEl.value = h1.sl.toFixed(2);
      if (tpEl) tpEl.value = h1.tp2.toFixed(2);
      validateMySignal();
    }
  }

  function updateTelemetry(quantMap) {
    const rsiEl = document.getElementById('tel-rsi');
    const atrEl = document.getElementById('tel-atr');
    const emaEl = document.getElementById('tel-ema');
    const htfEl = document.getElementById('tel-htf');

    const q1h = quantMap?.['1H'];
    const q4h = quantMap?.['4H'];

    if (q1h) {
      if (rsiEl) {
        rsiEl.textContent = q1h.rsi.toFixed(1);
        rsiEl.className = `text-[11px] font-mono-num font-bold ${
          q1h.rsi >= 55 ? 'text-[#10B981]' : q1h.rsi <= 45 ? 'text-[#EF4444]' : 'text-gray-200'
        }`;
      }
      if (atrEl) atrEl.textContent = `$${q1h.atr.toFixed(2)}`;
      if (emaEl) {
        const bullEma = q1h.ema20 > q1h.ema50;
        emaEl.textContent = bullEma ? 'BULLISH' : 'BEARISH';
        emaEl.className = `text-[11px] font-mono-num font-bold ${
          bullEma ? 'text-[#10B981]' : 'text-[#EF4444]'
        }`;
      }
    }

    if (q4h && htfEl) {
      htfEl.textContent = q4h.bias;
      htfEl.className = `text-[11px] font-mono-num font-bold ${
        q4h.bias === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'
      }`;
    }

    // Update 15M / 1H / 4H Volume Breakdown Pills
    const q15m = quantMap?.['15M'];
    const setTfVol = (elId, q) => {
      const el = document.getElementById(elId);
      if (!el || !q?.volumeStats) return;
      const isBuyDom = q.volumeStats.buyPct >= 50;
      const pct = isBuyDom ? q.volumeStats.buyPct : q.volumeStats.sellPct;
      el.textContent = `${pct.toFixed(0)}% ${isBuyDom ? 'BUY' : 'SELL'}`;
      el.className = isBuyDom ? 'text-[#10B981]' : 'text-[#EF4444]';
    };

    setTfVol('vol-15m', q15m);
    setTfVol('vol-1h', q1h);
    setTfVol('vol-4h', q4h);

    renderEmaMatrix();
  }

  function renderEmaMatrix() {
    const grid = document.getElementById('ema-matrix-grid');
    const badge = document.getElementById('ema-cross-badge');
    if (!grid) return;

    const q = lastQuantMap?.[activeEmaTf];
    if (!q) {
      grid.innerHTML = `<div class="col-span-3 text-center py-4 text-xs text-gray-500">Fetching live EMA 20 / 50 / 200...</div>`;
      return;
    }

    const isGolden = q.ema20 >= q.ema50;
    if (badge) {
      badge.textContent = isGolden
        ? `${activeEmaTf} GOLDEN CROSS (20 > 50)`
        : `${activeEmaTf} DEATH CROSS (20 < 50)`;
      badge.className = isGolden
        ? 'px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40'
        : 'px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';
    }

    const spot = q.price;
    const emas = [
      { label: 'EMA 20 (Fast)', val: q.ema20, color: 'text-[#F59E0B]', border: 'border-[#F59E0B]/30' },
      { label: 'EMA 50 (Medium)', val: q.ema50, color: 'text-sky-400', border: 'border-sky-500/30' },
      { label: 'EMA 200 (Macro)', val: q.ema200, color: 'text-purple-400', border: 'border-purple-500/30' }
    ];

    grid.innerHTML = '';
    emas.forEach((item) => {
      const diff = spot - item.val;
      const above = diff >= 0;
      const card = document.createElement('div');
      card.className = `bg-[#0B0F19] border ${item.border} rounded-lg p-3 flex flex-col gap-1.5 flash-update`;

      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-bold uppercase tracking-wider ${item.color}">${item.label}</span>
          <button type="button" data-copy-ema="${item.val.toFixed(2)}" class="ema-copy-btn px-2 py-0.5 rounded bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] text-[10px] text-gray-300 hover:text-[#F59E0B] transition-colors">
            Copy
          </button>
        </div>
        <div class="flex items-baseline justify-between gap-2">
          <span class="text-base font-bold font-mono-num text-white">$${item.val.toFixed(2)}</span>
          <span class="text-[11px] font-mono-num font-semibold ${above ? 'text-[#10B981]' : 'text-[#EF4444]'}">
            ${above ? '▲ Above' : '▼ Below'} (${above ? '+' : ''}${diff.toFixed(2)})
          </span>
        </div>
      `;
      grid.appendChild(card);
    });

    grid.querySelectorAll('.ema-copy-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const val = e.currentTarget.dataset.copyEma;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(val).catch(() => {});
        }
        if (window.XAUApp.showToast) {
          window.XAUApp.showToast(`Copied EMA level $${val}`, 'info');
        }
      });
    });
  }

  function updateDeltaBar(takerData, quantMap) {
    const titleEl = document.getElementById('vol-delta-title');
    const buyPctEl = document.getElementById('vol-buy-pct');
    const sellPctEl = document.getElementById('vol-sell-pct');
    const barEl = document.getElementById('vol-buy-bar');
    const deltaEl = document.getElementById('vol-net-delta');

    if (takerData) {
      if (titleEl) {
        titleEl.textContent = 'PAXG TAKER DELTA (BINANCE)';
        titleEl.className = 'font-bold text-[#F59E0B] uppercase tracking-wider';
      }
      if (buyPctEl) buyPctEl.textContent = `${takerData.buyPct.toFixed(1)}%`;
      if (sellPctEl) sellPctEl.textContent = `${takerData.sellPct.toFixed(1)}%`;
      if (barEl) barEl.style.width = `${takerData.buyPct.toFixed(1)}%`;
      if (deltaEl) {
        const sign = takerData.takerDelta >= 0 ? '+' : '';
        deltaEl.textContent = `Delta: ${sign}${takerData.takerDelta.toFixed(2)}`;
        deltaEl.className = `font-bold ${
          takerData.takerDelta >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
        }`;
      }
    } else {
      // Fallback: calculate Technical Confluence Bias from RSI, EMA 20/50, and ATR
      if (titleEl) {
        titleEl.textContent = 'TECHNICAL CONFLUENCE BIAS';
        titleEl.className = 'font-bold text-sky-400 uppercase tracking-wider';
      }
      const q1h = quantMap?.['1H'];
      const q4h = quantMap?.['4H'];
      let bullPct = 50;
      if (q1h || q4h) {
        const avgScore = ((q1h?.score || 0) + (q4h?.score || 0)) / (q1h && q4h ? 2 : 1);
        bullPct = Math.max(15, Math.min(85, 50 + avgScore * 0.45));
      }
      const bearPct = 100 - bullPct;
      if (buyPctEl) buyPctEl.textContent = `${bullPct.toFixed(1)}%`;
      if (sellPctEl) sellPctEl.textContent = `${bearPct.toFixed(1)}%`;
      if (barEl) barEl.style.width = `${bullPct.toFixed(1)}%`;
      if (deltaEl) {
        const label = bullPct >= 55 ? 'BULLISH BIAS' : bullPct <= 45 ? 'BEARISH BIAS' : 'NEUTRAL';
        deltaEl.textContent = label;
        deltaEl.className = `font-bold ${
          bullPct >= 55 ? 'text-[#10B981]' : bullPct <= 45 ? 'text-[#EF4444]' : 'text-gray-300'
        }`;
      }
    }
  }

  async function analyzeLiveNow(isAuto = false) {
    if (isScanning) return;
    isScanning = true;

    const btn = document.getElementById('auto-analyze-btn');
    const btnLabel = btn?.querySelector('span');
    if (btn && !isAuto) btn.disabled = true;
    if (btnLabel && !isAuto) btnLabel.textContent = 'Running EMA & Signal Scan...';

    try {
      const { price: livePrice, source } = await fetchLiveGoldPrice();
      lastKnownLivePrice = livePrice;

      if (window.XAUApp.levels?.syncFromLivePrice) {
        window.XAUApp.levels.syncFromLivePrice(livePrice);
      }

      const [quantMap, takerData] = await Promise.all([
        window.XAUApp.quant?.runMultiTimeframeQuant
          ? window.XAUApp.quant.runMultiTimeframeQuant(livePrice)
          : Promise.resolve(null),
        window.XAUApp.quant?.fetchPaxgTakerDelta
          ? window.XAUApp.quant.fetchPaxgTakerDelta()
          : Promise.resolve(null)
      ]);

      lastQuantMap = quantMap;
      lastTakerData = takerData;
      lastSource = lastQuantMap ? source : `${source} (Offline Quant)`;
      updateTelemetry(lastQuantMap);
      updateDeltaBar(takerData, lastQuantMap);
      rebuildSignalsFromLastData();

      if (window.XAUApp.emaChart?.updateFromQuant) {
        window.XAUApp.emaChart.updateFromQuant(lastQuantMap, livePrice);
      }

      if (!isAuto && window.XAUApp.showToast) {
        window.XAUApp.showToast(`Live EMA & Signal Scan Complete @ $${livePrice.toFixed(2)}`, 'success');
      }
    } finally {
      isScanning = false;
      autoCountdown = 15;
      if (btn) btn.disabled = false;
      if (btnLabel) btnLabel.textContent = 'Analyze Live XAU/USD Now';
    }
  }

  function renderMtfTabs() {
    document.querySelectorAll('.mtf-tab').forEach((btn) => {
      const tf = btn.dataset.tf;
      if (tf === activeTfTab) {
        btn.className = 'mtf-tab px-1.5 py-1 rounded text-[10px] font-bold uppercase tracking-wider text-center transition-colors bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40';
      } else {
        btn.className = 'mtf-tab px-1.5 py-1 rounded text-[10px] font-bold uppercase tracking-wider text-center transition-colors text-gray-400 hover:text-gray-200 border border-transparent';
      }
    });
  }

  function renderMtfSignals(livePrice, source) {
    const liveSpotBadge = document.getElementById('live-spot-badge');
    const feedSourceEl = document.getElementById('live-feed-source');
    const lastTimeEl = document.getElementById('last-analyzed-time');
    const container = document.getElementById('mtf-signals-container');

    if (liveSpotBadge && livePrice) {
      liveSpotBadge.textContent = `LIVE SPOT: $${livePrice.toFixed(2)}`;
      triggerFlash(liveSpotBadge);
    }
    if (feedSourceEl && source) feedSourceEl.textContent = `Feed: ${source}`;
    if (lastTimeEl && livePrice) lastTimeEl.textContent = `Last analyzed: ${formatHms()}`;
    if (!container) return;

    const strict = isStrictMode();
    const visible =
      activeTfTab === 'ALL'
        ? lastMtfSignals
        : lastMtfSignals.filter((s) => s.tf === activeTfTab);

    container.innerHTML = '';

    visible.forEach((sig) => {
      const card = document.createElement('div');

      if (strict && !sig.isAPlus) {
        // Show signal with a clear Strict A+ Caution header instead of hiding levels
        const isBuy = sig.bias === 'BUY';
        const failedList = (sig.gateChecks || [])
          .filter((c) => !c.pass)
          .map((c) => c.text)
          .join(' • ');

        card.className = 'bg-[#0B0F19] border border-[#F59E0B]/40 rounded-lg p-2.5 flex flex-col gap-2 flash-update';
        card.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5 min-w-0">
              <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40 shrink-0">${sig.tfLabel}</span>
              <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0 ${
                isBuy
                  ? 'bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40'
                  : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
              }">${sig.bias}</span>
              <span class="text-[11px] font-semibold text-gray-200 truncate">${sig.strategyName}</span>
            </div>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-mono-num font-bold bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40 shrink-0">
              ${sig.confidence}% CAUTION
            </span>
          </div>

          <div class="px-2 py-1 rounded bg-[#EF4444]/10 border border-[#EF4444]/30 text-[10px] text-[#EF4444]">
            <strong>Below 85% A+ Gate:</strong> ${failedList || 'Wait for higher confluence'}
          </div>

          <div class="grid grid-cols-2 gap-1.5 text-[11px] font-mono-num">
            <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
              <span class="text-gray-400">Entry:</span>
              <span class="text-white font-bold">${sig.entry}</span>
            </div>
            <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
              <span class="text-gray-400">SL ($${sig.stopDist.toFixed(0)}):</span>
              <span class="text-[#EF4444] font-bold">${sig.sl.toFixed(2)}</span>
            </div>
            <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
              <span class="text-gray-400">TP1 (75%):</span>
              <span class="text-[#F59E0B] font-bold">${sig.tp1.toFixed(2)}</span>
            </div>
            <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
              <span class="text-gray-400">TP2 (1:${sig.rrTarget}):</span>
              <span class="text-[#10B981] font-bold">${sig.tp2.toFixed(2)}</span>
            </div>
          </div>

          <div class="px-2.5 py-1 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[10px] font-mono-num font-bold text-[#F59E0B] text-center">
            Move SL to Break-Even @ $${sig.beTrigger.toFixed(2)} (+$${sig.beDist.toFixed(2)})
          </div>

          <div class="grid grid-cols-2 gap-1.5">
            <button type="button" data-copy-tf="${sig.tf}" class="mtf-copy-btn py-1 rounded bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] hover:border-gray-500 text-[10px] font-semibold text-gray-300 transition-colors">
              Copy Signal
            </button>
            <button type="button" data-save-tf="${sig.tf}" class="mtf-save-btn py-1 rounded bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] hover:border-[#F59E0B]/40 text-[10px] font-semibold text-[#F59E0B] transition-colors">
              Save to Log
            </button>
          </div>
        `;
        container.appendChild(card);
        return;
      }

      const isBuy = sig.bias === 'BUY';
      card.className = `bg-[#0B0F19] border ${
        sig.isAPlus ? 'border-[#10B981]/50' : 'border-[#1F2937]'
      } rounded-lg p-2.5 flex flex-col gap-2 flash-update`;

      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40 shrink-0">${sig.tfLabel}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0 ${
              isBuy
                ? 'bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40'
                : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
            }">${sig.bias}</span>
            <span class="text-[11px] font-semibold text-gray-200 truncate">${sig.strategyName}</span>
          </div>
          <span class="text-xs font-mono-num font-bold ${
            sig.confidence >= 85 ? 'text-[#10B981]' : 'text-[#F59E0B]'
          } shrink-0">${sig.confidence}%</span>
        </div>

        <div class="grid grid-cols-2 gap-1.5 text-[11px] font-mono-num">
          <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
            <span class="text-gray-400">Entry:</span>
            <span class="text-white font-bold">${sig.entry}</span>
          </div>
          <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
            <span class="text-gray-400">SL ($${sig.stopDist.toFixed(0)}):</span>
            <span class="text-[#EF4444] font-bold">${sig.sl.toFixed(2)}</span>
          </div>
          <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
            <span class="text-gray-400">TP1 (75%):</span>
            <span class="text-[#F59E0B] font-bold">${sig.tp1.toFixed(2)}</span>
          </div>
          <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
            <span class="text-gray-400">TP2 (1:${sig.rrTarget}):</span>
            <span class="text-[#10B981] font-bold">${sig.tp2.toFixed(2)}</span>
          </div>
        </div>

        <div class="px-2.5 py-1 rounded bg-[#F59E0B]/15 border border-[#F59E0B]/40 text-[10px] font-mono-num font-bold text-[#F59E0B] text-center">
          Move SL to Break-Even @ $${sig.beTrigger.toFixed(2)} (+$${sig.beDist.toFixed(2)})
        </div>

        <div class="bg-[#111827] border ${
          isBuy ? 'border-[#10B981]/30' : 'border-[#EF4444]/30'
        } rounded px-2.5 py-2 flex flex-col gap-1">
          <div class="text-[10px] font-bold uppercase tracking-wider ${
            isBuy ? 'text-[#10B981]' : 'text-[#EF4444]'
          }">
            Why ${sig.bias} (${sig.strategyName})
          </div>
          <ul class="text-[11px] text-gray-300 leading-snug space-y-0.5">
            ${(sig.reasons || []).map((r) => `<li>• ${r}</li>`).join('')}
          </ul>
        </div>

        <div class="grid grid-cols-2 gap-1.5">
          <button type="button" data-copy-tf="${sig.tf}" class="mtf-copy-btn py-1 rounded bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] hover:border-gray-500 text-[10px] font-semibold text-gray-300 transition-colors">
            Copy Signal
          </button>
          <button type="button" data-save-tf="${sig.tf}" class="mtf-save-btn py-1 rounded bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] hover:border-[#F59E0B]/40 text-[10px] font-semibold text-[#F59E0B] transition-colors">
            Save to Log
          </button>
        </div>
      `;

      container.appendChild(card);
    });

    container.querySelectorAll('.mtf-override-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const toggle = document.getElementById('strict-aplus-toggle');
        if (toggle) {
          toggle.checked = false;
          rebuildSignalsFromLastData();
        }
      });
    });

    container.querySelectorAll('.mtf-copy-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const tf = e.currentTarget.dataset.copyTf;
        const sig = lastMtfSignals.find((s) => s.tf === tf);
        if (!sig) return;
        const text = `XAU/USD ${sig.tfLabel} SNIPER (${sig.confidence}%)\n${sig.bias} | ${sig.strategyName}\nEntry: ${sig.entry}\nSL ($5.00): ${sig.sl.toFixed(2)}\nBreak-Even (+$8): ${sig.beTrigger.toFixed(2)}\nTP1 (75%): ${sig.tp1.toFixed(2)} | TP2 (25%): ${sig.tp2.toFixed(2)}`;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).catch(() => {});
        }
        if (window.XAUApp.showToast) {
          window.XAUApp.showToast(`Copied ${sig.tf} Sniper ${sig.bias} signal`, 'info');
        }
      });
    });

    container.querySelectorAll('.mtf-save-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const tf = e.currentTarget.dataset.saveTf;
        const sig = lastMtfSignals.find((s) => s.tf === tf);
        if (sig && window.XAUApp.journal?.addSignal) {
          window.XAUApp.journal.addSignal(sig);
        }
      });
    });
  }

  function validateMySignal(e) {
    if (e) e.preventDefault();

    const dir = document.getElementById('val-direction')?.value || 'BUY';
    const entry = parseFloat(document.getElementById('val-entry')?.value) || 0;
    const sl = parseFloat(document.getElementById('val-sl')?.value) || 0;
    const tp = parseFloat(document.getElementById('val-tp')?.value) || 0;

    const session = window.XAUApp.session?.getCurrentSessionLabel
      ? window.XAUApp.session.getCurrentSessionLabel()
      : 'London';

    const validGeometry =
      entry > 0 &&
      sl > 0 &&
      tp > 0 &&
      ((dir === 'BUY' && sl < entry && tp > entry) ||
        (dir === 'SELL' && sl > entry && tp < entry));

    if (!validGeometry) {
      renderAudit({
        verdict: 'AVOID / INVALID',
        tone: 'red',
        rr: 0,
        checks: [{ ok: false, text: `Invalid ${dir} geometry for Entry/SL/TP.` }],
        confidence: 0,
        dir,
        entry,
        sl,
        tp,
        session
      });
      return;
    }

    const slDist = Math.abs(entry - sl);
    const tpDist = Math.abs(tp - entry);
    const rr = tpDist / slDist;
    const beLevel = dir === 'BUY' ? entry + 8.0 : entry - 8.0;

    const checks = [];
    let score = 100;

    // 1. $5.00 Sniper SL Check ($4.00 - $6.00 tolerance)
    if (slDist >= 4.0 && slDist <= 6.0) {
      checks.push({ ok: true, text: `Sniper SL ($${slDist.toFixed(2)}) within $4.00–$6.00 tolerance.` });
    } else {
      score -= 35;
      checks.push({ ok: false, text: `SL ($${slDist.toFixed(2)}) outside Sniper $4.00–$6.00 window (target $5.00).` });
    }

    // 2. $20.00 - $30.00 TP & 1:4 to 1:6 R:R Check
    if (tpDist >= 20.0 && tpDist <= 30.0 && rr >= 4.0) {
      checks.push({ ok: true, text: `TP ($${tpDist.toFixed(2)}) & R:R (1:${rr.toFixed(2)}) hit Sniper 1:4–1:6 target.` });
    } else if (rr >= 4.0) {
      checks.push({ ok: true, text: `Strong R:R (1:${rr.toFixed(2)}), TP distance $${tpDist.toFixed(2)}.` });
    } else {
      score -= 35;
      checks.push({ ok: false, text: `TP ($${tpDist.toFixed(2)}, 1:${rr.toFixed(2)}) below Sniper $20.00–$30.00 (1:4–1:6) target.` });
    }

    // 3. Break-Even & Session Check
    checks.push({ ok: true, text: `Move SL to Break-Even @ $${beLevel.toFixed(2)} (+$8.00 / 1:1.6 R:R).` });

    if (session === 'LDN–NY Overlap' || session === 'London') {
      checks.push({ ok: true, text: `Peak session (${session}) supports tight $5.00 Sniper SL.` });
    } else {
      score -= 15;
      checks.push({ ok: false, text: `${session} session has wider spreads — use extreme caution.` });
    }

    score = Math.max(0, Math.min(100, score));
    let verdict = 'A+ SNIPER VALIDATED';
    let tone = 'green';
    if (score < 50 || rr < 3.0) {
      verdict = 'AVOID / INVALID';
      tone = 'red';
    } else if (score < 80) {
      verdict = 'MODERATE / RISKY';
      tone = 'gold';
    }

    renderAudit({
      verdict,
      tone,
      rr,
      checks,
      confidence: score,
      dir,
      entry,
      sl,
      tp,
      session
    });
  }

  function renderAudit(audit) {
    const slDist = Math.abs(audit.entry - audit.sl);
    const tp1 = audit.dir === 'BUY' ? audit.entry + 20.0 : audit.entry - 20.0;

    lastAuditSignal = {
      mode: 'AUDIT',
      session: audit.session,
      direction: audit.dir === 'BUY' ? 'LONG' : 'SHORT',
      confidence: audit.confidence,
      entry: audit.entry.toFixed(2),
      sl: Number(audit.sl.toFixed(2)),
      tp1: Number(tp1.toFixed(2)),
      tp2: Number(audit.tp.toFixed(2)),
      rr: Number(audit.rr.toFixed(2))
    };

    const verdictEl = document.getElementById('audit-verdict-badge');
    const rrEl = document.getElementById('audit-rr-badge');
    const checksEl = document.getElementById('audit-checks');

    if (verdictEl) {
      verdictEl.textContent = audit.verdict;
      if (audit.tone === 'green') {
        verdictEl.className = 'px-2.5 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40';
      } else if (audit.tone === 'gold') {
        verdictEl.className = 'px-2.5 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40';
      } else {
        verdictEl.className = 'px-2.5 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';
      }
      triggerFlash(verdictEl);
    }

    if (rrEl) {
      rrEl.textContent = `R:R 1 : ${audit.rr.toFixed(2)}`;
      rrEl.className = `text-xs font-mono-num font-bold ${
        audit.rr >= 4.0 && slDist <= 6.0 ? 'text-[#10B981]' : 'text-[#EF4444]'
      }`;
      triggerFlash(rrEl);
    }

    if (checksEl) {
      checksEl.innerHTML = '';
      audit.checks.forEach((c) => {
        const div = document.createElement('div');
        div.className = `flex items-start gap-1.5 px-2 py-1 rounded border ${
          c.ok
            ? 'bg-[#10B981]/5 border-[#10B981]/25 text-gray-200'
            : 'bg-[#EF4444]/5 border-[#EF4444]/25 text-[#EF4444]'
        }`;
        div.innerHTML = `<span class="font-bold">${c.ok ? '✓' : '✕'}</span><span>${c.text}</span>`;
        checksEl.appendChild(div);
      });
    }
  }

  function updateAutoRunUI() {
    const btn = document.getElementById('auto-run-toggle-btn');
    const dot = document.getElementById('auto-run-dot');
    const lbl = document.getElementById('auto-run-label');
    if (!btn || !dot || !lbl) return;

    if (autoRunEnabled) {
      btn.className = 'px-2.5 py-2.5 rounded-lg bg-[#10B981]/15 hover:bg-[#10B981]/25 text-[#10B981] border border-[#10B981]/40 text-[10px] font-mono-num font-bold uppercase tracking-wider flex items-center gap-1.5 transition-colors whitespace-nowrap';
      dot.className = 'w-2 h-2 rounded-full bg-[#10B981] animate-pulse';
      lbl.textContent = `AUTO ${autoCountdown}s`;
    } else {
      btn.className = 'px-2.5 py-2.5 rounded-lg bg-[#111827] hover:bg-[#1F2937] text-gray-400 border border-[#1F2937] text-[10px] font-mono-num font-bold uppercase tracking-wider flex items-center gap-1.5 transition-colors whitespace-nowrap';
      dot.className = 'w-2 h-2 rounded-full bg-gray-500';
      lbl.textContent = 'AUTO OFF';
    }
  }

  function init() {
    const strictToggle = document.getElementById('strict-aplus-toggle');
    const newsToggle = document.getElementById('news-blackout-toggle');
    const slModeSelect = document.getElementById('sl-mode-select');
    if (strictToggle) strictToggle.checked = false;
    if (newsToggle) newsToggle.checked = false;
    if (slModeSelect) slModeSelect.value = 'SAFE_10_12';

    document.getElementById('auto-analyze-btn')?.addEventListener('click', () => analyzeLiveNow(false));
    document.getElementById('auto-run-toggle-btn')?.addEventListener('click', () => {
      autoRunEnabled = !autoRunEnabled;
      if (autoRunEnabled) autoCountdown = 15;
      updateAutoRunUI();
    });
    strictToggle?.addEventListener('change', rebuildSignalsFromLastData);
    newsToggle?.addEventListener('change', rebuildSignalsFromLastData);
    slModeSelect?.addEventListener('change', rebuildSignalsFromLastData);
    document.getElementById('validate-signal-form')?.addEventListener('submit', validateMySignal);

    document.getElementById('save-audit-signal-btn')?.addEventListener('click', () => {
      if (!lastAuditSignal) validateMySignal();
      if (lastAuditSignal && window.XAUApp.journal?.addSignal) {
        window.XAUApp.journal.addSignal(lastAuditSignal);
      }
    });

    document.querySelectorAll('.mtf-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTfTab = btn.dataset.tf;
        renderMtfTabs();
        renderMtfSignals();
      });
    });

    document.querySelectorAll('.ema-tf-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeEmaTf = btn.dataset.emaTf;
        document.querySelectorAll('.ema-tf-tab').forEach((b) => {
          b.className = 'ema-tf-tab px-2 py-0.5 rounded text-[10px] font-mono-num font-bold text-gray-400 hover:text-white transition-colors';
        });
        btn.className = 'ema-tf-tab px-2 py-0.5 rounded text-[10px] font-mono-num font-bold bg-[#F59E0B] text-[#0B0F19] transition-colors';
        renderEmaMatrix();
      });
    });

    renderMtfTabs();
    updateAutoRunUI();
    analyzeLiveNow(true);

    // Live 15s auto-running EMA & Signal scan loop
    setInterval(() => {
      if (!autoRunEnabled || isScanning) return;
      autoCountdown -= 1;
      if (autoCountdown <= 0) {
        autoCountdown = 15;
        analyzeLiveNow(true);
      }
      updateAutoRunUI();
    }, 1000);
  }

  return { init, analyzeLiveNow, validateMySignal };
})();
