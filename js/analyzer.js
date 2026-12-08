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
  let autoRunEnabled = true;
  let autoCountdown = 15;
  let isScanning = false;
  let isMuted = false;
  let trackedTrade = null;

  // Track last logged and alerted closed-candle timestamps per timeframe to prevent duplicates
  const lastLoggedCandleMap = {};
  const lastAlertedCandleMap = {};
  let lastTvWebhookKey = null;

  let barBuyVol = 0;
  let barSellVol = 0;
  let sessionBuyVol = 0;
  let sessionSellVol = 0;
  let currentBarBucketMs = null;
  let deltaMode = 'bar'; // 'bar' | 'cvd'
  let lastPaxgPx = null;
  let spotBasisOffset = null;
  let aggWs = null;
  let tvWebhookTimer = null;

  const TF_MS_MAP = {
    '15M': 15 * 60 * 1000,
    '1H': 60 * 60 * 1000,
    '4H': 4 * 60 * 60 * 1000,
    '1D': 24 * 60 * 60 * 1000
  };

  function getActiveBarBucketMs(nowMs = Date.now()) {
    const tfKey = activeTfTab !== 'ALL' ? activeTfTab : activeEmaTf;
    const step = TF_MS_MAP[tfKey] || TF_MS_MAP['15M'];
    return Math.floor(nowMs / step) * step;
  }

  function syncBarBucket(nowMs = Date.now()) {
    const b = getActiveBarBucketMs(nowMs);
    if (currentBarBucketMs !== b) {
      currentBarBucketMs = b;
      barBuyVol = 0;
      barSellVol = 0;
    }
  }

  async function pollTvWebhook() {
    if (typeof window === 'undefined' || !window.location?.protocol?.startsWith('http')) return;
    try {
      const res = await fetch('/api/tv-signal', { cache: 'no-store' });
      if (res.status === 404) {
        if (tvWebhookTimer) { clearInterval(tvWebhookTimer); tvWebhookTimer = null; }
        const badgeEl = document.getElementById('tv-webhook-badge');
        const detailEl = document.getElementById('tv-webhook-detail');
        if (badgeEl) {
          badgeEl.textContent = 'CLIENT ENGINE ACTIVE';
          badgeEl.className = 'px-1.5 py-0.5 rounded text-[9px] font-mono-num font-bold bg-[#14B8A6]/15 text-[#14B8A6] border border-[#14B8A6]/40';
        }
        if (detailEl) {
          detailEl.textContent = '● LIVE CLIENT ENGINE — RSI, ATR, OTE & @aggTrade Delta active';
          detailEl.className = 'text-[10px] font-mono-num text-[#14B8A6]';
        }
        return;
      }
      if (!res.ok) return;
      const data = await res.json();
      if (!data?.ok) return;
      const tfKey = activeTfTab !== 'ALL' ? activeTfTab : activeEmaTf;
      const alert = data.byTimeframe?.[tfKey] || data.latest;
      const badgeEl = document.getElementById('tv-webhook-badge');
      const detailEl = document.getElementById('tv-webhook-detail');
      if (!alert) return;

      const isBuy = alert.signal === 'BUY';
      const px = Number(alert.price);
      if (Number.isFinite(px) && px > 0) {
        lastValidSpot = px;
        const spotBadge = document.getElementById('live-spot-badge');
        if (spotBadge) spotBadge.textContent = `XAU/USD LIVE SPOT: $${px.toFixed(2)}`;
        const mobSpot = document.getElementById('mobile-live-spot-badge');
        if (mobSpot) mobSpot.textContent = `$${px.toFixed(2)}`;
      }

      const oteSigEl = document.getElementById('ote-badge-signal');
      const oteZoneEl = document.getElementById('ote-badge-zone');
      const oteFlowEl = document.getElementById('ote-badge-flow');
      if (oteSigEl) {
        oteSigEl.textContent = `${alert.tf} ${alert.signal}`;
        oteSigEl.className = isBuy
          ? 'px-1.5 py-0.5 rounded font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40 truncate'
          : 'px-1.5 py-0.5 rounded font-bold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40 truncate';
      }
      if (oteZoneEl && Number.isFinite(Number(alert.ote705))) {
        oteZoneEl.textContent = `OTE 70.5%: $${Number(alert.ote705).toFixed(2)}`;
        oteZoneEl.className = 'text-[#D4AF37] font-semibold truncate text-right md:text-left';
      }
      if (oteFlowEl && Number.isFinite(Number(alert.buyPct)) && Number.isFinite(Number(alert.delta))) {
        const d = Number(alert.delta);
        const sign = d >= 0 ? '+' : '';
        oteFlowEl.textContent = `Buy ${Number(alert.buyPct).toFixed(1)}% / Sell ${Number(alert.sellPct ?? 100 - alert.buyPct).toFixed(1)}% • Δ ${sign}${d.toFixed(1)}`;
        oteFlowEl.className = d >= 0 ? 'col-span-2 md:col-span-1 text-[#10B981] truncate' : 'col-span-2 md:col-span-1 text-[#EF4444] truncate';
        const mobDelta = document.getElementById('mobile-delta-badge');
        if (mobDelta) {
          mobDelta.textContent = `• Δ ${sign}${d.toFixed(1)}`;
          mobDelta.className = d >= 0 ? 'text-[#10B981] font-bold' : 'text-[#EF4444] font-bold';
        }
      }

      if (badgeEl) {
        badgeEl.textContent = `${alert.tf} ${alert.signal} @ $${px.toFixed(2)}`;
        badgeEl.className = isBuy
          ? 'px-1.5 py-0.5 rounded text-[9px] font-mono-num font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40'
          : 'px-1.5 py-0.5 rounded text-[9px] font-mono-num font-bold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';
      }
      if (detailEl) {
        const parts = [];
        if (Number.isFinite(Number(alert.ote705))) parts.push(`OTE70.5% $${Number(alert.ote705).toFixed(2)}`);
        if (Number.isFinite(Number(alert.sl))) parts.push(`SL $${Number(alert.sl).toFixed(2)}`);
        if (Number.isFinite(Number(alert.tp1))) parts.push(`TP1 $${Number(alert.tp1).toFixed(2)}`);
        if (Number.isFinite(Number(alert.buyPct))) parts.push(`Buy ${Number(alert.buyPct).toFixed(1)}%`);
        if (Number.isFinite(Number(alert.delta))) parts.push(`Δ ${Number(alert.delta) >= 0 ? '+' : ''}${Number(alert.delta).toFixed(1)}`);
        detailEl.textContent = `${parts.join(' • ')} • ${alert.receivedAt}`;
        detailEl.className = 'text-[10px] font-mono-num text-[#F1F5F9]';
      }

      const key = `${alert.tf}:${alert.signal}:${alert.receivedAt}`;
      if (lastTvWebhookKey !== null && lastTvWebhookKey !== key) {
        triggerEntryAlert({
          tf: alert.tf,
          signal: alert.signal,
          entryMid: px,
          entry: `${(px - 1.5).toFixed(2)} - ${(px + 1.5).toFixed(2)}`,
          sl: Number.isFinite(Number(alert.sl)) ? Number(alert.sl) : isBuy ? px - 5 : px + 5,
          tp1: Number.isFinite(Number(alert.tp1)) ? Number(alert.tp1) : isBuy ? px + 20 : px - 20,
          tp2: Number.isFinite(Number(alert.tp2)) ? Number(alert.tp2) : isBuy ? px + 30 : px - 30,
          stopDist: 5,
          beDist: 8,
          beTrigger: isBuy ? px + 8 : px - 8,
          candleTime: Date.now(),
          direction: isBuy ? 'LONG' : 'SHORT',
          confidence: 90,
          mode: `TV WEBHOOK ${alert.tf}`,
          session: 'TradingView',
          rr: 6
        });
      }
      lastTvWebhookKey = key;
    } catch (_) {}
  }

  function playSignalChime(isBuy) {
    if (isMuted) return;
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
    // 1. Prefer local /api/spot (Swissquote BBO Spot XAU/USD) so LIVE SPOT matches chart feed
    if (window.location?.protocol?.startsWith('http')) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        const res = await fetch('/api/spot', { signal: controller.signal, cache: 'no-store' });
        clearTimeout(timer);
        if (res.ok) {
          const data = await res.json();
          const price = parseFloat(data.price);
          if (data.ok && Number.isFinite(price) && price > 500) {
            lastValidSpot = price;
            lastValidSpotTime = Date.now();
            return { ok: true, price, stale: false, source: data.source || 'Swissquote Spot XAU/USD' };
          }
        }
      } catch (_) {}
    }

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
          return { ok: true, price, stale: false, source: 'XAU/USD (gold-api.com)' };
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
          return { ok: true, price, stale: false, source: 'XAU/USD (goldprice.org)' };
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

  function evaluateIndependentTfSignal(tf, qData, q1d) {
    if (!qData || !qData.valid) {
      return { triggered: false, signal: 'WAIT', reason: null, pending: `${tf} waiting for data` };
    }
    if (qData.signal === 'BUY' || qData.signal === 'SELL') {
      return {
        triggered: true,
        signal: qData.signal,
        reason: `${tf} confluence confirmed (${qData.signal})`,
        pending: null
      };
    }

    const atr = qData.atr || 1;
    if (tf === '15M') {
      if (Number.isFinite(qData.lastRange) && qData.lastRange > 12.0) {
        return { triggered: false, signal: 'WAIT', reason: null, pending: '15M spike filter (> $12.00)' };
      }
      const nearZone =
        Math.abs(qData.price - qData.ema20) <= atr * 1.2 ||
        Math.abs(qData.price - qData.ema50) <= atr * 1.2 ||
        Boolean(qData.pillars?.ict?.aligned) ||
        Boolean(qData.pillars?.bbma?.aligned);
      const pa = qData.pillars?.priceAction;
      const bullCandle = pa?.aligned && (pa.pattern?.startsWith('BULLISH') || pa.pattern === 'INSIDE_BAR_BREAKOUT');
      const bearCandle = pa?.aligned && (pa.pattern?.startsWith('BEARISH') || pa.pattern === 'INSIDE_BAR_BREAKOUT');

      if (nearZone && bullCandle && qData.rsi >= 35 && qData.rsi <= 68) {
        return {
          triggered: true,
          signal: 'BUY',
          reason: `15M Scalp Trigger: ${pa.pattern} near EMA20/50/FVG (RSI ${qData.rsi.toFixed(1)})`,
          pending: null
        };
      }
      if (nearZone && bearCandle && qData.rsi >= 32 && qData.rsi <= 65) {
        return {
          triggered: true,
          signal: 'SELL',
          reason: `15M Scalp Trigger: ${pa.pattern} near EMA20/50/FVG (RSI ${qData.rsi.toFixed(1)})`,
          pending: null
        };
      }
      return { triggered: false, signal: 'WAIT', reason: null, pending: '15M closed rejection/engulfing near EMA20/50 or FVG' };
    }

    if (tf === '1H') {
      const bullEma = qData.ema20 > qData.ema50;
      const bearEma = qData.ema20 < qData.ema50;
      const nearEma20 = Math.abs(qData.price - qData.ema20) <= atr * 0.5;
      const nearPivot =
        (qData.structure?.priorSwingLow && Math.abs(qData.price - qData.structure.priorSwingLow) <= atr * 0.5) ||
        (qData.structure?.priorSwingHigh && Math.abs(qData.price - qData.structure.priorSwingHigh) <= atr * 0.5) ||
        Boolean(qData.pillars?.ict?.aligned);

      if (bullEma && (nearEma20 || nearPivot)) {
        return {
          triggered: true,
          signal: 'BUY',
          reason: '1H Intraday Trigger: EMA20 > EMA50 with pullback within 0.5× ATR',
          pending: null
        };
      }
      if (bearEma && (nearEma20 || nearPivot)) {
        return {
          triggered: true,
          signal: 'SELL',
          reason: '1H Intraday Trigger: EMA20 < EMA50 with pullback within 0.5× ATR',
          pending: null
        };
      }
      return { triggered: false, signal: 'WAIT', reason: null, pending: '1H pullback within 0.5× ATR of EMA20/pivot' };
    }

    if (tf === '4H') {
      const st = qData.structure || {};
      const dSt = q1d?.structure || {};
      const nearDailyZone =
        q1d?.valid &&
        ((dSt.priorSwingLow && Math.abs(qData.price - dSt.priorSwingLow) <= atr * 0.8) ||
          (dSt.priorSwingHigh && Math.abs(qData.price - dSt.priorSwingHigh) <= atr * 0.8) ||
          (dSt.bullOb && Math.abs(qData.price - dSt.bullOb.mid) <= atr * 0.8) ||
          (dSt.bearOb && Math.abs(qData.price - dSt.bearOb.mid) <= atr * 0.8));

      const bull4h = st.bos === 'BULLISH_BOS' || st.mss === 'BULLISH_MSS' || (Boolean(st.bullFvg || st.bullOb) && nearDailyZone);
      const bear4h = st.bos === 'BEARISH_BOS' || st.mss === 'BEARISH_MSS' || (Boolean(st.bearFvg || st.bearOb) && nearDailyZone);

      if (bull4h && qData.ema20 >= qData.ema50) {
        return {
          triggered: true,
          signal: 'BUY',
          reason: `4H Swing Trigger: ${st.mss || st.bos || 'Daily Demand Retest'}`,
          pending: null
        };
      }
      if (bear4h && qData.ema20 <= qData.ema50) {
        return {
          triggered: true,
          signal: 'SELL',
          reason: `4H Swing Trigger: ${st.mss || st.bos || 'Daily Supply Retest'}`,
          pending: null
        };
      }
      return { triggered: false, signal: 'WAIT', reason: null, pending: '4H structure break or daily supply/demand retest' };
    }

    return { triggered: false, signal: 'WAIT', reason: null, pending: `${tf} setup alignment` };
  }

  function get15mCountdownText() {
    const nowSec = Math.floor(Date.now() / 1000);
    const rem = 900 - (nowSec % 900);
    const mm = String(Math.floor(rem / 60)).padStart(2, '0');
    const ss = String(rem % 60).padStart(2, '0');
    return `${mm}:${ss}`;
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
    const tfTrigger = evaluateIndependentTfSignal(tf, qData, lastQuantMap?.['1D']);
    const signal = tfTrigger.triggered ? tfTrigger.signal : qData.signal; // 'BUY' | 'SELL' | 'WAIT'
    const newsBlackout = isNewsBlackout();

    let stopDist, beDist, tp1Dist, tp2Dist, rrTarget;
    if (slMode === 'FIXED_5_20_30') {
      stopDist = 5.0;
      beDist = 8.0;
      tp1Dist = 20.0;
      tp2Dist = 30.0;
      rrTarget = 6.0;
    } else if (slMode === 'ATR_1_5' || slMode === 'ATR') {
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
    const zoneHalf = slMode === 'FIXED_5_20_30' ? 1.5 : tf === '15M' ? 0.8 : tf === '1H' ? 1.5 : 2.5;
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

    const realisticInvalidation =
      signal === 'BUY'
        ? Number((sl - 1.5).toFixed(2))
        : signal === 'SELL'
        ? Number((sl + 1.5).toFixed(2))
        : qData.invalidationLevel ?? null;

    const finalSignal = newsBlackout ? 'WAIT' : signal;
    const reasons = [...(qData.reasons || [])];
    if (tfTrigger.triggered && tfTrigger.reason && !reasons.includes(tfTrigger.reason)) {
      reasons.unshift(tfTrigger.reason);
    }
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

    const strategyTags = [...(qData.strategyTags || [])];
    const htfReentryLtfSetup =
      (tf === '15M' || tf === '1H') &&
      Boolean(q4h?.valid && q4h.pillars?.bbma?.phase === 'RE_ENTRY') &&
      Boolean(qData.pillars?.bbma?.phase && qData.pillars.bbma.phase !== 'NEUTRAL');
    if (htfReentryLtfSetup) {
      strategyTags.unshift(`BBMA: 4H Re-entry + ${tf} ${qData.pillars.bbma.phase}`);
      reasons.push(`HTF 4H BBMA Re-entry aligned with ${tf} ${qData.pillars.bbma.phase}`);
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
      pendingTrigger: tfTrigger.pending,
      session,
      signal: finalSignal,
      signalStrength: qData.signalStrength || (qData.confluenceScore >= 85 ? 'STRONG' : 'STANDARD'),
      grade: qData.grade || 'No Trade',
      pillarCount: qData.pillarCount ?? 0,
      pillars: qData.pillars || null,
      strategyTags,
      invalidationLevel: realisticInvalidation,
      ote: qData.ote || null,
      orderFlow: qData.orderFlow || null,
      oteOrderFlowGrade: qData.oteOrderFlowGrade || finalSignal,
      oteAligned: Boolean(qData.oteAligned),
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
      tp1Dist,
      tp2Dist,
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
      }),
      buildSignalCardData({
        tf: '1D',
        tfLabel: '1D DAILY',
        qData: lastQuantMap['1D'],
        livePrice: lastValidSpot,
        session
      })
    ];

    renderMtfSignals(lastValidSpot, lastSource);

    // Alert + auto-log only when analysis finds a new actionable BUY or SELL entry passing all 4 anti-fakeout rules
    const strict = isStrictMode();
    lastMtfSignals.forEach((sig) => {
      const gate = evaluateAntiFakeoutGate(sig);
      const isWait =
        !sig ||
        !sig.valid ||
        sig.signal === 'WAIT' ||
        !gate.passed ||
        (strict && (sig.grade !== 'A+' || sig.htfOpposed || !sig.htfAligned));
      if (!isWait && lastAlertedCandleMap[sig.tf] !== sig.candleTime) {
        lastAlertedCandleMap[sig.tf] = sig.candleTime;
        triggerEntryAlert(sig, false);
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
        ? `XAU/USD LIVE SPOT: $${lastValidSpot.toFixed(2)}`
        : 'TV LIVE: OANDA:XAUUSD';
      liveSpotBadge.className = 'px-2 py-0.5 text-[10px] font-mono-num font-bold uppercase tracking-wider rounded bg-[#14B8A6]/15 text-[#14B8A6] border border-[#14B8A6]/40';
    }
    if (feedSourceEl) {
      feedSourceEl.textContent = '● LIVE CLIENT ENGINE';
      feedSourceEl.className = 'truncate max-w-[200px] text-[#10B981] font-semibold';
    }

    if (container) {
      container.innerHTML = `
        <div class="bg-[#090A0D] border border-[#14B8A6]/40 rounded p-3 flex flex-col gap-1.5">
          <div class="flex items-center justify-between gap-2">
            <span class="text-[10px] font-mono-num font-bold uppercase tracking-wider text-[#14B8A6]">LIVE TV WIDGET MODE</span>
            <span class="text-[9px] font-mono-num text-[#D4AF37]">OANDA:XAUUSD</span>
          </div>
          <div class="text-[10px] text-[#94A3B8] leading-snug">
            LIVE TV WIDGET MODE (CONNECT CLOUDFLARE FOR WEBHOOKS) — TradingView chart, Technical Sentiment, and Risk Calculator are active.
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
        const bull = q1h.price > q1h.ema20 && q1h.ema20 > q1h.ema50;
        const bear = q1h.price < q1h.ema20 && q1h.ema20 < q1h.ema50;
        emaEl.textContent = bull ? 'BULL (1H)' : bear ? 'BEAR (1H)' : 'MIXED';
        emaEl.className = `text-[10px] font-mono-num font-bold ${
          bull ? 'text-[#10B981]' : bear ? 'text-[#EF4444]' : 'text-[#F59E0B]'
        }`;
      }
    }

    if (q4h && q4h.valid && htfEl) {
      const bull4h = q4h.price > q4h.ema20 && q4h.ema20 > q4h.ema50;
      const bear4h = q4h.price < q4h.ema20 && q4h.ema20 < q4h.ema50;
      htfEl.textContent = bull4h ? 'BULL (4H)' : bear4h ? 'BEAR (4H)' : 'MIXED';
      htfEl.className = `text-[11px] font-mono-num font-bold ${
        bull4h ? 'text-[#10B981]' : bear4h ? 'text-[#EF4444]' : 'text-[#F59E0B]'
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

  function calcTfSentiment(q) {
    if (!q || !q.valid) return null;
    let emaScore = 25;
    if (q.ema20 > q.ema50 && q.ema50 > q.ema200) emaScore = 50;
    else if (q.ema20 < q.ema50 && q.ema50 < q.ema200) emaScore = 0;
    else emaScore = (q.ema20 > q.ema50 ? 35 : 15) + (q.price > q.ema200 ? 10 : 0);

    const rsiScore = Math.max(0, Math.min(35, ((q.rsi - 30) / 40) * 35));
    const atrRatio = q.atr > 0 ? (q.price - q.ema20) / q.atr : 0;
    const atrScore = Math.max(0, Math.min(15, 7.5 + atrRatio * 5));
    const bullPct = Math.max(5, Math.min(95, emaScore + rsiScore + atrScore));
    return { bullPct, bearPct: 100 - bullPct };
  }

  function updateOteOverlay(quantMap) {
    const tfKey = activeTfTab !== 'ALL' ? activeTfTab : activeEmaTf;
    const q = quantMap?.[tfKey] || quantMap?.['15M'];
    const sigEl = document.getElementById('ote-badge-signal');
    const zoneEl = document.getElementById('ote-badge-zone');
    const flowEl = document.getElementById('ote-badge-flow');
    if (!q || !q.valid) return;

    if (sigEl) {
      const label = q.oteOrderFlowGrade || q.signal || 'WAIT';
      sigEl.textContent = label;
      sigEl.className = label.startsWith('BUY')
        ? 'px-1.5 py-0.5 rounded font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40'
        : label.startsWith('SELL')
        ? 'px-1.5 py-0.5 rounded font-bold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40'
        : 'px-1.5 py-0.5 rounded font-bold bg-[#171A21] text-[#D4AF37] border border-[#D4AF37]/40';
    }
    if (zoneEl && q.ote) {
      zoneEl.textContent = q.ote.statusText;
      zoneEl.className = q.ote.inOte ? 'text-[#D4AF37] font-semibold' : 'text-[#94A3B8]';
    }
    updateLiveDeltaDisplay();
  }

  function updateDeltaBar(quantMap) {
    const titleEl = document.getElementById('vol-delta-title');
    const buyPctEl = document.getElementById('vol-buy-pct');
    const sellPctEl = document.getElementById('vol-sell-pct');
    const barEl = document.getElementById('vol-buy-bar');
    const deltaEl = document.getElementById('vol-net-delta');
    const v15El = document.getElementById('vol-15m');
    const v1hEl = document.getElementById('vol-1h');
    const v4hEl = document.getElementById('vol-4h');

    const s15 = calcTfSentiment(quantMap?.['15M']);
    const s1h = calcTfSentiment(quantMap?.['1H']);
    const s4h = calcTfSentiment(quantMap?.['4H']);
    const validList = [s15, s1h, s4h].filter(Boolean);

    if (validList.length > 0) {
      const avgBull = validList.reduce((sum, s) => sum + s.bullPct, 0) / validList.length;
      const avgBear = 100 - avgBull;
      const bias = avgBull >= 58 ? 'BULLISH' : avgBull <= 42 ? 'BEARISH' : 'NEUTRAL';

      if (titleEl) {
        titleEl.textContent = 'XAU/USD TECHNICAL SENTIMENT (15M / 1H / 4H)';
        titleEl.className = 'font-bold text-[#D4AF37] uppercase tracking-wider';
      }
      if (buyPctEl) buyPctEl.textContent = `${avgBull.toFixed(1)}%`;
      if (sellPctEl) sellPctEl.textContent = `${avgBear.toFixed(1)}%`;
      if (barEl) barEl.style.width = `${avgBull.toFixed(1)}%`;
      if (deltaEl) {
        deltaEl.textContent = bias;
        deltaEl.className = `font-bold ${
          bias === 'BULLISH' ? 'text-[#10B981]' : bias === 'BEARISH' ? 'text-[#EF4444]' : 'text-[#F59E0B]'
        }`;
      }
      if (v15El) v15El.textContent = s15 ? `${s15.bullPct.toFixed(0)}% Bull` : '--';
      if (v1hEl) v1hEl.textContent = s1h ? `${s1h.bullPct.toFixed(0)}% Bull` : '--';
      if (v4hEl) v4hEl.textContent = s4h ? `${s4h.bullPct.toFixed(0)}% Bull` : '--';
    } else {
      if (titleEl) {
        titleEl.textContent = 'XAU/USD TECHNICAL SENTIMENT (15M / 1H / 4H)';
        titleEl.className = 'font-bold text-[#EF4444] uppercase tracking-wider';
      }
      if (buyPctEl) buyPctEl.textContent = '--%';
      if (sellPctEl) sellPctEl.textContent = '--%';
      if (barEl) barEl.style.width = '50%';
      if (deltaEl) {
        deltaEl.textContent = 'UNAVAILABLE';
        deltaEl.className = 'font-bold text-[#EF4444]';
      }
      if (v15El) v15El.textContent = '--';
      if (v1hEl) v1hEl.textContent = '--';
      if (v4hEl) v4hEl.textContent = '--';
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
        lastSource = 'LIVE TV WIDGET MODE';
        renderUnavailableState();
        updateDeltaBar(null);
        return;
      }

      const livePrice = spotRes.price;
      if (Number.isFinite(lastPaxgPx) && lastPaxgPx > 0) {
        spotBasisOffset = livePrice - lastPaxgPx;
      }
      updateTrackedTrade(livePrice);
      window.XAUApp.oteChart?.updateSpotTick?.(livePrice);

      if (window.XAUApp.levels?.syncFromLivePrice) {
        window.XAUApp.levels.syncFromLivePrice(livePrice);
      }

      const quantMap = window.XAUApp.quant?.runMultiTimeframeQuant
        ? await window.XAUApp.quant.runMultiTimeframeQuant(livePrice)
        : null;

      lastQuantMap = quantMap;
      lastSource = quantMap ? 'XAU/USD Spot' : 'LIVE TV WIDGET MODE';

      if (!quantMap || (!quantMap['15M']?.valid && !quantMap['1H']?.valid && !quantMap['4H']?.valid)) {
        renderUnavailableState();
        updateDeltaBar(null);
        return;
      }

      updateTelemetry(lastQuantMap);
      updateDeltaBar(lastQuantMap);
      updateOteOverlay(lastQuantMap);
      window.XAUApp.oteChart?.updateFromQuant?.(lastQuantMap, livePrice);
      rebuildSignalsFromLastData();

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
    document.querySelectorAll('.mtf-tab-btn').forEach((btn) => {
      const tf = btn.dataset.tfTab;
      if (tf === activeTfTab) {
        btn.className = 'mtf-tab-btn px-1.5 py-0.5 rounded text-[9px] font-bold bg-[#D4AF37] text-[#090A0D] transition-colors';
      } else {
        btn.className = 'mtf-tab-btn px-1.5 py-0.5 rounded text-[9px] font-bold text-[#64748B] hover:text-[#F1F5F9] transition-colors';
      }
    });
  }

  function renderEmaTabs() {
    document.querySelectorAll('.ema-tf-btn').forEach((b) => {
      const active = b.dataset.emaTf === activeEmaTf;
      b.className = active
        ? 'ema-tf-btn px-2 py-0.5 text-[10px] font-mono-num font-bold rounded bg-[#D4AF37] text-[#090A0D] transition-colors'
        : 'ema-tf-btn px-2 py-0.5 text-[10px] font-mono-num font-bold rounded text-[#64748B] hover:text-[#F1F5F9] transition-colors';
    });
  }

  function setTimeframe(tfKey) {
    if (!tfKey) return;
    if (['15M', '1H', '4H', '1D'].includes(tfKey)) {
      activeTfTab = tfKey;
      activeEmaTf = tfKey;
      renderMtfTabs();
      renderEmaTabs();
      renderEmaMatrix();
      updateOteOverlay(lastQuantMap);
      renderMtfSignals(lastValidSpot, lastSource);
    }
  }

  function evaluateAntiFakeoutGate(sig) {
    if (!sig || !sig.valid || (sig.signal !== 'BUY' && sig.signal !== 'SELL')) {
      return { passed: false, pending: [sig?.pendingTrigger || `${sig?.tf || '15M'} setup scanning`] };
    }
    return { passed: true, pending: [] };
  }

  function startTrackingTrade(sig, isPreview = false) {
    trackedTrade = {
      signal: sig.signal,
      tf: sig.tf,
      entryMid: sig.entryMid,
      sl: sig.sl,
      beTrigger: sig.beTrigger,
      tp1: sig.tp1,
      tp2: sig.tp2,
      status: 'ACTIVE',
      milestone: 'MONITORING',
      alertedBe: false,
      alertedTp1: false,
      alertedSl: false,
      isPreview
    };
  }

  function updateTrackedTrade(livePrice) {
    if (!trackedTrade || !Number.isFinite(livePrice)) return;
    const t = trackedTrade;
    const isBuy = t.signal === 'BUY';

    if (!t.alertedSl && (isBuy ? livePrice <= t.sl : livePrice >= t.sl)) {
      t.alertedSl = true;
      t.status = 'STOPPED OUT';
      t.milestone = 'STOPPED OUT (-$5.00 SL)';
      playSignalChime(false);
      window.XAUApp.showToast?.(`🛑 STOPPED OUT: ${t.signal} XAU/USD hit SL $${t.sl.toFixed(2)}`, 'error');
    } else if (!t.alertedTp1 && (isBuy ? livePrice >= t.tp1 : livePrice <= t.tp1)) {
      t.alertedTp1 = true;
      t.milestone = 'CLOSE 75% PROFIT (+$20.00 TP1)';
      playSignalChime(true);
      window.XAUApp.showToast?.(`🎯 CLOSE 75% PROFIT: ${t.signal} XAU/USD hit TP1 $${t.tp1.toFixed(2)}`, 'success');
    } else if (!t.alertedBe && (isBuy ? livePrice >= t.beTrigger : livePrice <= t.beTrigger)) {
      t.alertedBe = true;
      t.milestone = 'MOVE SL TO ENTRY NOW (+$8.00 BE)';
      playSignalChime(true);
      window.XAUApp.showToast?.(`🛡️ MOVE SL TO ENTRY NOW: ${t.signal} XAU/USD hit +$8.00 BE ($${t.beTrigger.toFixed(2)})`, 'info');
    }
  }

  function buildTrackedTradeBarElement() {
    if (!trackedTrade) return null;
    const t = trackedTrade;
    const px = Number.isFinite(lastValidSpot) ? lastValidSpot : t.entryMid;
    const pnl = t.signal === 'BUY' ? px - t.entryMid : t.entryMid - px;
    const bar = document.createElement('div');
    bar.id = 'active-trade-tracker';
    bar.className = 'bg-[#12141A] border border-[#D4AF37]/50 rounded p-2 flex flex-col gap-1 text-[10px] font-mono-num';
    bar.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <span class="font-bold text-[#D4AF37] uppercase tracking-wider">Track Active Trade (${t.signal} ${t.tf})</span>
        <div class="flex items-center gap-1.5">
          <span class="px-1.5 py-0.5 rounded font-bold ${
            t.alertedSl
              ? 'bg-[#EF4444]/20 text-[#EF4444]'
              : t.alertedTp1 || t.alertedBe
              ? 'bg-[#10B981]/20 text-[#10B981]'
              : 'bg-[#14B8A6]/15 text-[#14B8A6]'
          }">${t.milestone}</span>
          <button id="stop-track-trade-btn" type="button" class="px-1.5 py-0.5 rounded bg-[#090A0D] hover:bg-[#1E232E] text-[#94A3B8] border border-[#242834]">Stop</button>
        </div>
      </div>
      <div class="flex items-center justify-between text-[#94A3B8]">
        <span>Live: <strong class="text-white">$${px.toFixed(2)}</strong> (${pnl >= 0 ? '+' : ''}$${pnl.toFixed(2)})</span>
        <span>BE $${t.beTrigger.toFixed(2)} • TP1 $${t.tp1.toFixed(2)} • SL $${t.sl.toFixed(2)}</span>
      </div>
    `;
    bar.querySelector('#stop-track-trade-btn')?.addEventListener('click', () => {
      trackedTrade = null;
      renderMtfSignals(lastValidSpot, lastSource);
    });
    return bar;
  }

  function triggerEntryAlert(sig) {
    if (!sig || (sig.signal !== 'BUY' && sig.signal !== 'SELL')) return;
    const isBuy = sig.signal === 'BUY';
    startTrackingTrade(sig, false);

    playSignalChime(isBuy);

    const banner = document.getElementById('entry-alert-banner');
    const bannerText = document.getElementById('entry-alert-banner-text');
    if (banner && bannerText) {
      bannerText.textContent = `🚨 ENTRY TRIGGERED: ${sig.signal} XAU/USD (${sig.tf}) @ $${sig.entryMid.toFixed(2)} | SL: $${sig.sl.toFixed(2)} (-$${sig.stopDist.toFixed(2)}) | BE: +$${sig.beDist.toFixed(2)} | TP1: $${sig.tp1.toFixed(2)} | TP2: $${sig.tp2.toFixed(2)}`;
      banner.className = isBuy
        ? 'shrink-0 px-4 py-2 bg-[#10B981]/20 border-b border-[#10B981]/60 text-[#10B981] flex items-center justify-between gap-3 text-xs font-mono-num font-bold animate-pulse'
        : 'shrink-0 px-4 py-2 bg-[#EF4444]/20 border-b border-[#EF4444]/60 text-[#EF4444] flex items-center justify-between gap-3 text-xs font-mono-num font-bold animate-pulse';
    }

    window.XAUApp.showToast?.(
      `🚨 ENTRY TRIGGERED: ${sig.tf} ${sig.signal} XAU/USD @ $${sig.entryMid.toFixed(2)}`,
      isBuy ? 'success' : 'error'
    );

    if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try {
        new Notification(`🚨 ENTRY TRIGGERED: ${sig.signal} XAU/USD (${sig.tf})`, {
          body: `Entry $${sig.entryMid.toFixed(2)} | SL $${sig.sl.toFixed(2)} | TP1 $${sig.tp1.toFixed(2)} | TP2 $${sig.tp2.toFixed(2)}`
        });
      } catch (_) {}
    }

    if (window.XAUApp.journal?.addSignal && lastLoggedCandleMap[sig.tf] !== sig.candleTime) {
      lastLoggedCandleMap[sig.tf] = sig.candleTime;
      window.XAUApp.journal.addSignal(sig);
    }
  }

  function buildActionableCardElement(sig) {
    const card = document.createElement('div');
    const isBuy = sig.signal === 'BUY';
    const gradeLabel = sig.grade || 'A+';
    const gradeBadgeClass =
      gradeLabel === 'A+'
        ? 'bg-[#14B8A6]/20 text-[#14B8A6] border border-[#14B8A6]/50'
        : 'bg-[#D4AF37]/20 text-[#D4AF37] border border-[#D4AF37]/50';
    const tagsHtml = (sig.strategyTags || []).length
      ? `<div class="flex flex-wrap gap-1">${sig.strategyTags
          .slice(0, 6)
          .map((t) => `<span class="px-1.5 py-0.5 rounded text-[9px] font-mono-num bg-[#171A21] text-[#F1F5F9] border border-[#242834]">${t}</span>`)
          .join('')}</div>`
      : '';
    const invHtml =
      sig.invalidationLevel !== null && sig.invalidationLevel !== undefined
        ? `<div class="px-2 py-1 rounded bg-[#F43F5E]/10 border border-[#F43F5E]/30 text-[10px] font-mono-num text-[#F43F5E] flex justify-between">
             <span>Invalidation:</span>
             <span class="font-bold">${sig.signal === 'SELL' ? 'Close >' : 'Close <'} $${Number(sig.invalidationLevel).toFixed(2)}</span>
           </div>`
        : '';

    const alreadyLogged = lastLoggedCandleMap[sig.tf] === sig.candleTime;
    const cardBorder = sig.isStrong
      ? isBuy
        ? 'border-[#34D399] shadow-lg shadow-[#10B981]/20'
        : 'border-[#F59E0B] shadow-lg shadow-[#F59E0B]/20'
      : isBuy
      ? 'border-[#10B981]/40'
      : 'border-[#EF4444]/40';

    const signalBadgeText = sig.isStrong ? `STRONG ${sig.signal}` : sig.signal;
    const signalBadgeClass = isBuy
      ? 'bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40'
      : 'bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';

    card.className = `bg-[#090A0D] border ${cardBorder} rounded p-2.5 flex flex-col gap-2`;
    card.innerHTML = `
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-1.5 min-w-0">
          <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider bg-[#D4AF37]/15 text-[#D4AF37] border border-[#D4AF37]/40 shrink-0">${sig.tfLabel}</span>
          <span class="px-1.5 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider shrink-0 ${signalBadgeClass}">${signalBadgeText}</span>
          <span class="px-1.5 py-0.5 rounded text-[9px] font-bold uppercase shrink-0 ${gradeBadgeClass}">${gradeLabel} (${sig.pillarCount || 0}/4)</span>
        </div>
        <span class="text-[11px] font-mono-num font-bold text-[#14B8A6] shrink-0">${sig.confluenceScore}/100</span>
      </div>
      <div class="flex items-center justify-between gap-2 text-[10px] font-mono-num">
        <span class="px-1.5 py-0.5 rounded bg-[#14B8A6]/15 text-[#14B8A6] border border-[#14B8A6]/40 font-bold">Confirmed on Closed 15M Candle</span>
        <span class="text-[#F59E0B]">Size: ${sig.recommendedLots.toFixed(2)} lots ($${sig.dollarRisk})</span>
      </div>
      <div class="text-[10px] font-mono-num text-gray-500">
        <span>Candle: ${sig.candleTimeStr}</span>
      </div>
      <div class="grid grid-cols-2 gap-1.5 text-[11px] font-mono-num">
        <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
          <span class="text-gray-400">Entry:</span>
          <span class="text-white font-bold">${sig.entry}</span>
        </div>
        <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
          <span class="text-gray-400">SL (-$${sig.stopDist.toFixed(2)}):</span>
          <span class="text-[#EF4444] font-bold">$${sig.sl.toFixed(2)}</span>
        </div>
        <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
          <span class="text-gray-400">TP1 (+$${sig.tp1Dist.toFixed(2)}):</span>
          <span class="text-[#F59E0B] font-bold">$${sig.tp1.toFixed(2)}</span>
        </div>
        <div class="bg-[#111827] border border-[#1F2937] rounded px-2 py-1 flex justify-between">
          <span class="text-gray-400">TP2 (+$${sig.tp2Dist.toFixed(2)}):</span>
          <span class="text-[#10B981] font-bold">$${sig.tp2.toFixed(2)}</span>
        </div>
      </div>
      <div class="px-2.5 py-1 rounded bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[10px] font-mono-num font-bold text-[#D4AF37] text-center">
        Move SL to Break-Even @ $${sig.beTrigger.toFixed(2)} (+$${sig.beDist.toFixed(2)})
      </div>
      ${
        sig.ote || sig.orderFlow
          ? `<div class="bg-[#111827] border border-[#242834] rounded px-2 py-1.5 flex flex-col gap-1 text-[10px] font-mono-num">
               <div class="flex items-center justify-between">
                 <span class="text-[#D4AF37] font-bold">${sig.oteOrderFlowGrade || sig.signal}</span>
                 <span class="text-[#94A3B8]">${sig.ote ? sig.ote.statusText : 'OTE --'}</span>
               </div>
               ${
                 sig.orderFlow
                   ? `<div class="flex items-center justify-between text-[9px]">
                        <span class="text-[#10B981]">Buy ${sig.orderFlow.buyPct.toFixed(1)}%</span>
                        <span class="text-[#F1F5F9]">Δ ${sig.orderFlow.netDelta >= 0 ? '+' : ''}${sig.orderFlow.netDelta.toFixed(1)} • CVD ${sig.orderFlow.cvd >= 0 ? '+' : ''}${sig.orderFlow.cvd.toFixed(0)}</span>
                        <span class="text-[#EF4444]">Sell ${sig.orderFlow.sellPct.toFixed(1)}%</span>
                      </div>`
                   : ''
               }
             </div>`
          : ''
      }
      ${invHtml}
      ${tagsHtml}
      <div class="bg-[#111827] border ${isBuy ? 'border-[#10B981]/30' : 'border-[#EF4444]/30'} rounded px-2.5 py-2 flex flex-col gap-1">
        <div class="text-[10px] font-bold uppercase tracking-wider ${isBuy ? 'text-[#10B981]' : 'text-[#EF4444]'}">Confirmed ${sig.signal} Confluence</div>
        <ul class="text-[11px] text-gray-300 leading-snug space-y-0.5">
          ${(sig.reasons || []).map((r) => `<li>• ${r}</li>`).join('')}
        </ul>
      </div>
      <div class="grid grid-cols-2 gap-1.5">
        <button type="button" data-copy-tf="${sig.tf}" class="mtf-copy-btn py-1 rounded bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] hover:border-gray-500 text-[10px] font-semibold text-gray-300 transition-colors">Copy Signal</button>
        <button type="button" data-save-tf="${sig.tf}" ${alreadyLogged ? 'disabled' : ''} class="mtf-save-btn py-1 rounded bg-[#111827] hover:bg-[#1F2937] disabled:opacity-50 border border-[#1F2937] hover:border-[#F59E0B]/40 text-[10px] font-semibold text-[#F59E0B] transition-colors">${alreadyLogged ? 'Logged (No Dup)' : 'Save to Log'}</button>
      </div>
    `;
    return card;
  }

  function renderMtfSignals(livePrice, source) {
    const liveSpotBadge = document.getElementById('live-spot-badge');
    const feedSourceEl = document.getElementById('live-feed-source');
    const lastTimeEl = document.getElementById('last-analyzed-time');
    const container = document.getElementById('mtf-signals-container');

    if (liveSpotBadge && livePrice) {
      liveSpotBadge.textContent = `XAU/USD LIVE SPOT: $${livePrice.toFixed(2)}`;
      liveSpotBadge.className = 'px-2 py-0.5 text-[10px] font-mono-num font-bold uppercase tracking-wider rounded bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40';
      const mobSpot = document.getElementById('mobile-live-spot-badge');
      if (mobSpot) mobSpot.textContent = `$${livePrice.toFixed(2)}`;
    }
    if (feedSourceEl) {
      feedSourceEl.textContent = '● LIVE CLIENT ENGINE';
      feedSourceEl.className = 'truncate max-w-[200px] text-[#10B981] font-semibold';
    }
    if (lastTimeEl && livePrice) lastTimeEl.textContent = `Last: ${formatHms()}`;
    if (!container) return;

    const strict = isStrictMode();
    const visible =
      activeTfTab === 'ALL'
        ? lastMtfSignals
        : lastMtfSignals.filter((s) => s.tf === activeTfTab);

    container.innerHTML = '';

    const trackerEl = buildTrackedTradeBarElement();
    if (trackerEl) container.appendChild(trackerEl);

    const pendingReasons = [];
    const scanningTfs = [];
    const actionable = visible.filter((sig) => {
      if (!sig || !sig.valid) return false;
      const gate = evaluateAntiFakeoutGate(sig);
      const isWait =
        sig.signal === 'WAIT' ||
        !gate.passed ||
        (strict && (sig.grade !== 'A+' || sig.htfOpposed || !sig.htfAligned));
      if (isWait) {
        scanningTfs.push(sig.tf);
        gate.pending.forEach((p) => {
          if (!pendingReasons.includes(p)) pendingReasons.push(p);
        });
        return false;
      }
      return sig.signal === 'BUY' || sig.signal === 'SELL';
    });

    actionable.forEach((sig) => {
      container.appendChild(buildActionableCardElement(sig));
    });

    if (scanningTfs.length > 0 || actionable.length === 0) {
      const radar = document.createElement('div');
      radar.id = 'entry-radar-status';
      radar.className = 'bg-[#090A0D] border border-[#242834] rounded p-2.5 flex flex-col gap-1.5';
      const scopeLabel = scanningTfs.length ? scanningTfs.join(' / ') : activeTfTab === 'ALL' ? '15M / 1H / 4H / 1D' : activeTfTab;
      radar.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <div class="flex items-center gap-2 min-w-0">
            <span class="w-2 h-2 rounded-full bg-[#14B8A6] animate-pulse shrink-0"></span>
            <span class="text-[10px] font-mono-num font-bold uppercase tracking-wider text-[#14B8A6] truncate">SCANNING FOR CLOSED 15M REJECTION...</span>
          </div>
          <span class="text-[10px] font-mono-num text-[#64748B] whitespace-nowrap shrink-0">${scopeLabel}</span>
        </div>
        <div class="flex items-center justify-between gap-2 text-[10px] font-mono-num">
          <span id="radar-15m-countdown" class="text-[#14B8A6] font-semibold whitespace-nowrap">Next 15M close in ${get15mCountdownText()}</span>
          <span class="text-[#94A3B8] truncate">${pendingReasons[0] || 'Scanning background timeframes'}</span>
        </div>
      `;
      container.appendChild(radar);
    }

    if (actionable.length === 0) return;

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
      btn.className = 'px-2 py-1 rounded bg-[#10B981]/15 hover:bg-[#10B981]/25 text-[#10B981] border border-[#10B981]/40 text-[10px] font-mono-num font-bold uppercase flex items-center gap-1.5 transition-colors whitespace-nowrap';
      dot.className = 'w-1.5 h-1.5 rounded-full bg-[#10B981] animate-pulse';
      lbl.textContent = `AUTO SCAN: ON (${autoCountdown}s)`;
    } else {
      btn.className = 'px-2 py-1 rounded bg-[#090A0D] hover:bg-[#12141A] text-gray-400 border border-[#242834] text-[10px] font-mono-num font-bold uppercase flex items-center gap-1.5 transition-colors whitespace-nowrap';
      dot.className = 'w-1.5 h-1.5 rounded-full bg-gray-500';
      lbl.textContent = 'AUTO SCAN: OFF';
    }
  }

  function updateLiveDeltaDisplay() {
    syncBarBucket(Date.now());
    const flowEl = document.getElementById('ote-badge-flow');
    const mobDelta = document.getElementById('mobile-delta-badge');

    const buyVol = deltaMode === 'cvd' ? sessionBuyVol : barBuyVol;
    const sellVol = deltaMode === 'cvd' ? sessionSellVol : barSellVol;
    const total = buyVol + sellVol;
    const delta = buyVol - sellVol;
    const buyPct = total > 0 ? (buyVol / total) * 100 : 50;
    const sellPct = total > 0 ? (sellVol / total) * 100 : 50;

    const sign = delta > 0 ? '+' : '';
    const prefix = deltaMode === 'cvd' ? 'Real OF (CVD)' : 'Real OF';
    const text = `${prefix}: Buy ${buyPct.toFixed(1)}% / Sell ${sellPct.toFixed(1)}% • Δ ${sign}${delta.toFixed(2)}`;
    const colorClass =
      total === 0 || delta === 0
        ? 'col-span-2 md:col-span-1 text-[#94A3B8] truncate pointer-events-auto cursor-pointer'
        : delta > 0
        ? 'col-span-2 md:col-span-1 text-[#10B981] truncate pointer-events-auto cursor-pointer'
        : 'col-span-2 md:col-span-1 text-[#EF4444] truncate pointer-events-auto cursor-pointer';

    if (flowEl) {
      flowEl.textContent = text;
      flowEl.className = colorClass;
    }
    if (mobDelta) {
      mobDelta.textContent = `• Δ ${sign}${delta.toFixed(2)}`;
      mobDelta.className =
        total === 0 || delta === 0
          ? 'text-[#94A3B8] font-bold cursor-pointer'
          : delta > 0
          ? 'text-[#10B981] font-bold cursor-pointer'
          : 'text-[#EF4444] font-bold cursor-pointer';
    }
  }

  function connectLiveTickStream() {
    if (typeof WebSocket === 'undefined') return;
    if (aggWs && (aggWs.readyState === WebSocket.OPEN || aggWs.readyState === WebSocket.CONNECTING)) return;

    try {
      aggWs = new WebSocket('wss://stream.binance.com:9443/ws/paxgusdt@aggTrade');
      aggWs.onmessage = (evt) => {
        try {
          const msg = JSON.parse(evt.data);
          const px = parseFloat(msg?.p);
          const qty = parseFloat(msg?.q);
          if (!Number.isFinite(px) || px <= 0) return;
          lastPaxgPx = px;

          const tradeTs = Number.isFinite(Number(msg?.T)) ? Number(msg.T) : Date.now();
          syncBarBucket(tradeTs);

          if (Number.isFinite(qty) && qty > 0) {
            if (msg.m === false) {
              barBuyVol += qty;
              sessionBuyVol += qty;
            } else if (msg.m === true) {
              barSellVol += qty;
              sessionSellVol += qty;
            }
          }

          if (spotBasisOffset === null) {
            spotBasisOffset = Number.isFinite(lastValidSpot) && lastValidSpot > 0 ? lastValidSpot - px : 0;
          }
          const liveSpot = Number((px + spotBasisOffset).toFixed(2));
          lastValidSpot = liveSpot;
          updateTrackedTrade(liveSpot);

          const spotBadge = document.getElementById('live-spot-badge');
          if (spotBadge) spotBadge.textContent = `XAU/USD LIVE SPOT: $${liveSpot.toFixed(2)}`;
          const mobSpotBadge = document.getElementById('mobile-live-spot-badge');
          if (mobSpotBadge) mobSpotBadge.textContent = `$${liveSpot.toFixed(2)}`;
        } catch (_) {}
      };
      aggWs.onclose = () => {
        aggWs = null;
        setTimeout(connectLiveTickStream, 3000);
      };
    } catch (_) {}
  }

  function init() {
    const strictToggle = document.getElementById('strict-aplus-toggle');
    const newsToggle = document.getElementById('news-blackout-toggle');
    const slModeSelect = document.getElementById('sl-mode-select');
    if (strictToggle) strictToggle.checked = false;
    if (newsToggle) newsToggle.checked = false;
    if (slModeSelect) slModeSelect.value = 'FIXED_5_20_30';

    document.getElementById('auto-analyze-btn')?.addEventListener('click', () => analyzeLiveNow(false));
    document.getElementById('auto-run-toggle-btn')?.addEventListener('click', () => {
      autoRunEnabled = !autoRunEnabled;
      if (autoRunEnabled) {
        autoCountdown = 15;
        if (typeof Notification !== 'undefined' && Notification.permission === 'default') {
          try { Notification.requestPermission(); } catch (_) {}
        }
      }
      updateAutoRunUI();
    });
    document.getElementById('alert-mute-btn')?.addEventListener('click', (e) => {
      isMuted = !isMuted;
      e.currentTarget.textContent = isMuted ? '🔇' : '🔊';
      e.currentTarget.className = isMuted
        ? 'px-2 py-1 rounded bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40 text-[10px] font-mono-num font-bold transition-colors'
        : 'px-2 py-1 rounded bg-[#090A0D] hover:bg-[#12141A] text-[#D4AF37] border border-[#242834] text-[10px] font-mono-num font-bold transition-colors';
    });
    document.getElementById('entry-alert-close')?.addEventListener('click', () => {
      document.getElementById('entry-alert-banner')?.classList.add('hidden');
    });
    const toggleDeltaMode = () => {
      deltaMode = deltaMode === 'bar' ? 'cvd' : 'bar';
      updateLiveDeltaDisplay();
    };
    document.getElementById('ote-badge-flow')?.addEventListener('click', toggleDeltaMode);
    document.getElementById('mobile-delta-badge')?.addEventListener('click', toggleDeltaMode);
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

    document.getElementById('copy-tv-webhook-btn')?.addEventListener('click', async () => {
      const webhookUrl = `${window.location.origin}/api/tv-signal`;
      const template = JSON.stringify(
        {
          secret: 'MY_TV_SECRET',
          symbol: 'XAUUSD',
          timeframe: '{{interval}}',
          signal: 'BUY',
          price: '{{close}}',
          sl: 0,
          tp1: 0,
          tp2: 0,
          ote705: 0,
          buyPct: 0,
          sellPct: 0,
          delta: 0
        },
        null,
        2
      );
      const text = `Webhook URL:\n${webhookUrl}\n\nJSON Alert Template:\n${template}`;
      try {
        await navigator.clipboard.writeText(text);
        window.XAUApp.showToast?.('Copied Webhook URL & JSON Alert Template', 'success');
      } catch (_) {
        window.XAUApp.showToast?.(`Webhook URL: ${webhookUrl}`, 'info');
      }
    });

    document.querySelectorAll('.mtf-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeTfTab = btn.dataset.tfTab;
        renderMtfTabs();
        renderMtfSignals(lastValidSpot, lastSource);
      });
    });

    document.querySelectorAll('.ema-tf-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeEmaTf = btn.dataset.emaTf;
        renderEmaTabs();
        renderEmaMatrix();
      });
    });

    renderMtfTabs();
    renderEmaTabs();
    updateAutoRunUI();
    analyzeLiveNow(true);
    connectLiveTickStream();
    pollTvWebhook();

    tvWebhookTimer = setInterval(pollTvWebhook, 5000);

    setInterval(() => {
      const cdEl = document.getElementById('radar-15m-countdown');
      if (cdEl) cdEl.textContent = `Next 15M close in ${get15mCountdownText()}`;
      const lastTimeEl = document.getElementById('last-analyzed-time');
      if (lastTimeEl) lastTimeEl.textContent = `Last: ${formatHms()}`;
      updateLiveDeltaDisplay();
      if (!autoRunEnabled || isScanning) return;
      autoCountdown -= 1;
      if (autoCountdown <= 0) {
        autoCountdown = 15;
        analyzeLiveNow(true);
      }
      updateAutoRunUI();
    }, 1000);
  }

  function getActiveOteZone() {
    const q = lastQuantMap?.[activeTfTab] || lastQuantMap?.['15M'];
    if (!q?.ote) return null;
    const isPaxgSource = q.dataSource === 'LIVE CLIENT ENGINE';
    const adj = isPaxgSource && Number.isFinite(spotBasisOffset) ? spotBasisOffset : 0;
    return {
      direction: q.ote.direction,
      low: Math.min(q.ote.fib618, q.ote.fib786) + adj,
      high: Math.max(q.ote.fib618, q.ote.fib786) + adj,
      fib705: q.ote.fib705 + adj,
      needsBasisOffset: isPaxgSource && !Number.isFinite(spotBasisOffset)
    };
  }

  return { init, analyzeLiveNow, validateMySignal, setTimeframe, getLiveSpotPrice: () => lastValidSpot, getActiveOteZone };
})();
