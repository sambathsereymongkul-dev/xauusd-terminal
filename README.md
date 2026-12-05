# XAU/USD Institutional Analyst Terminal

A dark-mode XAU/USD (Spot Gold) signal-only analysis dashboard built with HTML, Tailwind CSS, modular vanilla JavaScript, and an optional local Python (FastAPI) backtesting and verification backend.

## Features
- **Live EMA & TradingView Charts (`js/emaChart.js`, `js/app.js`):** Interactive Lightweight Charts candlestick view with SMA-seeded EMA 20 / 50 / 200 overlays, plus TradingView widget fallback.
- **Closed-Candle Quant Engine (`js/quant.js`):** Fetches live `15m`, `1h`, and `4h` `PAXGUSDT` candlesticks (crypto-gold proxy) and live XAU/USD spot reference prices, computing EMA 20/50/200, Bollinger Bands (20, 2), RSI(14), ATR(14), BOS/CHoCH/MSS structure, and Fair Value Gaps strictly on confirmed closed candles.
- **Multi-Timeframe Signal Analyzer (`js/analyzer.js`):** Generates `BUY`, `SELL`, or `WAIT` signals with the validated **1.5× ATR(14) Stop Loss** (minimum `$8.00`) and **2.5R target** (`1:2.5` R:R), fixed fractional lot sizing (`1.00 lot = 100 oz`), and an optional **Strict mode** requiring `Rule score >= 100` (structure-confirmed signals only, experimental).
  - *Note on Rule score:* `Rule score` (`0–100`) is a checklist count of how many strategy rules agree. It is **not** a win probability or accuracy guarantee.
- **Persistent Signals Log (`js/journal.js`):** `localStorage` signal history with status tracking (`ACTIVE`, `TP HIT`, `STOPPED`) and CSV export.
- **Python Backtesting & Verification Engine (`python_engine/`):** Independent FastAPI + Pandas + Backtesting.py engine for candle-by-candle Python vs JS parity verification, Bid/Ask + commission + NY 17:00 rollover swap simulation, Monte Carlo (empirical + zero-edge null), chronological split validation, and MT5/broker CSV import.

## Running Locally (Windows)

```powershell
# 1. Install Python dependencies
python -m pip install -r python_engine\requirements.txt

# 2. Generate verification report on PAXGUSDT + GC=F (or 2-3 years of MT5/broker 1H XAUUSD CSV)
python -m python_engine.main --generate-report --symbol PAXGUSDT --interval 1h
python -m python_engine.main --generate-report --csv data\historical\XAUUSD_H1.csv --interval 1h

# 3. Start Python FastAPI backend (optional, for the Python Verification panel)
python -m uvicorn python_engine.main:app --host 127.0.0.1 --port 8000

# 4. Start static frontend server
python -m http.server 8765
```

> **Data & Regime Note:** MT5/broker CSV exports should contain columns `time, open, high, low, close, volume` (e.g. 2–3 years of 1H `XAUUSD` history). Backtest results should only be trusted when the dataset includes **both rising and falling markets** so regime dependence is tested fairly.

Open `http://localhost:8765/`. If the Python backend is not running, the frontend remains fully functional as a static site and clearly reports that the Python engine is offline.

## Hosting on GitHub Pages
The frontend is 100% static HTML/JS with no build step:
1. Push this repository to GitHub (`main` branch).
2. Go to **Settings → Pages → Build and deployment**.
3. Set **Source** to **Deploy from a branch**, select `main` and `/ (root)`, and click **Save**.
