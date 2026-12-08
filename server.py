"""
Local static server + Spot XAU/USD & OHLC API on port 8765.
- GET /api/spot   : Live Spot XAU/USD from Swissquote BBO (fallback: gold-api.com)
- GET /api/klines : Native Spot XAU/USD from Twelve Data if TWELVEDATA_API_KEY is set
                    (or ?apikey=...), otherwise real GC=F aligned to live Swissquote Spot.
"""

from __future__ import annotations

import json
import math
import os
import threading
import time
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent
DATA_DIR = ROOT_DIR / "data"
TV_ALERTS_FILE = DATA_DIR / "tv_alerts.json"
TV_WEBHOOK_SECRET = os.environ.get("TV_WEBHOOK_SECRET", "MY_SECRET_KEY")
TV_LOCK = threading.Lock()

TV_TF_MAP = {
    "15": "15M",
    "15m": "15M",
    "15M": "15M",
    "60": "1H",
    "1h": "1H",
    "1H": "1H",
    "240": "4H",
    "4h": "4H",
    "4H": "4H",
    "D": "1D",
    "1d": "1D",
    "1D": "1D",
}


def load_tv_alerts() -> dict:
    if TV_ALERTS_FILE.exists():
        try:
            data = json.loads(TV_ALERTS_FILE.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return {
                    "latest": data.get("latest"),
                    "byTimeframe": data.get("byTimeframe") or {},
                    "history": data.get("history") or [],
                }
        except Exception:
            pass
    return {"latest": None, "byTimeframe": {}, "history": []}


def save_tv_alerts(state: dict) -> None:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    TV_ALERTS_FILE.write_text(json.dumps(state, indent=2), encoding="utf-8")


TV_ALERTS_STATE = load_tv_alerts()

INTERVAL_CFG = {
    "15m": ("15m", "1mo", 15 * 60 * 1000, "15min", "M15"),
    "1h": ("1h", "3mo", 60 * 60 * 1000, "1h", "H1"),
    "4h": ("1h", "6mo", 4 * 60 * 60 * 1000, "4h", "H4"),
    "1d": ("1d", "2y", 24 * 60 * 60 * 1000, "1day", "D"),
}


def is_weekend_closed_utc(ts_ms: int) -> bool:
    """True during Forex/Gold weekend market closure (Fri 22:00 UTC -> Sun 23:00 UTC)."""
    dt = datetime.fromtimestamp(ts_ms / 1000.0, tz=timezone.utc)
    wd = dt.weekday()
    h = dt.hour
    if wd == 4 and h >= 22:
        return True
    if wd == 5:
        return True
    if wd == 6 and h < 23:
        return True
    return False


def fetch_spot_xauusd() -> dict:
    """Fetch true Spot XAU/USD quote from OANDA (if configured), Swissquote BBO, or gold-api."""
    oanda_key = os.environ.get("OANDA_API_KEY", "").strip()
    if oanda_key:
        try:
            oanda_url = os.environ.get("OANDA_API_URL", "https://api-fxpractice.oanda.com").strip().rstrip("/")
            req = urllib.request.Request(
                f"{oanda_url}/v3/instruments/XAU_USD/candles?granularity=M1&count=1&price=M",
                headers={"Authorization": f"Bearer {oanda_key}", "User-Agent": "Mozilla/5.0"},
            )
            with urllib.request.urlopen(req, timeout=5) as resp:
                d = json.loads(resp.read().decode("utf-8"))
            candles = d.get("candles") or []
            if candles:
                mid = float(candles[-1]["mid"]["c"])
                return {
                    "ok": True,
                    "symbol": "XAU/USD",
                    "bid": round(mid, 2),
                    "ask": round(mid, 2),
                    "price": round(mid, 2),
                    "source": "OANDA:XAUUSD Spot",
                }
        except Exception:
            pass

    try:
        url = "https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD"
        req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
        with urllib.request.urlopen(req, timeout=6) as resp:
            data = json.loads(resp.read().decode("utf-8"))
        if isinstance(data, list) and data:
            prices = data[0].get("spreadProfilePrices") or []
            if prices:
                bid = float(prices[0]["bid"])
                ask = float(prices[0]["ask"])
                mid = (bid + ask) / 2.0
                return {
                    "ok": True,
                    "symbol": "XAU/USD",
                    "bid": round(bid, 3),
                    "ask": round(ask, 3),
                    "price": round(mid, 2),
                    "source": "Swissquote Spot XAU/USD",
                }
    except Exception:
        pass

    req = urllib.request.Request("https://api.gold-api.com/price/XAU", headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=6) as resp:
        d = json.loads(resp.read().decode("utf-8"))
    price = float(d["price"])
    return {
        "ok": True,
        "symbol": "XAU/USD",
        "bid": round(price, 2),
        "ask": round(price, 2),
        "price": round(price, 2),
        "source": "gold-api.com Spot XAU/USD",
    }


def fetch_oanda_orderbook(api_key: str, base_url: str = "https://api-fxpractice.oanda.com") -> dict:
    """Fetch real OANDA v20 XAU_USD orderBook & positionBook within ±$25 of spot."""
    headers = {
        "Authorization": f"Bearer {api_key}",
        "User-Agent": "Mozilla/5.0",
    }

    def _get(path: str) -> dict:
        req = urllib.request.Request(f"{base_url.rstrip('/')}{path}", headers=headers)
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))

    ob_raw = _get("/v3/instruments/XAU_USD/orderBook").get("orderBook")
    pb_raw = _get("/v3/instruments/XAU_USD/positionBook").get("positionBook")
    if not isinstance(ob_raw, dict) or not isinstance(pb_raw, dict):
        raise ValueError("Malformed OANDA orderBook/positionBook payload")

    spot_price = float(ob_raw["price"])
    bucket_width = float(ob_raw.get("bucketWidth") or 1.0)

    def _parse_book(book: dict) -> dict:
        raw_buckets = book.get("buckets") or []
        total_long = 0.0
        total_short = 0.0
        filtered = []
        for b in raw_buckets:
            p = float(b["price"])
            lp = float(b["longCountPercent"])
            sp = float(b["shortCountPercent"])
            total_long += lp
            total_short += sp
            if abs(p - spot_price) <= 25.0:
                filtered.append(
                    {
                        "price": p,
                        "longCountPercent": lp,
                        "shortCountPercent": sp,
                    }
                )
        return {
            "time": book.get("time"),
            "price": float(book.get("price") or spot_price),
            "bucketWidth": float(book.get("bucketWidth") or bucket_width),
            "totalLongPct": round(total_long, 4),
            "totalShortPct": round(total_short, 4),
            "buckets": filtered,
        }

    return {
        "ok": True,
        "source": "OANDA LIVE",
        "price": spot_price,
        "bucketWidth": bucket_width,
        "orderBook": _parse_book(ob_raw),
        "positionBook": _parse_book(pb_raw),
    }


