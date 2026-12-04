window.XAUApp = window.XAUApp || {};

window.XAUApp.levels = (() => {
  const STORAGE_KEY = 'xau_key_levels_v1';

  const DEFAULT_LEVELS = [
    {
      id: 'resistance',
      title: 'Resistance (Supply)',
      price: '2685.00',
      note: 'HTF Swing High / R1',
      accent: 'text-[#EF4444]',
      border: 'border-[#EF4444]/30',
      badgeBg: 'bg-[#EF4444]/10'
    },
    {
      id: 'pivot',
      title: 'Daily Pivot (Equilibrium)',
      price: '2655.00',
      note: 'Session Mid / Key S/R',
      accent: 'text-[#F59E0B]',
      border: 'border-[#F59E0B]/30',
      badgeBg: 'bg-[#F59E0B]/10'
    },
    {
      id: 'support',
      title: 'Support (Demand)',
      price: '2625.00',
      note: 'HTF Order Block / S1',
      accent: 'text-[#10B981]',
      border: 'border-[#10B981]/30',
      badgeBg: 'bg-[#10B981]/10'
    }
  ];

  let levels = [];

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length === 3) {
          levels = parsed;
          return;
        }
      }
    } catch (_) {
      // Fallback to defaults
    }
    levels = JSON.parse(JSON.stringify(DEFAULT_LEVELS));
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(levels));
    } catch (_) {
      // Ignore storage errors
    }
  }

  function copyLevel(price, btnEl) {
    const cleanVal = String(price || '').trim();
    if (!cleanVal) return;

    const onSuccess = () => {
      const original = btnEl.innerHTML;
      btnEl.textContent = 'Copied!';
      btnEl.classList.add('text-[#10B981]', 'border-[#10B981]/50');
      if (window.XAUApp.showToast) {
        window.XAUApp.showToast(`Copied level ${cleanVal}`, 'info');
      }
      setTimeout(() => {
        btnEl.innerHTML = original;
        btnEl.classList.remove('text-[#10B981]', 'border-[#10B981]/50');
      }, 1200);
    };

    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(cleanVal).then(onSuccess).catch(() => {
        fallbackCopy(cleanVal);
        onSuccess();
      });
    } else {
      fallbackCopy(cleanVal);
      onSuccess();
    }
  }

  function fallbackCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand('copy');
    } catch (_) {}
    document.body.removeChild(ta);
  }

  function render() {
    const grid = document.getElementById('key-levels-grid');
    if (!grid) return;

    grid.innerHTML = '';

    levels.forEach((lvl, idx) => {
      const card = document.createElement('div');
      card.className = `bg-[#0B0F19] border ${lvl.border} rounded-lg p-3 flex flex-col gap-2`;

      card.innerHTML = `
        <div class="flex items-center justify-between gap-2">
          <span class="text-[11px] font-bold uppercase tracking-wider ${lvl.accent}">${lvl.title}</span>
          <button type="button" data-copy-idx="${idx}" class="copy-level-btn inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#111827] hover:bg-[#1F2937] border border-[#1F2937] text-[11px] font-medium text-gray-300 transition-colors">
            <svg class="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z" />
            </svg>
            Copy Level
          </button>
        </div>
        <div class="flex items-center gap-2">
          <input
            type="number"
            step="0.01"
            value="${lvl.price}"
            data-price-idx="${idx}"
            aria-label="${lvl.title} Price"
            class="level-price-input terminal-input w-28 px-2.5 py-1 rounded text-sm font-bold font-mono-num ${lvl.accent}"
          />
          <input
            type="text"
            value="${lvl.note}"
            data-note-idx="${idx}"
            aria-label="${lvl.title} Note"
            placeholder="Level note..."
            class="level-note-input terminal-input flex-1 min-w-0 px-2 py-1 rounded text-xs text-gray-300"
          />
        </div>
      `;

      grid.appendChild(card);
    });

    grid.querySelectorAll('.level-price-input').forEach((input) => {
      input.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.priceIdx);
        levels[idx].price = e.target.value;
        save();
      });
    });

    grid.querySelectorAll('.level-note-input').forEach((input) => {
      input.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.noteIdx);
        levels[idx].note = e.target.value;
        save();
      });
    });

    grid.querySelectorAll('.copy-level-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const idx = Number(e.currentTarget.dataset.copyIdx);
        copyLevel(levels[idx].price, e.currentTarget);
      });
    });
  }

  function init() {
    load();
    render();

    const resetBtn = document.getElementById('reset-levels-btn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        levels = JSON.parse(JSON.stringify(DEFAULT_LEVELS));
        save();
        render();
        if (window.XAUApp.showToast) {
          window.XAUApp.showToast('Key price levels reset to defaults', 'info');
        }
      });
    }
  }

  function getLevels() {
    const map = {};
    levels.forEach((l) => {
      map[l.id] = parseFloat(l.price) || 0;
    });
    return map;
  }

  function syncFromLivePrice(livePrice) {
    const price = Number(livePrice);
    if (!price || price <= 0) return;

    const rIdx = levels.findIndex((l) => l.id === 'resistance');
    const pIdx = levels.findIndex((l) => l.id === 'pivot');
    const sIdx = levels.findIndex((l) => l.id === 'support');

    if (rIdx !== -1) levels[rIdx].price = (price + 28.0).toFixed(2);
    if (pIdx !== -1) levels[pIdx].price = price.toFixed(2);
    if (sIdx !== -1) levels[sIdx].price = (price - 28.0).toFixed(2);

    save();
    render();
  }

  return { init, getLevels, syncFromLivePrice };
})();
