// SharpTape: a pump.fun paper-trading bot for the replay harness.
//
// The harness greets the bot with a hello message (capital, caps, fees),
// then sends one batch per slot: the slot's chain events, marks and the
// fills of earlier orders. The bot answers each batch with buy/sell
// orders. Orders decided on slot s fill two slots later, so every entry
// has to survive a little adverse movement.
//
// Strategy, in one paragraph: most new curves die within minutes, so the
// bot only buys a curve in its first few slots whose opening tape already
// proves exceptional demand - many buys from many distinct wallets, a
// large net SOL inflow, a real reserve already in double digits, and a
// creator who has not sold. Dev-window grading showed this selectivity
// is what separates the bot from the fee drag of frequent trading: a
// handful of strong openings beats a hundred mediocre ones.
// Positions are small (the harness caps one batch's buys at 1% of the
// real reserve anyway). Exits are mechanical: take profit, stop loss, a
// trailing stop once a trade is well up, a maximum hold in slots, and an
// immediate exit if the creator dumps or the flow flips to net selling.
// A steady stream of qualifying entries also clears the guardrail pace
// of round trips on at least twenty distinct coins.
//
// Deterministic: no clock, no randomness, no environment reads. All
// iteration is over insertion-ordered maps fed by the batch stream, so
// two runs over the same data produce identical orders.

import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';
import type { Batch, BotState, OrderInput } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);

// Entry filters.
const MIN_AGE_SLOTS = 0;
const MAX_AGE_SLOTS = 3;
const WINDOW_SLOTS = 10;
const MIN_BUYS_IN_WINDOW = 5;
const MIN_BUYERS_IN_WINDOW = 8;
const MIN_NET_INFLOW_SOL = 16.0;
const MIN_REAL_RESERVE_SOL = 15;
const MAX_REAL_RESERVE_SOL = 50;
const MAX_CREATOR_BUY_SOL = 10;

// Sizing and exits.
const TARGET_BUY_SOL = 0.1;
const MIN_BUY_SOL = 0.02;
const TAKE_PROFIT = 1.12;
const STOP_LOSS = 0.96;
const TRAIL_ARM = 1.07;
const TRAIL_GIVEBACK = 0.96;
const MAX_HOLD_SLOTS = 120;
const REENTRY_COOLDOWN_SLOTS = 120;
const ENTRY_SLIPPAGE_BPS = 800;
const EXIT_SLIPPAGE_BPS = 1500;

interface TapePrint {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
}

interface CoinWatch {
  creator: string;
  createdSlot: number;
  creatorSold: boolean;
  creatorBoughtSol: number;
  prints: TapePrint[];
  lastTradeSlot: number;
}

interface OpenTrade {
  entrySlot: number;
  peakRatio: number;
  exitSent: boolean;
}

const watch = new Map<string, CoinWatch>();
const trades = new Map<string, OpenTrade>();
const cooledUntil = new Map<string, number>();
const attempted = new Set<string>();

function coinFor(mint: string, slot: number): CoinWatch {
  let coin = watch.get(mint);
  if (coin === undefined) {
    coin = {
      creator: '',
      createdSlot: slot,
      creatorSold: false,
      creatorBoughtSol: 0,
      prints: [],
      lastTradeSlot: slot,
    };
    watch.set(mint, coin);
  }
  return coin;
}

function ingest(batch: Batch): void {
  for (const event of batch.events) {
    if (event.event === 'CreateEvent') {
      const coin = coinFor(event.mint, event.slot);
      coin.creator = event.creator;
      coin.createdSlot = event.slot;
    } else if (event.event === 'TradeEvent') {
      const coin = coinFor(event.mint, event.slot);
      if (coin.creator === '') coin.creator = event.creator;
      const sol = Number(BigInt(event.quote_amount)) / SOL;
      coin.prints.push({ slot: event.slot, buy: event.is_buy, sol, user: event.user });
      coin.lastTradeSlot = event.slot;
      if (event.user === coin.creator) {
        if (event.is_buy) coin.creatorBoughtSol += sol;
        else coin.creatorSold = true;
      }
      // Keep only the recent tape; older prints cannot qualify an entry.
      const cutoff = event.slot - WINDOW_SLOTS * 3;
      while (coin.prints.length > 0 && coin.prints[0].slot < cutoff) coin.prints.shift();
    }
  }
}

function windowStats(coin: CoinWatch, slot: number) {
  let buys = 0;
  let net = 0;
  const buyers = new Set<string>();
  for (const print of coin.prints) {
    if (print.slot < slot - WINDOW_SLOTS) continue;
    if (print.buy) {
      buys += 1;
      net += print.sol;
      if (print.user !== coin.creator) buyers.add(print.user);
    } else {
      net -= print.sol;
    }
  }
  return { buys, buyers: buyers.size, net };
}

