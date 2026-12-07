// BTC Ledger bot: diversified momentum entry + patient trend exits.
//
// Strategy ("surge rider", v4), chosen by backtesting on the practice
// window (2026-12-01..04) and stress-tested on synthetic crash / rally /
// flat / wavy windows built from it. v4 = v3 + three small additions, each
// validated ALONE in Python (v4_test.py) before porting, then combined:
//   - A1 vol-scaled momentum bar (first entries only): the 1% 12-candle
//     bar is below noise for the wilder assets, so the first entry needs
//     max(1%, 1 sigma over 12 candles) where sigma = sqrt(12) x rolling
//     24c vol. Effect: practice +0.0002 (RAY's first entry one step later
//     at a better price), rest identical.
//   - E3 flip confirmation: an EMA-flip exit fires immediately only when
//     the pullback from the peak is already >= 1%; otherwise the flip is
//     confirmed one candle later. A flip with almost no price damage is
//     usually EMA noise. Effect: rally +0.0001, wavy +0.0037.
//   - Q6 re-entry cooldown: after an exit, no re-entry for 4 steps (1h).
//     A re-entry signal that vanishes within an hour was noise. Effect:
//     flat +0.0070 (two losing RAY whipsaw round trips skipped), rest
//     identical. Combined v4 vs v3: practice 1.0496, crash 1.0013,
//     rally 1.0689, flat 1.0194, wavy 1.0659 — no regression anywhere.
//     Block-bootstrap (30 resamples) vs v3: mean +0.0035 (block 24, wins
//     19/30) / +0.0055 (block 72, wins 21/30).
//   - v3 base (P3+P5, unchanged): dynamic ATR trailing stops (P3) and the
//     must-trade failsafe at step 216 (P5). See STRATEGY.md for the full
//     history, including everything REJECTED after testing (v4 round:
//     takehalf, recheap, kersize, momsize, flash exit, corrsize, momexit,
//     pullback entry, donchian entry, rotation, vol-expansion gating,
//     breadth filter, brake cooldown — see V4-VALIDATION-2026-12-07.md).
//   - Enter on momentum: when an asset's BTC-quoted ratio is in a confirmed
//     uptrend (fast EMA above slow EMA) and has risen at least MOM_MIN over
//     the last MOM_N candles, buy a volatility-scaled share of holdings
//     (risk parity: size ~ 1/volatility of the ratio, so the wilder asset
//     gets the smaller position). Buys are sized against the BTC balance
//     left after sibling pending buys, so the three assets share the
//     balance instead of starving each other.
//   - Exit on a real trend break only: the staged ATR stop above, or the
//     fast EMA falling back under the slow EMA. No take-profit and no exit
//     on small pullbacks: the 0.6% round-trip fee punishes active trading
//     on 15-minute noise (~0.2-0.35% a step).
//   - Re-enter after an exit on trend re-confirmation: uptrend again and a
//     new 12-candle high, instead of waiting for a 48-candle breakout —
//     the bot comes back within hours when a rally resumes, not 12 hours
//     later. (A momentum filter on re-entry was tried and rejected: it
//     cost more in rally windows than it saved in chop.)
//   - Portfolio drawdown brake: if total holdings fall BRAKE below their
//     peak, sell everything and cool off for COOL steps; when flat the peak
//     resets so the brake can never latch the bot off forever.
//   - Practice window: score 1.0496, final 1.0707 BTC, worst drawdown 1.97%,
//     9 trades. Stress (same rules, synthetic windows built from practice):
//     crash 1.0013, rally 1.0689, flat 1.0194, wavy 1.0659 — flat and wavy
//     above v3 (1.0124 / 1.0630), rally slightly above v3 (1.0688), the
//     rest identical to v3. A scale-in (leg-DP)
//     overlay was built and tested in two principled forms; both failed
//     the gate (v1 form: practice -0.0025, wavy -0.0062; gated form: never
//     fired) and were removed — see STRATEGY.md.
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
const MOM_N = 12; // momentum lookback (candles)
const MOM_MIN = 0.01; // min 12-candle rise to enter (1%)
const RE_N = 12; // re-entry: new high over the last RE_N candles
const BUY_PCT = 40; // reference entry size (vol-scaled per asset, see targetPct)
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
  prevFlip: boolean; // E3 (v4): an EMA flip seen one candle ago, unconfirmed
  exitStep: number; // Q6 (v4): step of the last exit (re-entry blocked +4)
}

const state = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  state.set(a, { qty: 0n, latest: 0n, pending: null, hist: [], histH: [], histL: [], peakPos: 0, entryLp: 0, entered: false, prevFlip: false, exitStep: -100 });
}
let btc = PBTC;
let peakEq = PBTC;
let coolUntil = -1;
let step = -1;
let lastT: number | null = null;
let filledBuys = 0; // filled buy orders so far (P5 failsafe guard)
let p5Fired = false; // the P5 failsafe buy may only fire once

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
      filledBuys++;
    }
  } else {
    const gross = value(p.amount, open);
    btc += afterFee(gross);
    s.qty -= p.amount;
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
      s.exitStep = step; // Q6: the exit starts the re-entry cooldown
      return sell(a, s, tt);
    }
    peakEq = e;
  }
  if (step < coolUntil) {
    if (s.qty > 0n) {
      s.exitStep = step;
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
      s.exitStep = step; // Q6: the exit starts the re-entry cooldown
      return sell(a, s, tt);
    }
    if (!uptrend) {
      // E3 (v4): a flip with almost no price damage is likely EMA noise —
      // confirm it one candle; a flip after real (>= 1%) damage sells now.
      if (Math.exp(s.peakPos - lp) - 1 < 0.01) {
        if (s.prevFlip) {
          s.exitStep = step;
          return sell(a, s, tt);
        }
        s.prevFlip = true;
        return HOLD;
      }
      s.exitStep = step;
      return sell(a, s, tt);
    }
    s.prevFlip = false;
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

  // Flat: first entry needs momentum in a confirmed uptrend; after an exit,
  // re-entry needs the trend to re-confirm (uptrend + a new RE_N-candle
  // high), so the bot comes back within hours when a rally resumes instead
  // of waiting out a fixed 48-candle gate.
  if (!s.entered) {
    const mom = xs.length > MOM_N ? Math.exp(lp - xs[xs.length - MOM_N - 1]!) - 1 : 0;
    // A1 (v4): the 1% bar is below noise for the wilder assets — first
    // entries need max(1%, 1 sigma over 12 candles). Re-entries keep the
    // plain new-high rule (a vol bar there cost more in rally than it
    // saved in chop).
    const thresh = Math.max(MOM_MIN, Math.sqrt(MOM_N) * volNow(s));
    if (uptrend && mom >= thresh) return buy(a, s, tt, lp, targetPct(a));
    return HOLD;
  }
  if (xs.length > RE_N && uptrend && lp >= Math.max(...xs.slice(-RE_N - 1, -1))) {
    return buy(a, s, tt, lp, targetPct(a));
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
