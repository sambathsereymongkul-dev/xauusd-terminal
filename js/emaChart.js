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
  let cachedSpot = 3640.0;

  function computeEmaSeries(candles, period) {
    if (!candles || candles.length === 0) return [];
    const k = 2 / (period + 1);
    let ema = candles[0].close;
    const out = [];
    for (let i = 0; i < candles.length; i++) {
      ema = i === 0 ? candles[i].close : candles[i].close * k + ema * (1 - k);
      out.push({
        time: Math.floor(candles[i].time / 1000),
        value: Number(ema.toFixed(2))
      });
    }
    return out;
  }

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

  function renderCandles(candles) {
    if (!ensureChart() || !candles || candles.length === 0) return;

    const candleData = candles.map((c) => ({
      time: Math.floor(c.time / 1000),
      open: Number(c.open.toFixed(2)),
      high: Number(c.high.toFixed(2)),
      low: Number(c.low.toFixed(2)),
      close: Number(c.close.toFixed(2))
    }));

    const e20 = computeEmaSeries(candles, 20);
    const e50 = computeEmaSeries(candles, 50);
    const e200 = computeEmaSeries(candles, 200);

    // Detect EMA 20/50 crossovers AND Price vs EMA 20 momentum cross BUY / SELL arrows
    const markers = [];
    let lastMarkerIdx = -8;
    for (let i = 2; i < candles.length; i++) {
      const prev20 = e20[i - 1].value;
      const prev50 = e50[i - 1].value;
      const curr20 = e20[i].value;
      const curr50 = e50[i].value;
      const prevClose = candleData[i - 1].close;
      const currClose = candleData[i].close;

      if (prev20 <= prev50 && curr20 > curr50) {
        markers.push({
          time: candleData[i].time,
          position: 'belowBar',
          color: '#10B981',
          shape: 'arrowUp',
          text: 'BUY'
        });
        lastMarkerIdx = i;
      } else if (prev20 >= prev50 && curr20 < curr50) {
        markers.push({
          time: candleData[i].time,
          position: 'aboveBar',
          color: '#EF4444',
          shape: 'arrowDown',
          text: 'SELL'
        });
        lastMarkerIdx = i;
      } else if (i - lastMarkerIdx >= 8) {
        if (prevClose <= prev20 && currClose > curr20) {
          markers.push({
            time: candleData[i].time,
            position: 'belowBar',
            color: '#10B981',
            shape: 'arrowUp',
            text: 'BUY'
          });
          lastMarkerIdx = i;
        } else if (prevClose >= prev20 && currClose < curr20) {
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
    ema20Series.setData(e20);
    ema50Series.setData(e50);
    ema200Series.setData(e200);
    candleSeries.setMarkers(markers);

    if (!hasFitInitial) {
      chart.timeScale().fitContent();
      hasFitInitial = true;
    }

    // Update top-left chart legend based on live Price vs EMA 20 & EMA 50
    const lastClose = candleData[candleData.length - 1]?.close || 0;
    const last20 = e20[e20.length - 1]?.value || 0;
    const last50 = e50[e50.length - 1]?.value || 0;
    const last200 = e200[e200.length - 1]?.value || 0;

    let sigText = 'EMA SELL';
    let sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40';

    if (lastClose > last20 && last20 >= last50) {
      sigText = 'STRONG BUY (P > 20 > 50)';
      sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40';
    } else if (lastClose > last20) {
      sigText = 'BUY RECLAIM (P > EMA20)';
      sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40';
    } else if (lastClose < last20 && last20 > last50) {
      sigText = 'PULLBACK (P < EMA20)';
      sigClass = 'px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40';
    } else {
      sigText = 'STRONG SELL (P < 20 < 50)';
    }

    const l20 = document.getElementById('leg-ema20');
    const l50 = document.getElementById('leg-ema50');
    const l200 = document.getElementById('leg-ema200');
    const lSig = document.getElementById('leg-ema-signal');

    if (l20) l20.textContent = `$${last20.toFixed(2)}`;
    if (l50) l50.textContent = `$${last50.toFixed(2)}`;
    if (l200) l200.textContent = `$${last200.toFixed(2)}`;
    if (lSig) {
      lSig.textContent = sigText;
      lSig.className = sigClass;
    }
  }

  async function setIntervalAndRender(interval) {
    if (currentInterval !== interval) hasFitInitial = false;
    currentInterval = interval;
    const tfKey = interval === '15' ? '15M' : interval === '60' ? '1H' : interval === '240' ? '4H' : '1D';

    if (tfKey !== '1D' && cachedQuantMap?.[tfKey]?.candles) {
      renderCandles(cachedQuantMap[tfKey].candles);
      return;
    }

    if (tfKey === '1D' && window.XAUApp.quant?.fetchKlines) {
      const raw = await window.XAUApp.quant.fetchKlines('1d', 220);
      if (raw && raw.length > 0) {
        const offset = cachedSpot - raw[raw.length - 1].close;
        const calibrated = raw.map((c) => ({
          ...c,
          open: c.open + offset,
          high: c.high + offset,
          low: c.low + offset,
          close: c.close + offset
        }));
        renderCandles(calibrated);
      }
    }
  }

  function updateFromQuant(quantMap, liveSpot) {
    cachedQuantMap = quantMap;
    if (liveSpot) cachedSpot = liveSpot;
    setIntervalAndRender(currentInterval);
  }

  function resize() {
    const container = document.getElementById('ema_chart_container');
    if (chart && container && container.clientWidth > 0) {
      chart.applyOptions({ width: container.clientWidth });
      chart.timeScale().fitContent();
    }
  }

  return { updateFromQuant, setIntervalAndRender, resize };
})();
