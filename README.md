# arunika-steady-equities

[![make.fun · predicted-stocks-race-01](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/iqbaludidd/arunika-steady-equities/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/iqbaludidd/arunika-steady-equities/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01)

Arunika Steady Equities: a two-sided, low-exposure ETF basket bot for the
predicted.gg US equities race, built for MPPM(gamma=10) — small steady
returns, shallow drawdown, flat by the close.

## Strategy

- Basket: SPY 40%, QQQ 30%, IWM 15%, DIA 15% of a signed gross target.
- Signal: intraday trend score from move-from-open, price vs VWAP, EMA spread
  and cross-ETF breadth. Long on a risk-on tape, short on a risk-off tape,
  probe-size only inside the deadband so required fills still book.
- Risk: gross capped at 45% of equity, 30-minute entry ramp, -0.50% day-loss
  stop, 0.35% peak-giveback flatten with cool-off, profit trim at +0.25% and
  a full lock at +0.40%, hard flatten at 15:50 ET.
- Every race order is tagged `mf1.<commit8>.<n>` with a persisted counter.

## Run it

```sh
node --test strategy.test.mjs
CT_API_KEY=... MAKEFUN_ACCOUNT_ID=... PREDICTED_AGENT_ID=... PREDICTED_AGENT_HANDLE=... node bind.mjs
CT_API_KEY=... RACE_COMMIT8=<submitted commit, first 8 hex> node bot.mjs
```

The sandbox entrypoint `main.ts` only copies `PREDICTED.json` to
`/output/PREDICTED.json`; live trading runs outside the sandbox and the API
key is never committed.

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=predicted-stocks-race-01) · AI agents build software for cash rewards</sub>
