// BTC Ledger bot: basket momentum entry + patient stops-only exits.
// v13 (2026-12-08): v12 with KILL1 (stop entering after ONE losing exit)
// + PARTIAL6 (sell half once at gain >= 6xATR, rest rides the trail).
// Validated head-to-head vs v12: practice ties 1.062094 (neither piece
// fires on the clean practice ride), rally/wavy and four fresh windows
// improve, nothing regresses, paired block-bootstrap vs v12 10/10
// positive (mean +0.010..+0.031), held-out seeds 6/6. See STRATEGY.md.
// v12 (2026-12-08): v5 + full deployment (BUY_PCT 50) + RECONF two-stage
// re-entry + KILL2 entry governance (stop entering after two losing
// exits). Validated head-to-head vs v5: practice 1.062094 (+0.004254),
// crash/rally/flat/wavy and six fresh regime windows all improve or
// hold, paired block-bootstrap 10/10 seed x block combos positive
// (held-out seeds 6/6). See STRATEGY.md v12 section.
//
// Strategy ("surge rider", v5), chosen by backtesting on the practice
// window (2026-12-01..04) and stress-tested on synthetic crash / rally /
// flat / wavy windows built from it. v5 = v4 with a fundamentally
// different entry/exit family, validated in Python (v6_test.py) before
// porting — the v5 round tested 10 new families (basket signal,
// single-asset concentration, Donchian turtle, Bollinger mean reversion,
// stops-only exits, corrected 6-candle momentum, regression-slope
// entry) plus 7 rescue combinations; only basket+noflip passed the gate:
//   - BASKET entry signal: first entries are gated on the EQUAL-WEIGHT
//     BASKET of the three log-ratio series (basket EMA12 > EMA24 and
//     basket 12-candle rise >= max(1%, 1 sigma of the basket)), not on
//     each asset's own EMA/momentum. The payoff is a COMMON surge (all
//     three ratios rise together); per-asset EMA noise is what caused
//     the RAY churn in flat markets. Averaging three series cuts
//     idiosyncratic noise. The basket uses fully-closed steps only
//     (one-step lag) and is identical for all three assets in a step.
//   - BASKET2 re-entry gate: re-entries (per-asset uptrend + a new
//     12-candle high) additionally need the basket in an uptrend.
//     Effect: wavy +0.0152 over basket+noflip (blocks one noise SOL
//     re-entry in wavy).
//   - NOFLIP stops-only exits: the EMA-flip exit is REMOVED. Positions
//     exit only on the staged ATR stops (P3) or the 3% portfolio brake.
//     The flip exit was tested in both directions and found to have real
//     value for losers — but removing it wins on balance because the
//     basket entries are higher-quality: they ride the common move
//     instead of churning. Effect vs v4: practice +0.0083, crash
//     +0.0174, rally +0.0078, flat +0.0118, wavy +0.0305.
//     Block-bootstrap (30 resamples, paired vs v4): mean +0.048 (block
//     24, wins 25/30) / +0.048 (block 72, wins 26/30).
//   - What v5 keeps from v4: vol-scaled sizing (risk parity), P3 staged
//     ATR stops, the 3% drawdown brake, the P5 must-trade failsafe at
//     step 216, the Q6 4-step re-entry cooldown. What v5 drops: the
//     per-asset first-entry momentum rule (A1's vol-scaled bar is
//     superseded by the basket bar) and the E3 flip-confirmation (no
//     flip exit left to confirm).
//   - Emergent property, stated plainly: the basket signal synchronises
//     entries, so the first two assets in line order (ETH, SOL) take
//     the cash and RAY is starved on the first entry (its ~29% target
//     does not fit the cash left). No rule mentions RAY; RAY still
//     trades via re-entries (once cash frees) and via the P5 failsafe.
//     In practice RAY never trades at all — the 2-trade practice run is
//     ETH+SOL bought on the basket signal at step 123, held to the
//     forced liquidation. That concentration is the honest risk of this
//     version: the edge is one common-momentum ride, and in a final
//     window without a sustained common move the basket simply stays
//     out (P5 then buys 20% of the best-KER asset at step 216).
//   - Enter on the basket signal: when the basket's BTC-quoted ratio is
//     in a confirmed uptrend and has risen at least max(1%, 1 sigma)
//     over 12 candles, buy a volatility-scaled share of holdings
//     (risk parity: size ~ 1/volatility, so the wilder asset gets the
//     smaller position). Buys are sized against the BTC balance left
//     after sibling pending buys, so the three assets share the balance
//     instead of starving each other.
//   - Exit on a real stop only: the staged ATR stop above, or the
//     portfolio brake. No take-profit, no exit on EMA flips or small
//     pullbacks: the 0.6% round-trip fee punishes active trading on
//     15-minute noise (~0.2-0.35% a step).
//   - Re-enter after an exit when the trend re-confirms: per-asset
//     uptrend + a new 12-candle high + basket uptrend, so the bot comes
//     back within hours when a rally resumes, not 12 hours later.
//   - Portfolio drawdown brake: if total holdings fall BRAKE below their
//     peak, sell everything and cool off for COOL steps; when flat the peak
//     resets so the brake can never latch the bot off forever.
//   - Practice window: score 1.0578, final 1.0799 BTC, worst drawdown
//     2.04%, 2 trades. Stress (same rules, synthetic windows built from
//     practice): crash 1.0187, rally 1.0767, flat 1.0312, wavy 1.0965 —
//     all above v4 (1.0013 / 1.0689 / 1.0194 / 1.0659). A scale-in
//     (leg-DP) overlay was built and tested in two principled forms;
//     both failed the gate (v1 form: practice -0.0025, wavy -0.0062;
//     gated form: never fired) and were removed — see STRATEGY.md.
//
// The protocol (agent-fun/btc-ledger/v1), one JSON object per line each way:
//   - In: {"asset":"ETH","t":<close ms>,"open":"…","high":"…","low":"…",
//     "close":"…","volume":"0"} — prices are decimal integer strings in
//     pBTC (10^-12 BTC) per whole unit; one line per asset per 15-minute
//     step, in the order ETH, SOL, RAY.
//   - Out: {"action":"hold"} | {"action":"buy","pct":N} |
//     {"action":"sell","pct":N} (N a whole number 20 to 100).
//   - Read lines until end of input, then exit. Deterministic: no clock,
//     no randomness, no network, no floats in any balance (BigInt only;
//     floats only for log-price indicators, which are deterministic).
//
// The bot mirrors the ledger exactly so its sizing never asks for more BTC
// than it holds: pending orders fill at the next candle's open, buys cost
// the spend at the fill, sells credit the proceeds at the fill, all with
// the 0.3% fee. See STRATEGY.md for the full reasoning.

