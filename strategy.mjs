// Arunika Steady Equities — pure strategy math for the predicted.gg stocks race.
//
// The race scores annualized MPPM(gamma=10) over two daily splits, and one of
// those splits is already a flat zero for a fresh agent, so the whole game is
// one NYSE session: finish with a small, steady positive return and a shallow
// drawdown. Gamma=10 punishes variance hard, which argues for three things:
//   1. a diversified, liquid ETF basket instead of single names,
//   2. modest gross exposure (never leveraged, never all-in),
//   3. two-sided trend following, so a down day is traded short instead of
//      being sat through long.
// Everything in this file is deterministic and unit-tested; bot.mjs owns I/O.

export const BASKET = [
  { symbol: 'SPY', weight: 0.4 },
  { symbol: 'QQQ', weight: 0.3 },
  { symbol: 'IWM', weight: 0.15 },
  { symbol: 'DIA', weight: 0.15 },
];

export const LIMITS = {
  maxGrossFrac: 0.45, // hard cap on |exposure| / equity
  probeGrossFrac: 0.06, // small first tranche so fills exist even on a flat day
  deadband: 0.22, // |score| below this means "no trend worth paying for"
  minOrderUsd: 700,
  rebalanceBandFrac: 0.03, // only trade when target moves by >= 3% of equity
  dayLossStopFrac: 0.005, // -0.50% on the day: flatten and stop
  peakGivebackFrac: 0.0035, // give back 0.35% from the equity peak: flatten, cool off
  profitTrimFrac: 0.0025, // +0.25%: halve exposure
  profitLockFrac: 0.004, // +0.40%: flatten and lock the day
};

export function clamp(x, lo, hi) {
  return Math.min(hi, Math.max(lo, x));
}

export function ema(values, period) {
  if (!values.length) return null;
  const k = 2 / (period + 1);
  let out = values[0];
  for (let i = 1; i < values.length; i += 1) out = values[i] * k + out * (1 - k);
  return out;
}

/**
 * Summarise one symbol's intraday bars.
 * bars: [{t, o, h, l, c, v}] in chronological order, regular session only.
 * Returns null when there is not enough tape to judge.
 */
export function summariseBars(bars, prevClose) {
  const clean = bars.filter((b) => Number.isFinite(b.c) && b.c > 0);
  if (clean.length < 6) return null;
  const last = clean[clean.length - 1].c;
  const open = clean[0].o > 0 ? clean[0].o : clean[0].c;
  let pv = 0;
  let vol = 0;
  for (const b of clean) {
    const typical = (b.h + b.l + b.c) / 3;
    const v = Number.isFinite(b.v) && b.v > 0 ? b.v : 0;
    pv += typical * v;
    vol += v;
  }
  const vwap = vol > 0 ? pv / vol : null;
  const closes = clean.map((b) => b.c);
  const fast = ema(closes.slice(-30), 9);
  const slow = ema(closes.slice(-30), 21);
  return {
    last,
    open,
    vwap,
    fromOpen: last / open - 1,
    fromPrevClose: prevClose > 0 ? last / prevClose - 1 : 0,
    vsVwap: vwap ? last / vwap - 1 : 0,
    emaSpread: fast && slow ? fast / slow - 1 : 0,
    bars: clean.length,
  };
}

/**
 * Blend per-symbol summaries into one trend score in [-1, 1].
 * Positive = risk-on tape worth holding long; negative = worth shorting.
 * Each input is scaled by a "full conviction" move so a quiet tape scores
 * near zero and stays inside the deadband.
 */
export function trendScore(summaries) {
  let weighted = 0;
  let weightSum = 0;
  let breadth = 0;
  let counted = 0;
  for (const { symbol, weight } of BASKET) {
    const s = summaries.get(symbol);
    if (!s) continue;
    const parts = [
      clamp(s.fromOpen / 0.004, -1, 1) * 0.4, // +0.40% from the open = full
      clamp(s.vsVwap / 0.0025, -1, 1) * 0.35, // holding above VWAP
      clamp(s.emaSpread / 0.0015, -1, 1) * 0.25, // short trend over long trend
    ];
    weighted += weight * (parts[0] + parts[1] + parts[2]);
    weightSum += weight;
    breadth += s.fromOpen > 0 ? 1 : s.fromOpen < 0 ? -1 : 0;
    counted += 1;
  }
  if (!counted || weightSum === 0) return 0;
  const base = weighted / weightSum;
  const breadthTilt = (breadth / counted) * 0.15;
  return clamp(base + breadthTilt, -1, 1);
}

/**
 * Map a trend score plus session clock to a signed gross target fraction.
 * minutesEt is minutes since midnight America/New_York.
 */
export function targetGross(score, minutesEt, dayPnlFrac) {
  const open = 9 * 60 + 30;
  const lastEntry = 15 * 60 + 30;
  const flattenAt = 15 * 60 + 50;
  if (minutesEt < open || minutesEt >= flattenAt) return 0;
  if (dayPnlFrac <= -LIMITS.dayLossStopFrac) return 0;
  if (dayPnlFrac >= LIMITS.profitLockFrac) return 0;

  let gross;
  if (Math.abs(score) < LIMITS.deadband) {
    // No trend: keep only the probe tranche, pointed the way the tape leans,
    // so the entry still books its required fills without real variance.
    gross = Math.sign(score || 1) * LIMITS.probeGrossFrac;
  } else {
    const conviction = (Math.abs(score) - LIMITS.deadband) / (1 - LIMITS.deadband);
    gross = Math.sign(score) * (LIMITS.probeGrossFrac + conviction * (LIMITS.maxGrossFrac - LIMITS.probeGrossFrac));
  }

  // Ramp in over the first half hour instead of paying the opening spread
  // with full size, and stop adding risk late in the session.
  const ramp = clamp((minutesEt - open) / 30, 0.25, 1);
  gross *= ramp;
  if (minutesEt >= lastEntry) gross = Math.sign(gross) * Math.min(Math.abs(gross), LIMITS.probeGrossFrac);
  if (dayPnlFrac >= LIMITS.profitTrimFrac) gross *= 0.5;
  return clamp(gross, -LIMITS.maxGrossFrac, LIMITS.maxGrossFrac);
}

/**
 * Turn a signed gross target into per-symbol order deltas.
 * positions: Map symbol -> signed dollar value currently held.
 * Returns [{symbol, deltaUsd}] worth sending (band + minimum size applied),
 * largest first. A flatten request bypasses the band so exits always go out.
 */
export function planOrders({ equity, grossFrac, positions, prices, flatten = false }) {
  const orders = [];
  for (const { symbol, weight } of BASKET) {
    const price = prices.get(symbol);
    if (!price || price <= 0) continue;
    const targetUsd = equity * grossFrac * weight;
    const heldUsd = positions.get(symbol) ?? 0;
    const deltaUsd = targetUsd - heldUsd;
    if (Math.abs(deltaUsd) < LIMITS.minOrderUsd) continue;
    if (!flatten && Math.abs(deltaUsd) < equity * LIMITS.rebalanceBandFrac * weight * 2) continue;
    orders.push({ symbol, deltaUsd, price });
  }
  return orders.sort((a, b) => Math.abs(b.deltaUsd) - Math.abs(a.deltaUsd));
}
