window.XAUApp = window.XAUApp || {};

window.XAUApp.showToast = (message, type = 'info') => {
  const container = document.getElementById('toast-container');
  if (!container) return;

  const toast = document.createElement('div');
  const borderColor =
    type === 'success'
      ? 'border-[#10B981]/60 text-[#10B981]'
      : type === 'error'
      ? 'border-[#EF4444]/60 text-[#EF4444]'
      : 'border-[#F59E0B]/60 text-[#F59E0B]';

  toast.className = `toast-enter pointer-events-auto px-3.5 py-2.5 rounded-lg bg-[#111827] border ${borderColor} shadow-xl text-xs font-semibold flex items-center gap-2`;
  toast.textContent = message;

  container.appendChild(toast);

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transition = 'opacity 0.2s ease';
    setTimeout(() => toast.remove(), 220);
  }, 2600);
};

window.XAUApp.chart = (() => {
  let currentInterval = '60';
  let currentMode = 'ema'; // 'ema' | 'tv'
  let tvRendered = false;

  function renderTvChart(interval = '60') {
    currentInterval = interval;
    const container = document.getElementById('tv_chart_container');
    if (!container) return;

    container.innerHTML = '';

    if (typeof TradingView === 'undefined' || !TradingView.widget) {
      container.innerHTML = `
        <div class="w-full h-full flex flex-col items-center justify-center text-gray-400 text-xs gap-2">
          <span>TradingView chart widget could not be loaded (offline or blocked).</span>
        </div>
      `;
      return;
    }

    new TradingView.widget({
      autosize: true,
      symbol: 'OANDA:XAUUSD',
      interval: currentInterval,
      timezone: 'Etc/UTC',
      theme: 'dark',
      style: '1',
      locale: 'en',
      backgroundColor: '#090A0D',
      gridColor: '#161922',
      toolbar_bg: '#090A0D',
      enable_publishing: false,
      allow_symbol_change: true,
      hide_top_toolbar: true,
      hide_legend: true,
      hide_side_toolbar: false,
      withdateranges: false,
      save_image: true,
      container_id: 'tv_chart_container',
      disabled_features: [
        'create_volume_indicator_by_default',
        'header_widget',
        'timeframes_toolbar'
      ],
      studies: [
        { id: 'MAExp@tv-basicstudies', inputs: { length: 20 } },
        { id: 'MAExp@tv-basicstudies', inputs: { length: 50 } },
        { id: 'MAExp@tv-basicstudies', inputs: { length: 200 } }
      ],
      studies_overrides: {
        'moving average exponential.plot.color': '#F59E0B',
        'moving average exponential.plot.linewidth': 2,
        'moving average exponential#1.plot.color': '#38BDF8',
        'moving average exponential#1.plot.linewidth': 2,
        'moving average exponential#2.plot.color': '#A855F7',
        'moving average exponential#2.plot.linewidth': 2
      }
    });
    tvRendered = true;
  }

  function setMode(mode) {
    currentMode = mode;
    const emaWrap = document.getElementById('ema_chart_wrapper');
    const tvWrap = document.getElementById('tv_chart_container');

    document.querySelectorAll('.chart-mode-btn').forEach((btn) => {
      const m = btn.dataset.chartMode;
      if (m === mode) {
        btn.className = 'chart-mode-btn px-2 py-0.5 text-[11px] font-bold rounded bg-[#14B8A6]/15 text-[#14B8A6] border border-[#14B8A6]/40 transition-colors';
      } else {
        btn.className = 'chart-mode-btn px-2 py-0.5 text-[11px] font-bold rounded text-[#64748B] hover:text-[#F1F5F9] border border-transparent transition-colors';
      }
    });

    if (mode === 'ema') {
      emaWrap?.classList.remove('hidden');
      tvWrap?.classList.add('hidden');
      window.XAUApp.emaChart?.resize();
    } else {
      emaWrap?.classList.add('hidden');
      tvWrap?.classList.remove('hidden');
      if (!tvRendered) renderTvChart(currentInterval);
    }
  }

  function init() {
    const modeSwitcher = document.getElementById('chart-mode-switcher');
    if (modeSwitcher) {
      modeSwitcher.querySelectorAll('.chart-mode-btn').forEach((btn) => {
        btn.addEventListener('click', () => setMode(btn.dataset.chartMode));
      });
    }

    const switcher = document.getElementById('interval-switcher');
    if (switcher) {
      switcher.querySelectorAll('.interval-btn').forEach((btn) => {
        btn.addEventListener('click', () => {
          const interval = btn.dataset.interval;
          currentInterval = interval;
          switcher.querySelectorAll('.interval-btn').forEach((b) => {
            b.className = 'interval-btn px-2 py-0.5 text-[11px] font-mono-num font-semibold rounded text-[#64748B] hover:text-[#F1F5F9] transition-colors';
          });
          btn.className = 'interval-btn px-2 py-0.5 text-[11px] font-mono-num font-semibold rounded bg-[#D4AF37] text-[#090A0D] font-bold transition-colors';
          if (currentMode === 'ema') {
            window.XAUApp.emaChart?.setIntervalAndRender(interval);
          } else {
            renderTvChart(interval);
          }
        });
      });
    }

    setMode('ema');
  }

  function initDrawerAndRail() {
    const setDrawerTab = (tabName) => {
      document.querySelectorAll('.drawer-tab-btn').forEach((b) => {
        const active = b.dataset.drawerTab === tabName;
        b.className = active
          ? 'drawer-tab-btn px-2.5 py-1 rounded text-xs font-bold bg-[#12141A] text-[#D4AF37] border border-[#D4AF37]/40 transition-colors'
          : 'drawer-tab-btn px-2.5 py-1 rounded text-xs font-semibold text-[#64748B] hover:text-[#F1F5F9] border border-transparent transition-colors';
      });
      document.querySelectorAll('.drawer-panel').forEach((p) => {
        p.classList.toggle('hidden', p.id !== `drawer-panel-${tabName}`);
      });
    };

    document.querySelectorAll('.drawer-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => setDrawerTab(btn.dataset.drawerTab));
    });

    document.querySelectorAll('.rail-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.railTarget;
        document.querySelectorAll('.rail-btn').forEach((r) => {
          r.className =
            r === btn
              ? 'rail-btn w-8 h-8 rounded flex items-center justify-center bg-[#D4AF37]/15 text-[#D4AF37] border border-[#D4AF37]/40 transition-colors'
              : 'rail-btn w-8 h-8 rounded flex items-center justify-center text-[#64748B] hover:text-[#F1F5F9] hover:bg-[#171A21] transition-colors';
        });
        if (target === 'chart') {
          document.getElementById('chart-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (target === 'risk') {
          document.getElementById('risk-guardrails-card')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        } else {
          setDrawerTab(target);
          document.getElementById('bottom-drawer')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
      });
    });
  }

  return { init: () => { init(); initDrawerAndRail(); } };
})();

document.addEventListener('DOMContentLoaded', () => {
  window.XAUApp.session.init();
  window.XAUApp.levels.init();
  window.XAUApp.playbook.init();
  window.XAUApp.analyzer.init();
  window.XAUApp.journal.init();
  window.XAUApp.chart.init();
});
