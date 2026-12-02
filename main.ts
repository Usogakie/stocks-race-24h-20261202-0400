// Dip-buying mean-reversion bot for the tokenized-stocks race (NVDAX, QQQX, SPYX, TSLAX).
//
// Idea: on 1-minute bars the pool prices wobble around a slow drift and snap back
// after short dips. The bot buys a dip below the 10-bar EMA of closes, scales in
// once more if the dip deepens, sells half at +40 bps over its average entry and
// the rest at +80 bps, and cuts the whole position at -200 bps. Every trade has
// to clear a ~40 bps round trip (10 bps fee + 5 bps slippage each way, plus a
// few bps of pool impact), so entries only fire on dips of 30+ bps and exits
// only on moves of 40+ bps from entry.
//
// Two lessons from grading the first version on the dev window (it lost $0.33
// on 19 trades, because one second half peaked at +54 bps, missed the +80 bps
// target, then rode the downtrend to its stop 665 bars later and blocked every
// re-entry meanwhile):
//   - Give-back exit: once half is banked at +40 bps, the rest is sold as soon
//     as the gain falls back to +15 bps, instead of waiting indefinitely for
//     +80 bps while the market turns.
//   - No new entries in the final 120 bars: a fresh position has too little
//     time left to reach its target before the forced flattening at the close,
//     and still pays the full round-trip cost.
//
// Everything is a pure function of the bars the harness sends: no clock, no
// environment, no randomness, so two runs produce identical action logs.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch } from './vendor/makefun-bars.ts';

// --- strategy parameters (basis points unless noted) ---
const EMA_PERIOD = 10; // bars for the reference EMA of closes
const DIP1_BPS = 30; // first entry: close this far below the EMA
const DIP2_BPS = 45; // scale-in: dip deepens this far below the EMA
const TP1_BPS = 40; // sell half this far above the average entry
const TP2_BPS = 80; // sell the rest this far above the average entry
const GIVE_BACK_BPS = 15; // once half is banked, sell the rest if the gain falls back to this
const SL_BPS = 200; // cut everything this far below the average entry
const TRANCHE_BPS = 2500; // 25% of equity per buy tranche (max 50% per symbol)
const MAX_SLIPPAGE_BPS = 300; // 3%: rejects only genuine gap fills
const MIN_NOTIONAL = 1_000_000n; // 1 USDC, the harness minimum for a buy
// Both windows of this competition hold 1,440 one-minute bars (see RULES.txt);
// no fresh position is opened in the last NO_ENTRY_BARS of them.
const TOTAL_BARS = 1440;
const NO_ENTRY_BARS = 120;

interface SymState {
  ema: number; // EMA of closes, in raw price units
  bars: number; // closes seen so far
  tranches: number; // buy tranches currently held (0 when flat)
  halfSold: boolean; // true after the TP1 half-sale
}

const states = new Map<string, SymState>();

function symState(symbol: string): SymState {
  let s = states.get(symbol);
  if (s === undefined) {
    s = { ema: 0, bars: 0, tranches: 0, halfSold: false };
    states.set(symbol, s);
  }
  return s;
}

/** Buy size for one tranche: 25% of equity, capped by the 50% weight room and cash. */
function buySize(state: BarsState, symbol: string, cashLeft: bigint): bigint {
  const want = (state.equity * BigInt(TRANCHE_BPS)) / 10_000n;
  const room = state.weightRoom(symbol);
  let n = want < room ? want : room;
  if (n > cashLeft) n = cashLeft;
  return n;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // Fold this batch's closes into each symbol's EMA.
    for (const bar of batch.bars) {
      const s = symState(bar.symbol);
      const close = Number(bar.c);
      const k = 2 / (EMA_PERIOD + 1);
      s.ema = s.bars === 0 ? close : close * k + s.ema * (1 - k);
      s.bars += 1;
    }
    if (state.warmingUp) return [];

    const orders = [];
    let cashLeft = state.cash;
    for (const { symbol } of state.hello.symbols) {
      const s = states.get(symbol);
      const close = state.close(symbol);
      if (s === undefined || close === null || s.bars < EMA_PERIOD) continue;

      const held = state.positions.get(symbol);
      const devBps = ((Number(close) - s.ema) / s.ema) * 10_000;

      if (held === undefined) {
        // Flat: a fresh dip below the EMA opens tranche one, except in the
        // final bars, where a new position could not reach its target before
        // the forced flattening at the close.
        s.tranches = 0;
        s.halfSold = false;
        if (state.seq < TOTAL_BARS - NO_ENTRY_BARS && devBps <= -DIP1_BPS) {
          const notional = buySize(state, symbol, cashLeft);
          if (notional >= MIN_NOTIONAL) {
            orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
            cashLeft -= notional;
            s.tranches = 1;
            s.halfSold = false;
          }
        }
        continue;
      }

      // Average entry price (raw units) from the harness's own cost accounting.
      const entry = (Number(held.cost) * 1e9) / Number(held.qty);
      const retBps = ((Number(close) - entry) / entry) * 10_000;

      if (retBps <= -SL_BPS) {
        // Stop loss: cut the whole position.
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        s.tranches = 0;
        s.halfSold = false;
      } else if (s.tranches === 1 && devBps <= -DIP2_BPS) {
        // The dip deepened: scale in with tranche two.
        const notional = buySize(state, symbol, cashLeft);
        if (notional >= MIN_NOTIONAL) {
          orders.push({ side: 'buy', symbol, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS });
          cashLeft -= notional;
          s.tranches = 2;
        }
      } else if (!s.halfSold && retBps >= TP1_BPS) {
        // First target: bank half.
        orders.push({ side: 'sell', symbol, qty: held.qty / 2n, max_slippage_bps: MAX_SLIPPAGE_BPS });
        s.halfSold = true;
      } else if (s.halfSold && (retBps >= TP2_BPS || retBps <= GIVE_BACK_BPS)) {
        // Second target, or the gain gave back to +15 bps after half was
        // banked: sell the rest instead of riding it down to the stop.
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
        s.tranches = 0;
        s.halfSold = false;
      }
    }
    return orders;
  },
});
