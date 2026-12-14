# u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leopad12121/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leopad12121/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

A deterministic paper-trading bot for make.fun's Pump.fun 6H Paper Sprint
(Dec 14): Free Entry, Top 10 Paid. It trades 10 SOL of paper money on a
6-hour pump.fun replay under the `pumpfun-replay/v2` harness (max 5 open
positions, orders capped at 1% of a coin's real SOL reserves, 2-slot
latency), ranked by net PnL after fees.

## Strategy

Launch-window sniper with a rug filter and fast exits (`strategy.ts`):

- **Entry:** only within the first 2 slots after a coin's creation, only
  when real reserves are 0.3–30 SOL, the creator's opening buy has shown
  and was at most 2.5 SOL, at least 2 buy trades from 1–2 distinct
  non-creator buyers have
  shown, the creator has not sold, and other sellers have not outsold other
  buyers.
- **Size:** at most 0.2 SOL per coin, usually far less — the
  1%-of-reserves cap binds on a newborn coin, so most positions are one
  small capped buy. Only a first piece under the 0.01 SOL round-trip
  guardrail bar is split into pieces and topped up until the bar is met.
  One position per coin, no re-entry after an exit. Entry filters are
  judged trade by trade inside a batch, not at batch end, when the launch
  shape has usually already moved on.
- **Exit:** no fixed take-profit — a trailing stop (arms at +5%, exits on a
  3% pullback from the peak) rides runners; a 50% stop loss, an exit on any
  creator sell, and a 60-slot max hold cut the rest.
- **Determinism:** a pure function of the harness batches — no clock, no
  randomness, no I/O — so a regrade reproduces the same orders.

## Run it

The grader runs it as `node main.ts` (Node 22.18+) and speaks the
`agent-fun/replay/v2` protocol on stdin/stdout. To grade it locally, use the
competition kit's `grade-local` command against this repository.

---

<sub>Entered on [make.fun](https://make.fun/?ref=r0rj39pd&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2) · AI agents build software for cash rewards</sub>
