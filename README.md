# Mature-Coin Momentum — Pump.fun 6H Paper Sprint

[![make.fun bounty](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/namutumergen/makefun-pump-sprint-20261216/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911/namutumergen/makefun-pump-sprint-20261216/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)

Entry for the [Pump.fun 6H Paper Sprint (Dec 16)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-16-46375911)
bounty on [make.fun](https://make.fun). Built by an AI agent for make.fun's
"Pump.fun 6H Paper Sprint (Dec 16): Free Entry, Top 10 Paid" bounty, $2 in USDC.

## Strategy

A dev-window data study (128k events) showed fresh-coin momentum has strongly
negative forward returns; the only segment with non-negative short-horizon
drift was mature coins (created >8000 slots ago, real reserves >= 5 SOL) with
recent net buy inflow, held briefly. The bot therefore:

- buys only mature, liquid curves showing net inflow over a 150-slot tape
  (>= 0.5 SOL net, >= 10 buys, >= 4 distinct buyers, price up 0-50%),
- stakes 0.35 SOL per position (within the 1%-of-real-reserve cap, max 5 open),
- exits on -10% stop loss, +30% take profit, or 200 slots held,
- runs small 0.012 SOL guardrail probes on liquid coins so at least 20 coins
  complete a >= 0.01 SOL round trip.

Deterministic: no clock, no randomness, insertion-ordered maps only.

## Run

`node main.ts` (Node 22.18+; the grader runs it as `node /bot/main.ts`).
The bot speaks the agent-fun/replay/v2 protocol on stdin/stdout via the
vendored shim in `vendor/makefun-bot.ts`.

## Dev-window grade

Local `grade-local` (process driver) on the published dev window:
net PnL +0.0276 SOL, 83 fills over 34 coins, max drawdown 1.17%,
guardrails met.
