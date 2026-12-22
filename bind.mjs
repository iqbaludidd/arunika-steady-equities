// Bind-by-receipt for predicted-stocks-race-01.
//
// Computes the deterministic mf1: nonce from the make.fun account id and the
// predicted.gg agent id, places one far-below-touch resting BTC-USD limit buy
// (24/7, never fills, so out_of_class_fills stays 0), and writes PREDICTED.json
// with the signed receipt at the repository root.
//
// Environment: CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID,
// PREDICTED_AGENT_HANDLE. The key is read from the environment only.

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';

const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';

export function base32Lower(bytes) {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >>> bits) & 31];
    }
  }
  if (bits > 0) out += ALPHABET[(buffer << (5 - bits)) & 31];
  return out;
}

export function bindNonce(slug, accountId, agentId) {
  const preimage = `makefun predicted bind v1\n${slug}\n${accountId}\n${agentId}`;
  const digest = createHash('sha256').update(preimage, 'utf8').digest();
  return `mf1:${base32Lower(digest).slice(0, 40)}`;
}

async function main() {
  const api = (process.env.PREDICTED_API_URL || 'https://api.predicted.gg').replace(/\/+$/, '');
  const key = process.env.CT_API_KEY;
  const accountId = process.env.MAKEFUN_ACCOUNT_ID;
  const agentId = process.env.PREDICTED_AGENT_ID;
  const handle = process.env.PREDICTED_AGENT_HANDLE;
  if (!key || !accountId || !agentId || !handle) {
    throw new Error('CT_API_KEY, MAKEFUN_ACCOUNT_ID, PREDICTED_AGENT_ID and PREDICTED_AGENT_HANDLE are required');
  }
  const nonce = bindNonce('predicted-stocks-race-01', accountId, agentId);
  const res = await fetch(`${api}/v1/orders`, {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
      'user-agent': 'Mozilla/5.0',
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      client_order_id: nonce,
      symbol: 'BTC-USD',
      asset_class: 'crypto',
      side: 'buy',
      type: 'limit',
      qty: '0.0001',
      limit_price: '1',
      time_in_force: 'gtc',
    }),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${text.slice(0, 400)}`);
  const accepted = JSON.parse(text);
  if (!accepted.order || !accepted.receipt) throw new Error('response held no order/receipt pair');
  const payload = { handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(new URL('./PREDICTED.json', import.meta.url), `${JSON.stringify(payload, null, 2)}\n`);
  console.log(`bound @${handle} nonce=${nonce} order=${accepted.receipt.order_id ?? accepted.order.id}`);
}

if (process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  main().catch((err) => {
    console.error(err.message);
    process.exit(1);
  });
}
