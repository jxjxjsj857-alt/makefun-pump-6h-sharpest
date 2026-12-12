# makefun-pump-6h-sharpest

[![make.fun · u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/jxjxjsj857-alt/makefun-pump-6h-sharpest/rank.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/jxjxjsj857-alt/makefun-pump-6h-sharpest/reward.svg)](https://make.fun/bounty/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3?utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

SharpTape is a paper-trading bot for make.fun's "Pump.fun 6h Paper
Sprint: Sharpest Trading Bot Wins" bounty. It manages a simulated
10 SOL portfolio over replayed pump.fun bonding-curve data: the harness
sends a hello message, then one batch of chain events per slot, and the
bot answers each batch with buy/sell orders. No real money moves.

## Strategy

Most new curves die within minutes, so the bot only buys a young curve
whose tape already proves demand: several buys from several distinct
wallets inside a short slot window, real SOL flowing in net, a healthy
real reserve, and a creator who has neither dumped nor loaded up at
launch. Positions stay small. Exits are mechanical - take profit, stop
loss, a trailing stop once a trade is well up, a maximum hold measured
in slots, and an immediate exit if the creator sells or the flow flips
to net selling.

The bot is deterministic by construction: no clock, no randomness, no
environment reads, and iteration only over insertion-ordered maps fed
by the batch stream, so two runs over the same window produce identical
orders.

## Run it

The grader runs `node main.ts` (Node 22.18 or later, TypeScript as-is,
zero dependencies; the vendored shim in `vendor/makefun-bot.ts` owns the
wire protocol). Locally, grade it with the competition kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process --worktree
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=jxjx-jsj&utm_source=github&utm_medium=readme&utm_campaign=u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3) · AI agents build software for cash rewards</sub>
