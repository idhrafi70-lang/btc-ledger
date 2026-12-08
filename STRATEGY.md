# STRATEGY.md — BTC Ledger bot: "surge rider" (v5)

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

## The bot (v5 — what changed vs v4, and why)

v4 was a local optimum for the per-asset EMA trend-following family: 10
ideas + 3 combinations in the v5 round all failed the gate, every tweak
helping 1–3 windows and hurting practice/rally. v5 therefore changes the
FAMILY, not the parameters — entry and exit are decided on different
signals, validated in Python (v6_test.py) before porting:

1. **BASKET entry signal (first entries).** First entries are gated on
   the EQUAL-WEIGHT BASKET of the three log-ratio series: basket EMA12 >
   EMA24 and basket 12-candle rise ≥ max(1%, 1 sigma of the basket),
   sigma = sqrt(12) × rolling 24-candle stdev of basket log returns.
   The basket is the mean of the three log closes, one value per
   completed step (fully-closed steps only — a one-step lag), identical
   for all three assets within a step. Rationale: the payoff is a COMMON
   surge (all three ratios rise together); per-asset EMA noise is what
   caused the RAY churn in flat markets. Averaging three series cuts
   idiosyncratic noise. The per-asset first-entry momentum rule (v4's
   A1 vol-scaled bar) is superseded by the basket bar and removed.
2. **BASKET2 re-entry gate.** Re-entries still need the per-asset trend
   to re-confirm (uptrend + a new 12-candle high), but additionally the
   basket must be in an uptrend. Rationale: a re-entry into a lone
   asset's new high while the common move is down is usually noise.
   Effect: wavy +0.0152 over basket+noflip — it blocks one losing SOL
   re-entry (buy 178 → sell 190 at −1.6% + fee) while keeping the good
   one (buy 208).
3. **NOFLIP stops-only exits.** The EMA-flip exit is REMOVED entirely.
   Positions exit only on the staged ATR stops (P3, unchanged from v3)
   or the 3% portfolio brake. The E3 flip-confirmation goes with it
   (nothing left to confirm). Rationale, tested both ways: the flip exit
   does have real value for losers (removing it alone: crash −0.0024,
   flat −0.0052 — holding losers too long before the wide stop fires),
   but on top of basket entries it wins on balance, because basket
   entries are higher-quality: they ride the common move instead of
   churning. The combination, not either part alone, is what passes.
4. **Kept from v4, unchanged:** vol-scaled sizing (risk parity, 1/vol,
   target 120% total, clamped 20–60% per asset), P3 staged ATR stops,
   3% drawdown brake with peak reset when flat, P5 must-trade failsafe
   (step 216, 20% of the highest-KER12 asset, once), Q6 4-step
   re-entry cooldown.

## Emergent property — read this before submitting