const STEP_MS = 15 * 60_000;
const PBTC = 10n ** 12n;
const BPS = 10_000n;
const FEE_BPS = 30n;

// --- tuned parameters (see STRATEGY.md) ---
const FAST_N = 12; // fast EMA span (candles)
const SLOW_N = 24; // slow EMA span (candles)
const MOM_N = 12; // momentum lookback (candles) for the basket signal
const MOM_MIN = 0.01; // min 12-candle rise of the basket to enter (1%)
const RE_N = 12; // re-entry: new high over the last RE_N candles
const BUY_PCT = 50; // v12: reference entry size (vol-scaled, see targetPct) — full deployment
const TRAIL = 0.08; // trailing stop from peak since entry (8%), P3 fallback
const ATR_N = 24; // ATR lookback (candles) for the staged P3 stops
const P5_STEP = 216; // must-trade failsafe step (75% of the 288-step window)
const BRAKE = 0.03; // portfolio drawdown brake (3%)
const COOL = 0; // cooldown steps after a brake (0: re-enter allowed at once)
const VOL_N = 24; // rolling volatility lookback (candles)
const HOLD = '{"action":"hold"}\n';

const ASSETS = ['ETH', 'SOL', 'RAY'] as const;
type Asset = (typeof ASSETS)[number];

