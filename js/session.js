window.XAUApp = window.XAUApp || {};

window.XAUApp.session = (() => {
  const pad = (n) => String(n).padStart(2, '0');

  function getSessionInfo(now = new Date()) {
    const utcH = now.getUTCHours();
    const utcM = now.getUTCMinutes();
    const utcS = now.getUTCSeconds();

    // Exact EST (UTC-5)
    const estDate = new Date(now.getTime() - 5 * 60 * 60 * 1000);
    const estH = estDate.getUTCHours();
    const estM = estDate.getUTCMinutes();
    const estS = estDate.getUTCSeconds();

    const utcStr = `${pad(utcH)}:${pad(utcM)}:${pad(utcS)} UTC`;
    const estStr = `${pad(estH)}:${pad(estM)}:${pad(estS)} EST`;

    const isOverlap = estH >= 8 && estH < 12;
    let name = 'ASIAN SESSION';
    let shortName = 'Asian';
    let dotClass = 'bg-sky-400';

    if (isOverlap) {
      name = 'LONDON–NY OVERLAP';
      shortName = 'LDN–NY Overlap';
      dotClass = 'bg-[#F59E0B] overlap-active-pulse';
    } else if (estH >= 3 && estH < 8) {
      name = 'LONDON SESSION';
      shortName = 'London';
      dotClass = 'bg-[#10B981]';
    } else if (estH >= 12 && estH < 17) {
      name = 'NEW YORK SESSION';
      shortName = 'New York';
      dotClass = 'bg-[#10B981]';
    } else if (estH >= 17 && estH < 19) {
      name = 'NY ROLLOVER';
      shortName = 'Rollover';
      dotClass = 'bg-gray-500';
    }

    return { utcStr, estStr, isOverlap, name, shortName, dotClass };
  }

  function render() {
    const info = getSessionInfo();
    const clockUtcEl = document.getElementById('clock-utc');
    const clockEstEl = document.getElementById('clock-est');
    const nameEl = document.getElementById('session-name');
    const dotEl = document.getElementById('session-dot');
    const badgeEl = document.getElementById('overlap-badge');
    const containerEl = document.getElementById('session-indicator');

    if (clockUtcEl) clockUtcEl.textContent = info.utcStr;
    const mobClockEl = document.getElementById('mobile-clock-utc');
    if (mobClockEl) mobClockEl.textContent = info.utcStr;
    if (clockEstEl) clockEstEl.textContent = info.estStr;
    if (nameEl) nameEl.textContent = info.name;
    if (dotEl) dotEl.className = `w-2.5 h-2.5 rounded-full ${info.dotClass}`;

    if (badgeEl && containerEl) {
      if (info.isOverlap) {
        badgeEl.classList.remove('hidden');
        containerEl.classList.add('border-[#F59E0B]/60', 'bg-[#F59E0B]/10');
        containerEl.classList.remove('border-[#1F2937]', 'bg-[#111827]');
      } else {
        badgeEl.classList.add('hidden');
        containerEl.classList.remove('border-[#F59E0B]/60', 'bg-[#F59E0B]/10');
        containerEl.classList.add('border-[#1F2937]', 'bg-[#111827]');
      }
    }
  }

  function init() {
    render();
    setInterval(render, 1000);
  }

  function getCurrentSessionLabel() {
    return getSessionInfo().shortName;
  }

  return { init, getCurrentSessionLabel };
})();
