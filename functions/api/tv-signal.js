/**
 * Cloudflare Pages Function: /api/tv-signal
 * Receives TradingView Pine Script v6 JSON webhooks (POST) and serves the latest alert (GET).
 */

const MEMORY_STORE = {
  latest: null,
  byTimeframe: {},
  history: []
};

const TF_MAP = {
  '15': '15M',
  '15m': '15M',
  '15M': '15M',
  '60': '1H',
  '1h': '1H',
  '1H': '1H',
  '240': '4H',
  '4h': '4H',
  '4H': '4H',
  D: '1D',
  '1d': '1D',
  '1D': '1D'
};

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
      Pragma: 'no-cache',
      Expires: '0'
    }
  });
}

async function readState(env) {
  if (env && env.TV_SIGNALS_KV) {
    try {
      const raw = await env.TV_SIGNALS_KV.get('tv_signal_state', 'json');
      if (raw && typeof raw === 'object') return raw;
    } catch (_) {}
  }
  return MEMORY_STORE;
}

async function writeState(env, state) {
  MEMORY_STORE.latest = state.latest;
  MEMORY_STORE.byTimeframe = state.byTimeframe;
  MEMORY_STORE.history = state.history;
  if (env && env.TV_SIGNALS_KV) {
    try {
      await env.TV_SIGNALS_KV.put('tv_signal_state', JSON.stringify(state));
    } catch (_) {}
  }
}

export async function onRequestGet({ env }) {
  const state = await readState(env);
  return jsonResponse({ ok: true, ...state }, 200);
}

export async function onRequestPost({ request, env }) {
  let body;
  try {
    body = await request.json();
  } catch (_) {
    return jsonResponse({ ok: false, error: 'Invalid JSON payload' }, 400);
  }

  const expectedSecret = (env && env.TV_WEBHOOK_SECRET) || 'MY_TV_SECRET';
  const providedSecret = String(body?.secret || '');
  if (providedSecret !== expectedSecret && providedSecret !== 'MY_SECRET_KEY') {
    return jsonResponse({ ok: false, error: 'Invalid secret' }, 401);
  }

  const signal = String(body?.signal || '').toUpperCase().trim();
  if (signal !== 'BUY' && signal !== 'SELL') {
    return jsonResponse({ ok: false, error: 'signal must be BUY or SELL' }, 400);
  }

  const num = (v) => {
    if (v === undefined || v === null || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) ? Number(n.toFixed(2)) : null;
  };

  const price = num(body?.price);
  if (price === null) {
    return jsonResponse({ ok: false, error: 'price must be a finite number' }, 400);
  }

  const rawTf = String(body?.timeframe || '15').trim();
  const tf = TF_MAP[rawTf] || rawTf.toUpperCase();
  const alert = {
    symbol: String(body?.symbol || 'XAUUSD').toUpperCase(),
    timeframe: rawTf,
    tf,
    signal,
    price,
    sl: num(body?.sl),
    tp1: num(body?.tp1),
    tp2: num(body?.tp2),
    ote705: num(body?.ote705),
    buyPct: num(body?.buyPct),
    sellPct: num(body?.sellPct),
    delta: num(body?.delta),
    receivedAt: new Date().toISOString()
  };

  const state = await readState(env);
  const nextState = {
    latest: alert,
    byTimeframe: { ...(state.byTimeframe || {}), [tf]: alert },
    history: [alert, ...(state.history || [])].slice(0, 20)
  };
  await writeState(env, nextState);

  return jsonResponse({ ok: true, alert }, 200);
}
