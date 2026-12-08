window.XAUApp = window.XAUApp || {};

window.XAUApp.bookmapHeatmap = (() => {
  const MAX_COLS = 240;
  const SNAPSHOT_MS = 250;
  const DEPTH_WS_URL = 'wss://stream.binance.com:9443/ws/paxgusdt@depth20@100ms';
  const TRADE_WS_URL = 'wss://stream.binance.com:9443/ws/paxgusdt@aggTrade';

  let canvas = null;
  let ctx = null;
  let resizeObserver = null;
  let rafId = null;
  let snapshotTimer = null;
  let depthWs = null;
  let tradeWs = null;
  let isActive = false;

  let width = 800;
  let height = 520;
  let dpr = 1;

  // Rolling 240-column ring buffer + latest DOM
  const columns = [];
  let latestAsks = [];
  let latestBids = [];
  let latestBestBid = null;
  let latestBestAsk = null;
  let pendingBuyVol = 0;
  let pendingSellVol = 0;
  let pendingTradePrice = null;

  // Crosshair state
  let pointer = { active: false, x: 0, y: 0 };

  function thermalColor(norm) {
    const t = Math.max(0, Math.min(1, norm));
    if (t < 0.05) return 'rgba(7, 25, 45, 0.35)';
    if (t < 0.35) {
      const k = (t - 0.05) / 0.3;
      const r = Math.round(7 * (1 - k));
      const g = Math.round(25 + k * (102 - 25));
      const b = Math.round(45 + k * (178 - 45));
      return `rgb(${r},${g},${b})`;
    }
    if (t < 0.65) {
      const k = (t - 0.35) / 0.3;
      const r = Math.round(k * 255);
      const g = Math.round(102 + k * (153 - 102));
      const b = Math.round(178 * (1 - k));
      return `rgb(${r},${g},${b})`;
    }
    if (t < 0.85) {
      const k = (t - 0.65) / 0.2;
      const r = 255;
      const g = Math.round(153 - k * (153 - 51));
      return `rgb(${r},${g},0)`;
    }
    const k = (t - 0.85) / 0.15;
    return `rgb(255, ${Math.round(51 + k * 204)}, ${Math.round(k * 102)})`;
  }

  function pushSnapshot() {
    if (latestBestBid === null || latestBestAsk === null) return;
    const tradePx = pendingTradePrice ?? (latestBestBid + latestBestAsk) / 2;
    columns.push({
      ts: Date.now(),
      bestBid: latestBestBid,
      bestAsk: latestBestAsk,
      asks: latestAsks.slice(0, 20),
      bids: latestBids.slice(0, 20),
      buyVol: pendingBuyVol,
      sellVol: pendingSellVol,
      tradePrice: tradePx
    });
    if (columns.length > MAX_COLS) columns.shift();
    pendingBuyVol = 0;
    pendingSellVol = 0;
    pendingTradePrice = null;
  }

  function connectStreams() {
    if (typeof WebSocket === 'undefined') return;
    if (!depthWs || depthWs.readyState > 1) {
      try {
        depthWs = new WebSocket(DEPTH_WS_URL);
        depthWs.onmessage = (evt) => {
          try {
            const msg = JSON.parse(evt.data);
            if (!Array.isArray(msg?.bids) || !Array.isArray(msg?.asks)) return;
            const bids = msg.bids
              .map(([p, q]) => [parseFloat(p), parseFloat(q)])
              .filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && q > 0);
            const asks = msg.asks
              .map(([p, q]) => [parseFloat(p), parseFloat(q)])
              .filter(([p, q]) => Number.isFinite(p) && Number.isFinite(q) && q > 0);
            if (!bids.length || !asks.length) return;
            latestBids = bids;
            latestAsks = asks;
            latestBestBid = bids[0][0];
            latestBestAsk = asks[0][0];
            if (columns.length === 0) pushSnapshot();
          } catch (_) {}
        };
        depthWs.onclose = () => {
          depthWs = null;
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
  }

  function disconnectStreams() {
    if (snapshotTimer) {
      clearInterval(snapshotTimer);
      snapshotTimer = null;
    }
    if (depthWs) {
      try { depthWs.close(); } catch (_) {}
      depthWs = null;
    }
    if (tradeWs) {
      try { tradeWs.close(); } catch (_) {}
      tradeWs = null;
    }
  }

  function drawFrame() {
    if (!isActive || !ctx || !canvas) return;
    rafId = requestAnimationFrame(drawFrame);

    ctx.save();
    ctx.scale(dpr, dpr);

    // Background #05080f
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
      ctx.fillText('Connecting to live PAXGUSDT Depth20 + @aggTrade stream...', width / 2, height / 2);
      ctx.restore();
      return;
    }

    // Compute dynamic Y-axis range across visible depth + recent columns
    let minP = Infinity;
    let maxP = -Infinity;
    let maxResting = 1e-6;
    const recentCols = columns.slice(-MAX_COLS);
    recentCols.forEach((col) => {
      if (col.bestBid < minP) minP = col.bestBid;
      if (col.bestAsk > maxP) maxP = col.bestAsk;
      col.bids.forEach(([p, q]) => {
        if (p < minP) minP = p;
        if (q > maxResting) maxResting = q;
      });
      col.asks.forEach(([p, q]) => {
        if (p > maxP) maxP = p;
        if (q > maxResting) maxResting = q;
      });
    });

    const mid = (latestBestBid + latestBestAsk) / 2;
    const rawSpan = Math.max(0.8, maxP - minP);
    minP -= rawSpan * 0.08;
    maxP += rawSpan * 0.08;
    const span = maxP - minP;
    const priceToY = (p) => plotH - ((p - minP) / span) * plotH;
    const yToPrice = (y) => minP + ((plotH - y) / plotH) * span;

    const colW = plotW / MAX_COLS;
    const startX = plotW - recentCols.length * colW;
    const stripH = Math.max(3, Math.min(12, plotH / 38));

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

    // LAYER 1: Liquidity Heatmap Strips
    for (let i = 0; i < recentCols.length; i++) {
      const col = recentCols[i];
      const cx = startX + i * colW;
      const drawStrip = (levels) => {
        for (let j = 0; j < levels.length; j++) {
          const [p, q] = levels[j];
          const py = priceToY(p);
          const norm = Math.sqrt(q / maxResting);
          ctx.fillStyle = thermalColor(norm);
          ctx.fillRect(cx, py - stripH * 0.5, Math.ceil(colW) + 0.5, stripH);
        }
      };
      drawStrip(col.bids);
      drawStrip(col.asks);
    }

    // LAYER 2: Stepped Best Bid (Green) & Best Ask (Red) Lines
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

    // LAYER 3: 3D-Shaded Pie-Chart Volume Bubbles
    for (let i = 0; i < recentCols.length; i++) {
      const col = recentCols[i];
      const total = col.buyVol + col.sellVol;
      if (total <= 0) continue;
      const cx = startX + i * colW + colW * 0.5;
      const cy = priceToY(col.tradePrice);
      const radius = Math.max(6, Math.min(34, 6 + Math.sqrt(total) * 7.5));
      const buyAngle = (col.buyVol / total) * Math.PI * 2;
      const startAng = -Math.PI / 2;

      // Buy Slice (#00c875)
      if (col.buyVol > 0) {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, startAng, startAng + buyAngle);
        ctx.closePath();
        ctx.fillStyle = '#00c875';
        ctx.fill();
      }
      // Sell Slice (#f23645)
      if (col.sellVol > 0) {
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.arc(cx, cy, radius, startAng + buyAngle, startAng + Math.PI * 2);
        ctx.closePath();
        ctx.fillStyle = '#f23645';
        ctx.fill();
      }

      // 3D Radial Highlight + Dark Border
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

    // LAYER 4: Right-Side Live DOM Histogram (70px) & Price Axis (66px)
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
      ...latestAsks.map((x) => x[1]),
      ...latestBids.map((x) => x[1])
    );
    const barH = Math.max(3, Math.min(10, plotH / 34));
    latestAsks.forEach(([p, q]) => {
      const bw = Math.min(domW - 4, (q / domMax) * (domW - 4));
      const py = priceToY(p);
      ctx.fillStyle = 'rgba(242, 54, 69, 0.78)';
      ctx.fillRect(domX + 2, py - barH * 0.5, bw, barH);
    });
    latestBids.forEach(([p, q]) => {
      const bw = Math.min(domW - 4, (q / domMax) * (domW - 4));
      const py = priceToY(p);
      ctx.fillStyle = 'rgba(0, 200, 117, 0.78)';
      ctx.fillRect(domX + 2, py - barH * 0.5, bw, barH);
    });

    // Price Axis Ticks
    ctx.fillStyle = '#848e9c';
    ctx.font = '10px "IBM Plex Mono", monospace';
    ctx.textAlign = 'left';
    for (let i = 1; i < gridSteps; i++) {
      const gy = (plotH / gridSteps) * i;
      const gp = yToPrice(gy);
      ctx.fillText(gp.toFixed(2), domX + domW + 6, gy + 3);
    }

    // Glowing Current Price Tag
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

      const colIdx = Math.min(
        recentCols.length - 1,
        Math.max(0, Math.floor((pointer.x - startX) / colW))
      );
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
