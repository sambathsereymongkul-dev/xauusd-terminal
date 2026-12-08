window.XAUApp = window.XAUApp || {};

window.XAUApp.orderbook = (() => {
  const API_URL = '/api/xauusd-orderbook';

  let pollTimer = null;
  let viewMode = 'all'; // 'all' | 'delta'
  let latestPayload = null;

  /**
   * Real XAU/USD Market Hours (UTC):
   * - Weekend closure: Friday 22:00 UTC -> Sunday 23:00 UTC
   * - Daily rollover: 22:00 -> 23:00 UTC
   */
  function getXauMarketState(now = new Date()) {
    const wd = now.getUTCDay();
    const h = now.getUTCHours();
    if ((wd === 5 && h >= 22) || wd === 6 || (wd === 0 && h < 23)) {
      return { open: false, reason: 'MARKET CLOSED (Showing Last OANDA Snapshot)' };
    }
    if (h === 22) {
      return { open: false, reason: 'MARKET CLOSED (Showing Last OANDA Snapshot)' };
    }
    return { open: true, reason: 'MARKET OPEN' };
  }

  function formatLocalSnapshot(isoTime) {
    if (!isoTime) return '--';
    const dt = new Date(isoTime);
    if (Number.isNaN(dt.getTime())) return String(isoTime);
    return dt.toLocaleString();
  }

  function setStatus(text, tone = 'neutral') {
    const el = document.getElementById('ob-status');
    if (!el) return;
    el.textContent = text;
    el.className =
      tone === 'live'
        ? 'px-1.5 py-0.5 rounded text-[9px] font-mono-num font-bold bg-[#0ecb81]/15 text-[#0ecb81] border border-[#0ecb81]/40'
        : tone === 'closed'
        ? 'px-1.5 py-0.5 rounded text-[9px] font-mono-num font-bold bg-[#f59e0b]/15 text-[#f59e0b] border border-[#f59e0b]/40'
        : tone === 'error'
        ? 'px-1.5 py-0.5 rounded text-[9px] font-mono-num font-bold bg-[#f6465d]/15 text-[#f6465d] border border-[#f6465d]/40'
        : 'px-1.5 py-0.5 rounded text-[9px] font-mono-num font-bold bg-[#171A21] text-gray-400 border border-[#242834]';
  }

  function renderErrorState(errMsg) {
    const ladderEl = document.getElementById('ob-ladder-body');
    const midEl = document.getElementById('ob-mid-price');
    const volSummaryEl = document.getElementById('ob-vol-summary');
    setStatus(errMsg, 'error');
    if (midEl) midEl.textContent = 'SPOT --';
    if (volSummaryEl) volSummaryEl.textContent = errMsg;
    if (ladderEl) {
      ladderEl.innerHTML = `
        <div class="p-4 text-center text-[11px] font-mono-num text-[#f6465d] bg-[#090A0D] border border-[#f6465d]/30 rounded m-2">
          <div class="font-bold mb-1">${errMsg}</div>
          <div class="text-[10px] text-[#64748B]">Set <code class="text-[#F1F5F9]">OANDA_API_KEY</code> in your environment and restart <code class="text-[#F1F5F9]">server.py</code> to load live OANDA <code class="text-[#F1F5F9]">XAU_USD</code> Order Book &amp; Position Book.</div>
        </div>
      `;
    }
  }

  function renderHistogram(payload) {
    if (!payload || !payload.orderBook || !payload.positionBook) return;
    latestPayload = payload;

    const ladderEl = document.getElementById('ob-ladder-body');
    const midEl = document.getElementById('ob-mid-price');
    const pendBuyBar = document.getElementById('ob-ratio-buy-bar');
    const pendBuyPct = document.getElementById('ob-ratio-buy-pct');
    const pendSellPct = document.getElementById('ob-ratio-sell-pct');
    const posBuyBar = document.getElementById('ob-pos-buy-bar');
    const posBuyPct = document.getElementById('ob-pos-buy-pct');
    const posSellPct = document.getElementById('ob-pos-sell-pct');
    const volSummaryEl = document.getElementById('ob-vol-summary');
    if (!ladderEl) return;

    const spot = Number(payload.orderBook.price);
    const obMap = new Map();
    const pbMap = new Map();
    const priceSet = new Set();

    (payload.orderBook.buckets || []).forEach((b) => {
      const p = Number(b.price);
      obMap.set(p, b);
      priceSet.add(p);
    });
    (payload.positionBook.buckets || []).forEach((b) => {
      const p = Number(b.price);
      pbMap.set(p, b);
      priceSet.add(p);
    });

    const prices = Array.from(priceSet).sort((a, b) => b - a);
    if (prices.length === 0) {
      renderErrorState('OANDA returned 0 buckets within ±$25');
      return;
    }

    let spotIdx = 0;
    let bestDist = Infinity;
    let pocIdx = 0;
    let pocTotal = -1;

    const rows = prices.map((price, idx) => {
      const ob = obMap.get(price) || { longCountPercent: 0, shortCountPercent: 0 };
      const pb = pbMap.get(price) || { longCountPercent: 0, shortCountPercent: 0 };
      const obLong = Number(ob.longCountPercent) || 0;
      const obShort = Number(ob.shortCountPercent) || 0;
      const pbLong = Number(pb.longCountPercent) || 0;
      const pbShort = Number(pb.shortCountPercent) || 0;
      const dist = Math.abs(price - spot);
      if (dist < bestDist) {
        bestDist = dist;
        spotIdx = idx;
      }
      const tot = obLong + obShort + pbLong + pbShort;
      if (tot > pocTotal) {
        pocTotal = tot;
        pocIdx = idx;
      }
      return { price, obLong, obShort, pbLong, pbShort };
    });

    const maxOb = Math.max(
      1e-9,
      ...rows.map((r) => (viewMode === 'delta' ? Math.abs(r.obLong - r.obShort) : r.obLong + r.obShort))
    );
    const maxPb = Math.max(
      1e-9,
      ...rows.map((r) => (viewMode === 'delta' ? Math.abs(r.pbLong - r.pbShort) : r.pbLong + r.pbShort))
    );

    ladderEl.innerHTML = rows
      .map((r, idx) => {
        const isSpotRow = idx === spotIdx;
        const isPoc = idx === pocIdx && pocTotal > 0;
        const obDelta = r.obLong - r.obShort;
        const pbDelta = r.pbLong - r.pbShort;

        const tooltip = `Price $${r.price.toFixed(2)} | Orders: Buy ${r.obLong.toFixed(2)}% / Sell ${r.obShort.toFixed(2)}% | Positions: Long ${r.pbLong.toFixed(2)}% / Short ${r.pbShort.toFixed(2)}%`;
        const rowBorder = isSpotRow
          ? 'border-y border-[#D4AF37] bg-[#D4AF37]/10'
          : isPoc
          ? 'border-y border-dashed border-[#38bdf8]/70 bg-[#38bdf8]/5'
          : 'border-b border-[#161a20] hover:bg-[#12141A]';

        let leftHtml = '';
        if (viewMode === 'delta') {
          const w = Math.min(100, (Math.abs(obDelta) / maxOb) * 100);
          const col = obDelta >= 0 ? '#0ecb81' : '#f6465d';
          leftHtml = `
            ${w >= 18 ? `<span class="text-[9px] font-mono-num text-gray-400">${obDelta >= 0 ? '+' : ''}${obDelta.toFixed(2)}%</span>` : ''}
            <div class="h-3 rounded-l-sm" style="width:${w.toFixed(1)}%; background-color:${col}; opacity:0.88;"></div>
          `;
        } else {
          const buyW = Math.min(100, (r.obLong / maxOb) * 100);
          const sellW = Math.min(100, (r.obShort / maxOb) * 100);
          const tot = r.obLong + r.obShort;
          leftHtml = `
            ${buyW + sellW >= 22 ? `<span class="text-[9px] font-mono-num text-gray-400">${tot.toFixed(2)}%</span>` : ''}
            <div class="flex items-center justify-end h-3 w-full gap-px">
              ${sellW > 0 ? `<div class="h-full rounded-l-sm bg-[#f6465d]/85" style="width:${sellW.toFixed(1)}%"></div>` : ''}
              ${buyW > 0 ? `<div class="h-full bg-[#0ecb81]/85" style="width:${buyW.toFixed(1)}%"></div>` : ''}
            </div>
          `;
        }

        let rightHtml = '';
        if (viewMode === 'delta') {
          const w = Math.min(100, (Math.abs(pbDelta) / maxPb) * 100);
          const col = pbDelta >= 0 ? '#0ecb81' : '#f6465d';
          rightHtml = `
            <div class="h-3 rounded-r-sm" style="width:${w.toFixed(1)}%; background-color:${col}; opacity:0.88;"></div>
            ${w >= 18 ? `<span class="text-[9px] font-mono-num text-gray-400">${pbDelta >= 0 ? '+' : ''}${pbDelta.toFixed(2)}%</span>` : ''}
          `;
        } else {
          const longW = Math.min(100, (r.pbLong / maxPb) * 100);
          const shortW = Math.min(100, (r.pbShort / maxPb) * 100);
          const tot = r.pbLong + r.pbShort;
          rightHtml = `
            <div class="flex items-center justify-start h-3 w-full gap-px">
              ${longW > 0 ? `<div class="h-full bg-[#0ecb81]/80" style="width:${longW.toFixed(1)}%"></div>` : ''}
              ${shortW > 0 ? `<div class="h-full rounded-r-sm bg-[#f6465d]/80" style="width:${shortW.toFixed(1)}%"></div>` : ''}
            </div>
            ${longW + shortW >= 22 ? `<span class="text-[9px] font-mono-num text-gray-400">${tot.toFixed(2)}%</span>` : ''}
          `;
        }

        return `
          <div class="grid grid-cols-[1fr_92px_1fr] items-center h-[19px] px-1 ${rowBorder} transition-colors" title="${tooltip}">
            <div class="flex items-center justify-end h-full pr-1.5 overflow-hidden gap-1">${leftHtml}</div>
            <div class="flex items-center justify-center gap-1 h-full border-x border-[#242834] text-[10px] font-mono-num ${
              isSpotRow ? 'text-[#D4AF37] font-bold' : isPoc ? 'text-[#38bdf8] font-bold' : 'text-gray-300'
            }">
              <span>$${r.price.toFixed(2)}</span>
              ${isPoc ? '<span class="text-[8px] px-0.5 rounded bg-[#38bdf8]/20 text-[#38bdf8]">MV</span>' : ''}
            </div>
            <div class="flex items-center justify-start h-full pl-1.5 overflow-hidden gap-1">${rightHtml}</div>
          </div>
        `;
      })
      .join('');

    if (midEl) {
      midEl.textContent = `OANDA SPOT $${spot.toFixed(2)}`;
    }

    // Bottom Ratio Bars from true sum across ALL OANDA buckets
    const obTotLong = Number(payload.orderBook.totalLongPct) || 0;
    const obTotShort = Number(payload.orderBook.totalShortPct) || 0;
    const obSum = obTotLong + obTotShort;
    const pendBuyShare = obSum > 0 ? (obTotLong / obSum) * 100 : 50;
    const pendSellShare = 100 - pendBuyShare;

    if (pendBuyBar) pendBuyBar.style.width = `${pendBuyShare.toFixed(1)}%`;
    if (pendBuyPct) pendBuyPct.textContent = `BUY ORDERS ${pendBuyShare.toFixed(1)}%`;
    if (pendSellPct) pendSellPct.textContent = `SELL ORDERS ${pendSellShare.toFixed(1)}%`;

    const pbTotLong = Number(payload.positionBook.totalLongPct) || 0;
    const pbTotShort = Number(payload.positionBook.totalShortPct) || 0;
    const pbSum = pbTotLong + pbTotShort;
    const posBuyShare = pbSum > 0 ? (pbTotLong / pbSum) * 100 : 50;
    const posSellShare = 100 - posBuyShare;

    if (posBuyBar) posBuyBar.style.width = `${posBuyShare.toFixed(1)}%`;
    if (posBuyPct) posBuyPct.textContent = `LONGS ${posBuyShare.toFixed(1)}%`;
    if (posSellPct) posSellPct.textContent = `SHORTS ${posSellShare.toFixed(1)}%`;

    if (volSummaryEl) {
      volSummaryEl.textContent = `±$25 Window (${rows.length} OANDA buckets)`;
    }

    const snapLocal = formatLocalSnapshot(payload.orderBook.time);
    const mkt = getXauMarketState();
    if (mkt.open) {
      setStatus(`SOURCE: OANDA LIVE • SNAPSHOT: ${snapLocal}`, 'live');
    } else {
      setStatus(`${mkt.reason} • SNAPSHOT: ${snapLocal}`, 'closed');
    }
  }

  async function fetchBinanceDepthFallback() {
    const res = await fetch('https://api.binance.com/api/v3/depth?symbol=PAXGUSDT&limit=500', { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const raw = await res.json();
    if (!raw || !Array.isArray(raw.asks) || !Array.isArray(raw.bids) || !raw.asks.length || !raw.bids.length) {
      throw new Error('Malformed depth response');
    }

    const asks = raw.asks.map(([p, q]) => ({ price: parseFloat(p), qty: parseFloat(q) })).filter((x) => Number.isFinite(x.price) && x.qty > 0);
    const bids = raw.bids.map(([p, q]) => ({ price: parseFloat(p), qty: parseFloat(q) })).filter((x) => Number.isFinite(x.price) && x.qty > 0);
    const mid = (asks[0].price + bids[0].price) / 2;
    const step = 1.0;
    const obMap = new Map();
    const totalBid = bids.reduce((s, b) => s + b.qty, 0);
    const totalAsk = asks.reduce((s, a) => s + a.qty, 0);
    const total = Math.max(1e-9, totalBid + totalAsk);

    for (let k = -25; k <= 25; k++) {
      const level = Number((Math.round(mid / step) * step + k * step).toFixed(2));
      obMap.set(level, { price: level, longCountPercent: 0, shortCountPercent: 0 });
    }
    bids.forEach((b) => {
      if (Math.abs(b.price - mid) > 25) return;
      const lvl = Number((Math.round(b.price / step) * step).toFixed(2));
      const row = obMap.get(lvl);
      if (row) row.longCountPercent += (b.qty / total) * 100;
    });
    asks.forEach((a) => {
      if (Math.abs(a.price - mid) > 25) return;
      const lvl = Number((Math.round(a.price / step) * step).toFixed(2));
      const row = obMap.get(lvl);
      if (row) row.shortCountPercent += (a.qty / total) * 100;
    });

    const buckets = Array.from(obMap.values());
    const nowIso = new Date().toISOString();
    return {
      ok: true,
      source: 'PAXGUSDT DEPTH (GITHUB PAGES FALLBACK)',
      price: mid,
      orderBook: {
        time: nowIso,
        price: mid,
        totalLongPct: (totalBid / total) * 100,
        totalShortPct: (totalAsk / total) * 100,
        buckets
      },
      positionBook: {
        time: nowIso,
        price: mid,
        totalLongPct: (totalBid / total) * 100,
        totalShortPct: (totalAsk / total) * 100,
        buckets
      }
    };
  }

  async function fetchOandaSnapshot() {
    try {
      const res = await fetch(API_URL, { cache: 'no-store' });
      if (res.status === 404) {
        const fb = await fetchBinanceDepthFallback();
        renderHistogram(fb);
        setStatus('SOURCE: PAXGUSDT DEPTH (STATIC HOST)', 'warn');
        return;
      }
      const data = await res.json();
      if (!res.ok || !data?.ok) {
        renderErrorState(data?.error || `HTTP ${res.status}`);
        return;
      }
      renderHistogram(data);
    } catch (_) {
      try {
        const fb = await fetchBinanceDepthFallback();
        renderHistogram(fb);
        setStatus('SOURCE: PAXGUSDT DEPTH (STATIC HOST)', 'warn');
      } catch (__) {
        renderErrorState('OANDA API error');
      }
    }
  }

  function bindModeToggle() {
    document.querySelectorAll('.ob-mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        viewMode = btn.dataset.obMode || 'all';
        document.querySelectorAll('.ob-mode-btn').forEach((b) => {
          const active = b.dataset.obMode === viewMode;
          b.className = active
            ? 'ob-mode-btn px-2 py-0.5 rounded text-[10px] font-bold bg-[#D4AF37] text-[#090A0D] transition-colors'
            : 'ob-mode-btn px-2 py-0.5 rounded text-[10px] font-bold text-[#64748B] hover:text-[#F1F5F9] transition-colors';
        });
        if (latestPayload) renderHistogram(latestPayload);
      });
    });
  }

  function init() {
    bindModeToggle();
    fetchOandaSnapshot();

    const mkt = getXauMarketState();
    if (!mkt.open) return;

    pollTimer = setInterval(() => {
      if (!getXauMarketState().open) {
        clearInterval(pollTimer);
        pollTimer = null;
        if (latestPayload) renderHistogram(latestPayload);
        return;
      }
      fetchOandaSnapshot();
    }, 30000);
  }

  function getLatestSnapshot() {
    return latestPayload;
  }

  return { init, getLatestSnapshot };
})();