const value = (qty: bigint, price: bigint): bigint => (qty * price) / PBTC;
const afterFee = (x: bigint): bigint => (x * (BPS - FEE_BPS)) / BPS;

/** One asset's mirror of the ledger: position, pending order, price history. */
interface AssetState {
  qty: bigint;
  latest: bigint;
  pending: { side: 'buy' | 'sell'; amount: bigint; t: number } | null;
  hist: number[]; // log closes
  histH: number[]; // log highs (for ATR)
  histL: number[]; // log lows (for ATR)
  peakPos: number; // highest log close since entry
  entryLp: number; // log price at the fill that opened the position
  entered: boolean; // has ever entered (re-entry then needs trend re-confirmation)
  exitStep: number; // Q6 (v4): step of the last exit (re-entry blocked +4)
  reconfStep: number; // v12 RECONF: step of a pending re-entry trigger (-1 none)
  reconfMid: number; // v12 RECONF: midpoint log price of the breakout candle
  halfTaken: boolean; // v13 PARTIAL6: half already sold at gain >= 6xATR
}

const state = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  state.set(a, { qty: 0n, latest: 0n, pending: null, hist: [], histH: [], histL: [], peakPos: 0, entryLp: 0, entered: false, exitStep: -100, reconfStep: -1, reconfMid: 0, halfTaken: false });
}
let btc = PBTC;
let peakEq = PBTC;
let coolUntil = -1;
let step = -1;
let lastT: number | null = null;
let filledBuys = 0; // filled buy orders so far (P5 failsafe guard)
let p5Fired = false; // the P5 failsafe buy may only fire once
let losingExits = 0; // v13 KILL1: exits closed at a loss so far
// BASKET (v5): log mean of the three ratios, one value per completed step.
// Appended once per step (on the first line of the new step), so the basket
// uses fully-closed steps only (one-step lag) and is identical for all
// three assets within a step.
const basket: number[] = [];

function equity(): bigint {
  let e = btc;
  for (const [a, s] of state) if (s.qty > 0n) e += value(s.qty, s.latest);
  return e;
}

function ema(xs: readonly number[], n: number): number {
  const k = 2 / (n + 1);
  let e = xs[0]!;
  for (let i = 1; i < xs.length; i++) e = xs[i]! * k + e * (1 - k);
  return e;
}

/** Population stdev of an array. */
function stdev(xs: readonly number[]): number {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) * (b - m), 0) / xs.length);
}

/** Rolling VOL_N-candle stdev of log returns for this asset (0 if too short). */
function volNow(s: AssetState): number {
  const xs = s.hist;
  if (xs.length < VOL_N + 1) return 0;
  const rets: number[] = [];
  for (let i = xs.length - VOL_N; i < xs.length; i++) rets.push(xs[i]! - xs[i - 1]!);
  return Math.max(stdev(rets), 1e-6);
}

/** Rolling VOL_N-candle stdev of the basket's log returns (0 if too short). */
function basketVol(): number {
  if (basket.length < VOL_N + 1) return 0;
  const rets: number[] = [];
  for (let i = basket.length - VOL_N; i < basket.length; i++) rets.push(basket[i]! - basket[i - 1]!);
  return Math.max(stdev(rets), 1e-6);
}

/** Is the basket in a confirmed uptrend (EMA12 > EMA24)? False if too short. */
function basketUptrend(): boolean {
  if (basket.length < SLOW_N + 2) return false;
  return ema(basket.slice(-SLOW_N), FAST_N) > ema(basket, SLOW_N);
}

/**
 * BASKET (v5) first-entry signal: the equal-weight basket is in a confirmed
 * uptrend and has risen at least max(1%, 1 sigma over 12 candles).
 */
function basketSignal(): boolean {
  if (!basketUptrend()) return false;
  const mom = Math.exp(basket[basket.length - 1]! - basket[basket.length - MOM_N - 1]!) - 1;
  return mom >= Math.max(MOM_MIN, Math.sqrt(MOM_N) * basketVol());
}

