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
  let currentInterval = '15';

  function renderTvChart(interval = '15') {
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
      backgroundColor: '#0B0F19',
      gridColor: 'rgba(255, 255, 255, 0.05)',
      toolbar_bg: '#0B0F19',
      enable_publishing: false,
      allow_symbol_change: false,
      hide_top_toolbar: true,
      hide_legend: true,
      hide_side_toolbar: false,
      hide_volume: true,
      withdateranges: false,
      save_image: true,
      container_id: 'tv_chart_container',
      disabled_features: [
        'create_volume_indicator_by_default',
        'header_widget',
        'timeframes_toolbar'
      ],
      overrides: {
        'paneProperties.background': '#0B0F19',
        'paneProperties.backgroundType': 'solid',
        'paneProperties.vertGridProperties.color': '#161a20',
        'paneProperties.horzGridProperties.color': '#161a20',
        'scalesProperties.textColor': '#848e9c'
      },
      studies: [
        { id: 'MAExp@tv-basicstudies', inputs: { length: 20 } },
        { id: 'MAExp@tv-basicstudies', inputs: { length: 50 } },
        'BB@tv-basicstudies'
      ],
      studies_overrides: {
        'moving average exponential.plot.color': '#f59e0b',
        'moving average exponential.plot.linewidth': 2,
        'moving average exponential#1.plot.color': '#38bdf8',
        'moving average exponential#1.plot.linewidth': 2
      }
    });
  }

  function setChartView(view) {
    const tvWrap = document.getElementById('tv_chart_container');
    const oteWrap = document.getElementById('ote_chart_container');
    document.querySelectorAll('.chart-view-btn').forEach((btn) => {
      const active = btn.dataset.chartView === view;
      btn.className = active
        ? 'chart-view-btn px-2 py-0.5 text-[11px] font-bold rounded bg-[#14B8A6]/15 text-[#14B8A6] border border-[#14B8A6]/40 transition-colors'
        : 'chart-view-btn px-2 py-0.5 text-[11px] font-bold rounded text-[#64748B] hover:text-[#F1F5F9] border border-transparent transition-colors';
    });
    document.querySelectorAll('.mobile-view-btn').forEach((btn) => {
      const active = btn.dataset.chartView === view;
      btn.className = active
        ? 'mobile-view-btn min-h-[36px] text-xs font-bold rounded bg-[#14B8A6]/15 text-[#14B8A6] border border-[#14B8A6]/40'
        : 'mobile-view-btn min-h-[36px] text-xs font-bold rounded text-[#64748B] border border-transparent';
    });
    if (view === 'ote') {
      tvWrap?.classList.add('hidden');
      oteWrap?.classList.remove('hidden');
      window.XAUApp.oteChart?.resize();
    } else {
      oteWrap?.classList.add('hidden');
      tvWrap?.classList.remove('hidden');
    }
  }

  function selectInterval(interval) {
    currentInterval = interval;
    document.querySelectorAll('#interval-switcher .interval-btn').forEach((b) => {
      const active = b.dataset.interval === interval;
      b.className = active
        ? 'interval-btn px-2 py-0.5 text-[11px] font-mono-num font-semibold rounded bg-[#D4AF37] text-[#090A0D] font-bold transition-colors'
        : 'interval-btn px-2 py-0.5 text-[11px] font-mono-num font-semibold rounded text-[#64748B] hover:text-[#F1F5F9] transition-colors';
    });
    document.querySelectorAll('#mobile-interval-switcher .mobile-interval-btn').forEach((b) => {
      const active = b.dataset.interval === interval;
      b.className = active
        ? 'mobile-interval-btn px-2 py-1 text-[11px] font-mono-num font-bold rounded bg-[#D4AF37] text-[#090A0D] transition-colors'
        : 'mobile-interval-btn px-2 py-1 text-[11px] font-mono-num font-semibold rounded text-[#64748B] hover:text-[#F1F5F9] transition-colors';
    });
    renderTvChart(interval);
    const tfMap = { '15': '15M', '60': '1H', '240': '4H', D: '1D' };
    const tfKey = tfMap[interval] || '1H';
    window.XAUApp.analyzer?.setTimeframe?.(tfKey);
    window.XAUApp.oteChart?.setTimeframe?.(tfKey);
  }

  function init() {
    document.querySelectorAll('.chart-view-btn, .mobile-view-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        setChartView(btn.dataset.chartView);
        if (btn.classList.contains('mobile-view-btn')) setMenuOpen(false);
      });
    });

    document.querySelectorAll('#interval-switcher .interval-btn, #mobile-interval-switcher .mobile-interval-btn').forEach((btn) => {
      btn.addEventListener('click', () => selectInterval(btn.dataset.interval));
    });

    renderTvChart(currentInterval);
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

  let menuOpen = false;

  function setMenuOpen(open) {
    menuOpen = Boolean(open);
    const drawer = document.getElementById('mobile-nav-dropdown');
    const toggleBtn = document.getElementById('mobile-menu-toggle-btn');
    if (drawer) drawer.classList.toggle('hidden', !menuOpen);
    if (toggleBtn) {
      toggleBtn.textContent = menuOpen ? '✕' : '☰';
      toggleBtn.setAttribute('aria-expanded', menuOpen ? 'true' : 'false');
    }
  }

  function initMobileNav() {
    const toggleBtn = document.getElementById('mobile-menu-toggle-btn');
    const drawer = document.getElementById('mobile-nav-dropdown');
    toggleBtn?.addEventListener('click', (e) => {
      e.stopPropagation();
      setMenuOpen(!menuOpen);
    });

    document.addEventListener('click', (e) => {
      if (!menuOpen) return;
      if (!drawer?.contains(e.target) && !toggleBtn?.contains(e.target)) {
        setMenuOpen(false);
      }
    });

    window.addEventListener('resize', () => {
      if (menuOpen && window.innerWidth >= 768) setMenuOpen(false);
    });

    document.querySelectorAll('.mobile-jump-btn, .mobile-dropdown-jump').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.mobileJump;
        setMenuOpen(false);
        document.querySelectorAll('.mobile-jump-btn').forEach((b) => {
          b.className = b.dataset.mobileJump === target
            ? 'mobile-jump-btn min-h-[44px] flex flex-col items-center justify-center text-[11px] font-semibold text-[#D4AF37]'
            : 'mobile-jump-btn min-h-[44px] flex flex-col items-center justify-center text-[11px] font-semibold text-[#94A3B8]';
        });

        if (target === 'chart') {
          document.getElementById('chart-workspace')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (target === 'signal') {
          document.getElementById('panel-signal-analysis')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        } else if (target === 'orderbook' || target === 'ema') {
          const drawerTabBtn = document.querySelector(`.drawer-tab-btn[data-drawer-tab="${target}"]`);
          drawerTabBtn?.click();
          document.getElementById('bottom-drawer')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    });
  }

  return { init: () => { init(); initDrawerAndRail(); initMobileNav(); } };
})();

document.addEventListener('DOMContentLoaded', () => {
  window.XAUApp.session.init();
  window.XAUApp.levels.init();
  window.XAUApp.playbook.init();
  window.XAUApp.analyzer.init();
  window.XAUApp.journal.init();
  window.XAUApp.orderbook?.init();
  window.XAUApp.chart.init();
});
