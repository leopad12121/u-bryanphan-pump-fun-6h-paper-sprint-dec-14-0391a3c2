// Launch-window sniper for the pumpfun-replay/v2 harness.
//
// Idea: most pump.fun coins die within slots of creation, and the ones that
// run usually show it immediately -- a few non-creator buyers pile in during
// the first couple of slots while the creator is still holding. So this bot
// only buys coins in that first window, only once the creator's own opening
// buy has shown and was modest (no opening buy yet means the creator's move
// is still to come; a huge one means the dump is loaded), and only
// after other buyers have shown up without outselling their buys. Exits are
// fast and mechanical: ride a runner with a trailing stop instead of a fixed
// take-profit, cut at -50%, leave the moment the creator sells, and never
// hold past 60 slots.
//
// Sizing is capped by the harness at 1% of a coin's real SOL reserves per
// reply, which is usually far below the 0.2 SOL ceiling on a newborn coin,
// so most positions are a single small capped buy. Only when that first
// piece lands under the 0.01 SOL round-trip guardrail bar is the order split
// into pieces, topped up in later batches until the bar is met.
//
// The strategy is a pure function of the batches it is fed: no clock, no
// randomness, no I/O, so a regrade reproduces the same orders.

import type { Batch, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000n;

// Entry window and filters.
const ENTRY_WINDOW_SLOTS = 2; // buy only within this many slots of CreateEvent
const MIN_REAL_RESERVE = 300_000_000n; // 0.3 SOL: below this the 1% cap is dust
const MAX_REAL_RESERVE = 30_000_000_000n; // 30 SOL: already ran, too late
const MAX_CREATOR_BUY = 2_500_000_000n; // creator opening buy ceiling, 2.5 SOL
const MIN_OTHER_BUY_TRADES = 2;
const MAX_OTHER_BUYERS = 2; // 1-2 distinct non-creator buyers, not a crowd yet

// Sizing.
const TARGET_SPEND = 200_000_000n; // 0.2 SOL per coin at most, usually cap-bound
const MIN_PIECE = 3_000_000n; // 0.003 SOL: the cap at the 0.3 SOL reserve floor
const ROUND_TRIP_BAR = 10_000_000n; // 0.01 SOL guardrail minimum per coin
const TOPUP_WINDOW_SLOTS = 30; // stop adding after this age

// Exits.
const MAX_HOLD_SLOTS = 60;
const STOP_LOSS_RATIO = 0.5; // value/cost at or below this: out
const TRAIL_ARM_RATIO = 1.05; // trailing stop arms once up 5%
const TRAIL_PULLBACK = 0.97; // ...and exits on a 3% pullback from the peak

const BUY_SLIPPAGE_BPS = 5000;
const SELL_SLIPPAGE_BPS = 9000; // an exit that rejects is worse than a bad fill

interface Coin {
  mint: Pubkey;
  createdSlot: number;
  creator: Pubkey;
  creatorBuy: bigint; // creator's first buy (the opening buy)
  creatorSold: boolean;
  otherBuyTrades: number;
  otherBuyers: Set<Pubkey>;
  boughtByOthers: bigint;
  soldByOthers: bigint;
  realReserve: bigint;
  // Our position bookkeeping.
  candidate: boolean; // entry filters passed at some trade inside the window
  entered: boolean; // initial buy sent
  spent: bigint; // lamports committed to buys (sent, filled or not)
  firstBuySlot: number;
  peakRatio: number; // best value/cost seen while holding
}

export class Sniper {
  #coins = new Map<Pubkey, Coin>();
  #sentBuys = new Map<string, { mint: Pubkey; size: bigint }>();
  #orderSeq = 0;

  onBatch(state: BotState, batch: Batch): OrderInput[] {
    // A buy that rejected or failed spent nothing: give its budget back so a
    // later piece (or a fresh entry, still inside the window) can use it.
    for (const fill of batch.fills) {
      const sent = this.#sentBuys.get(fill.client_id);
      if (!sent) continue;
      this.#sentBuys.delete(fill.client_id);
      if (fill.status === 'filled') continue;
      const coin = this.#coins.get(sent.mint);
      if (!coin) continue;
      coin.spent -= sent.size;
      if (coin.spent <= 0n && !state.positions.has(sent.mint)) {
        coin.spent = 0n;
        coin.entered = false;
        coin.firstBuySlot = -1;
      }
    }
    for (const ev of batch.events) this.#observe(ev);
    const orders: OrderInput[] = [];
    this.#exits(state, batch, orders);
    this.#entries(state, batch, orders);
    return orders.slice(0, state.hello.caps.max_orders_per_batch);
  }

  #observe(ev: Batch['events'][number]): void {
    if (ev.event === 'CreateEvent') {
      if (!this.#coins.has(ev.mint)) {
        this.#coins.set(ev.mint, {
          mint: ev.mint,
          createdSlot: ev.slot,
          creator: ev.creator,
          creatorBuy: 0n,
          creatorSold: false,
          otherBuyTrades: 0,
          otherBuyers: new Set(),
          boughtByOthers: 0n,
          soldByOthers: 0n,
          realReserve: 0n,
          candidate: false,
          entered: false,
          spent: 0n,
          firstBuySlot: -1,
          peakRatio: 0,
        });
      }
      return;
    }
    if (ev.event !== 'TradeEvent') return;
    const coin = this.#coins.get(ev.mint);
    if (!coin) return; // a coin created before the window: never entered
    coin.realReserve = BigInt(ev.real_quote_reserves);
    const amount = BigInt(ev.quote_amount);
    if (ev.user === coin.creator) {
      if (ev.is_buy) {
        if (coin.creatorBuy === 0n) coin.creatorBuy = amount;
      } else {
        coin.creatorSold = true;
      }
    } else if (ev.is_buy) {
      coin.otherBuyTrades += 1;
      coin.otherBuyers.add(ev.user);
      coin.boughtByOthers += amount;
    } else {
      coin.soldByOthers += amount;
    }
    // Judge the entry filters trade by trade, not at batch end: by the end of
    // a busy slot the buyer count, reserves and sell flow have usually moved
    // past the launch-window shape this strategy wants, even though it was
    // there moments earlier in the same batch.
    if (!coin.candidate && !coin.entered && ev.slot - coin.createdSlot <= ENTRY_WINDOW_SLOTS) {
      coin.candidate =
        coin.realReserve >= MIN_REAL_RESERVE &&
        coin.realReserve <= MAX_REAL_RESERVE &&
        coin.creatorBuy > 0n && coin.creatorBuy <= MAX_CREATOR_BUY &&
        !coin.creatorSold &&
        coin.otherBuyTrades >= MIN_OTHER_BUY_TRADES &&
        coin.otherBuyers.size >= 1 &&
        coin.otherBuyers.size <= MAX_OTHER_BUYERS &&
        coin.soldByOthers <= coin.boughtByOthers;
    }
  }

  /** Current value of the holding over its cost, from the latest curve. */
  #ratio(state: BotState, mint: Pubkey): number | null {
    const holding = state.positions.get(mint);
    const curve = state.curves.get(mint);
    if (!holding || !curve || holding.cost_lamports === 0n) return null;
    if (curve.virtual_token_reserves === 0n) return null;
    const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
    const value = Number(holding.token_amount) * price;
    return value / Number(holding.cost_lamports);
  }

  #pendingMints(state: BotState, side: 'buy' | 'sell'): Set<Pubkey> {
    const mints = new Set<Pubkey>();
    for (const p of state.pending.values()) if (p.order.side === side) mints.add(p.order.mint);
    return mints;
  }

  #exits(state: BotState, batch: Batch, orders: OrderInput[]): void {
    const selling = this.#pendingMints(state, 'sell');
    for (const [mint, holding] of state.positions) {
      const coin = this.#coins.get(mint);
      if (!coin || selling.has(mint)) continue;
      if (state.curves.get(mint)?.complete) continue; // harness closes it
      const ratio = this.#ratio(state, mint);
      if (ratio !== null && ratio > coin.peakRatio) coin.peakRatio = ratio;
      const heldSlots = batch.slot - coin.firstBuySlot;
      const trailing =
        ratio !== null && coin.peakRatio >= TRAIL_ARM_RATIO && ratio <= coin.peakRatio * TRAIL_PULLBACK;
      const stopped = ratio !== null && ratio <= STOP_LOSS_RATIO;
      if (coin.creatorSold || stopped || trailing || heldSlots >= MAX_HOLD_SLOTS) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: holding.token_amount,
          max_slippage_bps: SELL_SLIPPAGE_BPS,
        });
      }
    }
  }

  #entries(state: BotState, batch: Batch, orders: OrderInput[]): void {
    const buying = this.#pendingMints(state, 'buy');
    const selling = this.#pendingMints(state, 'sell');
    let freeSlots = state.hello.caps.max_open_positions - state.committedPositionCount();
    let freeCash = state.freeCashLamports();
    const txFee = state.txFeeLamports();

    // Fresh candidates first, strongest other-buyer flow first; then top-ups
    // of positions already open.
    const fresh: Coin[] = [];
    const topups: Coin[] = [];
    for (const coin of this.#coins.values()) {
      const age = batch.slot - coin.createdSlot;
      if (!coin.entered) {
        if (!coin.candidate || age > ENTRY_WINDOW_SLOTS) continue;
        fresh.push(coin);
      } else if (
        age <= TOPUP_WINDOW_SLOTS &&
        coin.spent < ROUND_TRIP_BAR &&
        state.positions.has(coin.mint) &&
        !coin.creatorSold &&
        !selling.has(coin.mint)
      ) {
        topups.push(coin);
      }
    }
    fresh.sort((a, b) =>
      a.boughtByOthers === b.boughtByOthers ? a.createdSlot - b.createdSlot : a.boughtByOthers > b.boughtByOthers ? -1 : 1,
    );

    const place = (coin: Coin): boolean => {
      if (buying.has(coin.mint)) return false;
      const cap = state.maxBuyLamports(coin.mint);
      const remaining = (coin.entered ? ROUND_TRIP_BAR : TARGET_SPEND) - coin.spent;
      const size = cap < remaining ? cap : remaining;
      if (size < MIN_PIECE && size < remaining) return false; // a final small piece that reaches the bar is fine
      if (size + txFee > freeCash) return false;
      const clientId = `b${++this.#orderSeq}`;
      orders.push({
        side: 'buy',
        mint: coin.mint,
        quote_lamports: size,
        max_slippage_bps: BUY_SLIPPAGE_BPS,
        client_id: clientId,
      });
      this.#sentBuys.set(clientId, { mint: coin.mint, size });
      coin.spent += size;
      freeCash -= size + txFee;
      buying.add(coin.mint);
      return true;
    };

    for (const coin of fresh) {
      if (freeSlots <= 0) break;
      if (place(coin)) {
        coin.entered = true;
        coin.firstBuySlot = batch.slot;
        freeSlots -= 1;
      }
    }
    for (const coin of topups) place(coin);

    // Coins far past any window we act on only cost memory; drop the ones we
    // never entered once they cannot be entered or topped up.
    if (batch.seq % 512 === 0) {
      for (const [mint, coin] of this.#coins) {
        if (!coin.entered && batch.slot - coin.createdSlot > ENTRY_WINDOW_SLOTS) this.#coins.delete(mint);
      }
    }
  }
}

export { LAMPORTS };
