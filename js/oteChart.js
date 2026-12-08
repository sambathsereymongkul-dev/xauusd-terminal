window.XAUApp = window.XAUApp || {};

window.XAUApp.oteChart = (() => {
  let chart = null;
  let candleSeries = null;
  let resizeObserver = null;
  let activePriceLines = [];
  let otePrimitive = null;
  let activeOteData = null;

  let currentTf = '15M';
  let cachedQuantMap = null;
  let cachedSpot = null;
  let hasFit = false;
  let loadedSeriesKey = null;
  let loadedOverlayKey = null;
  let lastBar = null;
  let pendingRafId = null;
  let liveSpotLine = null;

  class OteZonePrimitive {
    constructor() {
      this._series = null;
      this._ote = null;
    }
    attached({ series }) {
      this._series = series;
    }
    detached() {
      this._series = null;
    }
    setOte(ote) {
      this._ote = ote;
    }
    paneViews() {
      const self = this;
      return [
        {
          renderer() {
            return {
              draw(target) {
                if (!self._series || !self._ote) return;
                const y1 = self._series.priceToCoordinate(self._ote.fib618);
                const y2 = self._series.priceToCoordinate(self._ote.fib786);
                if (y1 === null || y2 === null) return;
                const top = Math.min(y1, y2);
                const height = Math.max(2, Math.abs(y2 - y1));
                const isBull = self._ote.direction === 'BULL';

                target.useBitmapCoordinateSpace((scope) => {
                  const ctx = scope.context;
                  const w = scope.bitmapSize.width;
                  const ratio = scope.verticalPixelRatio;
                  ctx.save();
                  ctx.fillStyle = isBull ? 'rgba(14, 203, 129, 0.14)' : 'rgba(246, 70, 93, 0.14)';
                  ctx.fillRect(0, top * ratio, w, height * ratio);
                  ctx.restore();
                });
              }
            };
          }
        }
      ];
    }
  }

  function ensureChart() {
    const container = document.getElementById('ote_chart_container');
    if (!container || typeof LightweightCharts === 'undefined') return false;

    if (!chart) {
      chart = LightweightCharts.createChart(container, {
        width: container.clientWidth || 800,
        height: container.clientHeight || 560,
        layout: {
          background: { color: '#000000' },
          textColor: '#848e9c'
        },
        grid: {
          vertLines: { color: '#14171c' },
          horzLines: { color: '#14171c' }
        },
        crosshair: { mode: LightweightCharts.CrosshairMode.Normal },
        handleScroll: {
          mouseWheel: true,
          pressedMouseMove: true,
          horzTouchDrag: true,
          vertTouchDrag: true
        },
        handleScale: {
          mouseWheel: true,
          pinch: true,
          axisPressedMouseMove: { time: true, price: true }
        },
        kineticScroll: { touch: true, mouse: true },
        rightPriceScale: { borderColor: '#242834' },
        timeScale: {
          borderColor: '#242834',
          timeVisible: true,
          secondsVisible: false,
          rightOffset: 12,
          barSpacing: 8
        }
      });

      candleSeries = chart.addCandlestickSeries({
        upColor: '#0ecb81',
        downColor: '#f6465d',
        borderVisible: false,
        wickUpColor: '#0ecb81',
        wickDownColor: '#f6465d'
      });

      liveSpotLine = candleSeries.createPriceLine({
        price: 0,
        color: '#D4AF37',
        lineWidth: 1,
        lineStyle: 2,
        axisLabelVisible: true,
        title: 'LIVE SPOT'
      });

      otePrimitive = new OteZonePrimitive();
      if (typeof candleSeries.attachPrimitive === 'function') {
        candleSeries.attachPrimitive(otePrimitive);
      }

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (chart && entry.contentRect.width > 0) {
              const opts = { width: Math.floor(entry.contentRect.width) };
              if (entry.contentRect.height > 0) opts.height = Math.floor(entry.contentRect.height);
              chart.applyOptions(opts);
            }
          }
        });
        resizeObserver.observe(container);
      }
    }
    return true;
  }

  function clearPriceLines() {
    if (!candleSeries || activePriceLines.length === 0) return;
    activePriceLines.forEach((line) => {
      try {
        candleSeries.removePriceLine(line);
      } catch (_) {}
    });
    activePriceLines = [];
  }

  const TF_API_MAP = { '15M': '15m', '1H': '1h', '4H': '4h', '1D': '1d' };
  let activeFetchToken = 0;

  function setDiagnostic(msg) {
    const el = document.getElementById('ote-chart-diagnostic');
    if (!el) return;
    if (!msg) {
      el.classList.add('hidden');
      el.textContent = '';
    } else {
      el.textContent = msg;
      el.classList.remove('hidden');
    }
  }

  async function fetchFallbackTimeframe(tfKey) {
    const quant = window.XAUApp.quant;
    const apiTf = TF_API_MAP[tfKey];
    if (!quant?.fetchKlines || !quant?.validateAndSplitCandles || !apiTf) return;
    const myToken = ++activeFetchToken;
    const res = await quant.fetchKlines(apiTf, 500);
    if (myToken !== activeFetchToken) return;
    if (!res.ok || !res.candles?.length) {
      setDiagnostic(res.error || `XAU/USD feed unavailable for ${tfKey}`);
      return;
    }
    const split = quant.validateAndSplitCandles(res.candles, apiTf);
    const candles = split.closed.length >= 10 ? split.closed : res.candles;
    let evaluation = quant.evaluateClosedCandles ? quant.evaluateClosedCandles(candles, apiTf) : { valid: false };
    if (!evaluation.valid) {
      // Still compute OTE Zone + Order Flow on shorter keyless spot windows (< 205 bars)
      const structure = quant.detectMarketStructure ? quant.detectMarketStructure(candles) : null;
      const ote = quant.computeOteZone ? quant.computeOteZone(candles, structure) : null;
      const of = quant.computeOrderFlowVolume ? quant.computeOrderFlowVolume(candles, ote, null) : null;
      evaluation = {
        valid: true,
        signal: 'WAIT',
        ote,
        orderFlow: of,
        oteOrderFlowGrade: 'WAIT',
        oteAligned: false,
        candles
      };
    }
    cachedQuantMap = cachedQuantMap || {};
    cachedQuantMap[tfKey] = evaluation;
    if (Number.isFinite(res.spotPrice)) cachedSpot = res.spotPrice;
    setDiagnostic(null);
    if (currentTf === tfKey) render();
  }

  function render() {
    if (!ensureChart()) return;
    const q = cachedQuantMap?.[currentTf];
    if (!q || !q.valid || !Array.isArray(q.candles) || q.candles.length === 0) {
      fetchFallbackTimeframe(currentTf);
      return;
    }
    setDiagnostic(null);

    const candleData = q.candles.map((c) => ({
      time: Math.floor(c.time / 1000),
      open: Number(c.open.toFixed(2)),
      high: Number(c.high.toFixed(2)),
      low: Number(c.low.toFixed(2)),
      close: Number(c.close.toFixed(2))
    }));

    const seriesKey = `${currentTf}:${candleData[0].time}:${candleData[candleData.length - 1].time}:${candleData.length}`;
    const rawLast = candleData[candleData.length - 1];
    if (Number.isFinite(cachedSpot)) {
      rawLast.close = Number(cachedSpot.toFixed(2));
      rawLast.high = Number(Math.max(rawLast.high, cachedSpot).toFixed(2));
      rawLast.low = Number(Math.min(rawLast.low, cachedSpot).toFixed(2));
    }
    lastBar = rawLast;

    if (loadedSeriesKey !== seriesKey) {
      candleSeries.setData(candleData);
      loadedSeriesKey = seriesKey;
      hasFit = false;
    } else {
      candleSeries.update(lastBar);
    }
    if (liveSpotLine && lastBar) {
      liveSpotLine.applyOptions({ price: lastBar.close });
    }
    if (q.ote) {
      const zoneEl = document.getElementById('ote-badge-zone');
      if (zoneEl && (zoneEl.textContent === 'Waiting for OTE Pullback' || zoneEl.textContent === '--')) {
        zoneEl.textContent = q.ote.statusText;
      }
    }
    if (q.orderFlow) {
      const flowEl = document.getElementById('ote-badge-flow');
      if (flowEl && flowEl.textContent.includes('--')) {
        const of = q.orderFlow;
        const sign = of.netDelta >= 0 ? '+' : '';
        flowEl.textContent = `Buy ${of.buyPct.toFixed(1)}% / Sell ${of.sellPct.toFixed(1)}% • Δ ${sign}${of.netDelta.toFixed(1)}`;
      }
    }

    const overlayKey = `${seriesKey}:${q.signal}:${q.ote?.fib705 || ''}:${q.oteAligned}`;
    if (loadedOverlayKey !== overlayKey) {
      loadedOverlayKey = overlayKey;

      const markers = [];
      if (q.signal === 'BUY' || q.signal === 'SELL') {
        const barTime = candleData[candleData.length - 1].time;
        markers.push({
          time: barTime,
          position: q.signal === 'BUY' ? 'belowBar' : 'aboveBar',
          color: q.signal === 'BUY' ? '#0ecb81' : '#f6465d',
          shape: q.signal === 'BUY' ? 'arrowUp' : 'arrowDown',
          text: q.oteAligned ? `${q.signal} A+ OTE` : q.signal
        });
      }
      candleSeries.setMarkers(markers);

      clearPriceLines();
      activeOteData = q.ote || null;
      if (otePrimitive) otePrimitive.setOte(activeOteData);

      if (activeOteData) {
        const isBull = activeOteData.direction === 'BULL';
        const zoneColor = isBull ? '#0ecb81' : '#f6465d';
        activePriceLines.push(
          candleSeries.createPriceLine({
            price: activeOteData.eq,
            color: '#64748B',
            lineWidth: 1,
            lineStyle: 2,
            axisLabelVisible: true,
            title: '50.0% EQ'
          }),
          candleSeries.createPriceLine({
            price: activeOteData.fib618,
            color: zoneColor,
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: '61.8% OTE'
          }),
          candleSeries.createPriceLine({
            price: activeOteData.fib705,
            color: '#D4AF37',
            lineWidth: 2,
            lineStyle: 2,
            axisLabelVisible: true,
            title: '70.5% SWEET SPOT'
          }),
          candleSeries.createPriceLine({
            price: activeOteData.fib786,
            color: zoneColor,
            lineWidth: 1,
            lineStyle: 0,
            axisLabelVisible: true,
            title: '78.6% OTE'
          })
        );
      }

      if (q.signal === 'BUY' || q.signal === 'SELL') {
        const entryPx = Number.isFinite(cachedSpot) ? cachedSpot : candleData[candleData.length - 1].close;
        const isBuy = q.signal === 'BUY';
        const slPx = isBuy ? entryPx - 5.0 : entryPx + 5.0;
        const tp1Px = activeOteData ? activeOteData.tp1 : isBuy ? entryPx + 20.0 : entryPx - 20.0;
        const tp2Px = activeOteData ? activeOteData.tp2 : isBuy ? entryPx + 30.0 : entryPx - 30.0;

        activePriceLines.push(
          candleSeries.createPriceLine({ price: entryPx, color: '#38bdf8', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'ENTRY' }),
          candleSeries.createPriceLine({ price: slPx, color: '#f6465d', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'SL' }),
          candleSeries.createPriceLine({ price: tp1Px, color: '#f59e0b', lineWidth: 1, lineStyle: 2, axisLabelVisible: true, title: 'TP1' }),
          candleSeries.createPriceLine({ price: tp2Px, color: '#0ecb81', lineWidth: 2, lineStyle: 0, axisLabelVisible: true, title: 'TP2' })
        );
      }
    }

    if (!hasFit) {
      chart.timeScale().setVisibleLogicalRange({
        from: Math.max(0, candleData.length - 85),
        to: candleData.length + 12
      });
      hasFit = true;
    }
    resize();
  }

  function updateSpotTick(liveSpot) {
    if (!Number.isFinite(liveSpot)) return;
    cachedSpot = liveSpot;
    if (candleSeries && lastBar) {
      lastBar = {
        ...lastBar,
        close: Number(liveSpot.toFixed(2)),
        high: Number(Math.max(lastBar.high, liveSpot).toFixed(2)),
        low: Number(Math.min(lastBar.low, liveSpot).toFixed(2))
      };
      if (pendingRafId === null && typeof requestAnimationFrame === 'function') {
        pendingRafId = requestAnimationFrame(() => {
          pendingRafId = null;
          if (candleSeries && lastBar) {
            candleSeries.update(lastBar);
            if (liveSpotLine) liveSpotLine.applyOptions({ price: lastBar.close });
          }
        });
      } else if (typeof requestAnimationFrame !== 'function') {
        candleSeries.update(lastBar);
        if (liveSpotLine) liveSpotLine.applyOptions({ price: lastBar.close });
      }
    }
  }

  function updateFromQuant(quantMap, liveSpot) {
    cachedQuantMap = quantMap;
    if (Number.isFinite(liveSpot)) cachedSpot = liveSpot;
    render();
  }

  function setTimeframe(tfKey) {
    if (tfKey && tfKey !== currentTf) {
      currentTf = tfKey;
      loadedSeriesKey = null;
      loadedOverlayKey = null;
      hasFit = false;
    }
    render();
  }

  function resize() {
    const container = document.getElementById('ote_chart_container');
    if (chart && container && container.clientWidth > 0) {
      const opts = { width: container.clientWidth };
      if (container.clientHeight > 0) opts.height = container.clientHeight;
      chart.applyOptions(opts);
    }
  }

  function getLastBar() {
    return lastBar;
  }

  return { updateFromQuant, updateSpotTick, getLastBar, setTimeframe, resize };
})();
