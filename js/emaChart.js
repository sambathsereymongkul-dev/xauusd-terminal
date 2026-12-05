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
          background: { color: '#090A0D' },
          textColor: '#94A3B8'
        },
        grid: {
          vertLines: { color: '#151821' },
          horzLines: { color: '#151821' }
        },
        crosshair: {
          mode: LightweightCharts.CrosshairMode.Normal
        },
        rightPriceScale: {
          borderColor: '#242834'
        },
        timeScale: {
          borderColor: '#242834',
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
              const opts = { width: Math.floor(entry.contentRect.width) };
              if (entry.contentRect.height > 0) {
                opts.height = Math.floor(entry.contentRect.height);
              }
              chart.applyOptions(opts);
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
    if (!quant?.calcEMASeries || !quant?.evaluateClosedCandles) return;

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
    const intervalStr =
      currentInterval === '15' ? '15m' : currentInterval === '60' ? '1h' : currentInterval === '240' ? '4h' : '1d';

    // Evaluate ONLY the current latest closed candle (no historical arrow spam)
    const lastIdx = candles.length - 1;
    const ev = quant.evaluateClosedCandles(candles, intervalStr);
    const markers = [];

    if (ev && ev.valid && lastIdx >= 0) {
      if (ev.signal === 'BUY') {
        markers.push({
          time: candleData[lastIdx].time,
          position: 'belowBar',
          color: '#10B981',
          shape: 'arrowUp',
          text: 'BUY'
        });
      } else if (ev.signal === 'SELL') {
        markers.push({
          time: candleData[lastIdx].time,
          position: 'aboveBar',
          color: '#EF4444',
          shape: 'arrowDown',
          text: 'SELL'
        });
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

    const last20 = e20Raw[lastIdx];
    const last50 = e50Raw[lastIdx];
    const last200 = e200Raw[lastIdx];

    let sigText = 'WAIT (0/100)';
    let sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-gray-700/40 text-gray-300 border border-gray-600';

    if (ev && ev.valid) {
      if (ev.signal === 'BUY') {
        sigText = `BUY (${ev.confluenceScore}/100)`;
        sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40';
      } else if (ev.signal === 'SELL') {
        sigText = `SELL (${ev.confluenceScore}/100)`;
        sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';
      } else {
        sigText = `WAIT (${ev.confluenceScore}/100)`;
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
