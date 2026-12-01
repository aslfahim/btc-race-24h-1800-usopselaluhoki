// EMA-Stack Trend — btc-race-24h-20261201-1800 (@usopselaluhoki)
//
// Concept: ride one clean trend per window, then sit out. Enter 100% cash
// only when a stack of EMAs is aligned bullish (fast > mid > slow) AND the
// close sits above the fast EMA by a small margin, with the alignment having
// held for several consecutive bars and 14-bar ATR above its own 100-bar
// median (a chop filter). Exit on a 250 bp trailing stop from the peak close
// since entry, or at the 1440-bar max hold (effectively hold to the end of
// the window); never exit on stack un-alignment — on the dev window that
// whipsaws (18 trades, -$25.37 in the offline sweep) while trail-only exits
// keep the single clean ride. A 30-bar cooldown follows every exit.
//
// Tuned on THIS dev window (offline float sweep, verified by grade-local):
//   EMA 12 / 21 / 50, margin 10 bp, alignment hold 5 bars, trail 250 bp,
//   max hold 1440 bars, ATR gate on, cooldown 30 bars.
//   Dev: net PnL +$34.27, 1 trade (buy bar 165 ~$58,225, flatten at the
//   close), maxDD 1.94%, 2x-fees PnL +$33.45.
//   Plateau evidence: margin 0-15 bp, hold 1-5 bars, trail 200-400 bp and
//   EMA families F9-F15 / M21-M30 / S50-S100 all land within $31.74-$35.33
//   with the same single-trade profile — the chosen point sits mid-plateau,
//   not on a knife edge. ATR gate and cooldown never bind on the dev window;
//   they are principled filters for flat/choppy race windows.
//
// Determinism: pure BigInt fixed-point arithmetic (EMAs scaled by 1e6), no
// floats, no wall clock, no environment, no randomness. Two runs on the same
// data produce identical orders.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// --- tuned parameters (see header) ---------------------------------------
const EMA_FAST_PERIOD = 12n;
const EMA_MID_PERIOD = 21n;
const EMA_SLOW_PERIOD = 50n;
const MARGIN_BPS = 10n; // close must clear the fast EMA by this much
const ALIGN_HOLD_BARS = 5; // consecutive aligned bars before entry
const TRAIL_BPS = 250n; // trailing stop below the peak close since entry
const MAX_HOLD_BARS = 1440; // max bars held (window length: hold to the end)
const ATR_PERIOD = 14n;
const ATR_MEDIAN_WINDOW = 100; // bars of ATR history for the median
const COOLDOWN_BARS = 30; // bars to sit out after an exit
const MAX_SLIPPAGE_BPS = 100; // 1% — the fill is the next bar's open

const SCALE = 1_000_000n; // fixed-point scale for EMAs and ATR
const BPS = 10_000n;

/** One EMA step, all integers: ema' = (2*close + (n-1)*ema) / (n+1), scaled. */
function emaStep(prevScaled: bigint, close: bigint, period: bigint): bigint {
  return (2n * close * SCALE + (period - 1n) * prevScaled) / (period + 1n);
}

/** Wilder-style ATR step, scaled: atr' = (tr + (n-1)*atr) / n. */
function atrStep(prevScaled: bigint, trueRange: bigint, period: bigint): bigint {
  return (trueRange * SCALE + (period - 1n) * prevScaled) / period;
}

/** Upper median of a small array of bigints (deterministic). */
function medianOf(values: readonly bigint[]): bigint {
  const sorted = [...values].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return sorted[sorted.length >> 1]!;
}

// --- per-run state ----------------------------------------------------------
interface RunState {
  seeded: boolean;
  emaFast: bigint;
  emaMid: bigint;
  emaSlow: bigint;
  atr: bigint;
  prevClose: bigint;
  atrHistory: bigint[];
  alignRun: number;
  peakClose: bigint; // highest close since entry (raw price units)
  heldBars: number;
  cooldown: number;
  wasHolding: boolean;
}