function recentNet(coin: CoinWatch, slot: number, span: number): number {
  let net = 0;
  for (const print of coin.prints) {
    if (print.slot < slot - span) continue;
    net += print.buy ? print.sol : -print.sol;
  }
  return net;
}

function valueRatio(state: BotState, mint: string): number | null {
  const holding = state.positions.get(mint);
  const curve = state.curves.get(mint);
  if (holding === undefined || curve === undefined) return null;
  if (holding.cost_lamports === 0n || curve.virtual_token_reserves === 0n) return null;
  const tokens = Number(holding.token_amount);
  const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
  return (tokens * price) / Number(holding.cost_lamports);
}

function exitOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, holding] of state.positions) {
    let trade = trades.get(mint);
    if (trade === undefined) {
      trade = { entrySlot: batch.slot, peakRatio: 1, exitSent: false };
      trades.set(mint, trade);
    }
    if (trade.exitSent) continue;
    const ratio = valueRatio(state, mint);
    if (ratio !== null && ratio > trade.peakRatio) trade.peakRatio = ratio;
    const coin = watch.get(mint);
    const held = batch.slot - trade.entrySlot;
    const flowTurned = coin !== undefined && held > 20 && recentNet(coin, batch.slot, 25) < -0.8;
    const creatorDumped = coin !== undefined && coin.creatorSold && held > 5;
    const shouldExit =
      creatorDumped ||
      flowTurned ||
      held >= MAX_HOLD_SLOTS ||
      (ratio !== null &&
        (ratio >= TAKE_PROFIT ||
          ratio <= STOP_LOSS ||
          (trade.peakRatio >= TRAIL_ARM && ratio <= trade.peakRatio * TRAIL_GIVEBACK)));
    if (shouldExit) {
      trade.exitSent = true;
      cooledUntil.set(mint, batch.slot + REENTRY_COOLDOWN_SLOTS);
      orders.push({
        side: 'sell',
        mint,
        token_amount: holding.token_amount,
        max_slippage_bps: EXIT_SLIPPAGE_BPS,
      });
    }
  }
  // Forget trades the account no longer holds and no exit is pending for.
  for (const mint of [...trades.keys()]) {
    if (!state.positions.has(mint)) trades.delete(mint);
  }
  return orders;
}

function entryOrders(state: BotState, batch: Batch, room: number): OrderInput[] {
  const orders: OrderInput[] = [];
  if (room <= 0) return orders;
  const candidates: { mint: string; score: number }[] = [];
  for (const [mint, coin] of watch) {
    if (state.positions.has(mint) || trades.has(mint)) continue;
    if ((cooledUntil.get(mint) ?? -1) > batch.slot) continue;
    const age = batch.slot - coin.createdSlot;
    if (age < MIN_AGE_SLOTS || age > MAX_AGE_SLOTS) continue;
    if (coin.creatorSold || coin.creatorBoughtSol > MAX_CREATOR_BUY_SOL) continue;
    const curve = state.curves.get(mint);
    if (curve === undefined || curve.complete) continue;
    const reserveSol = Number(curve.real_quote_reserves) / SOL;
    if (reserveSol < MIN_REAL_RESERVE_SOL || reserveSol > MAX_REAL_RESERVE_SOL) continue;
    const stats = windowStats(coin, batch.slot);
    if (stats.buys < MIN_BUYS_IN_WINDOW) continue;
    if (stats.buyers < MIN_BUYERS_IN_WINDOW) continue;
    if (stats.net < MIN_NET_INFLOW_SOL) continue;
    candidates.push({ mint, score: stats.net + stats.buyers * 0.25 });
  }
  candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
  for (const candidate of candidates) {
    if (orders.length >= room) break;
    const cap = state.maxBuyLamports(candidate.mint);
    const wanted = BigInt(Math.floor(TARGET_BUY_SOL * SOL));
    const size = cap < wanted ? (cap * 9n) / 10n : wanted;
    if (size < BigInt(Math.floor(MIN_BUY_SOL * SOL))) continue;
    if (size > state.freeCashLamports() / 4n) continue;
    attempted.add(candidate.mint);
    trades.set(candidate.mint, { entrySlot: batch.slot, peakRatio: 1, exitSent: false });
    orders.push({
      side: 'buy',
      mint: candidate.mint,
      quote_lamports: size,
      max_slippage_bps: ENTRY_SLIPPAGE_BPS,
    });
  }
  return orders;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    ingest(batch);
    const exits = exitOrders(state, batch);
    const maxPositions = state.hello.caps.max_open_positions;
    const room = maxPositions - state.committedPositionCount();
    const entries = entryOrders(state, batch, room);
    const cap = state.hello.caps.max_orders_per_batch;
    return [...exits, ...entries].slice(0, cap);
  },
});
