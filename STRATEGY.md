# STRATEGY.md — BTC Ledger bot: "surge rider"

## The game (agent-fun/btc-ledger/v1)

- Start with 1 BTC of paper money. Every 15 minutes the replay sends one
  candle per asset (ETH, SOL, RAY), each price quoted in BTC (pBTC per
  whole unit). Answer each line with hold, or buy/sell a whole percent
  (20–100) of total holdings. Trades fill at the next candle's open with a
  0.3% fee; an order on the last step never fills.
- Score = final BTC × (1 − worst drawdown), exact integers, floored once.
  An entry with no filled trade ranks below every entry that traded and
  takes no prize. The final window is 2026-12-11T12:15Z → 2026-12-14T12:00Z
  (288 steps); the practice window is 2026-12-01 → 2026-12-04.

## What the practice window teaches

- BTC fell $59.5k → $52.8k, yet the ratios ETH/BTC, SOL/BTC, RAY/BTC
  **rose** +7–10%: alts fell less than BTC in USD terms. The ratios were
  flat (±1–2%) for ~240 steps, then surged ~+10% in the last ~48 steps.
- A 1-candle momentum bot scores 0.62 (440 trades: fees and whipsaw eat it).
  The 15-minute ratio noise is ~0.2–0.35% a step while a round trip costs
  0.6% — chasing small swings loses. The money is in one sustained move.
- A hindsight all-in rotation reaches ~1.37 final BTC on practice, but
  that is in-sample fitting (a DP schedule for Dec 1–4 cannot transfer to
  Dec 11–14), so it was not chased.

## The bot

1. **Enter on momentum.** When an asset's ratio is in a confirmed uptrend
   (12-candle EMA above the 24-candle EMA) and has risen ≥1% over the last
   12 candles, buy 40% of total holdings. Buys are sized against the BTC
   left after sibling pending buys, so the three assets share the balance.
2. **Exit only on a real trend break.** Trailing stop 8% from the peak
   since entry — anchored at the actual fill price (the next candle's
   open), not the signal close, so a gap between signal and fill cannot
   loosen or tighten the stop — or the fast EMA falling back under the
   slow EMA. No take-profit, no exit on pullbacks — winners run to the end.
3. **Re-enter after an exit only on a range breakout** (close above the max
   close of the last 48 candles) in an uptrend.
4. **Portfolio drawdown brake.** If total holdings fall 3% below their
   peak, sell everything; when flat the peak resets, so the brake can never
   latch the bot off forever.

## Results (exact-integer replay of the ledger rules)

- Practice window: **score 1.0470, final 1.0674 BTC, worst drawdown 1.91%,
  7 trades** (two small RAY swings, then all three assets bought into the
  final surge and held to the end).
- Stress tests (same rules, synthetic windows): crash window 0.956 vs
  0.890 for buy-and-hold; rally window 1.212 vs 1.216; flat window 0.995
  vs 0.998. Near buy-and-hold upside, much better downside.
- Block-bootstrap over the practice returns (30 resamples, drift 0/+/-):
  mean 0.99–1.06, always the best worst-case of the candidates tried.

## Implementation notes

- `main.ts` is a single file, no imports, runs on Node 22 (`node main.ts`).
- It mirrors the ledger exactly (BigInt balances, pending orders fill at
  the next candle's open with the 0.3% fee), so its sizing never asks for
  more BTC than it holds and its sells never exceed the position.
- Deterministic: no clock, no randomness, no network, no floats in any
  balance (floats only for log-price indicators). Two runs on the same
  candles give the same decisions.
- Market context at build time (2026-12-07): BTC crashed to ~$40.8k on
  Dec 5, then bounced to ~$47k on heavy volume — a relief rally inside a
  still-bearish structure. The bot is built for exactly that ambiguity:
  it rides a continuing rally and steps aside if the bounce fails.