def fetch_oanda_xauusd(interval: str, api_key: str, base_url: str = "https://api-fxpractice.oanda.com") -> dict:
    _, _, target_ms, _, oanda_gran = INTERVAL_CFG.get(interval, INTERVAL_CFG["1h"])
    url = f"{base_url.rstrip('/')}/v3/instruments/XAU_USD/candles?granularity={oanda_gran}&count=500&price=M"
    req = urllib.request.Request(
        url,
        headers={
            "Authorization": f"Bearer {api_key}",
            "User-Agent": "Mozilla/5.0",
        },
    )
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    raw_candles = data.get("candles")
    if not isinstance(raw_candles, list) or not raw_candles:
        raise ValueError("Empty OANDA XAU_USD candles response")

    bars = []
    for row in raw_candles:
        mid = row.get("mid") or {}
        if not all(k in mid for k in ("o", "h", "l", "c")):
            continue
        ts_str = row["time"].split(".")[0].rstrip("Z")
        dt = datetime.strptime(ts_str, "%Y-%m-%dT%H:%M:%S").replace(tzinfo=timezone.utc)
        t_ms = int(dt.timestamp() * 1000)
        if interval != "1d" and is_weekend_closed_utc(t_ms):
            continue
        bars.append(
            {
                "time": t_ms,
                "open": float(mid["o"]),
                "high": float(mid["h"]),
                "low": float(mid["l"]),
                "close": float(mid["c"]),
                "volume": float(row.get("volume") or 0.0),
                "closeTime": t_ms + target_ms - 1,
                "buyVolume": 0.0,
                "sellVolume": 0.0,
            }
        )

    return {
        "ok": True,
        "symbol": "XAU/USD",
        "spotPrice": bars[-1]["close"] if bars else None,
        "source": "OANDA:XAUUSD Spot",
        "interval": interval,
        "candles": bars,
    }


def fetch_twelvedata_xauusd(interval: str, api_key: str) -> dict:
    _, _, target_ms, td_interval, _ = INTERVAL_CFG.get(interval, INTERVAL_CFG["1h"])
    url = (
        f"https://api.twelvedata.com/time_series?symbol=XAU/USD"
        f"&interval={td_interval}&outputsize=500&timezone=UTC&apikey={urllib.parse.quote(api_key)}"
    )
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8"))
    if data.get("status") == "error" or not isinstance(data.get("values"), list):
        raise ValueError(data.get("message", "Twelve Data error"))

    bars = []
    for row in reversed(data["values"]):
        dt = datetime.strptime(row["datetime"], "%Y-%m-%d %H:%M:%S" if " " in row["datetime"] else "%Y-%m-%d")
        t_ms = int(dt.replace(tzinfo=timezone.utc).timestamp() * 1000)
        bars.append(
            {
                "time": t_ms,
                "open": float(row["open"]),
                "high": float(row["high"]),
                "low": float(row["low"]),
                "close": float(row["close"]),
                "volume": float(row.get("volume") or 0.0),
                "closeTime": t_ms + target_ms - 1,
                "buyVolume": 0.0,
                "sellVolume": 0.0,
            }
        )
    return {
        "ok": True,
        "symbol": "XAU/USD",
        "source": "Twelve Data Spot XAU/USD",
        "interval": interval,
        "candles": bars,
    }


