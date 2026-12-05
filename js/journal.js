window.XAUApp = window.XAUApp || {};

window.XAUApp.journal = (() => {
  const STORAGE_KEY = 'xau_analyzed_signals_log_v3';
  let logs = [];

  function load() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          logs = parsed;
          return;
        }
      }
    } catch (_) {}
    logs = [];
  }

  function save() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(logs));
    } catch (_) {}
  }

  function formatDateTime(isoStr) {
    const d = new Date(isoStr);
    const pad = (n) => String(n).padStart(2, '0');
    return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
  }

  function updateStats() {
    const totalEl = document.getElementById('stat-total');
    const winRateEl = document.getElementById('stat-winrate');
    const avgConfEl = document.getElementById('stat-avg-conf');

    const total = logs.length;
    const wins = logs.filter((l) => l.status === 'TP HIT').length;
    const losses = logs.filter((l) => l.status === 'STOPPED').length;
    const decided = wins + losses;
    const winRate = decided > 0 ? (wins / decided) * 100 : 0;
    const avgConf =
      total > 0
        ? logs.reduce((acc, l) => acc + (Number(l.confidence) || 0), 0) / total
        : 0;

    if (totalEl) totalEl.textContent = String(total);
    if (winRateEl) winRateEl.textContent = `${winRate.toFixed(1)}%`;
    if (avgConfEl) avgConfEl.textContent = `${Math.round(avgConf)}/100`;
  }

  function getStatusSelectClass(status) {
    switch (status) {
      case 'TP HIT':
        return 'bg-[#10B981]/15 text-[#10B981] border-[#10B981]/40';
      case 'STOPPED':
        return 'bg-[#EF4444]/15 text-[#EF4444] border-[#EF4444]/40';
      default:
        return 'bg-[#F59E0B]/15 text-[#F59E0B] border-[#F59E0B]/40';
    }
  }

  function render() {
    const tbody = document.getElementById('journal-tbody');
    if (!tbody) return;

    tbody.innerHTML = '';

    if (logs.length === 0) {
      tbody.innerHTML = `
        <tr>
          <td colspan="11" class="py-8 text-center text-gray-500 text-xs">
            No analyzed signals saved yet. Use <span class="text-[#F59E0B] font-semibold">Analyze Live XAU/USD Now</span> or <span class="text-sky-400 font-semibold">Analyze My Signal</span> and click Save to Log.
          </td>
        </tr>
      `;
      updateStats();
      return;
    }

    logs.forEach((item) => {
      const tr = document.createElement('tr');
      tr.className = 'hover:bg-[#161F30]/60 transition-colors';

      const dirBadge =
        item.direction === 'LONG'
          ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-[#10B981]/15 text-[#10B981] border border-[#10B981]/40">BUY</span>'
          : '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-[#EF4444]/15 text-[#EF4444] border border-[#EF4444]/40">SELL</span>';

      const modeBadge =
        item.mode && item.mode.startsWith('AUTO')
          ? `<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-[#F59E0B]/15 text-[#F59E0B] border border-[#F59E0B]/40">${item.mode}</span>`
          : '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-sky-500/15 text-sky-400 border border-sky-500/40">AUDIT</span>';

      const confColor =
        item.confidence >= 75
          ? 'text-[#10B981]'
          : item.confidence >= 50
          ? 'text-[#F59E0B]'
          : 'text-[#EF4444]';

      tr.innerHTML = `
        <td class="py-2.5 px-3 font-mono-num text-gray-300 whitespace-nowrap">${formatDateTime(item.timestamp)}</td>
        <td class="py-2.5 px-3 whitespace-nowrap">${modeBadge}</td>
        <td class="py-2.5 px-3 text-gray-300 whitespace-nowrap">${item.session}</td>
        <td class="py-2.5 px-3 whitespace-nowrap">${dirBadge}</td>
        <td class="py-2.5 px-3 font-mono-num font-bold text-center ${confColor}" title="Checklist score of how many rules agree. It is not a probability of winning.">${item.confidence}/100</td>
        <td class="py-2.5 px-3 font-mono-num text-right text-gray-200 whitespace-nowrap">${item.entry}</td>
        <td class="py-2.5 px-3 font-mono-num text-right text-[#EF4444]">${Number(item.sl).toFixed(2)}</td>
        <td class="py-2.5 px-3 font-mono-num text-right whitespace-nowrap">
          <span class="text-[#F59E0B]">${Number(item.tp1).toFixed(2)}</span>
          <span class="text-gray-600 mx-1">/</span>
          <span class="text-[#10B981]">${Number(item.tp2).toFixed(2)}</span>
        </td>
        <td class="py-2.5 px-3 font-mono-num text-right text-gray-300">1:${Number(item.rr).toFixed(2)}</td>
        <td class="py-2.5 px-3 text-center">
          <select data-id="${item.id}" class="journal-status-select px-2 py-1 rounded text-[11px] font-bold border outline-none cursor-pointer ${getStatusSelectClass(item.status)}">
            <option value="ACTIVE" ${item.status === 'ACTIVE' ? 'selected' : ''} class="bg-[#111827] text-[#F59E0B]">ACTIVE</option>
            <option value="TP HIT" ${item.status === 'TP HIT' ? 'selected' : ''} class="bg-[#111827] text-[#10B981]">TP HIT</option>
            <option value="STOPPED" ${item.status === 'STOPPED' ? 'selected' : ''} class="bg-[#111827] text-[#EF4444]">STOPPED</option>
          </select>
        </td>
        <td class="py-2.5 px-3 text-center">
          <button type="button" data-id="${item.id}" class="journal-delete-btn p-1.5 rounded text-gray-400 hover:text-[#EF4444] hover:bg-[#EF4444]/10 transition-colors" title="Delete entry">
            <svg class="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        </td>
      `;

      tbody.appendChild(tr);
    });

    tbody.querySelectorAll('.journal-status-select').forEach((sel) => {
      sel.addEventListener('change', (e) => {
        const id = e.target.dataset.id;
        const item = logs.find((l) => l.id === id);
        if (!item) return;
        item.status = e.target.value;
        save();
        render();
      });
    });

    tbody.querySelectorAll('.journal-delete-btn').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        const id = e.currentTarget.dataset.id;
        logs = logs.filter((l) => l.id !== id);
        save();
        render();
        if (window.XAUApp.showToast) {
          window.XAUApp.showToast('Entry removed from Analyzed Signals Log', 'info');
        }
      });
    });

    updateStats();
  }

  function addSignal(sig) {
    const newEntry = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      timestamp: new Date().toISOString(),
      mode: sig.mode || 'AUTO AI',
      session: sig.session || 'London',
      direction: sig.direction,
      confidence: sig.confidence ?? 80,
      entry: sig.entry,
      sl: sig.sl,
      tp1: sig.tp1,
      tp2: sig.tp2,
      rr: sig.rr || 0,
      status: 'ACTIVE'
    };

    logs.unshift(newEntry);
    save();
    render();

    if (window.XAUApp.showToast) {
      window.XAUApp.showToast(
        `Saved ${newEntry.mode} ${newEntry.direction === 'LONG' ? 'BUY' : 'SELL'} (${newEntry.confidence}%) to log`,
        'success'
      );
    }
  }

  function exportCsv() {
    if (logs.length === 0) {
      if (window.XAUApp.showToast) {
        window.XAUApp.showToast('No analyzed signals to export', 'error');
      }
      return;
    }

    const headers = [
      'Date/Time (UTC)',
      'Mode',
      'Session',
      'Direction',
      'Rule score',
      'Entry',
      'SL',
      'TP1',
      'TP2',
      'R:R',
      'Status'
    ];

    const escapeCsv = (val) => `"${String(val).replace(/"/g, '""')}"`;

    const rows = logs.map((l) => [
      formatDateTime(l.timestamp),
      l.mode,
      l.session,
      l.direction === 'LONG' ? 'BUY' : 'SELL',
      `${l.confidence}/100`,
      l.entry,
      Number(l.sl).toFixed(2),
      Number(l.tp1).toFixed(2),
      Number(l.tp2).toFixed(2),
      `1:${Number(l.rr).toFixed(2)}`,
      l.status
    ]);

    const csvContent = [headers, ...rows].map((r) => r.map(escapeCsv).join(',')).join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);

    const a = document.createElement('a');
    a.href = url;
    a.download = `xauusd-analyzed-signals-${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);

    if (window.XAUApp.showToast) {
      window.XAUApp.showToast('Analyzed Signals Log exported to CSV', 'success');
    }
  }

  function init() {
    load();
    render();
    document.getElementById('export-csv-btn')?.addEventListener('click', exportCsv);
  }

  function getRiskStats() {
    const openCount = logs.filter((l) => l.status === 'ACTIVE').length;
    const todayPrefix = new Date().toISOString().slice(0, 10);
    const todayLosses = logs.filter(
      (l) => l.status === 'STOPPED' && String(l.timestamp).startsWith(todayPrefix)
    ).length;
    return { openCount, dailyLossR: todayLosses };
  }

  return { init, addSignal, getRiskStats };
})();