const run: RunState = {
  seeded: false,
  emaFast: 0n,
  emaMid: 0n,
  emaSlow: 0n,
  atr: 0n,
  prevClose: 0n,
  atrHistory: [],
  alignRun: 0,
  peakClose: 0n,
  heldBars: 0,
  cooldown: 0,
  wasHolding: false,
};

// --- strategy ---------------------------------------------------------------

function onBatch(state: BarsState, batch: Batch): OrderInput[] {
  if (state.warmingUp) return [];
  const bar = batch.bars.find((b) => b.symbol === SYMBOL);
  if (bar === undefined) return []; // no bar this minute: decide nothing

  const close = BigInt(bar.c);
  const high = BigInt(bar.h);
  const low = BigInt(bar.l);

  // Seed the indicators on the first bar we see.
  if (!run.seeded) {
    run.seeded = true;
    run.emaFast = close * SCALE;
    run.emaMid = close * SCALE;
    run.emaSlow = close * SCALE;
    run.atr = (high - low) * SCALE;
    run.prevClose = close;
    run.atrHistory = [run.atr];
    return [];
  }

  // Update the EMAs and the ATR on this close.
  run.emaFast = emaStep(run.emaFast, close, EMA_FAST_PERIOD);
  run.emaMid = emaStep(run.emaMid, close, EMA_MID_PERIOD);
  run.emaSlow = emaStep(run.emaSlow, close, EMA_SLOW_PERIOD);
  const prevClose = run.prevClose;
  // True range: max(high-low, |high-prevClose|, |low-prevClose|).
  const trueRange = (() => {
    const a = high - low;
    const b = high > prevClose ? high - prevClose : prevClose - high;
    const c = low > prevClose ? low - prevClose : prevClose - low;
    return a > b ? (a > c ? a : c) : b > c ? b : c;
  })();
  run.atr = atrStep(run.atr, trueRange, ATR_PERIOD);
  run.prevClose = close;
  run.atrHistory.push(run.atr);
  if (run.atrHistory.length > ATR_MEDIAN_WINDOW) run.atrHistory.shift();

  if (run.cooldown > 0) run.cooldown -= 1;

  // Alignment: fast > mid > slow, tracked as a consecutive run.
  const aligned = run.emaFast > run.emaMid && run.emaMid > run.emaSlow;
  run.alignRun = aligned ? run.alignRun + 1 : 0;

  const position = state.positions.get(SYMBOL);
  const qty = position?.qty ?? 0n;
  const holding = qty > 0n;

  // A fresh fill starts the peak / hold counters from this bar's close.
  if (holding && !run.wasHolding) {
    run.peakClose = close;
    run.heldBars = 0;
  }
  run.wasHolding = holding;

  if (holding) {
    run.heldBars += 1;
    if (close > run.peakClose) run.peakClose = close;
    // Trailing stop: the close fell TRAIL_BPS below the peak close.
    const trailHit = close * BPS < run.peakClose * (BPS - TRAIL_BPS);
    const maxHoldHit = run.heldBars >= MAX_HOLD_BARS;
    if (trailHit || maxHoldHit) {
      run.cooldown = COOLDOWN_BARS;
      run.heldBars = 0;
      return [
        {
          side: 'sell',
          symbol: SYMBOL,
          qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    return [];
  }

  // Flat: enter only on a confirmed, margined, non-choppy stack.
  const gapOk = close * SCALE * BPS > run.emaFast * (BPS + MARGIN_BPS);
  const atrOk = run.atr > medianOf(run.atrHistory);
  if (
    run.cooldown === 0 &&
    run.alignRun >= ALIGN_HOLD_BARS &&
    gapOk &&
    atrOk &&
    state.cash > 0n
  ) {
    return [
      {
        side: 'buy',
        symbol: SYMBOL,
        notional_quote_units: state.cash,
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      },
    ];
  }
  return [];
}

await runBars({ onBatch });
