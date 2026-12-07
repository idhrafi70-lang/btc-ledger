// BTC Ledger bot: diversified momentum entry + patient trend exits.
//
// Strategy ("surge rider", v2 hybrid), chosen by backtesting on the practice
// window (2026-12-01..04) and stress-tested on synthetic crash / rally /
// flat / wavy windows built from it:
//   - Enter on momentum: when an asset's BTC-quoted ratio is in a confirmed
//     uptrend (fast EMA above slow EMA) and has risen at least MOM_MIN over
//     the last MOM_N candles, buy a volatility-scaled share of holdings
//     (risk parity: size ~ 1/volatility of the ratio, so the wilder asset
//     gets the smaller position). Buys are sized against the BTC balance
//     left after sibling pending buys, so the three assets share the
//     balance instead of starving each other.
//   - Exit on a real trend break only: trailing stop TRAIL from the peak
//     since entry — anchored at the actual fill price (the next candle's
//     open), not the signal close, so a gap between signal and fill cannot
//     loosen or tighten the stop — or the fast EMA falling back under the
//     slow EMA. No take-profit and no exit on small pullbacks: the 0.6%
//     round-trip fee punishes active trading on 15-minute noise (~0.2-0.35%
//     a step).
//   - Re-enter after an exit on trend re-confirmation: uptrend again and a
//     new 12-candle high, instead of waiting for a 48-candle breakout —
//     the bot comes back within hours when a rally resumes, not 12 hours
//     later. (A momentum filter on re-entry was tried and rejected: it
//     cost more in rally windows than it saved in chop.)
//   - Portfolio drawdown brake: if total holdings fall BRAKE below their
//     peak, sell everything and cool off for COOL steps; when flat the peak
//     resets so the brake can never latch the bot off forever.
//   - Practice window: score 1.0494, final 1.0705 BTC, worst drawdown 1.97%,
//     9 trades. Stress (same rules, synthetic windows built from practice):
//     crash 1.0013, rally 1.0640, flat 1.0124, wavy 1.0630 — all above v1
//     (1.0470 / 0.9987 / 1.0579 / 0.9907 / 1.0450). A scale-in (leg-DP)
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
const TRAIL = 0.08; // trailing stop from peak since entry (8%)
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
  peakPos: number; // highest log close since entry
  entered: boolean; // has ever entered (re-entry then needs trend re-confirmation)
}

const state = new Map<Asset, AssetState>();
for (const a of ASSETS) {
  state.set(a, { qty: 0n, latest: 0n, pending: null, hist: [], peakPos: 0, entered: false });
}
let btc = PBTC;
let peakEq = PBTC;
let coolUntil = -1;
let step = -1;
let lastT: number | null = null;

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
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !ASSETS.includes(asset as Asset) ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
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

  const e = equity();
  if (e > peakEq) peakEq = e;

  // Portfolio drawdown brake: sell everything, cool off; when flat the peak
  // resets so the brake can never latch the bot off forever.
  if (step >= coolUntil && Number(e) < Number(peakEq) * (1 - BRAKE)) {
    if (s.qty > 0n) {
      coolUntil = step + COOL;
      return sell(a, s, tt);
    }
    peakEq = e;
  }
  if (step < coolUntil) {
    if (s.qty > 0n) return sell(a, s, tt);
    return HOLD;
  }

  const xs = s.hist;
  if (xs.length < SLOW_N + 2) return HOLD;
  const fast = ema(xs.slice(-SLOW_N), FAST_N);
  const slow = ema(xs, SLOW_N);
  const uptrend = fast > slow;

  if (s.qty > 0n) {
    if (lp > s.peakPos) s.peakPos = lp;
    if (Math.exp(s.peakPos - lp) - 1 > TRAIL) return sell(a, s, tt);
    if (!uptrend) return sell(a, s, tt);
    return HOLD;
  }

  // Flat: first entry needs momentum in a confirmed uptrend; after an exit,
  // re-entry needs the trend to re-confirm (uptrend + a new RE_N-candle
  // high), so the bot comes back within hours when a rally resumes instead
  // of waiting out a fixed 48-candle gate.
  if (!s.entered) {
    const mom = xs.length > MOM_N ? Math.exp(lp - xs[xs.length - MOM_N - 1]!) - 1 : 0;
    if (uptrend && mom >= MOM_MIN) return buy(a, s, tt, lp, targetPct(a));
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