def fetch_yahoo_gcf_spot_aligned(interval: str) -> dict:
    yf_interval, yf_range, target_ms, _, _ = INTERVAL_CFG.get(interval, INTERVAL_CFG["1h"])
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/GC%3DF?interval={yf_interval}&range={yf_range}"
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=10) as resp:
        data = json.loads(resp.read().decode("utf-8"))

    r = (data.get("chart") or {}).get("result", [None])[0]
    if not r or not isinstance(r.get("timestamp"), list):
        raise ValueError("Empty GC=F chart result")

    q = ((r.get("indicators") or {}).get("quote") or [{}])[0]
    ts_list = r["timestamp"]
    opens = q.get("open", [])
    highs = q.get("high", [])
    lows = q.get("low", [])
    closes = q.get("close", [])
    vols = q.get("volume", [])

    raw_step_ms = 60 * 60 * 1000 if yf_interval == "1h" else target_ms
    bars = []
    for i, ts in enumerate(ts_list):
        o, h, l, c = opens[i], highs[i], lows[i], closes[i]
        v = vols[i] if i < len(vols) and vols[i] is not None else 0.0
        if o is None or h is None or l is None or c is None:
            continue
        if not all(math.isfinite(float(x)) for x in (o, h, l, c)):
            continue
        t_ms = int(ts) * 1000
        if yf_interval != "1d" and is_weekend_closed_utc(t_ms):
            continue
        bars.append(
            {
                "time": t_ms,
                "open": float(o),
                "high": float(h),
                "low": float(l),
                "close": float(c),
                "volume": float(v),
                "closeTime": t_ms + raw_step_ms - 1,
                "buyVolume": float(v) * 0.5,
                "sellVolume": float(v) * 0.5,
            }
        )

    if interval == "4h":
        buckets = {}
        for b in bars:
            bucket_t = (b["time"] // target_ms) * target_ms
            if bucket_t not in buckets:
                buckets[bucket_t] = {
                    "time": bucket_t,
                    "open": b["open"],
                    "high": b["high"],
                    "low": b["low"],
                    "close": b["close"],
                    "volume": b["volume"],
                    "closeTime": bucket_t + target_ms - 1,
                    "buyVolume": b["buyVolume"],
                    "sellVolume": b["sellVolume"],
                }
            else:
                cur = buckets[bucket_t]
                cur["high"] = max(cur["high"], b["high"])
                cur["low"] = min(cur["low"], b["low"])
                cur["close"] = b["close"]
                cur["volume"] += b["volume"]
                cur["buyVolume"] += b["buyVolume"]
                cur["sellVolume"] += b["sellVolume"]
        bars = [buckets[k] for k in sorted(buckets.keys())]

    # Align Futures-to-Spot basis against live Swissquote Spot XAU/USD
    spot = fetch_spot_xauusd()
    spot_price = spot["price"]
    if bars and math.isfinite(spot_price):
        basis = spot_price - bars[-1]["close"]
        for b in bars:
            b["open"] = round(b["open"] + basis, 2)
            b["high"] = round(b["high"] + basis, 2)
            b["low"] = round(b["low"] + basis, 2)
            b["close"] = round(b["close"] + basis, 2)
        bars[-1]["close"] = round(spot_price, 2)
        bars[-1]["high"] = round(max(bars[-1]["high"], spot_price), 2)
        bars[-1]["low"] = round(min(bars[-1]["low"], spot_price), 2)

    return {
        "ok": True,
        "symbol": "XAU/USD",
        "spotPrice": spot_price,
        "source": f"Spot-Aligned GC=F ({spot['source']})",
        "interval": interval,
        "candles": bars,
    }


class TerminalHandler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT_DIR), **kwargs)

    def _send_json(self, status: int, payload: dict):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store, no-cache, must-revalidate, proxy-revalidate")
        self.send_header("Pragma", "no-cache")
        self.send_header("Expires", "0")
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == "/api/spot":
            try:
                self._send_json(200, fetch_spot_xauusd())
            except Exception as exc:
                self._send_json(502, {"ok": False, "error": str(exc)})
            return

        if parsed.path == "/api/xauusd-orderbook":
            qs = urllib.parse.parse_qs(parsed.query)
            oanda_key = (qs.get("oanda_key") or [os.environ.get("OANDA_API_KEY", "")])[0].strip()
            oanda_url = os.environ.get("OANDA_API_URL", "https://api-fxpractice.oanda.com").strip()
            if not oanda_key:
                self._send_json(503, {"ok": False, "error": "OANDA_API_KEY not configured"})
                return
            try:
                self._send_json(200, fetch_oanda_orderbook(oanda_key, oanda_url))
            except Exception as exc:
                self._send_json(502, {"ok": False, "error": "OANDA API error", "detail": str(exc)})
            return

        if parsed.path in ("/api/tv-webhook", "/api/tv-signal"):
            with TV_LOCK:
                self._send_json(200, {"ok": True, **TV_ALERTS_STATE})
            return

        if parsed.path == "/api/klines":
            qs = urllib.parse.parse_qs(parsed.query)
            interval = (qs.get("interval") or ["1h"])[0]
            oanda_key = (qs.get("oanda_key") or [os.environ.get("OANDA_API_KEY", "")])[0].strip()
            oanda_url = os.environ.get("OANDA_API_URL", "https://api-fxpractice.oanda.com").strip()
            api_key = (qs.get("apikey") or [os.environ.get("TWELVEDATA_API_KEY", "")])[0].strip()
            try:
                if oanda_key:
                    payload = fetch_oanda_xauusd(interval, oanda_key, oanda_url)
                elif api_key:
                    payload = fetch_twelvedata_xauusd(interval, api_key)
                else:
                    payload = fetch_yahoo_gcf_spot_aligned(interval)
                self._send_json(200, payload)
            except Exception as exc:
                self._send_json(502, {"ok": False, "error": str(exc), "candles": []})
            return

        super().do_GET()

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path not in ("/api/tv-webhook", "/api/tv-signal"):
            self._send_json(404, {"ok": False, "error": "Not found"})
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length).decode("utf-8")
            body = json.loads(raw) if raw else {}
        except Exception:
            self._send_json(400, {"ok": False, "error": "Invalid JSON payload"})
            return

        secret_val = str(body.get("secret", ""))
        valid_secrets = {TV_WEBHOOK_SECRET, "MY_TV_SECRET", "MY_SECRET_KEY"}
        if secret_val not in valid_secrets:
            self._send_json(401, {"ok": False, "error": "Invalid secret"})
            return

        sig = str(body.get("signal", "")).upper().strip()
        if sig not in ("BUY", "SELL"):
            self._send_json(400, {"ok": False, "error": "signal must be BUY or SELL"})
            return

        def _opt_float(key: str) -> float | None:
            if key not in body or body[key] is None:
                return None
            val = float(body[key])
            if not math.isfinite(val):
                raise ValueError(f"{key} non-finite")
            return round(val, 2)

        try:
            price = float(body["price"])
            if not math.isfinite(price):
                raise ValueError("price non-finite")
            ema20 = _opt_float("ema20")
            ema50 = _opt_float("ema50")
            ema200 = _opt_float("ema200")
            sl = _opt_float("sl")
            tp1 = _opt_float("tp1")
            tp2 = _opt_float("tp2")
            ote705 = _opt_float("ote705")
            buy_pct = _opt_float("buyPct")
            sell_pct = _opt_float("sellPct")
            delta = _opt_float("delta")
        except Exception:
            self._send_json(400, {"ok": False, "error": "Invalid numeric fields in webhook payload"})
            return

        raw_tf = str(body.get("timeframe", "15")).strip()
        tf = TV_TF_MAP.get(raw_tf, raw_tf.upper())
        alert = {
            "symbol": str(body.get("symbol", "XAUUSD")).upper(),
            "timeframe": raw_tf,
            "tf": tf,
            "signal": sig,
            "price": round(price, 2),
            "ema20": ema20,
            "ema50": ema50,
            "ema200": ema200,
            "sl": sl,
            "tp1": tp1,
            "tp2": tp2,
            "ote705": ote705,
            "buyPct": buy_pct,
            "sellPct": sell_pct,
            "delta": delta,
            "receivedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        }

        with TV_LOCK:
            TV_ALERTS_STATE["latest"] = alert
            TV_ALERTS_STATE["byTimeframe"][tf] = alert
            TV_ALERTS_STATE["history"] = [alert] + (TV_ALERTS_STATE["history"] or [])[:19]
            save_tv_alerts(TV_ALERTS_STATE)

        self._send_json(200, {"ok": True, "alert": alert})


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 8765), TerminalHandler)
    print("Serving XAU/USD Terminal + Spot/Klines API on http://127.0.0.1:8765")
    server.serve_forever()
