# STRATEGY.md — BTC Ledger bot: "surge rider" (v4)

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

## The bot (v4 — what changed vs v3, and why)

v4 keeps v3's entries, sizing, re-entry and brake and adds three small,
independently validated changes (each tested ALONE in Python, v4_test.py,
then combined; the TypeScript was then verified to reproduce the Python
scores exactly on all five windows — see Results).

4. **A1 vol-scaled momentum bar (first entries only).** The 1% 12-candle
   rise required for a first entry is below noise for the wilder assets,
   so the bar becomes max(1%, 1 sigma over 12 candles), sigma =
   sqrt(12) × rolling 24-candle vol of log returns. 1 sigma is a round
   structural number; the same bar on re-entries was tried and rejected
   (it cost more in rally than it saved in chop). Effect: practice
   +0.0002 (RAY's first entry one step later at a better price), the rest
   identical.
5. **E3 EMA-flip confirmation.** An EMA-flip exit fires immediately only
   when the pullback from the peak is already ≥ 1%; otherwise the flip is
   confirmed one candle later. A flip with almost no price damage is
   usually EMA noise, not a trend break. The staged ATR stops still fire
   immediately (E3 only delays the flip exit). Effect: rally +0.0001,
   wavy +0.0037.
6. **Q6 re-entry cooldown (4 steps = 1 hour).** After any exit, no
   re-entry for 4 steps. A re-entry signal that vanishes within an hour
   was noise, not a resumed trend. Effect: flat +0.0070 — two losing RAY
   whipsaw round trips (buy 146 → sell 158 at −1.7% plus fees) are
   skipped outright, because the signal is gone by the time the cooldown
   lifts. The rest identical.

## What v3 tested and rejected (same harness, same gate)

1. **Exits are now dynamic ATR trailing stops (was: fixed 8% trail).**
   ATR24 is the mean log true range over 24 candles (uses the high/low
   the protocol sends as information-only fields). The stop level is the
   highest of the trailing stop and a stage stop set by the position's
   unrealised gain since its fill price:
   - gain < 2× ATR: stop at entry − 3× ATR (a wide initial risk stop);
   - gain ≥ 2× ATR: stop moves to entry + 0.7% (break-even + the fee);
   - gain ≥ 4× ATR: the trail tightens to min(2× ATR, 4%) below the peak.
   The 8% trail from the peak remains as the loosest bound, and the
   EMA-flip exit is retained. Rationale: an 8% drop on ETH/BTC is a
   structural reversal, while on RAY/BTC it can be single-candle noise —
   and an 8% trail gives back too much of a large run-up. The multipliers
   (3×/2×/4× ATR, 0.7% buffer, 4% cap) are round structural numbers, not
   tuned: no ATR multiplier was swept against the practice score.
2. **Must-trade failsafe.** If no buy has filled by step 216 (75% of the
   288-step window), buy 20% — the protocol minimum — of the asset with
   the highest KER12 (Kaufman Efficiency Ratio over 12 candles), once.
   The buy goes through the normal pending/fill path and then exits on
   the normal rules. It never fires on practice or any stress window
   (v2 already trades everywhere), so it is pure insurance against the
   zero-trade tail: an entry with no filled trade ranks below every entry
   that traded and takes no prize even when fewer entries traded than
   there are prizes. (The review's suggested 1% "dust trade" is
   impossible: the protocol requires pct 20–100.)
3. **Entries, sizing, re-entry, brake: unchanged from v2.** Enter on
   momentum (EMA12 > EMA24 and ≥1% rise over 12 candles) with
   volatility-scaled sizing (risk parity, 1/vol, target 120% total,
   clamped 20–60% per asset). Re-enter on trend re-confirmation (uptrend
   + new 12-candle high). Portfolio drawdown brake at 3% with peak reset
   when flat.

## What v3 tested and rejected (same harness, same gate)

The gate: replace v2 only if practice AND crash/rally/flat/wavy do not
regress vs v2. Deltas below are vs v2 (practice 1.0494 / crash 1.0013 /
rally 1.0640 / flat 1.0124 / wavy 1.0630). Note the review assumed a
384-step window; the real window is 288 steps (competition.yaml), so its
step numbers were adapted proportionally (lockout 360→264, tighten
368–380→276–285, failsafe 300→216).

| change | practice | crash | rally | flat | wavy | verdict |
|---|---|---|---|---|---|---|
| P1 terminal gating (no new entries step ≥264; trail 8%→1.5% over steps 276–285; flatten losers step ≥285) | 0.0000 | −0.0027 | 0.0000 | −0.0026 | 0.0000 | **reject** — the end-of-window tightening exits positions that then recover; the fee logic is sound but the market does not cooperate |
| P4 KER12 ≥ 0.40 entry filter (first entry and re-entry) | −0.0053 | 0.0000 | −0.0215 | +0.0088 | +0.0037 | **reject** — helps flat as hoped but far below the +0.018 target, and it screens out exactly the choppy-but-profitable entries that make money in rallies; the whole 0.25–0.55 threshold range hurts rally (−0.023 to −0.044), so the filter is structurally wrong here, not a threshold-tuning issue |
| P3 ATR staged stops | 0.0000 | 0.0000 | +0.0048 | 0.0000 | 0.0000 | **keep** — no regression anywhere; rally gain is one SOL exit one step earlier near its peak (the tight trail doing its job), and block-bootstrap mean is +0.003 (block 24) / +0.009 (block 72) vs v2 |
| P5 must-trade failsafe (step 216, 20%) | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | **keep** — never fires in validation; free insurance |
| P1+P4+P3 (+P5) combined | −0.0053 | −0.0027 | −0.0143 | +0.0062 | +0.0037 | **reject** — inherits P1's and P4's regressions |

## What v4 tested and rejected (same harness, gate vs v3)

The gate: replace v3 only if practice AND crash/rally/flat/wavy do not
regress vs v3 (practice 1.0494 / crash 1.0013 / rally 1.0688 / flat
1.0124 / wavy 1.0630). Deltas below are vs v3. Round 1 tested each idea
alone on the v3 base; Round 2 combined the three passers (A1+E3+Q6);
Round 3 tested four fresh ideas from an independent review (Gemini) on
top of the v4 candidate. The review's window assumption was corrected
again: the real window is 288 steps, not 384.

| change | practice | crash | rally | flat | wavy | verdict |
|---|---|---|---|---|---|---|
| A1 vol-scaled momentum bar, first entries only (K=1.0) | +0.0002 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | **keep** — tiny, principled, no regression |
| E3 confirm EMA flip only if pullback < 1% | 0.0000 | 0.0000 | +0.0001 | 0.0000 | +0.0037 | **keep** — no regression anywhere |
| Q6 re-entry cooldown 4 steps | 0.0000 | 0.0000 | 0.0000 | +0.0070 | 0.0000 | **keep** — kills two flat whipsaws, no regression |
| A1+E3+Q6 combined (**v4**) | +0.0002 | 0.0000 | +0.0001 | +0.0070 | +0.0029 | **keep** — gains add, no interaction loss (wavy is E3's +0.0037 minus a 0.0008 overlap with Q6) |
| Q3 take-profit: sell 50% at +5% gain | 0.0000 | 0.0000 | −0.0073 | 0.0000 | −0.0154 | **reject** — caps exactly the surge gains the strategy lives on |
| Q1 cheaper re-entry (exit price + 0.5%) | −0.0019 | −0.0034 | +0.0003 | +0.0066 | 0.0000 | **reject** — re-buys into falling knives; flat gain does not pay for crash/practice losses |
| Q4 KER sizing tilt (±10 by KER12) | +0.0004 | −0.0039 | +0.0071 | −0.0049 | +0.0013 | **reject** — sizing into "clean" trends helps rally but hurts crash/flat; KER as a sizing signal fails the same way it failed as a filter |
| Q10 size +10 when 12c momentum ≥ 2% | 0.0000 | −0.0039 | 0.0000 | −0.0045 | 0.0000 | **reject** — strong-signal sizing buys residual bounces, not trends |
| Q8 flash exit (single candle < −1.5%) | −0.0387 | −0.0090 | −0.0490 | −0.0317 | −0.0336 | **reject decisively** — single-candle drops are noise, not signal; exits on them are pure whipsaw |
| Q5 correlation-aware sizing (×0.75 when mean corr ≥ 0.70) | +0.0011 | 0.0000 | −0.0034 | 0.0000 | −0.0037 | **reject** — sizing down when assets move together means sizing down in the surge itself |
| Q9 momentum exit (12c momentum < −1%) | −0.0263 | −0.0166 | −0.0067 | −0.0168 | −0.0072 | **reject decisively** — faster exits are whipsaw exits (same lesson as G1 faster EMAs in the v2 round) |
| Q2 pullback first entry (within 0.5% of 12c high + 24c mom ≥ 0.5%) | −0.0657 | +0.0002 | −0.0093 | −0.0244 | +0.0019 | **reject decisively** — 25 trades on practice: entering before confirmation is churn, not timing |
| Q7 Donchian first entry (new 24c high) | 0.0000 | −0.0027 | 0.0000 | +0.0079 | 0.0000 | **reject** — extra confirmation delays entries into the crash window's residual bounces |
| G1 rotation (sell weakest held, buy flat asset +3% stronger, deployed ≥ 80%) | 0.0000 | 0.0000 | −0.0265 | 0.0000 | −0.0264 | **reject decisively** — sells leaders to chase the "stronger" asset, paying fees and missing the leaders' continuation; the review's +0.008 prediction was wrong |
| G2 vol-expansion gate (ATR4/ATR12 > 1, first entries) | 0.0000 | −0.0008 | −0.0004 | +0.0074 | −0.0010 | **reject** — flat gain does not pay for small regressions in three windows |
| G2b vol-expansion gate (first + re-entries) | −0.0013 | −0.0008 | −0.0155 | +0.0074 | −0.0113 | **reject** — much worse on re-entries: it blocks getting back into resumed trends |
| G3 brake cooldown 8 steps after a 3% brake | 0.0000 | 0.0000 | 0.0000 | 0.0000 | 0.0000 | **reject (untestable, then rejected on bootstrap)** — the brake fires 0 times in all 5 windows; on 30 block resamples where it does fire (148 fires block 24), the freeze is a wash (mean +0.0001 block 24 / +0.0019 block 72, wins only 8/30 and 7/30, worst case −0.032): it misses V-shaped recoveries more often than it avoids secondary dumps |
| G4 breadth filter (≥ 1 other asset in uptrend for first entry) | −0.0005 | +0.0051 | −0.0005 | +0.0085 | 0.0000 | **reject** — helps crash/flat by blocking lone entries, but delays RAY's solo rally start (entry 46→53) and costs practice/rally; the gate allows no regression anywhere |

## Results (exact-integer replay of the ledger rules)

- Practice window: **score 1.0496, final 1.0707 BTC, worst drawdown 1.97%,
  9 trades** (v3: 1.0494). Kit grade-local, process driver, two runs:
  **score 1.049554 pBTC both runs, result_sha256 identical,
  L1 regrade reproduced byte for byte**, 0 rejected decisions, bar met
  (plus one extra run confirming the same score). TypeScript verified to
  reproduce the Python screen exactly on all five windows.
- Stress tests (same rules, synthetic windows built from practice by
  keeping its noise and changing only the trend shape):

  | window | v4 | v3 | Δ vs v3 | v2 | Δ vs v2 |
  |---|---|---|---|---|---|
  | practice | 1.0496 | 1.0494 | +0.0002 | 1.0494 | +0.0002 |
  | crash (−10% trend) | 1.0013 | 1.0013 | 0.0000 | 1.0013 | 0.0000 |
  | rally (+10% trend) | 1.0689 | 1.0688 | +0.0001 | 1.0640 | +0.0049 |
  | flat (detrended) | 1.0194 | 1.0124 | +0.0070 | 1.0124 | +0.0070 |
  | wavy (two +6% surges) | 1.0659 | 1.0630 | +0.0029 | 1.0630 | +0.0029 |

  v4 does not regress vs v3 or v2 anywhere and improves flat, wavy and
  (slightly) practice and rally.
- Block-bootstrap (30 resamples, drift 0) vs v3: block 24 mean 0.806 vs
  0.803 (+0.0035), wins 19/30, min 0.652 vs 0.652; block 72 mean 0.893 vs
  0.887 (+0.0055), wins 21/30, min 0.778 vs 0.761. The small edge
  survives resampling on average; the worst case at block 24 is slightly
  worse (−0.015 paired min). Honest size of the gain: the three kept
  changes together are worth about +0.003–0.006 on resampled windows and
  +0.000–0.007 on the five gate windows — a small, principled
  improvement, not a breakthrough. The final window is unseen and the
  edge may vanish. The realistic ceiling stays the same: the top
  practice scores (~1.43) are in-sample schedule fitting and do not
  transfer.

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
