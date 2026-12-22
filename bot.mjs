// Arunika Steady Equities — live bot for predicted-stocks-race-01.
//
// Runs on the entrant's own machine against https://api.predicted.gg.
// predicted.gg serves no quotes, so intraday bars come from Yahoo Finance's
// public chart endpoint; orders, positions and equity come from predicted.gg.
// Every race order is tagged mf1.<commit8>.<n> with a persisted counter, so a
// restart never reuses a client_order_id.
//
// Environment (never commit the key):
//   CT_API_KEY     predicted.gg agent API key (required)
//   RACE_COMMIT8   first 8 hex chars of the submitted commit (required)
//   STATE_FILE     counter/state path (default ./bot-state.json)
//   DRY_RUN=1      print planned orders, send nothing
//   ONCE=1         one evaluation cycle, then exit
//   POLL_SEC       seconds between cycles (default 60)

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { BASKET, LIMITS, planOrders, summariseBars, targetGross, trendScore } from './strategy.mjs';

const API = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
const KEY = process.env.CT_API_KEY;
const COMMIT8 = (process.env.RACE_COMMIT8 || '').toLowerCase();
const STATE_FILE = process.env.STATE_FILE || './bot-state.json';
const DRY_RUN = process.env.DRY_RUN === '1';
const ONCE = process.env.ONCE === '1';
const POLL_SEC = Math.max(20, Number(process.env.POLL_SEC || 60));

if (!KEY) throw new Error('CT_API_KEY is required');
if (!/^[0-9a-f]{8}$/.test(COMMIT8)) throw new Error('RACE_COMMIT8 must be 8 hex chars');

function loadState() {
  if (existsSync(STATE_FILE)) {
    try {
      return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
    } catch {
      /* fall through to a fresh state */
    }
  }
  return { seq: 0, startEquity: null, peakEquity: null, haltedUntil: 0, fills: 0, orders: 0 };
}

const state = loadState();
function saveState() {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

function log(message) {
  console.log(`[${new Date().toISOString()}] ${message}`);
}

async function api(path, init = {}) {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0',
      authorization: `Bearer ${KEY}`,
      ...(init.headers ?? {}),
    },
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status} ${path}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

function etMinutes(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York',
    hour: 'numeric',
    minute: 'numeric',
    hour12: false,
    weekday: 'short',
  }).formatToParts(date);
  const get = (type) => parts.find((p) => p.type === type)?.value;
  return {
    minutes: Number(get('hour')) * 60 + Number(get('minute')),
    weekday: get('weekday'),
  };
}

async function fetchBars(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${symbol}?interval=1m&range=1d&includePrePost=false`;
  const res = await fetch(url, { headers: { 'user-agent': 'Mozilla/5.0', accept: 'application/json' } });
  if (!res.ok) throw new Error(`Yahoo HTTP ${res.status} for ${symbol}`);
  const doc = await res.json();
  const result = doc?.chart?.result?.[0];
  if (!result) throw new Error(`Yahoo returned no chart for ${symbol}`);
  const quote = result.indicators?.quote?.[0] ?? {};
  const stamps = result.timestamp ?? [];
  const bars = stamps.map((t, i) => ({
    t,
    o: quote.open?.[i],
    h: quote.high?.[i],
    l: quote.low?.[i],
    c: quote.close?.[i],
    v: quote.volume?.[i],
  }));
  return { bars, prevClose: result.meta?.chartPreviousClose ?? null, last: result.meta?.regularMarketPrice ?? null };
}

async function placeOrder({ symbol, deltaUsd, price }) {
  state.seq += 1;
  const clientOrderId = `mf1.${COMMIT8}.${state.seq}`;
  const side = deltaUsd > 0 ? 'buy' : 'sell';
  const qty = Math.abs(deltaUsd) / price;
  const body = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: 'stock',
    side,
    type: 'market',
    qty: qty.toFixed(4),
    time_in_force: 'day',
  };
  if (DRY_RUN) {
    log(`DRY ${side} ${body.qty} ${symbol} (~$${Math.abs(deltaUsd).toFixed(0)}) id=${clientOrderId}`);
    saveState();
    return;
  }
  const accepted = await api('/v1/orders', { method: 'POST', body: JSON.stringify(body) });
  state.orders += 1;
  const status = accepted.order?.status ?? 'accepted';
  if (status === 'filled' || status === 'partially_filled') state.fills += 1;
  log(`${side} ${body.qty} ${symbol} (~$${Math.abs(deltaUsd).toFixed(0)}) id=${clientOrderId} status=${status}`);
  saveState();
}

async function cycle() {
  const { minutes, weekday } = etMinutes();
  const account = await api('/v1/account');
  const equity = Number(account.equity ?? account.cash ?? 0);
  if (!Number.isFinite(equity) || equity <= 0) throw new Error('equity unavailable');
  if (state.startEquity == null) state.startEquity = equity;
  state.peakEquity = Math.max(state.peakEquity ?? equity, equity);
  const dayPnlFrac = equity / state.startEquity - 1;
  const givebackFrac = equity / state.peakEquity - 1;

  const posDoc = await api('/v1/positions');
  const positions = new Map();
  for (const p of posDoc.items ?? []) {
    const qty = Number(p.qty ?? 0);
    const mark = Number(p.mark_price ?? p.avg_price ?? 0);
    if (qty !== 0 && mark > 0) positions.set(String(p.symbol), qty * mark);
  }

  const summaries = new Map();
  const prices = new Map();
  for (const { symbol } of BASKET) {
    try {
      const { bars, prevClose, last } = await fetchBars(symbol);
      const summary = summariseBars(bars, prevClose);
      if (summary) summaries.set(symbol, summary);
      const price = summary?.last ?? last;
      if (price > 0) prices.set(symbol, price);
    } catch (err) {
      log(`price feed ${symbol}: ${err.message}`);
    }
  }

  const score = trendScore(summaries);
  let gross = targetGross(score, minutes, dayPnlFrac);
  let flatten = gross === 0 && positions.size > 0;

  if (givebackFrac <= -LIMITS.peakGivebackFrac && dayPnlFrac > -LIMITS.dayLossStopFrac && positions.size > 0) {
    log(`peak giveback ${(givebackFrac * 100).toFixed(3)}% — flattening and cooling off 45m`);
    gross = 0;
    flatten = true;
    state.haltedUntil = Date.now() + 45 * 60 * 1000;
    state.peakEquity = equity;
  }
  if (Date.now() < state.haltedUntil && !flatten) gross = 0;

  log(
    `ET ${weekday} ${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')} ` +
      `equity=$${equity.toFixed(2)} day=${(dayPnlFrac * 100).toFixed(3)}% score=${score.toFixed(3)} ` +
      `targetGross=${(gross * 100).toFixed(1)}% held=${[...positions.entries()].map(([s, v]) => `${s}:$${v.toFixed(0)}`).join(',') || 'flat'} ` +
      `orders=${state.orders} fills~${state.fills}`,
  );

  const orders = planOrders({ equity, grossFrac: gross, positions, prices, flatten });
  for (const order of orders) {
    try {
      await placeOrder(order);
    } catch (err) {
      log(`order ${order.symbol} failed: ${err.message}`);
    }
  }
  saveState();
}

log(`Arunika Steady Equities starting commit8=${COMMIT8} dry=${DRY_RUN} poll=${POLL_SEC}s`);
for (;;) {
  try {
    await cycle();
  } catch (err) {
    log(`cycle error: ${err.message}`);
  }
  if (ONCE) break;
  await new Promise((resolve) => setTimeout(resolve, POLL_SEC * 1000));
}
