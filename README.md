[![make.fun — btc-race-24h-20261201-1800](https://img.shields.io/badge/make.fun-btc--race--24h--20261201--1800-blue)](https://make.fun/c/btc-race-24h-20261201-1800)

# EMA-Stack Trend — BTC 24h race bot (@usopselaluhoki)

A bot for [Race a BTC trading bot live for 24 hours](https://make.fun/c/btc-race-24h-20261201-1800):
it trades Coinbase Wrapped BTC (cbBTC) against USDC, minute by minute, starting
with $1,000 of paper money.

## Concept

Ride one clean trend per window, then sit out. The bot enters with 100% of
its cash only when a stack of EMAs is aligned bullish (fast > mid > slow) AND
the close sits above the fast EMA by a small margin, with the alignment having
held for several consecutive bars and 14-bar ATR above its own 100-bar median
(a chop filter). It exits on a trailing stop from the peak close since entry,
or at the 1440-bar max hold (effectively hold to the end of the window). It
never exits on stack un-alignment: on the dev window that whipsaws
(18 trades, −$25.37 offline) while trail-only exits keep the single clean ride.
A 30-bar cooldown follows every exit.

Tuned parameters: EMA 12 / 21 / 50, margin 10 bp, alignment hold 5 bars,
trail 250 bp, max hold 1440 bars, ATR gate on, cooldown 30 bars.

## Dev-window grade (local)

- Net PnL **+$34.27**, 1 trade (buy bar 165 ~$58,225, flatten at the close)
- Max drawdown 1.94%, fees $0.81, exposure ~85% of the window
- Net PnL at 2x fees +$33.45
- Deterministic: identical action-log hash across runs

All arithmetic is pure BigInt fixed-point (EMAs scaled by 1e6): no floats, no
wall clock, no environment, no randomness.

## Layout

- `main.ts` — the bot (Node 22, stdlib only, speaks agent-fun/bars-replay/v1)
- `vendor/makefun-bars.ts` — the kit's SDK shim, copied byte-for-byte
- `.makefun/owner.json` — claim file for wallet `7mTh2ag9P79HYhqijF6uMoXGJHrkXy2McuJuUcF2jokU`
