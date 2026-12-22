import assert from 'node:assert/strict';
import test from 'node:test';
import { LIMITS, planOrders, summariseBars, targetGross, trendScore } from './strategy.mjs';
import { bindNonce } from './bind.mjs';

function barsFrom(closes) {
  return closes.map((c, i) => ({ t: i * 60, o: c, h: c * 1.0005, l: c * 0.9995, c, v: 1000 }));
}

test('bind nonce has the mf1 shape and is deterministic', () => {
  const a = bindNonce('predicted-stocks-race-01', 'acct-1', 'agt_1');
  assert.match(a, /^mf1:[a-z2-7]{40}$/);
  assert.equal(a, bindNonce('predicted-stocks-race-01', 'acct-1', 'agt_1'));
  assert.notEqual(a, bindNonce('predicted-stocks-race-01', 'acct-1', 'agt_2'));
});

test('rising tape scores positive, falling tape negative', () => {
  const up = new Map();
  const down = new Map();
  for (const symbol of ['SPY', 'QQQ', 'IWM', 'DIA']) {
    up.set(symbol, summariseBars(barsFrom(Array.from({ length: 40 }, (_, i) => 100 + i * 0.03)), 99.5));
    down.set(symbol, summariseBars(barsFrom(Array.from({ length: 40 }, (_, i) => 101.2 - i * 0.03)), 101.5));
  }
  assert.ok(trendScore(up) > 0.5, `up score ${trendScore(up)}`);
  assert.ok(trendScore(down) < -0.5, `down score ${trendScore(down)}`);
});

test('target gross respects clock, deadband and risk stops', () => {
  const midday = 12 * 60;
  assert.equal(targetGross(0.9, 8 * 60, 0), 0); // before the open
  assert.equal(targetGross(0.9, 15 * 60 + 55, 0), 0); // flatten window
  assert.ok(Math.abs(targetGross(0.05, midday, 0)) <= LIMITS.probeGrossFrac + 1e-9);
  assert.ok(targetGross(1, midday, 0) <= LIMITS.maxGrossFrac);
  assert.ok(targetGross(-1, midday, 0) >= -LIMITS.maxGrossFrac);
  assert.equal(targetGross(0.9, midday, -0.006), 0); // day-loss stop
  assert.equal(targetGross(0.9, midday, 0.005), 0); // profit lock
  assert.ok(targetGross(0.9, midday, 0.003) < targetGross(0.9, midday, 0)); // profit trim
});

test('planOrders sizes the basket and always lets exits through', () => {
  const prices = new Map([['SPY', 700], ['QQQ', 650], ['IWM', 260], ['DIA', 490]]);
  const entry = planOrders({ equity: 100000, grossFrac: 0.4, positions: new Map(), prices });
  assert.equal(entry.length, 4);
  const spy = entry.find((o) => o.symbol === 'SPY');
  assert.ok(Math.abs(spy.deltaUsd - 16000) < 1);

  const held = new Map([['SPY', 16000], ['QQQ', 12000], ['IWM', 6000], ['DIA', 6000]]);
  const exit = planOrders({ equity: 100000, grossFrac: 0, positions: held, prices, flatten: true });
  assert.equal(exit.length, 4);
  assert.ok(exit.every((o) => o.deltaUsd < 0));

  const tiny = planOrders({ equity: 100000, grossFrac: 0.001, positions: new Map(), prices });
  assert.equal(tiny.length, 0); // below minimum order size
});