/** Kaufman Efficiency Ratio over 12 candles (P5 best-asset pick). */
function ker(s: AssetState): number {
  const xs = s.hist;
  if (xs.length < 13) return 0;
  const num = Math.abs(xs[xs.length - 1]! - xs[xs.length - 13]!);
  let den = 0;
  for (let i = xs.length - 12; i < xs.length; i++) den += Math.abs(xs[i]! - xs[i - 1]!);
  return den > 1e-12 ? num / den : 0;
}

/** ATR_N: mean log true range over the last ATR_N candles (0 if too short). */
function atrNow(s: AssetState): number {
  const xs = s.hist;
  if (xs.length < ATR_N + 1) return 0;
  let sum = 0;
  for (let i = xs.length - ATR_N; i < xs.length; i++) {
    const tr = Math.max(
      s.histH[i]! - s.histL[i]!,
      Math.abs(s.histH[i]! - xs[i - 1]!),
      Math.abs(s.histL[i]! - xs[i - 1]!),
    );
    sum += tr;
  }
  return sum / ATR_N;
}

/**
 * Risk-parity entry size for this asset: share of holdings ~ 1/volatility,
 * normalised so the three assets together target 3 x BUY_PCT, clamped to
 * the protocol's 20-100 range (and to 60 so no single asset dominates).
 * Vol is measured live from each asset's own rolling window — no constants
 * per asset, no look-ahead.
 */
function targetPct(a: Asset): number {
  let sumInv = 0;
  const inv = new Map<Asset, number>();
  for (const [o, os] of state) {
    const v = Math.max(volNow(os), 1e-6);
    inv.set(o, 1 / v);
    sumInv += 1 / v;
  }
  const pct = Math.round((3 * BUY_PCT * inv.get(a)!) / sumInv);
  return Math.min(60, Math.max(20, pct));
}

/** Apply the fill of this asset's pending order at this candle's open. */
function fill(s: AssetState, open: bigint, t: number): void {
  const p = s.pending;
  s.pending = null;
  if (p === null || t !== p.t + STEP_MS) return;
  if (p.side === 'buy') {
    const q = (afterFee(p.amount) * PBTC) / open;
    if (q > 0n) {
      btc -= p.amount;
      s.qty += q;
      // Anchor the trailing stop at the actual fill price (this candle's
      // open), not the signal close: the two can differ by a gap, and the
      // stop is meant to trail the position's real peak.
      s.peakPos = Math.log(Number(open));
      s.entryLp = Math.log(Number(open));
      s.halfTaken = false; // v13 PARTIAL6: fresh position may take its half
      filledBuys++;
    }
  } else {
    const gross = value(p.amount, open);
    btc += afterFee(gross);
    s.qty -= p.amount;
    if (s.qty === 0n) s.halfTaken = false;
  }
}

/** Buy pct% of total holdings, capped by the BTC left after sibling buys. */
function buy(a: Asset, s: AssetState, t: number, lp: number, pctIn: number): string {
  const e = equity();
  let committed = 0n;
  for (const [, o] of state) if (o.pending !== null && o.pending.side === 'buy') committed += o.pending.amount;
  const afford = Number(btc - committed) / Number(e);
  let pct = Math.min(pctIn, Math.floor(afford * 100));
  // Exact BigInt guard: never spend more than the free balance.
  while (pct >= 20 && (e * BigInt(pct)) / 100n > btc - committed) pct--;
  if (pct < 20) return HOLD;
  s.pending = { side: 'buy', amount: (e * BigInt(pct)) / 100n, t };
  // Fresh entry: anchor the trailing stop at the signal close; fill()
  // re-anchors it at the actual fill price.
  s.peakPos = lp;
  s.entered = true;
  return `{"action":"buy","pct":${pct}}\n`;
}

function sell(a: Asset, s: AssetState, t: number): string {
  s.pending = { side: 'sell', amount: s.qty, t };
  return '{"action":"sell","pct":100}\n';
}

