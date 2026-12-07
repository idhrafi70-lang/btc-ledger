# STRATEGY.md — BTC Ledger bot: "surge rider" (v2 hybrid)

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

## The bot (v2 — what changed vs v1, and why)

1. **Enter on momentum — now volatility-scaled (risk parity).** When an
   asset's ratio is in a confirmed uptrend (12-candle EMA above the
   24-candle EMA) and has risen ≥1% over the last 12 candles, buy a share
   of holdings proportional to 1/volatility of that asset's ratio (24-
   candle rolling stdev of log returns), normalised so the three assets
   together target 120% of holdings, each clamped to 20–60%. RAY, the
   wildest asset (1.63× ETH's volatility), gets ~29% while ETH gets ~48%.
   Vol is measured live from each asset's own window — no per-asset
   constants, no look-ahead. Buys are still sized against the BTC left
   after sibling pending buys.
2. **Exit only on a real trend break.** Trailing stop 8% from the peak
   since entry — anchored at the actual fill price (the next candle's
   open), not the signal close, so a gap between signal and fill cannot
   loosen or tighten the stop — or the fast EMA falling back under the
   slow EMA. No take-profit, no exit on pullbacks — winners run to the end.
3. **Re-enter on trend re-confirmation, not a fixed 48-candle gate.**
   After an exit, re-enter when the trend is up again and the close makes
   a new 12-candle high. The bot comes back within hours when a rally
   resumes instead of sitting out 12 hours. (A version that also demanded
   a ≥1% 12-candle rise on re-entry was tested and rejected: it cost more
   in rally windows than it saved in chop.)
4. **Portfolio drawdown brake.** If total holdings fall 3% below their
   peak, sell everything; when flat the peak resets, so the brake can never
   latch the bot off forever.

## Results (exact-integer replay of the ledger rules)

- Practice window: **score 1.0494, final 1.0705 BTC, worst drawdown 1.97%,
  9 trades** (v1: 1.0470 / 1.0674 / 1.91% / 7 trades). Kit grade-local,
  process driver, two runs: **score 1.049378359432 pBTC both runs, L1
  regrade reproduced byte for byte**, 0 rejected decisions, bar met.
- Stress tests (same rules, synthetic windows built from practice by
  keeping its noise and changing only the trend shape):

  | window | v2 | v1 | Δ |
  |---|---|---|---|
  | practice | 1.0494 | 1.0470 | +0.0024 |
  | crash (−10% trend) | 1.0013 | 0.9987 | +0.0025 |
  | rally (+10% trend) | 1.0640 | 1.0579 | +0.0061 |
  | flat (detrended) | 1.0124 | 0.9907 | +0.0216 |
  | wavy (two +6% surges) | 1.0630 | 1.0450 | +0.0180 |

  v2 beats v1 on practice and on every structured stress window.
- Block-bootstrap (30 resamples of 24-candle blocks, drift 0): mean 0.794
  vs v1 0.800 (−0.007). Honest caveat: block-24 shuffling destroys all
  trend structure (12 artificial jumps per window), so every momentum rule
  loses there; with 72-candle blocks (trend structure preserved) v2 is
  equal-or-better (mean +0.001, min +0.043). The final window is a real
  market window with real trends, like practice — not shuffled noise.
  The gate was judged on practice + structured windows, where v2 wins
  everywhere.

## What was tried and rejected (ablation, same harness)

Each component was tested alone against v1 before combining:

| change | practice | crash | rally | flat | wavy | verdict |
|---|---|---|---|---|---|---|
| vol sizing only | +0.0013 | +0.0025 | +0.0039 | +0.0261 | +0.0219 | keep |
| trend re-entry only (first build, incl. mom filter) | +0.0030 | 0.0000 | −0.0014 | −0.0065 | +0.0100 | keep (in combo, mom filter later removed) |
| scale-in pyramid v1 (dip + EMA + vol-expansion gate) | −0.0025 | 0.0000 | 0.0000 | 0.0000 | −0.0062 | reject |
| scale-in pyramid v2 (only when position already +3% and dip ≤ half the gain) | never fired in any window | — | — | — | — | reject (dead rule) |
| re-entry + momentum filter (≥1% 12c rise) | 0.0000 | +0.0025 | −0.0042 | +0.0144 | +0.0110 | reject |
| re-entry + must beat exit price | +0.0011 | +0.0019 | +0.0061 | +0.0094 | +0.0177 | reject (weaker than vE) |

- **DP lesson, applied honestly.** A per-asset optimal schedule (dynamic
  programming on the practice candles) reaches 1.15–1.37 per asset with
  11–19 short legs — but those legs only work in hindsight: they chase
  0.5–2% swings that the 0.6% round-trip fee eats live. The DP shape that
  IS transferable is that the payoff concentrates in the final surge
  (steps 240–287, +5.4–6.5% per asset) after a long flat base, and that
  RAY is 1.63× as volatile as ETH. v2 takes exactly those two lessons
  (vol-scaled sizing + fast re-entry into a resuming trend) and nothing
  else from the DP. No parameter was hill-climbed on the practice window:
  FAST/SLOW/MOM/TRAIL/BRAKE are unchanged from v1; the only new numbers
  are the risk-parity formula and the 12-candle re-entry high, both
  structural, not fitted.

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