The basket signal synchronises entries: all three assets try to buy on
the same step, the first two in line order (ETH, SOL) take the cash, and
RAY is starved on the first entry (its ~29% vol-scaled target does not
fit the cash left after ETH+SOL's pending buys). No rule mentions RAY;
RAY still trades via re-entries (once cash frees) and via the P5
failsafe. In practice RAY never trades at all: the whole practice run
is 2 trades — ETH+SOL bought on the basket signal at step 123, held to
the forced liquidation. That concentration is the honest risk of this
version: the edge is ONE common-momentum ride, and in a final window
without a sustained common move the basket simply stays out (P5 then
buys 20% of the best-KER asset at step 216, and the entry scores
whatever that 20% earns). The crash/flat behaviour is the other side of
the same coin and is genuinely good: in crash the basket stays in a
downtrend until the end-of-window residual surge, so entries come late
(steps 216/231–233) instead of buying the downtrend.

## What v5 tested and rejected (same harness, gate vs v4)

The gate: replace v4 only if practice AND crash/rally/flat/wavy do not
regress vs v4 (practice 1.0496 / crash 1.0013 / rally 1.0689 / flat
1.0194 / wavy 1.0659). Deltas below are vs v4. Round 1 tested each new
family alone on the v4 base; Round 2 combined the near-missers.

| change | practice | crash | rally | flat | wavy | verdict |
|---|---|---|---|---|---|---|
| BASKET basket entry signal | −0.0390 | +0.0081 | −0.0048 | +0.0085 | +0.0043 | **reject** — helps crash/flat/wavy but the basket fires at step 124 on mid-window common drift and the flip exits churn those early entries |
| BASKET2 basket gates first+re-entry | −0.0146 | +0.0093 | −0.0124 | +0.0030 | +0.0164 | **reject** — same early-entry churn, less of it |
| BASKETX basket entry + basket exit | −0.0429 | +0.0091 | −0.0364 | +0.0095 | +0.0212 | **reject decisively** — basket-flip exits churn like per-asset flips |
| LEADER single-asset 100% (strongest momentum) | −0.0162 | −0.0377 | −0.0370 | −0.0706 | −0.0472 | **reject decisively** — concentration always picks RAY, the noisiest asset, at full size |
| TURTLE Donchian 48c high / 24c low | −0.0406 | −0.0050 | −0.0150 | −0.0163 | +0.0206 | **reject** — 48c-high breakouts fire on noise highs (17 trades practice) |
| MEANREV Bollinger ±1.5 ATR | −0.0649 | −0.1639 | −0.0307 | −0.0483 | −0.0583 | **reject decisively** — mean reversion sells into the surge and catches falling knives in crash |
| NOFLIP stops-only exits | +0.0063 | −0.0024 | +0.0106 | −0.0052 | +0.0284 | **near-miss** — improves 3 windows, fails only crash/flat (holding losers too long) |
| M1c mom6, time-scaled floor 0.5% | −0.0421 | −0.0001 | −0.0030 | +0.0001 | +0.0102 | **reject** — the 0.5% floor over 6c fires on noise (23 trades); the 12c window itself is the smoothing, not just the bar |
| M1c+L1 losing-reset | −0.0230 | −0.0001 | −0.0027 | +0.0010 | +0.0098 | **reject** — L1 cannot repair M1c's over-entry |
| REG slope t≥2 entry / slope<0 exit | −0.0863 | −0.0095 | −0.0467 | −0.0431 | −0.0074 | **reject decisively** — 24c slope t-stats fire constantly on autocorrelated noise (29 trades) |
| NOFLIP+T1 stale exit 24 steps | −0.0066 | −0.0049 | −0.0191 | +0.0004 | −0.0195 | **reject** — T1 exits the ride itself (RAY 46 sold at 101 in practice) |
| BKTEXIT v4 entries + basket-flip exit | −0.0065 | +0.0007 | −0.0408 | −0.0002 | +0.0048 | **reject** — basket-flip exits churn (13 trades, RAY sold 1 step after buying) |
| BASKET+NOFLIP | **+0.0083** | **+0.0174** | **+0.0078** | **+0.0118** | **+0.0152** | **keep** — the combination passes everywhere |
| BASKET2+NOFLIP (**v5**) | **+0.0083** | **+0.0174** | **+0.0078** | **+0.0118** | **+0.0305** | **keep** — dominates BASKET+NOFLIP (equal in 4 windows, better in wavy) |
| BASKET+T1 / BASKET2+T1 / BASKETX+T1 | −0.0435 / −0.0191 / −0.0450 | +0.0056 / +0.0091 / +0.0067 | −0.0127 / −0.0319 / −0.0401 | +0.0045 / +0.0039 / +0.0055 | +0.0053 / +0.0169 / +0.0082 | **reject** — T1 cannot fix the flip-exit churn in the basket family |

## Results (exact-integer replay of the ledger rules)

- Practice window: **score 1.0578, final 1.0799 BTC, worst drawdown 2.04%,
  2 trades** (v4: 1.0496 / 1.0707 / 1.97% / 9 trades). Kit grade-local,
  process driver, two runs: **score 1.057840336843 pBTC both runs,
  result_sha256 identical (51e68f14…), L1 regrade reproduced byte for
  byte**, 0 rejected decisions, bar met. TypeScript verified to reproduce
  the Python screen exactly on all five windows (score/final/DD/trades
  identical).
- Stress tests (same rules, synthetic windows built from practice by
  keeping its noise and changing only the trend shape):

  | window | v5 | v4 | Δ vs v4 |
  |---|---|---|---|---|
  | practice | 1.0578 (final 1.0799, DD 2.04%, 2 trades) | 1.0496 (1.0707, 1.97%, 9) | +0.0083 |
  | crash (−10% trend) | 1.0187 (1.0402, 2.07%, 3) | 1.0013 (1.0232, 2.14%, 5) | +0.0174 |
  | rally (+10% trend) | 1.0767 (1.0955, 1.72%, 4) | 1.0689 (1.0904, 1.97%, 12) | +0.0078 |
  | flat (detrended) | 1.0312 (1.0524, 2.02%, 3) | 1.0194 (1.0396, 1.94%, 9) | +0.0118 |
  | wavy (two +6% surges) | 1.0965 (1.1158, 1.73%, 4) | 1.0659 (1.0923, 2.41%, 16) | +0.0305 |

  v5 does not regress vs v4 anywhere and improves every window; trade
  counts fall everywhere (2–4 vs 5–16) because the flip-exit churn is
  gone. P5 fires in crash and flat (the basket stays out until the
  end-of-window surge); the brake never fires.
- Block-bootstrap (30 resamples, paired vs v4, same resamples for both):
  block 24 mean 0.854 vs v4 0.806 (**paired +0.048**, wins 25/30, paired
  min −0.047, max +0.136); block 72 mean 0.941 vs 0.893 (**paired
  +0.048**, wins 26/30, paired min −0.028, max +0.134). The edge is an
  order of magnitude larger than v4's (+0.003–0.006) and survives
  resampling on average with a much better worst case at block 72
  (absolute min 0.845 vs v4 0.778).

## Honest size of the gain, and what could still go wrong

- This is a real structural improvement, not a parameter tune: no number
  was swept against the practice score (1%, 1 sigma, EMA 12/24, 3×/2×/4×
  ATR, 8% trail, 4-step cooldown are all round/structural and pre-date
  this round, or were declared in the family definition before testing).
- The caveat that still applies: all five gate windows are built from the
  SAME practice candles, so "hold the common ride to the end" is one
  observation repeated five times, and the block-bootstrap reshuffles the
  same 288 steps. The final window (Dec 11–14) is unseen. If it has no
  sustained common move, the basket stays out and P5's 20% is all that
  trades; if the common move reverses slowly, the P3 trail (min(2×ATR,
  4%) once the gain is ≥4×ATR) is the only thing that banks it — a slow
  decay can give back more than a flip exit would have. The expected
  gain is ~+0.01–0.03 on gate-type windows and ~+0.05 on resampled
  windows, but the final window can still erase it.
- The realistic ceiling is unchanged: the top practice scores (~1.43)
  are in-sample schedule fitting and do not transfer.

## What v3/v4 tested and rejected (same harness, same gate)

Kept in the history because the rejections still bind: P1 terminal
gating, P4 KER filter, Q3 take-profit 50%, Q1 cheap re-entry, Q4 KER
sizing, Q10 momentum sizing, Q8 flash exit, Q5 correlation sizing, Q9
momentum exit, Q2 pullback entry, Q7 Donchian first entry, G1 rotation,
G2 vol-expansion gate, G3 brake cooldown, G4 breadth filter, W1 winners
ride, L1 losing-reset (alone), E3b 2-candle flip, Q6b 12-step loss
cooldown, S1 breakeven at 1×ATR, M1 mom6 (1% floor), D1 24c-high
re-entry, W1b small-flip winner, V1 inverse-variance sizing, T1 stale
exit (alone), scale-in pyramids v1/v2 — see V3/V4/V5-VALIDATION reports
for the numbers. The v5 round adds: basket-family variants without
noflip, leader concentration, turtle, mean reversion, corrected mom6,
regression-slope entry, noflip alone, and T1/basket-exit rescues.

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
  it rides a continuing common rally and stays out if the bounce fails
  (in crash-type windows it enters only at the end, on the residual
  surge, plus the P5 failsafe).

## v12 (2026-12-08) — full deployment + RECONF + KILL2 governance

Three changes on top of v5, validated head-to-head in one harness
(`v12_test.py`, port-check base = v5 exactly, deterministic x2):

- **BUY_PCT 40 -> 50** (full deployment): risk-parity scale 3x50, so the
  basket ride is ~100% deployed (ETH ~60 / SOL ~40 in practice) instead
  of leaving ~10% idle. Alone this was rejected in rounds v9-v11: it
  wins every structured window but fails paired block-bootstrap
  (2/10 seed x block combos positive) because bigger entries whipsaw
  harder in trendless resamples.
- **RECONF** two-stage re-entry: a re-entry trigger only arms the entry
  (records the breakout candle's midpoint); the buy fires next candle
  if the close holds at/above the midpoint with uptrend + basket
  uptrend, else it cancels into a fresh cooldown.
- **KILL2** entry governance: after two exits closed at a loss, no new
  entries for the rest of the window. Winning exits never count, so a
  clean surge is untouched; in a whipsaw regime the bot stops paying
  the 0.6% round-trip toll. This is the structural piece that fixes
  the bootstrap: BIG50+KILL2 and RECONF+BIG50+KILL2 both score 10/10
  positive bootstrap combos (block 24 mean +0.04..+0.06, block 72
  +0.006..+0.019) plus 6/6 on held-out seeds 21-23.

Gate vs v5 (all must hold, none regress): practice 1.062094 (+0.004254),
crash 1.019321 (+0.000648), rally 1.091901 (+0.015155), flat 1.031411
(+0.000221), wavy 1.111930 (+0.015465); fresh early/late/vshape/double/
slowrise/dip all positive (+0.0028..+0.0218). Rejected the same round:
loss-lockout 48 (bootstrap 3/10 with BIG50), trade budget 6 (7/10),
failed-entry exit at 48 steps (practice -0.021), relative-strength
rotation (practice -0.020).

Honest risk: if the final window opens with two losing exits and only
then surges, KILL2 sits in BTC and misses the ride — that is the price
of the whipsaw insurance, and the bootstrap says it is worth paying.

## v13 (2026-12-08) — KILL1 + PARTIAL6

Two changes on top of v12, validated head-to-head in one harness
(`v13_test.py`, 34 candidates declared across three rounds, port-check
base = v12 exactly, deterministic x2):

- **KILL1**: entry governance tightened — after ONE losing exit, no new
  entries for the rest of the window (v12 waited for two). KILL3 was
  0/10 in paired bootstrap vs v12 and KILLRESET/BUDGET6/LOSSLOCK48
  added nothing, so the first losing exit is the informative whipsaw
  signal; waiting for a second just pays the toll again.
- **PARTIAL6**: sell half the position once at gain >= 6xATR, the rest
  rides the P3 trail (position stays open, no exit mark). PARTIAL4/5/7/8
  all regressed some window; 6xATR is where the take-half only fires
  on extended rides that later give back (rally +0.0008, wavy +0.0065).

Gate vs v12: practice ties 1.062094 (neither piece fires on the clean
practice ride — ETH+SOL entered step 124, held to the end), crash/flat
tie, rally 1.092731 (+0.000830), wavy 1.118422 (+0.006492); fresh
early/late/double/dip improve (+0.0010..+0.0044), vshape/slowrise tie.
Nothing regresses in any of the 11 windows. Paired block-bootstrap vs
v12: 10/10 seed x block combos positive (block 24 mean +0.012..+0.031,
block 72 +0.010..+0.018), held-out seeds 21-23 6/6. KILL1 alone is
also 10/10 + 6/6; PARTIAL6 widens the margins and adds the structured
window gains. Rejected: recycle, giveback, solo, alloc, squeeze,
rotate-family, topup216, BIG55/BIG60 (practice deployment already
saturated: ETH capped 60 + SOL takes the remaining cash).

Honest risk: KILL1 is stricter insurance — one early losing exit and
the bot sits in BTC even if the surge comes later. The bootstrap and
fresh windows say the toll saved outweighs the rides missed; the
practice board will not move (score unchanged), this is purely a
final-window expected-value improvement.
