window.XAUApp = window.XAUApp || {};

window.XAUApp.bookmapHeatmap = (() => {
  const MAX_COLS = 240;
  const SNAPSHOT_MS = 250;
  const CALIBRATION_MS = 5000;
  const OANDA_OB_MS = 15000;
  const DRIFT_WINDOW_MS = 10000;
  const DRIFT_THRESHOLD = 1.5;
  const BUCKET_STEP = 0.5;
  const HALF_RANGE = 15.0;
  const REST_DEPTH_URL = 'https://api.binance.com/api/v3/depth?symbol=PAXGUSDT&limit=1000';
  const DEPTH_WS_URL = 'wss://stream.binance.com:9443/ws/paxgusdt@depth@100ms';
  const TRADE_WS_URL = 'wss://stream.binance.com:9443/ws/paxgusdt@aggTrade';

  let canvas = null;
  let ctx = null;
  let resizeObserver = null;
  let rafId = null;
  let snapshotTimer = null;
  let calibrationTimer = null;
  let oandaTimer = null;
  let depthWs = null;
  let tradeWs = null;
  let isActive = false;
  let streamSynced = false;

  // Dynamic XAU/USD Spot Basis Calibration + Optional OANDA Order Book Overlay
  let xauSpotPrice = null;
  let latestRawMid = null;
  let basisOffset = 0;
  let basisCalibrated = false;
  let oandaBuckets = [];
  const basisHistory = [];
  let highBasisDrift = false;
  let confluenceState = { status: 'WAIT', price: null };

  let width = 800;
  let height = 520;
  let dpr = 1;

  // True REST + @depth@100ms Order Book Maps
  const bidsMap = new Map();
  const asksMap = new Map();
  let lastUpdateId = 0;
  const depthBuffer = [];

  // Rolling 240-column ring buffer
  const columns = [];
  let latestBestBid = null;
  let latestBestAsk = null;
  let latestBidBuckets = [];
  let latestAskBuckets = [];
  let totalBidLiquidity = 0;
  let totalAskLiquidity = 0;
  let pendingBuyVol = 0;
  let pendingSellVol = 0;
  let pendingTradePrice = null;

  let pointer = { active: false, x: 0, y: 0 };

  function toBucket(price) {
    return Number((Math.round(price / BUCKET_STEP) * BUCKET_STEP).toFixed(2));
  }

  function thermalColor(norm) {
    const t = Math.max(0, Math.min(1, norm));
    if (t < 0.05) return 'rgba(7, 25, 45, 0.40)';
    if (t < 0.35) {
      const k = (t - 0.05) / 0.3;
      const r = 0;
      const g = Math.round(25 + k * (136 - 25));
      const b = Math.round(45 + k * (204 - 45));
      return `rgb(${r},${g},${b})`;
    }
    if (t < 0.65) {
      const k = (t - 0.35) / 0.3;
      const r = 0;
      const g = Math.round(136 + k * (229 - 136));
      const b = Math.round(204 + k * (255 - 204));
      return `rgb(${r},${g},${b})`;
    }
    if (t < 0.85) {
      const k = (t - 0.65) / 0.2;
      const r = Math.round(k * 255);
      const g = Math.round(229 - k * (229 - 136));
      const b = Math.round(255 * (1 - k));
      return `rgb(${r},${g},${b})`;
    }
    const k = (t - 0.85) / 0.15;
    return `rgb(255, ${Math.round(136 + k * (238 - 136))}, ${Math.round(k * 85)})`;
  }

  function applyDelta(msg) {
    if (!msg) return;
    if (Array.isArray(msg.b)) {
      for (let i = 0; i < msg.b.length; i++) {
        const p = parseFloat(msg.b[i][0]);
        const q = parseFloat(msg.b[i][1]);
        if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
        if (q === 0) bidsMap.delete(p);
        else bidsMap.set(p, q);
      }
    }
    if (Array.isArray(msg.a)) {
      for (let i = 0; i < msg.a.length; i++) {
        const p = parseFloat(msg.a[i][0]);
        const q = parseFloat(msg.a[i][1]);
        if (!Number.isFinite(p) || !Number.isFinite(q)) continue;
        if (q === 0) asksMap.delete(p);
        else asksMap.set(p, q);
      }
    }
  }

  function updateDriftWarning() {
    const warnEl = document.getElementById('bookmap-drift-warning');
    if (!warnEl) return;
    if (highBasisDrift) {
      warnEl.textContent = '⚠ HIGH SPREAD/BASIS DRIFT — DO NOT ENTER';
      warnEl.classList.remove('hidden');
    } else {
      warnEl.classList.add('hidden');
    }
  }

  function updateConfluencePill() {
    const pill = document.getElementById('bookmap-confluence-pill');
    if (!pill) return;
    if (confluenceState.status === 'BULL' && Number.isFinite(confluenceState.price)) {
      pill.textContent = `✅ BULLISH ABSORPTION @ OTE ($${confluenceState.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
      pill.className = 'absolute top-10 md:top-2.5 left-3 md:left-auto md:right-[144px] z-20 px-2.5 py-1 rounded text-[10px] font-mono-num font-bold bg-[#0ecb81]/20 text-[#0ecb81] border border-[#0ecb81]/60 pointer-events-none';
      return;
    }
    if (confluenceState.status === 'BEAR' && Number.isFinite(confluenceState.price)) {
      pill.textContent = `✅ BEARISH ABSORPTION @ OTE ($${confluenceState.price.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })})`;
      pill.className = 'absolute top-10 md:top-2.5 left-3 md:left-auto md:right-[144px] z-20 px-2.5 py-1 rounded text-[10px] font-mono-num font-bold bg-[#f23645]/20 text-[#f23645] border border-[#f23645]/60 pointer-events-none';
      return;
    }
    pill.textContent = '⏳ WAITING FOR WALL + OTE CONFLUENCE';
    pill.className = 'absolute top-10 md:top-2.5 left-3 md:left-auto md:right-[144px] z-20 px-2.5 py-1 rounded text-[10px] font-mono-num font-bold bg-[#05080f]/90 text-[#94A3B8] border border-[#242834] pointer-events-none';
  }

  function evaluateConfluence(calMid) {
    if (!streamSynced || !Number.isFinite(calMid)) {
      confluenceState = { status: 'WAIT', price: null };
      updateConfluencePill();
      return;
    }

    const rawOte = window.XAUApp?.analyzer?.getActiveOteZone?.();
    if (!rawOte || !Number.isFinite(rawOte.low) || !Number.isFinite(rawOte.high)) {
      confluenceState = { status: 'WAIT', price: null };
      updateConfluencePill();
      return;
    }

    const adj = rawOte.needsBasisOffset ? basisOffset : 0;
    const oteLow = rawOte.low + adj;
    const oteHigh = rawOte.high + adj;
    const inOteZone = calMid >= oteLow && calMid <= oteHigh;
    if (!inOteZone) {
      confluenceState = { status: 'WAIT', price: null };
      updateConfluencePill();
      return;
    }

    // Top-95th-percentile resting liquidity wall collision within ±$1.50
    const allQtys = [];
    for (let i = 0; i < latestBidBuckets.length; i++) allQtys.push(latestBidBuckets[i][1]);
    for (let i = 0; i < latestAskBuckets.length; i++) allQtys.push(latestAskBuckets[i][1]);
    allQtys.sort((a, b) => a - b);
    const p95 = allQtys.length > 0 ? allQtys[Math.floor(allQtys.length * 0.95)] : Infinity;

    const sideBuckets = rawOte.direction === 'BULL' ? latestBidBuckets : latestAskBuckets;
    let wallBucket = null;
    for (let i = 0; i < sideBuckets.length; i++) {
      const [bp, bq] = sideBuckets[i];
      if (Math.abs(bp - calMid) <= 1.5 && bq >= p95) {
        if (!wallBucket || bq > wallBucket[1]) wallBucket = [bp, bq];
      }
    }
    if (!wallBucket) {
      confluenceState = { status: 'WAIT', price: null };
      updateConfluencePill();
      return;
    }

    // Aggressor pie-bubble flip (> 60% in trade direction across recent 1s window)
    const recent = columns.slice(-4);
    let buySum = 0;
    let sellSum = 0;
    for (let i = 0; i < recent.length; i++) {
      buySum += recent[i].buyVol;
      sellSum += recent[i].sellVol;
    }
    const tot = buySum + sellSum;
    const buyRatio = tot > 0 ? buySum / tot : 0;
    const sellRatio = tot > 0 ? sellSum / tot : 0;

    if (rawOte.direction === 'BULL' && buyRatio > 0.6) {
      confluenceState = { status: 'BULL', price: wallBucket[0] };
    } else if (rawOte.direction === 'BEAR' && sellRatio > 0.6) {
      confluenceState = { status: 'BEAR', price: wallBucket[0] };
    } else {
      confluenceState = { status: 'WAIT', price: null };
    }
    updateConfluencePill();
  }

  function recomputeBasisOffset() {
    if (
      Number.isFinite(xauSpotPrice) &&
      xauSpotPrice > 500 &&
      Number.isFinite(latestRawMid) &&
      latestRawMid > 500
    ) {
      basisOffset = xauSpotPrice - latestRawMid;
      basisCalibrated = true;

      const now = Date.now();
      basisHistory.push({ ts: now, offset: basisOffset });
      while (basisHistory.length > 1 && now - basisHistory[0].ts > DRIFT_WINDOW_MS) {
        basisHistory.shift();
      }
      let minOff = basisOffset;
      let maxOff = basisOffset;
      for (let i = 0; i < basisHistory.length; i++) {
        if (basisHistory[i].offset < minOff) minOff = basisHistory[i].offset;
        if (basisHistory[i].offset > maxOff) maxOff = basisHistory[i].offset;
      }
      highBasisDrift = maxOff - minOff > DRIFT_THRESHOLD;
      updateDriftWarning();
      updateStatusPill();
    }
  }

  async function fetchSpotReference() {
    let spot = null;
    if (typeof window !== 'undefined' && window.location?.protocol?.startsWith('http')) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 4000);
        const res = await fetch('/api/spot', { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(t);
        if (res.ok) {
          const data = await res.json();
          const p = parseFloat(data?.price);
          if (data?.ok && Number.isFinite(p) && p > 500) spot = p;
        }
      } catch (_) {}

      if (spot === null) {
        try {
          const ctrl = new AbortController();
          const t = setTimeout(() => ctrl.abort(), 4000);
          const res = await fetch('/api/candles?interval=15m&limit=1', { signal: ctrl.signal, cache: 'no-store' });
          clearTimeout(t);
          if (res.ok) {
            const data = await res.json();
            const arr = Array.isArray(data?.candles) ? data.candles : Array.isArray(data) ? data : [];
            const last = arr[arr.length - 1];
            const p = parseFloat(last?.close ?? data?.spotPrice);
            if (Number.isFinite(p) && p > 500) spot = p;
          }
        } catch (_) {}
      }
    }

    if (spot === null) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 4000);
        const res = await fetch('https://api.gold-api.com/price/XAU', { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(t);
        if (res.ok) {
          const data = await res.json();
          const p = parseFloat(data?.price);
          if (Number.isFinite(p) && p > 500) spot = p;
        }
      } catch (_) {}
    }

    if (spot === null) {
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 4000);
        const res = await fetch('https://data-asg.goldprice.org/dbXRates/USD', { signal: ctrl.signal, cache: 'no-store' });
        clearTimeout(t);
        if (res.ok) {
          const data = await res.json();
          const p = parseFloat(data?.items?.[0]?.xauPrice);
          if (Number.isFinite(p) && p > 500) spot = p;
        }
      } catch (_) {}
    }

    if (spot === null) {
      const fallback = window.XAUApp?.analyzer?.getLiveSpotPrice?.();
      if (Number.isFinite(fallback) && fallback > 500) spot = fallback;
    }

    if (Number.isFinite(spot) && spot > 500) {
      xauSpotPrice = spot;
      recomputeBasisOffset();
    }
  }

  async function fetchOandaOrderBook() {
    if (typeof window === 'undefined' || !window.location?.protocol?.startsWith('http')) return;
    try {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 4000);
      const res = await fetch('/api/xauusd-orderbook', { signal: ctrl.signal, cache: 'no-store' });
      clearTimeout(t);
      if (!res.ok) {
        oandaBuckets = [];
        return;
      }
      const data = await res.json();
      if (!data?.ok || !Array.isArray(data?.orderBook?.buckets)) {
        oandaBuckets = [];
        return;
      }
      const obSpot = Number(data.orderBook.price) || xauSpotPrice || latestRawMid;
      oandaBuckets = data.orderBook.buckets
        .map((b) => {
          const price = Number(b.price);
          const longPct = Number(b.longCountPercent) || 0;
          const shortPct = Number(b.shortCountPercent) || 0;
          return { price, longPct, shortPct, total: longPct + shortPct };
        })
        .filter((b) => Number.isFinite(b.price) && b.total > 0 && (!obSpot || Math.abs(b.price - obSpot) <= 25));
      updateStatusPill();
    } catch (_) {
      oandaBuckets = [];
    }
  }

  function updateStatusPill() {
    const pill = document.getElementById('bookmap-status-pill');
    if (!pill) return;
    if (!streamSynced) {
      pill.textContent = '● SYNCING REST + @depth@100ms...';
      pill.className = 'absolute top-2.5 left-3 z-20 px-2 py-1 rounded text-[10px] font-mono-num font-bold bg-[#05080f]/90 text-[#F59E0B] border border-[#F59E0B]/40 pointer-events-none';
      return;
    }
    if (!basisCalibrated) {
      pill.textContent = '● LIVE DEPTH (CALIBRATING XAU/USD OFFSET...)';
      pill.className = 'absolute top-2.5 left-3 z-20 px-2 py-1 rounded text-[10px] font-mono-num font-bold bg-[#05080f]/90 text-[#F59E0B] border border-[#F59E0B]/40 pointer-events-none';
      return;
    }
    const sign = basisOffset >= 0 ? '+' : '-';
    const absOff = Math.abs(basisOffset).toFixed(2);
    const oandaTag = oandaBuckets.length > 0 ? ' • OANDA DOM' : '';
    pill.textContent = `● LIVE DEPTH (XAU/USD CALIBRATED • OFFSET: ${sign}$${absOff}${oandaTag})`;
    pill.className = 'absolute top-2.5 left-3 z-20 px-2 py-1 rounded text-[10px] font-mono-num font-bold bg-[#05080f]/90 text-[#00e5ff] border border-[#00e5ff]/40 pointer-events-none';
  }

  function pushSnapshot() {
    if (!streamSynced || bidsMap.size === 0 || asksMap.size === 0) return;

    let bestBid = -Infinity;
    let bidSum = 0;
    bidsMap.forEach((q, p) => {
      if (p > bestBid) bestBid = p;
      bidSum += q;
    });

    let bestAsk = Infinity;
    let askSum = 0;
    asksMap.forEach((q, p) => {
      if (p < bestAsk) bestAsk = p;
      askSum += q;
    });

    if (!Number.isFinite(bestBid) || !Number.isFinite(bestAsk)) return;
    const rawMid = (bestBid + bestAsk) / 2;
    latestRawMid = rawMid;
    if (!basisCalibrated) {
      const fallbackSpot = window.XAUApp?.analyzer?.getLiveSpotPrice?.();
      if (Number.isFinite(fallbackSpot) && fallbackSpot > 500) {
        xauSpotPrice = fallbackSpot;
      }
      if (Number.isFinite(xauSpotPrice) && xauSpotPrice > 500) {
        basisOffset = xauSpotPrice - rawMid;
        basisCalibrated = true;
      }
    }

    const calBestBid = bestBid + basisOffset;
    const calBestAsk = bestAsk + basisOffset;
    const calMid = (calBestBid + calBestAsk) / 2;
    latestBestBid = calBestBid;
    latestBestAsk = calBestAsk;
    totalBidLiquidity = bidSum;
    totalAskLiquidity = askSum;

    const minVisible = calMid - HALF_RANGE;
    const maxVisible = calMid + HALF_RANGE;

    const bidBucketMap = new Map();
    bidsMap.forEach((q, p) => {
      const cp = p + basisOffset;
      if (cp < minVisible || cp > maxVisible) return;
      const b = toBucket(cp);
      bidBucketMap.set(b, (bidBucketMap.get(b) || 0) + q);
    });

    const askBucketMap = new Map();
    asksMap.forEach((q, p) => {
      const cp = p + basisOffset;
      if (cp < minVisible || cp > maxVisible) return;
      const b = toBucket(cp);
      askBucketMap.set(b, (askBucketMap.get(b) || 0) + q);
    });

    latestBidBuckets = Array.from(bidBucketMap.entries()).sort((a, b) => b[0] - a[0]);
    latestAskBuckets = Array.from(askBucketMap.entries()).sort((a, b) => a[0] - b[0]);

    const tradePx = (pendingTradePrice ?? rawMid) + basisOffset;
    columns.push({
      ts: Date.now(),
      bestBid: calBestBid,
      bestAsk: calBestAsk,
      bids: latestBidBuckets,
      asks: latestAskBuckets,
      buyVol: pendingBuyVol,
      sellVol: pendingSellVol,
      tradePrice: tradePx
    });
    if (columns.length > MAX_COLS) columns.shift();

    pendingBuyVol = 0;
    pendingSellVol = 0;
    pendingTradePrice = null;
    updateStatusPill();
    evaluateConfluence(calMid);
  }

  async function syncRestSnapshot() {
    streamSynced = false;
    updateStatusPill();
    try {
      const res = await fetch(REST_DEPTH_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const snap = await res.json();
      if (!snap || !Array.isArray(snap.bids) || !Array.isArray(snap.asks)) {
        throw new Error('Malformed depth snapshot');
      }
      bidsMap.clear();
      asksMap.clear();
      lastUpdateId = Number(snap.lastUpdateId) || 0;

      snap.bids.forEach(([pStr, qStr]) => {
        const p = parseFloat(pStr);
        const q = parseFloat(qStr);
        if (Number.isFinite(p) && Number.isFinite(q) && q > 0) bidsMap.set(p, q);
      });
      snap.asks.forEach(([pStr, qStr]) => {
        const p = parseFloat(pStr);
        const q = parseFloat(qStr);
        if (Number.isFinite(p) && Number.isFinite(q) && q > 0) asksMap.set(p, q);
      });

      while (depthBuffer.length > 0) {
        const ev = depthBuffer.shift();
        if (ev && Number(ev.u) >= lastUpdateId) {
          applyDelta(ev);
          lastUpdateId = Number(ev.u);
        }
      }

      streamSynced = true;
      pushSnapshot();
    } catch (err) {
      const pill = document.getElementById('bookmap-status-pill');
      if (pill) {
        pill.textContent = `● DEPTH SYNC ERROR (${err?.message || 'Network'})`;
        pill.className = 'absolute top-2.5 left-3 z-20 px-2 py-1 rounded text-[10px] font-mono-num font-bold bg-[#05080f]/90 text-[#f23645] border border-[#f23645]/40 pointer-events-none';
      }
    }
  }

  function connectStreams() {
    if (typeof WebSocket === 'undefined') return;

    if (!depthWs || depthWs.readyState > 1) {
      try {
        depthWs = new WebSocket(DEPTH_WS_URL);
        depthWs.onopen = () => {
          syncRestSnapshot();
        };
        depthWs.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            if (!streamSynced) {
              depthBuffer.push(msg);
              return;
            }
            if (Number(msg.u) > lastUpdateId) {
              applyDelta(msg);
              lastUpdateId = Number(msg.u);
            }
          } catch (_) {}
        };
        depthWs.onclose = () => {
          depthWs = null;
          streamSynced = false;
          if (isActive) setTimeout(connectStreams, 2500);
        };
      } catch (_) {}
    }

    if (!tradeWs || tradeWs.readyState > 1) {
      try {
        tradeWs = new WebSocket(TRADE_WS_URL);
        tradeWs.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            const px = parseFloat(msg?.p);
            const qty = parseFloat(msg?.q);
            if (!Number.isFinite(px) || !Number.isFinite(qty) || qty <= 0) return;
            pendingTradePrice = px;
            if (msg.m === false) pendingBuyVol += qty;
            else pendingSellVol += qty;
          } catch (_) {}
        };
        tradeWs.onclose = () => {
          tradeWs = null;
          if (isActive) setTimeout(connectStreams, 2500);
        };
      } catch (_) {}
    }

    if (!snapshotTimer) {
      snapshotTimer = setInterval(pushSnapshot, SNAPSHOT_MS);
    }
    if (!calibrationTimer) {
      fetchSpotReference();
      calibrationTimer = setInterval(fetchSpotReference, CALIBRATION_MS);
    }
    if (!oandaTimer) {
      fetchOandaOrderBook();
      oandaTimer = setInterval(fetchOandaOrderBook, OANDA_OB_MS);
    }
  }

  function disconnectStreams() {
    if (snapshotTimer) {
      clearInterval(snapshotTimer);
      snapshotTimer = null;
    }
    if (calibrationTimer) {
      clearInterval(calibrationTimer);
      calibrationTimer = null;
    }
    if (oandaTimer) {
      clearInterval(oandaTimer);
      oandaTimer = null;
    }
    if (depthWs) {
      try { depthWs.close(); } catch (_) {}
      depthWs = null;
    }
    if (tradeWs) {
      try { tradeWs.close(); } catch (_) {}
      tradeWs = null;
    }
    streamSynced = false;
  }

  function drawFrame() {
    if (!isActive || !ctx || !canvas) return;
    rafId = requestAnimationFrame(drawFrame);

    ctx.save();
    ctx.scale(dpr, dpr);
    ctx.fillStyle = '#05080f';
    ctx.fillRect(0, 0, width, height);

    const axisW = 66;
    const domW = 70;
    const plotW = Math.max(80, width - axisW - domW);
    const plotH = Math.max(80, height);

    if (columns.length === 0 || latestBestBid === null || latestBestAsk === null) {
      ctx.fillStyle = '#64748B';
      ctx.font = '12px "IBM Plex Mono", monospace';
      ctx.textAlign = 'center';
      ctx.fillText('Syncing full REST order book + @depth@100ms...', width / 2, height / 2);
      ctx.restore();
      return;
    }

    const mid = (latestBestBid + latestBestAsk) / 2;
    const minP = mid - HALF_RANGE;
    const maxP = mid + HALF_RANGE;
    const span = maxP - minP;
    const priceToY = (p) => plotH - ((p - minP) / span) * plotH;
    const yToPrice = (y) => minP + ((plotH - y) / plotH) * span;

    const recentCols = columns.slice(-MAX_COLS);
    const allQtys = [];
    for (let i = 0; i < recentCols.length; i++) {
      const c = recentCols[i];
      for (let j = 0; j < c.bids.length; j++) allQtys.push(c.bids[j][1]);
      for (let j = 0; j < c.asks.length; j++) allQtys.push(c.asks[j][1]);
    }
    allQtys.sort((a, b) => a - b);
    const p95 = allQtys.length > 0 ? Math.max(1e-6, allQtys[Math.floor(allQtys.length * 0.95)]) : 1;

    const colW = plotW / MAX_COLS;
    const startX = plotW - recentCols.length * colW;
    const stripH = Math.max(3, (BUCKET_STEP / span) * plotH);

    // Subtle grid
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.04)';
    ctx.lineWidth = 1;
    const gridSteps = 6;
    for (let i = 1; i < gridSteps; i++) {
      const gy = (plotH / gridSteps) * i;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(plotW, gy);
      ctx.stroke();
    }

    // LAYER 1: Fixed $0.50 Bucket Liquidity Heatmap Strips (p95 thermal ramp)
    for (let i = 0; i < recentCols.length; i++) {
      const col = recentCols[i];
      const cx = startX + i * colW;
      for (let j = 0; j < col.bids.length; j++) {
        const [p, q] = col.bids[j];
        const py = priceToY(p);
        ctx.fillStyle = thermalColor(Math.min(1, q / p95));
        ctx.fillRect(cx, py - stripH * 0.5, Math.ceil(colW) + 0.5, stripH);
      }
      for (let j = 0; j < col.asks.length; j++) {
        const [p, q] = col.asks[j];
        const py = priceToY(p);
        ctx.fillStyle = thermalColor(Math.min(1, q / p95));
        ctx.fillRect(cx, py - stripH * 0.5, Math.ceil(colW) + 0.5, stripH);
      }
    }

    // LAYER 2: Stepped Best Bid / Best Ask Line
    const drawStepped = (key, color) => {
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      for (let i = 0; i < recentCols.length; i++) {
        const cx = startX + i * colW;
        const cy = priceToY(recentCols[i][key]);
        if (i === 0) ctx.moveTo(cx, cy);
        else {
          ctx.lineTo(cx, priceToY(recentCols[i - 1][key]));
          ctx.lineTo(cx, cy);
        }
        if (i === recentCols.length - 1) ctx.lineTo(cx + colW, cy);
      }
      ctx.stroke();
    };
    drawStepped('bestBid', '#00c875');
    drawStepped('bestAsk', '#f23645');

    // LAYER 3: 3D-Shaded Pie-Chart Volume Bubbles (@aggTrade)
    for (let i = 0; i < recentCols.length; i++) {
      const col = recentCols[i];
      const total = col.buyVol + col.sellVol;
      if (total <= 0) continue;
      const cx = startX + i * colW + colW * 0.5;
      const cy = priceToY(col.tradePrice);
      const radius = Math.max(6, Math.min(34, 6 + Math.sqrt(total) * 7.5));
      const buyAngle = (col.buyVol / total) * Math.PI * 2;
      const startAng = -Math.PI / 2;

      if (col.buyVol > 0) {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, startAng, startAng + buyAngle);
        ctx.closePath();
        ctx.fillStyle = '#00c875';
        ctx.fill();
      }
      if (col.sellVol > 0) {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, startAng + buyAngle, startAng + Math.PI * 2);
        ctx.closePath();
        ctx.fillStyle = '#f23645';
        ctx.fill();
      }

      const grad = ctx.createRadialGradient(cx - radius * 0.3, cy - radius * 0.3, 1, cx, cy, radius);
      grad.addColorStop(0, 'rgba(255, 255, 255, 0.35)');
      grad.addColorStop(0.65, 'rgba(255, 255, 255, 0.04)');
      grad.addColorStop(1, 'rgba(0, 0, 0, 0.35)');
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.lineWidth = 1.25;
      ctx.strokeStyle = 'rgba(5, 8, 15, 0.9)';
      ctx.stroke();
    }

    // LAYER 4: Right-Side Live DOM Histogram & Price Axis
    const domX = plotW;
    ctx.fillStyle = '#070b14';
    ctx.fillRect(domX, 0, domW + axisW, plotH);
    ctx.strokeStyle = '#1e2536';
    ctx.beginPath();
    ctx.moveTo(domX, 0);
    ctx.lineTo(domX, plotH);
    ctx.moveTo(domX + domW, 0);
    ctx.lineTo(domX + domW, plotH);
    ctx.stroke();

    const domMax = Math.max(
      1e-6,
      ...latestAskBuckets.map((x) => x[1]),
      ...latestBidBuckets.map((x) => x[1])
    );
    const barH = Math.max(3, stripH * 0.85);
    latestAskBuckets.forEach(([p, q]) => {
      const bw = Math.min(domW - 4, (q / domMax) * (domW - 4));
      const py = priceToY(p);
      ctx.fillStyle = 'rgba(242, 54, 69, 0.82)';
      ctx.fillRect(domX + 2, py - barH * 0.5, bw, barH);
    });
    latestBidBuckets.forEach(([p, q]) => {
      const bw = Math.min(domW - 4, (q / domMax) * (domW - 4));
      const py = priceToY(p);
      ctx.fillStyle = 'rgba(0, 200, 117, 0.82)';
      ctx.fillRect(domX + 2, py - barH * 0.5, bw, barH);
    });

    // Optional OANDA institutional resting order clusters (±$25 around spot)
    if (oandaBuckets.length > 0) {
      const visibleOanda = oandaBuckets.filter((b) => b.price >= minP && b.price <= maxP);
      if (visibleOanda.length > 0) {
        const oandaMax = Math.max(1e-6, ...visibleOanda.map((b) => b.total));
        visibleOanda.forEach((b) => {
          const ow = Math.min(domW - 4, (b.total / oandaMax) * (domW - 4));
          const py = priceToY(b.price);
          ctx.fillStyle = 'rgba(212, 175, 55, 0.42)';
          ctx.fillRect(domX + domW - 2 - ow, py - barH * 0.4, ow, Math.max(2, barH * 0.8));
        });
      }
    }

    ctx.fillStyle = '#848e9c';
    ctx.font = '10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    for (let i = 1; i < gridSteps; i++) {
      const gy = (plotH / gridSteps) * i;
      ctx.fillText(yToPrice(gy).toFixed(2), domX + domW + 6, gy + 3);
    }

    const spotY = priceToY(mid);
    ctx.fillStyle = '#D4AF37';
    ctx.fillRect(domX + domW + 1, spotY - 9, axisW - 2, 18);
    ctx.fillStyle = '#05080f';
    ctx.font = 'bold 10px "IBM Plex Mono", monospace';
    ctx.fillText(mid.toFixed(2), domX + domW + 6, spotY + 3.5);

    // Interactive Crosshair & Tooltip
    if (pointer.active && pointer.x >= 0 && pointer.x <= plotW && pointer.y >= 0 && pointer.y <= plotH) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.65)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(pointer.x, 0);
      ctx.lineTo(pointer.x, plotH);
      ctx.moveTo(0, pointer.y);
      ctx.lineTo(plotW, pointer.y);
      ctx.stroke();
      ctx.restore();

      const colIdx = Math.min(recentCols.length - 1, Math.max(0, Math.floor((pointer.x - startX) / colW)));
      const hoverCol = recentCols[colIdx];
      const hoverPx = yToPrice(pointer.y);
      const tStr = hoverCol ? new Date(hoverCol.ts).toISOString().slice(11, 19) + 'Z' : '--';
      const bVol = hoverCol ? hoverCol.buyVol : 0;
      const sVol = hoverCol ? hoverCol.sellVol : 0;
      const netD = bVol - sVol;

      const lines = [
        `Price: $${hoverPx.toFixed(2)}`,
        `Time:  ${tStr}`,
        `Buy:   ${bVol.toFixed(3)}`,
        `Sell:  ${sVol.toFixed(3)}`,
        `Net Δ: ${netD >= 0 ? '+' : ''}${netD.toFixed(3)}`
      ];
      const boxW = 148;
      const boxH = 82;
      const bx = pointer.x + 12 + boxW > plotW ? pointer.x - boxW - 12 : pointer.x + 12;
      const by = pointer.y + 12 + boxH > plotH ? pointer.y - boxH - 12 : pointer.y + 12;

      ctx.fillStyle = 'rgba(9, 10, 13, 0.94)';
      ctx.strokeStyle = 'rgba(212, 175, 55, 0.55)';
      ctx.lineWidth = 1;
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx, by, boxW, boxH);

      ctx.font = '10px "IBM Plex Mono", monospace';
      lines.forEach((ln, idx) => {
        ctx.fillStyle = idx === 4 ? (netD >= 0 ? '#00c875' : '#f23645') : '#F1F5F9';
        ctx.fillText(ln, bx + 8, by + 16 + idx * 14);
      });
    }

    ctx.restore();
  }

  function resize() {
    const container = document.getElementById('heatmap_chart_container');
    if (!container || !canvas) return;
    const rect = container.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    dpr = window.devicePixelRatio || 1;
    width = Math.floor(rect.width);
    height = Math.floor(rect.height);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
  }

  function initDom() {
    if (canvas) return true;
    const container = document.getElementById('heatmap_chart_container');
    canvas = document.getElementById('bookmap-heatmap-canvas');
    if (!container || !canvas) return false;
    ctx = canvas.getContext('2d');

    const updatePtr = (clientX, clientY) => {
      const rect = canvas.getBoundingClientRect();
      pointer = { active: true, x: clientX - rect.left, y: clientY - rect.top };
    };
    canvas.addEventListener('mousemove', (e) => updatePtr(e.clientX, e.clientY));
    canvas.addEventListener('mouseleave', () => { pointer.active = false; });
    canvas.addEventListener('touchstart', (e) => {
      if (e.touches[0]) updatePtr(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    canvas.addEventListener('touchmove', (e) => {
      if (e.touches[0]) updatePtr(e.touches[0].clientX, e.touches[0].clientY);
    }, { passive: true });
    canvas.addEventListener('touchend', () => { pointer.active = false; });

    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(resize);
      resizeObserver.observe(container);
    }
    return true;
  }

  function setActive(active) {
    isActive = Boolean(active);
    if (isActive) {
      initDom();
      resize();
      connectStreams();
      if (!rafId) rafId = requestAnimationFrame(drawFrame);
    } else {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      disconnectStreams();
    }
  }

  return { setActive, resize };
})();
