window.XAUApp = window.XAUApp || {};

window.XAUApp.emaChart = (() => {
  let chart = null;
  let candleSeries = null;
  let ema20Series = null;
  let ema50Series = null;
  let ema200Series = null;
  let resizeObserver = null;

  let currentInterval = '60'; // '15' | '60' | '240' | 'D'
  let hasFitInitial = false;
  let cachedQuantMap = null;
  let cachedSpot = null;

  function ensureChart() {
    const container = document.getElementById('ema_chart_container');
    if (!container || typeof LightweightCharts === 'undefined') return false;

    if (!chart) {
      chart = LightweightCharts.createChart(container, {
        width: container.clientWidth || 800,
        height: 560,
        layout: {
          background: { color: '#0B0F19' },
          textColor: '#9CA3AF'
        },
        grid: {
          vertLines: { color: '#1F2937' },
          horzLines: { color: '#1F2937' }
        },
        crosshair: {
          mode: LightweightCharts.CrosshairMode.Normal
        },
        rightPriceScale: {
          borderColor: '#1F2937'
        },
        timeScale: {
          borderColor: '#1F2937',
          timeVisible: true,
          secondsVisible: false
        }
      });

      candleSeries = chart.addCandlestickSeries({
        upColor: '#10B981',
        downColor: '#EF4444',
        borderVisible: false,
        wickUpColor: '#10B981',
        wickDownColor: '#EF4444'
      });

      ema20Series = chart.addLineSeries({
        color: '#F59E0B',
        lineWidth: 2,
        priceLineVisible: false
      });

      ema50Series = chart.addLineSeries({
        color: '#38BDF8',
        lineWidth: 2,
        priceLineVisible: false
      });

      ema200Series = chart.addLineSeries({
        color: '#A855F7',
        lineWidth: 2,
        priceLineVisible: false
      });

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver((entries) => {
          for (const entry of entries) {
            if (chart && entry.contentRect.width > 0) {
              chart.applyOptions({ width: Math.floor(entry.contentRect.width) });
            }
          }
        });
        resizeObserver.observe(container);
      }
    }

    return true;
  }

  function toLineData(candles, series) {
    const out = [];
    for (let i = 0; i < candles.length; i++) {
      if (series[i] !== null && Number.isFinite(series[i])) {
        out.push({
          time: Math.floor(candles[i].time / 1000),
          value: Number(series[i].toFixed(2))
        });
      }
    }
    return out;
  }

  function renderCandles(candles) {
    if (!ensureChart() || !candles || candles.length === 0) return;
    const quant = window.XAUApp.quant;
    if (!quant?.calcEMASeries) return;

    const candleData = candles.map((c) => ({
      time: Math.floor(c.time / 1000),
      open: Number(c.open.toFixed(2)),
      high: Number(c.high.toFixed(2)),
      low: Number(c.low.toFixed(2)),
      close: Number(c.close.toFixed(2))
    }));

    const closes = candles.map((c) => c.close);
    const e20Raw = quant.calcEMASeries(closes, 20);
    const e50Raw = quant.calcEMASeries(closes, 50);
    const e200Raw = quant.calcEMASeries(closes, 200);

    // Detect confirmed EMA 20/50/200 aligned BUY & SELL arrows (only after EMA200 warm-up)
    const markers = [];
    let lastMarkerIdx = -8;
    for (let i = 200; i < candles.length; i++) {
      const p20 = e20Raw[i - 1];
      const p50 = e50Raw[i - 1];
      const c20 = e20Raw[i];
      const c50 = e50Raw[i];
      const c200 = e200Raw[i];
      if (p20 === null || p50 === null || c20 === null || c50 === null || c200 === null) continue;

      const prevClose = candleData[i - 1].close;
      const currClose = candleData[i].close;
      const currOpen = candleData[i].open;

      if (p20 <= p50 && c20 > c50 && c50 > c200 && currClose > currOpen) {
        markers.push({
          time: candleData[i].time,
          position: 'belowBar',
          color: '#10B981',
          shape: 'arrowUp',
          text: 'BUY'
        });
        lastMarkerIdx = i;
      } else if (p20 >= p50 && c20 < c50 && c50 < c200 && currClose < currOpen) {
        markers.push({
          time: candleData[i].time,
          position: 'aboveBar',
          color: '#EF4444',
          shape: 'arrowDown',
          text: 'SELL'
        });
        lastMarkerIdx = i;
      } else if (i - lastMarkerIdx >= 8) {
        if (c20 > c50 && c50 > c200 && prevClose <= p20 && currClose > c20 && currClose > currOpen) {
          markers.push({
            time: candleData[i].time,
            position: 'belowBar',
            color: '#10B981',
            shape: 'arrowUp',
            text: 'BUY'
          });
          lastMarkerIdx = i;
        } else if (c20 < c50 && c50 < c200 && prevClose >= p20 && currClose < c20 && currClose < currOpen) {
          markers.push({
            time: candleData[i].time,
            position: 'aboveBar',
            color: '#EF4444',
            shape: 'arrowDown',
            text: 'SELL'
          });
          lastMarkerIdx = i;
        }
      }
    }

    candleSeries.setData(candleData);
    ema20Series.setData(toLineData(candles, e20Raw));
    ema50Series.setData(toLineData(candles, e50Raw));
    ema200Series.setData(toLineData(candles, e200Raw));
    candleSeries.setMarkers(markers);

    if (!hasFitInitial) {
      chart.timeScale().fitContent();
      hasFitInitial = true;
    }

    const lastIdx = candles.length - 1;
    const lastClose = candleData[lastIdx]?.close || 0;
    const last20 = e20Raw[lastIdx];
    const last50 = e50Raw[lastIdx];
    const last200 = e200Raw[lastIdx];

    let sigText = 'WAIT (MIXED EMAs)';
    let sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-gray-700/40 text-gray-300 border border-gray-600';

    if (last20 !== null && last50 !== null && last200 !== null) {
      if (lastClose > last20 && last20 > last50 && last50 > last200) {
        sigText = 'BUY ALIGNED (P > 20 > 50 > 200)';
        sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40';
      } else if (lastClose < last20 && last20 < last50 && last50 < last200) {
        sigText = 'SELL ALIGNED (P < 20 < 50 < 200)';
        sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';
      }
    }

    const l20 = document.getElementById('leg-ema20');
    const l50 = document.getElementById('leg-ema50');
    const l200 = document.getElementById('leg-ema200');
    const lSig = document.getElementById('leg-ema-signal');

    if (l20) l20.textContent = last20 !== null ? `$${last20.toFixed(2)}` : '--';
    if (l50) l50.textContent = last50 !== null ? `$${last50.toFixed(2)}` : '--';
    if (l200) l200.textContent = last200 !== null ? `$${last200.toFixed(2)}` : '--';
    if (lSig) {
      lSig.textContent = sigText;
      lSig.className = sigClass;
    }
  }

  async function setIntervalAndRender(interval) {
    if (currentInterval !== interval) hasFitInitial = false;
    currentInterval = interval;
    const tfKey = interval === '15' ? '15M' : interval === '60' ? '1H' : interval === '240' ? '4H' : '1D';

    if (tfKey !== '1D' && cachedQuantMap?.[tfKey]?.valid && cachedQuantMap?.[tfKey]?.candles) {
      renderCandles(cachedQuantMap[tfKey].candles);
      return;
    }

    if (tfKey === '1D' && cachedSpot && window.XAUApp.quant?.fetchKlines) {
      const res = await window.XAUApp.quant.fetchKlines('1d', 500);
      if (res.ok && res.candles.length > 0) {
        const split = window.XAUApp.quant.validateAndSplitCandles(res.candles, '1d');
        if (split.valid) {
          const { calibrated } = window.XAUApp.quant.calibrateCandles(split.closed, cachedSpot);
          renderCandles(calibrated);
        }
      }
    }
  }

  function updateFromQuant(quantMap, liveSpot) {
    cachedQuantMap = quantMap;
    if (Number.isFinite(liveSpot)) cachedSpot = liveSpot;
    setIntervalAndRender(currentInterval);
  }

  function resize() {
    const container = document.getElementById('ema_chart_container');
    if (chart && container && container.clientWidth > 0) {
      chart.applyOptions({ width: container.clientWidth });
    }
  }

  return { updateFromQuant, setIntervalAndRender, resize };
})();
