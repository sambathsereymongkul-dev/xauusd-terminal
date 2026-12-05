window.XAUApp = window.XAUApp || {};

window.XAUApp.playbook = (() => {
  const PLAYBOOKS = {
    ict: {
      id: 'ict',
      title: '1. ICT (Inner Circle Trader) — Liquidity Sweep + FVG',
      tag: 'Smart Money • 15M / 1H',
      rules: [
        { label: 'Rule 1 (Liquidity)', text: 'Identify Buy-Side Liquidity (BSL) or Sell-Side Liquidity (SSL) above/below previous session highs/lows.' },
        { label: 'Rule 2 (Displacement)', text: 'Wait for a liquidity sweep followed by a sharp displacement candle creating a Fair Value Gap (FVG) and Market Structure Shift (MSS).' },
        { label: 'Entry Trigger', text: '50% (Consequent Encroachment) of the 15M/1H Fair Value Gap.' },
        { label: 'Invalidation (SL)', text: 'Beyond the swept swing high/low.' }
      ]
    },
    bbma: {
      id: 'bbma',
      title: '2. BBMA (Bollinger Bands + Moving Average) — Extreme & Re-Entry',
      tag: 'Trend Continuation • BB(20,2) + EMA',
      rules: [
        { label: 'Rule 1 (Extreme)', text: 'Price closes outside Top/Bottom Bollinger Band (20, 2) with MA5/MA10 High/Low piercing outside the BB.' },
        { label: 'Rule 2 (MHV & CSAK)', text: 'Market Loss Volume (MHV) fails to break the previous high/low, followed by a Momentum/Direction Candle (CSAK) crossing the Mid-BB.' },
        { label: 'Entry Trigger', text: 'Re-entry pullback into the MA5 / MA10 High (for Sell) or MA5 / MA10 Low (for Buy) aligned with Mid-BB.' },
        { label: 'Invalidation (SL)', text: 'Above/below the Extreme candle wick.' }
      ]
    },
    overlap: {
      id: 'overlap',
      title: '3. London–NY Overlap Liquidity Play (8:00 AM – 12:00 PM EST)',
      tag: 'Killzone Volatility • Peak Volume',
      rules: [
        { label: 'Rule 1 (Asian Range)', text: 'Mark the Asian Session High and Low range.' },
        { label: 'Rule 2 (Stop-Hunt)', text: 'Look for a fakeout/stop-hunt of one side of the Asian range during London open or the 8:00 AM – 12:00 PM EST overlap.' },
        { label: 'Entry Trigger', text: 'Retest of the broken structure in the true expansion direction during peak volume.' },
        { label: 'Invalidation (SL)', text: 'Beyond the London/NY session manipulation wick.' }
      ]
    },
    abc: {
      id: 'abc',
      title: '4. A-B-C Market Structure Shift (1H Trend Continuation)',
      tag: '1H Swing Structure • Fib 0.618–0.786',
      rules: [
        { label: 'Rule 1 (Confirmation)', text: 'Do not catch falling knives; wait for Point A (swing low/high) to form and Point B to break a prior 1H swing high/low.' },
        { label: 'Entry Trigger', text: 'Pullback to Point C (prior broken structure or 0.618–0.786 Fib retracement).' },
        { label: 'Invalidation (SL)', text: 'Below Point A (for Buy) or above Point A (for Sell).' }
      ]
    },
    range: {
      id: 'range',
      title: '5. Range Rejection Fade (Key Support & Resistance)',
      tag: 'Mean Reversion • S/R Boundaries',
      rules: [
        { label: 'Rule 1 (Boundaries)', text: 'When XAU/USD consolidates between major support and resistance levels, avoid middle-of-range entries.' },
        { label: 'Entry Trigger', text: 'Enter only after a clear 15M/1H rejection wick or engulfing candle closes back inside the range boundary.' },
        { label: 'Invalidation (SL)', text: '1.5× ATR beyond the range extreme.' }
      ]
    }
  };

  let activeKey = 'ict';

  function renderTabs() {
    document.querySelectorAll('.playbook-tab').forEach((btn) => {
      const key = btn.dataset.strat;
      if (key === activeKey) {
        btn.className = 'playbook-tab px-2 py-1.5 rounded text-[11px] font-semibold text-center transition-colors bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40';
      } else {
        btn.className = 'playbook-tab px-2 py-1.5 rounded text-[11px] font-semibold text-center transition-colors text-gray-400 hover:text-gray-200 border border-transparent';
      }
    });
  }

  function renderContent() {
    const container = document.getElementById('playbook-content');
    if (!container) return;

    const pb = PLAYBOOKS[activeKey];
    const rulesHtml = pb.rules
      .map(
        (r) => `
      <div class="bg-[#131722] border border-[#2A2E39] rounded-md px-3 py-2 text-xs">
        <span class="font-bold text-[#F59E0B]">${r.label}:</span>
        <span class="text-gray-300 ml-1">${r.text}</span>
      </div>
    `
      )
      .join('');

    container.innerHTML = `
      <div class="flex flex-wrap items-center justify-between gap-2">
        <h4 class="text-xs sm:text-sm font-bold text-white">${pb.title}</h4>
        <span class="px-2 py-0.5 rounded text-[10px] font-semibold bg-[#10B981]/10 text-[#10B981] border border-[#10B981]/30">${pb.tag}</span>
      </div>
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
        ${rulesHtml}
      </div>
    `;
  }

  let bound = false;

  function init() {
    if (!bound) {
      document.addEventListener('click', (e) => {
        const btn = e.target.closest('.playbook-tab');
        if (!btn) return;
        const strat = btn.dataset.strat;
        if (strat && PLAYBOOKS[strat]) {
          activeKey = strat;
          renderTabs();
          renderContent();
        }
      });
      bound = true;
    }

    renderTabs();
    renderContent();
  }

  return { init, PLAYBOOKS };
})();