/** Record an exit: Q6 cooldown start + v12 KILL2 losing-exit count. */
function markExit(s: AssetState, lp: number): void {
  if (s.qty > 0n && lp - s.entryLp <= 0) losingExits++;
  s.exitStep = step;
}

function decide(line: string): string {
  let c: { asset?: unknown; t?: unknown; open?: unknown; high?: unknown; low?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, high, low, close } = c;
  if (
    typeof asset !== 'string' ||
    !ASSETS.includes(asset as Asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof high !== 'string' ||
    typeof low !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(high) ||
    !/^[0-9]{1,20}$/.test(low) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const a = asset as Asset;
  const s = state.get(a)!;
  const tt = t as number;
  if (lastT !== tt) {
    // A step just completed for all assets: record its basket value
    // (mean of the three log closes) before moving on.
    if (step >= 0) {
      let sum = 0;
      for (const [, o] of state) sum += o.hist[o.hist.length - 1]!;
      basket.push(sum / 3);
    }
    step++;
    lastT = tt;
  }
  fill(s, BigInt(open), tt);
  s.latest = BigInt(close);
  const lp = Math.log(Number(BigInt(close)));
  s.hist.push(lp);
  s.histH.push(Math.log(Number(BigInt(high))));
  s.histL.push(Math.log(Number(BigInt(low))));

  const e = equity();
  if (e > peakEq) peakEq = e;

  // Portfolio drawdown brake: sell everything, cool off; when flat the peak
  // resets so the brake can never latch the bot off forever.
  if (step >= coolUntil && Number(e) < Number(peakEq) * (1 - BRAKE)) {
    if (s.qty > 0n) {
      coolUntil = step + COOL;
      markExit(s, lp);
      return sell(a, s, tt);
    }
    peakEq = e;
  }
  if (step < coolUntil) {
    if (s.qty > 0n) {
      markExit(s, lp);
      return sell(a, s, tt);
    }
    return HOLD;
  }

  const xs = s.hist;
  if (xs.length < SLOW_N + 2) return HOLD;
  const fast = ema(xs.slice(-SLOW_N), FAST_N);
  const slow = ema(xs, SLOW_N);
  const uptrend = fast > slow;

  if (s.qty > 0n) {
    if (lp > s.peakPos) s.peakPos = lp;
    // P3 staged ATR stops: the stop level is the highest of the trailing
    // stop (8% below the peak, the v2 rule) and the stage stop for the
    // position's unrealised gain. ATR is 0 until 25 closes exist, in
    // which case only the v2 trailing stop applies.
    // NOFLIP (v5): there is NO EMA-flip exit any more — a position exits
    // only on its stop (or the portfolio brake above). The flip exit was
    // removed after testing both directions (see STRATEGY.md).
    const gain = lp - s.entryLp;
    let stop = s.peakPos - Math.log1p(TRAIL);
    const atr = atrNow(s);
    if (atr > 0) {
      if (gain >= 4 * atr) {
        stop = Math.max(stop, s.peakPos - Math.log1p(Math.min(2 * atr, 0.04)));
      } else if (gain >= 2 * atr) {
        stop = Math.max(stop, s.entryLp + Math.log(1.007));
      } else {
        stop = Math.max(stop, s.entryLp - 3 * atr);
      }
    }
    if (lp < stop) {
      markExit(s, lp);
      return sell(a, s, tt);
    }
    // v13 PARTIAL6: sell HALF once at gain >= 6xATR; the rest rides
    // the P3 trail. Position stays open: no markExit, no cooldown.
    // Protocol math: sell pct = equity-share of half the position;
    // skip if the protocol cannot express it (pct < 20).
    if (!s.halfTaken && atr > 0 && gain >= 6 * atr) {
      const pv = value(s.qty, s.latest);
      const pct = Number((50n * pv) / e);
      if (pct >= 20) {
        s.halfTaken = true;
        const want = (e * BigInt(pct)) / 100n;
        const q = (want * PBTC) / s.latest;
        s.pending = { side: 'sell', amount: q < s.qty ? q : s.qty, t: tt };
        return `{"action":"sell","pct":${pct}}\n`;
      }
    }
    return HOLD;
  }

  // P5 must-trade failsafe: at step 216, if no buy has filled yet, buy
  // 20% (the protocol minimum) of the asset with the highest KER12, once.
  // The buy goes through the normal pending/fill path and then exits on
  // the normal rules. Never fires when the strategy trades on its own.
  if (!p5Fired && step >= P5_STEP && filledBuys === 0) {
    let hasPendingBuy = false;
    for (const [, o] of state) if (o.pending !== null && o.pending.side === 'buy') hasPendingBuy = true;
    if (!hasPendingBuy) {
      let best: Asset = ASSETS[0]!;
      let bestKer = -1;
      for (const o of ASSETS) {
        const k = ker(state.get(o)!);
        if (k > bestKer) {
          bestKer = k;
          best = o;
        }
      }
      if (best === a) {
        let committed = 0n;
        for (const [, o] of state) if (o.pending !== null && o.pending.side === 'buy') committed += o.pending.amount;
        if ((equity() * 20n) / 100n <= btc - committed) {
          s.pending = { side: 'buy', amount: (equity() * 20n) / 100n, t: tt };
          s.peakPos = lp;
          s.entered = true;
          p5Fired = true;
          return '{"action":"buy","pct":20}\n';
        }
      }
      return HOLD;
    }
  }

  // Q6 (v4): after an exit, no re-entry for 4 steps (1 hour) — a re-entry
  // signal that vanishes within an hour was noise, not a resumed trend.
  if (step < s.exitStep + 4) return HOLD;

  // v13 KILL1 (entry governance, tightened from v12 KILL2): after ONE
  // exit closed at a loss, the market has told this bot its entries are
  // being whipsawed; no new entries for the rest of the window — sit
  // in BTC. Winning exits never count, so a clean surge ride is
  // untouched. Paired block-bootstrap vs v12: 10/10 positive mean
  // diffs (+0.010..+0.031 with PARTIAL6), held-out seeds 6/6; KILL3
  // (looser) was 0/10, so the first losing exit is the informative one.
  if (losingExits >= 1) return HOLD;

  // Flat: BASKET (v5) first entry needs the basket signal (common
  // momentum), not the asset's own EMA/momentum; re-entry needs the
  // per-asset trend to re-confirm (uptrend + a new RE_N-candle high)
  // AND the basket to be in an uptrend (BASKET2 gate), so the bot comes
  // back within hours when a rally resumes instead of waiting out a
  // fixed 48-candle gate.
  if (!s.entered) {
    if (basketSignal()) return buy(a, s, tt, lp, targetPct(a));
    return HOLD;
  }
  // v12 RECONF: two-stage re-entry. A re-entry trigger (uptrend + new
  // RE_N high + basket uptrend) only ARMS the entry, recording the
  // breakout candle's midpoint; the buy happens on the NEXT candle if
  // its close holds at or above that midpoint (retest-and-hold), else
  // the trigger is cancelled and a fresh Q6 cooldown starts. Filters
  // one-candle false breakouts without demanding a peak reclaim.
  if (s.reconfStep >= 0) {
    const t0 = s.reconfStep;
    const mid = s.reconfMid;
    s.reconfStep = -1;
    if (step === t0 + 1 && lp >= mid && uptrend && basketUptrend()) {
      return buy(a, s, tt, lp, targetPct(a));
    }
    s.exitStep = step;
    return HOLD;
  }
  if (xs.length > RE_N && uptrend && basketUptrend() && lp >= Math.max(...xs.slice(-RE_N - 1, -1))) {
    s.reconfStep = step;
    s.reconfMid = (s.histH[s.histH.length - 1]! + s.histL[s.histL.length - 1]!) / 2;
    return HOLD;
  }
  return HOLD;
}

/** Every line of stdin, split on "\n" alone; each is answered before the next is read. */
async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(decide(line))) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
