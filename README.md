# XAU/USD Institutional Analyst Terminal

A dark-mode institutional XAU/USD (Spot Gold) analyst dashboard built with HTML, Tailwind CSS, and modular vanilla JavaScript.

## Features
- **Live TradingView Chart (`OANDA:XAUUSD`):** Pre-loaded with EMA 20, EMA 50, and Bollinger Bands (20, 2) plus `15m` / `1H` / `4H` / `1D` quick interval switching.
- **Real-Time OHLCV Quant Engine (`js/quant.js`):** Fetches live `15m`, `1h`, and `4h` Gold candlesticks (`PAXGUSDT`) calibrated to live `gold-api.com` XAU/USD spot prices to compute EMA 20/50, Bollinger Bands, RSI(14), ATR(14), ICT Fair Value Gaps, and BSL/SSL Liquidity Sweeps.
- **Multi-Timeframe Sniper Signal Analyzer (`js/analyzer.js`):** Generates `15M SCALP`, `1H INTRADAY`, and `4H SWING` signals with fixed `$5.00` SL, `+$8.00` Break-Even trigger, `$20.00` TP1 (`1:4`), `$30.00` TP2 (`1:6`), **Why BUY / Why SELL** rationale, and an optional **Strict A+ Mode (85%+)** 6-point gatekeeper.
- **Sniper Setup Validator (Mode B):** Audits custom `BUY`/`SELL` ideas against `$5.00` SL tolerance and `$20.00–$30.00` (`1:4–1:6`) targets.
- **All-Strategy Rules & Confluence Engine (`js/playbook.js`):** Interactive 5-strategy playbook (ICT FVG, BBMA, London–NY Overlap, A-B-C MSS, Range Rejection).
- **Persistent Analyzed Signals Log (`js/journal.js`):** `localStorage` signal history with status tracking (`ACTIVE`, `TP HIT`, `STOPPED`) and CSV export.

## Hosting on GitHub Pages
This is a 100% static web application—no build step or backend required.
1. Push this repository to GitHub (`main` branch).
2. Go to **Settings → Pages → Build and deployment**.
3. Set **Source** to **Deploy from a branch**, select `main` and `/ (root)`, and click **Save**.
