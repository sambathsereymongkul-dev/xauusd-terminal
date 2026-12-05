window.XAUApp = window.XAUApp || {};

window.XAUApp.analyzer = (() => {
  let activeTfTab = 'ALL'; // 'ALL' | '15M' | '1H' | '4H'
  let activeEmaTf = '1H'; // '15M' | '1H' | '4H'
  let lastValidSpot = null;
  let lastValidSpotTime = null;
  let lastQuantMap = null;
  let lastTakerData = null;
  let lastSource = 'Ready';
  let lastMtfSignals = [];
  let lastAuditSignal = null;
  let autoRunEnabled = false;
  let autoCountdown = 15;
  let isScanning = false;

  // Track last logged and alerted closed-candle timestamps per timeframe to prevent duplicates
  const lastLoggedCandleMap = {};
  const lastAlertedCandleMap = {};

  function playSignalChime(isBuy) {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(isBuy ? 880 : 523.25, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(isBuy ? 1174.66 : 392.0, ctx.currentTime + 0.18);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.25);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.26);
    } catch (_) {}
  }

  function formatUtcTime(ms) {
    if (!ms) return '--:-- UTC';
    const d = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} UTC`;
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
    return document.getElementById('sl-mode-select')?.value || 'ATR_1_5';
  }

  function getRiskConfig() {
    const balance = parseFloat(document.getElementById('risk-balance')?.value) || 10000;
    const riskPct = parseFloat(document.getElementById('risk-pct')?.value) || 1.0;
    const maxOpen = parseInt(document.getElementById('risk-max-open')?.value, 10) || 3;
    const maxDailyLossPct = parseFloat(document.getElementById('risk-max-daily-loss')?.value) || 3.0;
    const dollarRisk = balance * (riskPct / 100);
    return { balance, riskPct, maxOpen, maxDailyLossPct, dollarRisk };
  }

  /**
   * Fetches real XAU/USD spot price. Never uses Math.random() or simulated prices.
   */
  async function fetchLiveGoldPrice() {
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch('https://api.gold-api.com/price/XAU', {
        signal: controller.signal,
        cache: 'no-store'
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const price = parseFloat(data.price);
        if (Number.isFinite(price) && price > 500) {
          lastValidSpot = price;
          lastValidSpotTime = Date.now();
          return { ok: true, price, stale: false, source: 'XAU/USD (gold-api.com) + PAXGUSDT (Binance)' };
        }
      }
    } catch (_) {}

    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      const res = await fetch('https://data-asg.goldprice.org/dbXRates/USD', {
        signal: controller.signal,
        cache: 'no-store'
      });
      clearTimeout(timer);
      if (res.ok) {
        const data = await res.json();
        const price = parseFloat(data?.items?.[0]?.xauPrice);
        if (Number.isFinite(price) && price > 500) {
          lastValidSpot = price;
          lastValidSpotTime = Date.now();
          return { ok: true, price, stale: false, source: 'XAU/USD (goldprice.org) + PAXGUSDT (Binance)' };
        }
      }
    } catch (_) {}

    return {
      ok: false,
      price: lastValidSpot,
      stale: true,
      source: 'DATA UNAVAILABLE'
    };
  }

  function buildSignalCardData({ tf, tfLabel, qData, livePrice, session }) {
    if (!qData || !qData.valid) {
      return {
        tf,
        tfLabel,
        valid: false,
        signal: 'WAIT',
        reason: qData?.reason || 'DATA UNAVAILABLE',
        confluenceScore: 0
      };
    }

    const slMode = getSlMode();
    const riskCfg = getRiskConfig();
    const atr = qData.atr;
    const signal = qData.signal; // 'BUY' | 'SELL' | 'WAIT'
    const newsBlackout = isNewsBlackout();

    let stopDist, beDist, tp1Dist, tp2Dist, rrTarget;
    if (slMode === 'ATR_1_5' || slMode === 'ATR') {
      stopDist = Number(Math.max(8.0, atr * 1.5).toFixed(2));
      beDist = stopDist;
      tp1Dist = Number((stopDist * 1.5).toFixed(2));
      tp2Dist = Number((stopDist * 2.5).toFixed(2));
      rrTarget = 2.5;
    } else if (slMode === 'SAFE_10_12') {
      stopDist = tf === '15M' ? 10.0 : tf === '1H' ? 11.0 : 12.0;
      beDist = stopDist;
      tp1Dist = Number((stopDist * 2.0).toFixed(2));
      tp2Dist = Number((stopDist * 3.0).toFixed(2));
      rrTarget = 3.0;
    } else {
      stopDist = Number(Math.max(8.0, atr * 1.5).toFixed(2));
      beDist = stopDist;
      tp1Dist = Number((stopDist * 1.5).toFixed(2));
      tp2Dist = Number((stopDist * 2.5).toFixed(2));
      rrTarget = 2.5;
    }

    // Position size in Standard Lots (1.00 lot = 100 oz -> $1 move = $100)
    const recommendedLots = stopDist > 0 ? riskCfg.dollarRisk / (stopDist * 100) : 0;

    // Entry at confirmed closed candle price (or nearby FVG)
    const entryMid = livePrice;
    const zoneHalf = tf === '15M' ? 0.8 : tf === '1H' ? 1.5 : 2.5;
    let sl = 0;
    let beTrigger = 0;
    let tp1 = 0;
    let tp2 = 0;

    if (signal === 'BUY') {
      sl = entryMid - stopDist;
      beTrigger = entryMid + beDist;
      tp1 = entryMid + tp1Dist;
      tp2 = entryMid + tp2Dist;
    } else if (signal === 'SELL') {
      sl = entryMid + stopDist;
      beTrigger = entryMid - beDist;
      tp1 = entryMid - tp1Dist;
      tp2 = entryMid - tp2Dist;
    }

    const finalSignal = newsBlackout ? 'WAIT' : signal;
    const reasons = [...(qData.reasons || [])];
    if (newsBlackout) {
      reasons.unshift('High-impact USD news blackout active — signals paused.');
    }

    // Cross-check 15M and 1H signals against 4H EMA alignment
    const q4h = lastQuantMap?.['4H'];
    const h4Bull = Boolean(q4h?.valid && q4h.ema20 > q4h.ema50 && q4h.ema50 > q4h.ema200);
    const h4Bear = Boolean(q4h?.valid && q4h.ema20 < q4h.ema50 && q4h.ema50 < q4h.ema200);
    let htfAligned = tf === '4H';
    let htfOpposed = false;
    if ((tf === '15M' || tf === '1H') && (finalSignal === 'BUY' || finalSignal === 'SELL')) {
      if (finalSignal === 'BUY') {
        htfAligned = h4Bull;
        htfOpposed = h4Bear;
      } else {
        htfAligned = h4Bear;
        htfOpposed = h4Bull;
      }
      if (htfAligned) {
        reasons.push('4H EMA20/50/200 trend aligned (STRONG)');
      } else if (htfOpposed) {
        reasons.push('Opposes 4H EMA20/50/200 trend (COUNTER-TREND)');
      }
    }

    const isStrong =
      (finalSignal === 'BUY' || finalSignal === 'SELL') &&
      qData.confluenceScore >= 85 &&
      (tf === '4H' || htfAligned);

    return {
      tf,
      tfLabel,
      valid: true,
      mode: `CONFIRMED ${tf}`,
      session,
      signal: finalSignal,
      signalStrength: qData.signalStrength || (qData.confluenceScore >= 85 ? 'STRONG' : 'STANDARD'),
      htfAligned,
      htfOpposed,
      isStrong,
      direction: finalSignal === 'BUY' ? 'LONG' : finalSignal === 'SELL' ? 'SHORT' : 'WAIT',
      confluenceScore: qData.confluenceScore,
      confidence: qData.confluenceScore, // Kept for journal compatibility
      candleTime: qData.candleTime,
      candleTimeStr: formatUtcTime(qData.candleTime),
      entry: `${(entryMid - zoneHalf).toFixed(2)} - ${(entryMid + zoneHalf).toFixed(2)}`,
      entryMid: Number(entryMid.toFixed(2)),
      sl: Number(sl.toFixed(2)),
      beTrigger: Number(beTrigger.toFixed(2)),
      tp1: Number(tp1.toFixed(2)),
      tp2: Number(tp2.toFixed(2)),
      stopDist,
      beDist,
      rrTarget,
      rr: rrTarget,
      recommendedLots: Number(recommendedLots.toFixed(2)),
      dollarRisk: Number(riskCfg.dollarRisk.toFixed(2)),
      reasons,
      ema20: qData.ema20,
      ema50: qData.ema50,
      ema200: qData.ema200,
      rsi: qData.rsi,
      atr: qData.atr,
      calibrationOffset: qData.calibrationOffset || 0
    };
  }

  function rebuildSignalsFromLastData() {
    const session = window.XAUApp.session?.getCurrentSessionLabel
      ? window.XAUApp.session.getCurrentSessionLabel()
      : 'UTC';

    if (!lastValidSpot || !lastQuantMap) {
      renderUnavailableState();
      return;
    }

    lastMtfSignals = [
      buildSignalCardData({
        tf: '15M',
        tfLabel: '15M SCALP',
        qData: lastQuantMap['15M'],
        livePrice: lastValidSpot,
        session
      }),
      buildSignalCardData({
        tf: '1H',
        tfLabel: '1H INTRADAY',
        qData: lastQuantMap['1H'],
        livePrice: lastValidSpot,
        session
      }),
      buildSignalCardData({
        tf: '4H',
        tfLabel: '4H SWING',
        qData: lastQuantMap['4H'],
        livePrice: lastValidSpot,
        session
      })
    ];

    renderMtfSignals(lastValidSpot, lastSource);

    // Alert only when analysis finds a new BUY or SELL signal (silence on WAIT)
    lastMtfSignals.forEach((sig) => {
      if (
        sig &&
        sig.valid &&
        (sig.signal === 'BUY' || sig.signal === 'SELL') &&
        lastAlertedCandleMap[sig.tf] !== sig.candleTime
      ) {
        lastAlertedCandleMap[sig.tf] = sig.candleTime;
        window.XAUApp.showToast?.(
          `🚨 ${sig.tf} ${sig.signal} SIGNAL @ $${sig.entryMid.toFixed(2)} (SL: $${sig.sl.toFixed(2)} | TP2: $${sig.tp2.toFixed(2)})`,
          sig.signal === 'BUY' ? 'success' : 'error'
        );
        playSignalChime(sig.signal === 'BUY');
      }
    });

    // Sync Mode B Validator with 1H live data if present
    const h1 = lastMtfSignals[1];
    if (h1 && h1.valid && (h1.signal === 'BUY' || h1.signal === 'SELL')) {
      const dirEl = document.getElementById('val-direction');
      const entEl = document.getElementById('val-entry');
      const slEl = document.getElementById('val-sl');
      const tpEl = document.getElementById('val-tp');
      if (dirEl) dirEl.value = h1.signal;
      if (entEl) entEl.value = h1.entryMid.toFixed(2);
      if (slEl) slEl.value = h1.sl.toFixed(2);
      if (tpEl) tpEl.value = h1.tp2.toFixed(2);
      validateMySignal();
    }
  }

  function renderUnavailableState() {
    const liveSpotBadge = document.getElementById('live-spot-badge');
    const feedSourceEl = document.getElementById('live-feed-source');
    const container = document.getElementById('mtf-signals-container');

    if (liveSpotBadge) {
      liveSpotBadge.textContent = lastValidSpot
        ? `STALE: $${lastValidSpot.toFixed(2)}`
        : 'DATA UNAVAILABLE';
      liveSpotBadge.className = 'px-2 py-0.5 text-[10px] font-mono-num font-bold uppercase tracking-wider rounded bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';
    }
    if (feedSourceEl) {
      feedSourceEl.textContent = lastValidSpot
        ? `DATA UNAVAILABLE (Last valid: ${formatHms(new Date(lastValidSpotTime))})`
        : 'DATA UNAVAILABLE — Market APIs unreachable';
    }

    if (container) {
      container.innerHTML = `
        <div class="bg-[#0B0F19] border border-[#EF4444]/40 rounded-lg p-4 text-center flex flex-col gap-2">
          <div class="text-xs font-bold uppercase tracking-wider text-[#EF4444]">
            DATA UNAVAILABLE — SIGNALS PAUSED
          </div>
          <div class="text-[11px] text-gray-400">
            Live XAU/USD or OHLCV market feed failed to respond. Simulated prices are disabled.
            ${lastValidSpot ? `<br/>Last valid spot: <strong class="text-white">$${lastValidSpot.toFixed(2)}</strong>` : ''}
          </div>
        </div>
      `;
    }
  }

  function updateTelemetry(quantMap) {
    const rsiEl = document.getElementById('tel-rsi');
    const atrEl = document.getElementById('tel-atr');
    const emaEl = document.getElementById('tel-ema');
    const htfEl = document.getElementById('tel-htf');

    const q15m = quantMap?.['15M'];
    const q1h = quantMap?.['1H'];
    const q4h = quantMap?.['4H'];

    if (q1h && q1h.valid) {
      if (rsiEl) {
        rsiEl.textContent = q1h.rsi.toFixed(1);
        rsiEl.className = `text-[11px] font-mono-num font-bold ${
          q1h.rsi > 50 && q1h.rsi < 70
            ? 'text-[#10B981]'
            : q1h.rsi < 50 && q1h.rsi > 30
            ? 'text-[#EF4444]'
            : 'text-[#F59E0B]'
        }`;
      }
      if (atrEl) atrEl.textContent = `$${q1h.atr.toFixed(2)}`;
      if (emaEl) {
        const bull = q1h.ema20 > q1h.ema50 && q1h.ema50 > q1h.ema200;
        const bear = q1h.ema20 < q1h.ema50 && q1h.ema50 < q1h.ema200;
        emaEl.textContent = bull ? 'BULL (20>50>200)' : bear ? 'BEAR (20<50<200)' : 'MIXED';
        emaEl.className = `text-[10px] font-mono-num font-bold ${
          bull ? 'text-[#10B981]' : bear ? 'text-[#EF4444]' : 'text-[#F59E0B]'
        }`;
      }
    }

    if (q4h && q4h.valid && htfEl) {
      htfEl.textContent = q4h.signal;
      htfEl.className = `text-[11px] font-mono-num font-bold ${
        q4h.signal === 'BUY' ? 'text-[#10B981]' : q4h.signal === 'SELL' ? 'text-[#EF4444]' : 'text-[#F59E0B]'
      }`;
    }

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
    if (!q || !q.valid) {
      grid.innerHTML = `<div class="col-span-3 text-center py-4 text-xs text-gray-500">Waiting for valid closed candles (200+ bars warm-up)...</div>`;
      return;
    }

    const bullAligned = q.ema20 > q.ema50 && q.ema50 > q.ema200;
    const bearAligned = q.ema20 < q.ema50 && q.ema50 < q.ema200;
    if (badge) {
      badge.textContent = bullAligned
        ? `${activeEmaTf} BULL ALIGNED (20 > 50 > 200)`
        : bearAligned
        ? `${activeEmaTf} BEAR ALIGNED (20 < 50 < 200)`
        : `${activeEmaTf} MIXED EMAs (WAIT)`;
      badge.className = bullAligned
        ? 'px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40'
        : bearAligned
        ? 'px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
        : 'px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40';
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
      card.className = `bg-[#0B0F19] border ${item.border} rounded-lg p-3 flex flex-col gap-1.5`;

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

  function updateDeltaBar(takerData) {
    const titleEl = document.getElementById('vol-delta-title');
    const buyPctEl = document.getElementById('vol-buy-pct');
    const sellPctEl = document.getElementById('vol-sell-pct');
    const barEl = document.getElementById('vol-buy-bar');
    const deltaEl = document.getElementById('vol-net-delta');

    if (takerData) {
      if (titleEl) {
        titleEl.textContent = 'PAXG TAKER DELTA (BINANCE CLOSED 1H)';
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
      if (titleEl) {
        titleEl.textContent = 'ORDER-FLOW DATA UNAVAILABLE';
        titleEl.className = 'font-bold text-[#EF4444] uppercase tracking-wider';
      }
      if (buyPctEl) buyPctEl.textContent = '--%';
      if (sellPctEl) sellPctEl.textContent = '--%';
      if (barEl) barEl.style.width = '50%';
      if (deltaEl) {
        deltaEl.textContent = 'UNAVAILABLE';
        deltaEl.className = 'font-bold text-[#EF4444]';
      }
    }
  }

  async function analyzeLiveNow(isAuto = false) {
    if (isScanning) return;
    isScanning = true;

    const btn = document.getElementById('auto-analyze-btn');
    const btnLabel = btn?.querySelector('span');
    if (btn && !isAuto) btn.disabled = true;
    if (btnLabel && !isAuto) btnLabel.textContent = 'Scanning Closed Candles...';

    try {
      const spotRes = await fetchLiveGoldPrice();
      if (!spotRes.ok || !spotRes.price) {
        lastQuantMap = null;
        lastSource = 'DATA UNAVAILABLE';
        renderUnavailableState();
        updateDeltaBar(null);
        return;
      }

      const livePrice = spotRes.price;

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
      lastSource = quantMap ? spotRes.source : 'OHLCV DATA UNAVAILABLE';

      if (!quantMap || (!quantMap['15M']?.valid && !quantMap['1H']?.valid && !quantMap['4H']?.valid)) {
        renderUnavailableState();
        updateDeltaBar(takerData);
        return;
      }

      updateTelemetry(lastQuantMap);
      updateDeltaBar(takerData);
      rebuildSignalsFromLastData();

      if (window.XAUApp.emaChart?.updateFromQuant) {
        window.XAUApp.emaChart.updateFromQuant(lastQuantMap, livePrice);
      }

      if (!isAuto && window.XAUApp.showToast) {
        window.XAUApp.showToast(`Confirmed Closed-Candle Scan @ $${livePrice.toFixed(2)}`, 'success');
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
      liveSpotBadge.className = 'px-2 py-0.5 text-[10px] font-mono-num font-bold uppercase tracking-wider rounded bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40';
    }
    if (feedSourceEl && source) feedSourceEl.textContent = `Feed: ${source}`;
    if (lastTimeEl && livePrice) lastTimeEl.textContent = `Last scan: ${formatHms()}`;
    if (!container) return;

    const strict = isStrictMode();
    const visible =
      activeTfTab === 'ALL'
        ? lastMtfSignals
        : lastMtfSignals.filter((s) => s.tf === activeTfTab);

    container.innerHTML = '';

    visible.forEach((sig) => {
      const card = document.createElement('div');

      if (!sig.valid) {
        card.className = 'bg-[#0B0F19] border border-[#EF4444]/40 rounded-lg p-3 text-xs text-[#EF4444]';
        card.textContent = `${sig.tfLabel}: DATA UNAVAILABLE (${sig.reason})`;
        container.appendChild(card);
        return;
      }

      const isWait =
        sig.signal === 'WAIT' ||
        (strict && (sig.confluenceScore < 85 || sig.htfOpposed || !sig.htfAligned));
      const isBuy = sig.signal === 'BUY';

      if (isWait) {
        card.className = 'bg-[#0B0F19] border border-[#F59E0B]/35 rounded-lg p-2.5 flex flex-col gap-2';
        card.innerHTML = `
          <div class="flex items-center justify-between gap-2">
            <div class="flex items-center gap-1.5">
              <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40">${sig.tfLabel}</span>
              <span class="px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-gray-700/40 text-gray-200 border border-gray-600">
                WAIT / NEUTRAL
              </span>
            </div>
            <span class="text-[11px] font-mono-num font-bold text-[#F59E0B]">Confluence: ${sig.confluenceScore}/100</span>
          </div>
          <div class="text-[10px] font-mono-num text-gray-500">
            Confirmed Candle: ${sig.candleTimeStr}
          </div>
          <ul class="text-[11px] text-gray-300 leading-snug space-y-0.5 bg-[#111827] border border-[#1F2937] rounded px-2.5 py-2">
            ${(sig.reasons || []).map((r) => `<li>• ${r}</li>`).join('')}
          </ul>
        `;
        container.appendChild(card);
        return;
      }

      const alreadyLogged = lastLoggedCandleMap[sig.tf] === sig.candleTime;

      const cardBorder = sig.isStrong
        ? isBuy
          ? 'border-[#34D399] shadow-lg shadow-[#10B981]/20'
          : 'border-[#F59E0B] shadow-lg shadow-[#F59E0B]/20'
        : sig.htfOpposed
        ? 'border-[#F59E0B]/50'
        : isBuy
        ? 'border-[#10B981]/40'
        : 'border-[#EF4444]/40';

      const signalBadgeText = sig.htfOpposed
        ? 'COUNTER-TREND'
        : sig.isStrong
        ? `STRONG ${sig.signal}`
        : sig.signal;

      const signalBadgeClass = sig.htfOpposed
        ? 'bg-[#F59E0B]/20 text-[#F59E0B] border border-[#F59E0B]/50'
        : isBuy
        ? 'bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40'
        : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';

      card.className = `bg-[#0B0F19] border ${cardBorder} rounded-lg p-2.5 flex flex-col gap-2`;

      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-1.5 min-w-0">
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40 shrink-0">${sig.tfLabel}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0 ${signalBadgeClass}">${signalBadgeText}</span>
            <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase bg-sky-500/15 text-sky-400 border border-sky-500/30">CONFIRMED</span>
          </div>
          <span class="text-[11px] font-mono-num font-bold ${
            sig.confluenceScore >= 80 ? 'text-[#10B981]' : 'text-[#F59E0B]'
          } shrink-0">Confluence: ${sig.confluenceScore}/100</span>
        </div>

        <div class="text-[10px] font-mono-num text-gray-500 flex items-center justify-between">
          <span>Candle: ${sig.candleTimeStr}</span>
          <span class="text-[#F59E0B]">Size: ${sig.recommendedLots.toFixed(2)} lots ($${sig.dollarRisk})</span>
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
            Confirmed ${sig.signal} Confluence
          </div>
          <ul class="text-[11px] text-gray-300 leading-snug space-y-0.5">
            ${(sig.reasons || []).map((r) => `<li>• ${r}</li>`).join('')}
          </ul>
        </div>

        <div class="grid grid-cols-2 gap-1.5">
          <button type="button" data-copy-tf="${sig.tf}" class="mtf-copy-btn py-1 rounded bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] hover:border-gray-500 text-[10px] font-semibold text-gray-300 transition-colors">
            Copy Signal
          </button>
          <button type="button" data-save-tf="${sig.tf}" ${alreadyLogged ? 'disabled' : ''} class="mtf-save-btn py-1 rounded bg-[#111827] hover:bg-[#1F2937] disabled:opacity-50 border border-[#1F2937] hover:border-[#F59E0B]/40 text-[10px] font-semibold text-[#F59E0B] transition-colors">
            ${alreadyLogged ? 'Logged (No Dup)' : 'Save to Log'}
          </button>
        </div>
      `;

      container.appendChild(card);
    });

    container.querySelectorAll('.mtf-copy-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const tf = e.currentTarget.dataset.copyTf;
        const sig = lastMtfSignals.find((s) => s.tf === tf);
        if (!sig) return;
        const text = `XAU/USD ${sig.tfLabel} CONFIRMED ${sig.signal} (Confluence ${sig.confluenceScore}/100)\nCandle: ${sig.candleTimeStr}\nEntry: ${sig.entry}\nSL: ${sig.sl.toFixed(2)}\nTP1: ${sig.tp1.toFixed(2)} | TP2: ${sig.tp2.toFixed(2)}`;
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).catch(() => {});
        }
        if (window.XAUApp.showToast) {
          window.XAUApp.showToast(`Copied ${sig.tf} ${sig.signal} signal`, 'info');
        }
      });
    });

    container.querySelectorAll('.mtf-save-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const tf = e.currentTarget.dataset.saveTf;
        const sig = lastMtfSignals.find((s) => s.tf === tf);
        if (!sig) return;

        // Prevent duplicate logging on the same closed candle
        if (lastLoggedCandleMap[sig.tf] === sig.candleTime) {
          if (window.XAUApp.showToast) {
            window.XAUApp.showToast(`Duplicate blocked: ${sig.tf} candle already logged`, 'error');
          }
          return;
        }

        // Enforce Max Open Trades & Max Daily Loss risk guardrails
        const riskCfg = getRiskConfig();
        const journalStats = window.XAUApp.journal?.getRiskStats
          ? window.XAUApp.journal.getRiskStats()
          : { openCount: 0, dailyLossR: 0 };

        if (journalStats.openCount >= riskCfg.maxOpen) {
          if (window.XAUApp.showToast) {
            window.XAUApp.showToast(`Risk Guard: Max Open Trades (${riskCfg.maxOpen}) reached`, 'error');
          }
          return;
        }

        const dailyLossPct = journalStats.dailyLossR * riskCfg.riskPct;
        if (dailyLossPct >= riskCfg.maxDailyLossPct) {
          if (window.XAUApp.showToast) {
            window.XAUApp.showToast(`Risk Guard: Max Daily Loss (${riskCfg.maxDailyLossPct}%) reached`, 'error');
          }
          return;
        }

        if (window.XAUApp.journal?.addSignal) {
          lastLoggedCandleMap[sig.tf] = sig.candleTime;
          window.XAUApp.journal.addSignal(sig);
          renderMtfSignals(lastValidSpot, lastSource);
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
      : 'UTC';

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
    const beLevel = dir === 'BUY' ? entry + slDist : entry - slDist;

    const checks = [];
    let score = 100;

    if (slDist >= 8.0 && slDist <= 15.0) {
      checks.push({ ok: true, text: `SL ($${slDist.toFixed(2)}) within controlled $8–$15 range.` });
    } else if (slDist < 8.0) {
      score -= 25;
      checks.push({ ok: false, text: `SL ($${slDist.toFixed(2)}) is tight (< $8.00) — high wick risk.` });
    } else {
      checks.push({ ok: true, text: `Wide SL ($${slDist.toFixed(2)}) — ensure position size is adjusted.` });
    }

    if (rr >= 2.0) {
      checks.push({ ok: true, text: `Strong R:R (1:${rr.toFixed(2)} ≥ 1:2.00).` });
    } else if (rr >= 1.5) {
      score -= 10;
      checks.push({ ok: true, text: `Acceptable R:R (1:${rr.toFixed(2)}).` });
    } else {
      score -= 35;
      checks.push({ ok: false, text: `R:R (1:${rr.toFixed(2)}) below 1:1.50 minimum.` });
    }

    checks.push({ ok: true, text: `Move SL to Break-Even @ $${beLevel.toFixed(2)} (1:1 R:R).` });

    score = Math.max(0, Math.min(100, score));
    let verdict = 'VALIDATED';
    let tone = 'green';
    if (score < 50 || rr < 1.5) {
      verdict = 'AVOID / INVALID';
      tone = 'red';
    } else if (score < 80) {
      verdict = 'MODERATE / CAUTION';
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
    const tp1 = audit.dir === 'BUY' ? audit.entry + slDist : audit.entry - slDist;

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
    }

    if (rrEl) {
      rrEl.textContent = `R:R 1 : ${audit.rr.toFixed(2)}`;
      rrEl.className = `text-xs font-mono-num font-bold ${
        audit.rr >= 1.5 ? 'text-[#10B981]' : 'text-[#EF4444]'
      }`;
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
    if (slModeSelect) slModeSelect.value = 'ATR_1_5';

    document.getElementById('auto-analyze-btn')?.addEventListener('click', () => analyzeLiveNow(false));
    document.getElementById('auto-run-toggle-btn')?.addEventListener('click', () => {
      autoRunEnabled = !autoRunEnabled;
      if (autoRunEnabled) autoCountdown = 15;
      updateAutoRunUI();
    });
    strictToggle?.addEventListener('change', rebuildSignalsFromLastData);
    newsToggle?.addEventListener('change', rebuildSignalsFromLastData);
    slModeSelect?.addEventListener('change', rebuildSignalsFromLastData);
    ['risk-balance', 'risk-pct', 'risk-max-open', 'risk-max-daily-loss'].forEach((id) => {
      document.getElementById(id)?.addEventListener('input', rebuildSignalsFromLastData);
    });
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
        renderMtfSignals(lastValidSpot, lastSource);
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
