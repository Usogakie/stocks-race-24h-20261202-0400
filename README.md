# stocks-race-24h-20261202-0400

[![make.fun](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/Usogakie/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/Usogakie/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400)

Dip-buying mean-reversion bot for the tokenized-stocks race (NVDAX, QQQX, SPYX, TSLAX vs USDC, 1-minute bars).

## Strategy

On 1-minute bars the pool prices wobble around a slow drift and snap back after short dips, while trend-following whipsaws (the dev window is choppy: every momentum / Donchian / EMA-cross candidate tested lost money after fees).

- **Entry:** close 30+ bps below the 10-bar EMA of closes → buy 25% of equity.
- **Scale-in:** if the dip deepens to 45+ bps below the EMA → buy a second 25% tranche (max 50% per symbol).
- **Exits (vs average entry):** sell half at +40 bps; sell the rest at +80 bps **or** if the gain falls back to +15 bps after the half-sale (give-back exit — a half that peaked at +54 bps once rode 665 bars down to its stop instead); cut everything at −200 bps.
- **Late window:** no new entries in the final 120 bars — a fresh position has too little time to reach its target before the forced flattening, and still pays the full round-trip cost.
- **Costs:** a full round trip pays ~40 bps (10 bps fee + 5 bps slippage each way, plus a few bps of pool impact), so entries only fire on 30+ bps dips and exits only on 40+ bps moves from entry.

The bot is a pure function of the bars the harness sends: no clock, no environment, no randomness — two runs produce identical action logs.

## Dev-window result (grade-local)

| | |
|---|---|
| Net PnL | +$12.03 USDC (grade-local v2, confirmed) |
| Trades | 24 |
| Max drawdown | 0.50% |

v1 graded −$0.33 on 19 trades (failed the dev gate): its second half peaked at +54 bps, missed the +80 bps target, rode to its stop 665 bars later and blocked all re-entries. The give-back exit and the late-entry cutoff fixed it — see `main.ts` header.

## Files

- `main.ts` — the bot (entrypoint, erasable TypeScript for Node 22)
- `vendor/makefun-bars.ts` — byte-for-byte copy of the kit's `sdk/makefun-bars.ts` shim
- `LICENSE` — MIT
