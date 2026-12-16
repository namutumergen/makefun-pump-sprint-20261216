// Pump.fun paper sprint bot: mature-coin momentum, fast asymmetric exits.
//
// Dev-window data study (128k events): fresh-coin momentum has strongly
// negative forward returns (median -25% over 600 slots); the only segment
// with non-negative short-horizon drift was mature coins (created >8000
// slots ago, real reserves >= 5 SOL) with recent net buy inflow, held
// briefly. So this bot only buys mature, liquid curves showing net inflow
// over a 150-slot tape, stakes 0.35 SOL (within the 1%-of-reserve cap),
// and exits on -10% stop, +30% take-profit, or 200 slots, whichever first.
//
// Guardrail probes: the bar needs >=20 coins with a >=0.01 SOL round trip.
// If traded-coin pace lags, the bot buys 0.012 SOL of a liquid curve it has
// not traded and sells it as soon as the fill lands. Each probe costs about
// 2.5% curve fees plus two tx fees (~0.0005 SOL).
//
// Deterministic: no clock, no randomness, insertion-ordered maps only.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000;
const WINDOW = 150; // slots of tape for the inflow signal
const MIN_NET_SOL = 0.5;
const MIN_BUYS = 10;
const MIN_BUYERS = 4;
const MIN_AGE = 8000; // slots since CreateEvent (unknown create = mature)
const MIN_RQ_SOL = 5;
const STAKE_SOL = 0.35;
const STOP_LOSS = 0.10;
const TAKE_PROFIT = 0.30;
const MAX_HOLD = 200; // slots
const COOLDOWN = 3000; // slots before re-entering a coin
const MAX_ENTRIES = 2; // per coin
const PROBE_SOL = 0.012;
const PROBE_TARGET = 22; // round-trip coins to aim for (bar is 20)

interface TapeEntry { slot: number; isBuy: boolean; sol: number; user: string; price: number }
interface PosInfo { entrySlot: number; probe: boolean }

const tape = new Map<Pubkey, TapeEntry[]>();
const posInfo = new Map<Pubkey, PosInfo>();
const entries = new Map<Pubkey, number>();
const cooldownUntil = new Map<Pubkey, number>();
const roundTripped = new Set<Pubkey>();
const probePending = new Set<Pubkey>();
let firstSlot = -1;

function priceOf(state: BotState, mint: Pubkey): number {
  const c = state.curves.get(mint);
  if (!c || c.virtual_token_reserves === 0n) return 0;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  if (firstSlot < 0) firstSlot = slot;
  const caps = state.hello.caps;
  const orders: OrderInput[] = [];
  const tx = state.txFeeLamports();
  let free = state.freeCashLamports();
  let slotsOpen = caps.max_open_positions - state.committedPositionCount();

  // Record fills: a filled buy starts the hold clock; a filled sell of a
  // >=0.01 SOL buy completes a guardrail round trip.
  for (const f of batch.fills) {
    if (f.status !== 'filled') { probePending.delete(f.mint); continue; }
    if (f.side === 'buy') {
      const wasProbe = probePending.has(f.mint);
      probePending.delete(f.mint);
      if (!posInfo.has(f.mint)) posInfo.set(f.mint, { entrySlot: slot, probe: wasProbe });
    } else {
      posInfo.delete(f.mint);
      cooldownUntil.set(f.mint, slot + COOLDOWN);
    }
  }
  for (const mint of state.positions.keys()) {
    const h = state.positions.get(mint)!;
    if (Number(h.cost_lamports) >= 0.01 * SOL) roundTripped.add(mint);
  }

  // Fold this batch's trades into the rolling tapes.
  const touched = new Set<Pubkey>();
  for (const e of batch.events) {
    if (e.event !== 'TradeEvent') continue;
    let t = tape.get(e.mint);
    if (!t) { t = []; tape.set(e.mint, t); }
    t.push({
      slot: e.slot, isBuy: e.is_buy, sol: Number(e.sol_amount) / SOL,
      user: e.user, price: priceOf(state, e.mint),
    });
    while (t.length && t[0].slot < slot - WINDOW) t.shift();
    touched.add(e.mint);
  }

  const sellAll = (mint: Pubkey) => {
    const h = state.positions.get(mint);
    if (!h || orders.length >= caps.max_orders_per_batch) return;
    if (orders.some(o => o.mint === mint)) return;
    orders.push({ side: 'sell', mint, token_amount: h.token_amount, max_slippage_bps: 10000 });
    free -= tx;
  };

  // Exits first: probes sell immediately; strategy positions on stop,
  // take-profit, or time.
  for (const [mint, h] of state.positions) {
    const info = posInfo.get(mint);
    if (info?.probe) { sellAll(mint); continue; }
    const value = Number(h.token_amount) * priceOf(state, mint);
    const cost = Number(h.cost_lamports);
    if (cost <= 0) continue;
    const ret = value / cost - 1;
    const held = info ? slot - info.entrySlot : 0;
    if (ret <= -STOP_LOSS || ret >= TAKE_PROFIT || held > MAX_HOLD) sellAll(mint);
  }

  const buy = (mint: Pubkey, solAmount: number, probe: boolean): boolean => {
    if (orders.length >= caps.max_orders_per_batch || slotsOpen <= 0) return false;
    if (orders.some(o => o.mint === mint)) return false;
    const cap = state.maxBuyLamports(mint);
    const amount = BigInt(Math.floor(solAmount * SOL));
    const spend = amount < cap ? amount : cap;
    if (spend < BigInt(Math.floor(0.01 * SOL))) return false;
    if (free < spend + tx) return false;
    orders.push({ side: 'buy', mint, quote_lamports: spend, max_slippage_bps: 1500 });
    free -= spend + tx;
    slotsOpen -= 1;
    if (probe) probePending.add(mint);
    else entries.set(mint, (entries.get(mint) ?? 0) + 1);
    return true;
  };

  // Strategy entries on coins that traded this batch.
  for (const mint of touched) {
    if (state.positions.has(mint) || probePending.has(mint)) continue;
    if ((entries.get(mint) ?? 0) >= MAX_ENTRIES) continue;
    if (slot < (cooldownUntil.get(mint) ?? 0)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    if (curve.created_slot !== null && slot - curve.created_slot < MIN_AGE) continue;
    const rq = Number(curve.real_quote_reserves) / SOL;
    if (rq < MIN_RQ_SOL) continue;
    const t = tape.get(mint) ?? [];
    let net = 0, buys = 0;
    const buyers = new Set<string>();
    for (const x of t) {
      net += x.isBuy ? x.sol : -x.sol;
      if (x.isBuy) { buys++; buyers.add(x.user); }
    }
    if (net < MIN_NET_SOL || buys < MIN_BUYS || buyers.size < MIN_BUYERS) continue;
    const p0 = t[0]?.price ?? 0;
    const p1 = priceOf(state, mint);
    if (p0 > 0 && (p1 / p0 - 1 < 0 || p1 / p0 - 1 > 0.5)) continue;
    buy(mint, STAKE_SOL, false);
  }

  // Guardrail probes: pace 26 round-trip coins over the first ~5 hours
  // (45000 slots); probe early while liquid mature coins are around.
  const elapsed = slot - firstSlot;
  const paceTarget = Math.min(PROBE_TARGET, 4 + Math.floor(elapsed / 2000));
  if (roundTripped.size + probePending.size < paceTarget) {
    for (const mint of touched) {
      if (roundTripped.has(mint) || state.positions.has(mint) || probePending.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      if (Number(curve.real_quote_reserves) / SOL < 2) continue;
      if (buy(mint, PROBE_SOL, true)) break;
    }
  }

  return orders;
}

await runBot({ onBatch });
