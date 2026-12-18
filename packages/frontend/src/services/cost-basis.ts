// Real cost-basis accounting for a Stellar wallet.
//
// Method (documented, average cost per asset):
//   1. History events are derived from Horizon account history (payments,
//      trades, liquidity-pool effects) and from Blend supply/withdraw events
//      when such a source is available. Trades contribute two legs: the
//      received asset is acquired and the given asset is disposed of.
//   2. Every event is priced in USD at its event time through the injected
//      price oracle (`PriceAt`). The USD value of a trade's consideration
//      (the opposite leg) is the unit cost/proceed of the traded asset.
//   3. Acquisitions add `units * unitUsd` to the asset's cost pool;
//      disposals remove units at the current average cost and realise
//      `(unitUsd - averageUnitCost) * units`.
//   4. The portfolio cost basis is the sum of the remaining cost pools, and
//      the PnL tile shows `currentValueUsd - costBasisUsd`.
//   5. There is no fallback factor. When the history is truncated, an asset
//      cannot be priced, or a disposal exceeds everything ever acquired, the
//   outcome status is not `ok` and the UI must render "—" with a tooltip.

/** Canonical asset id: `XLM` for native lumens, `CODE:ISSUER` otherwise. */
export type AssetId = string;

export type PortfolioEventSource = 'payment' | 'trade' | 'effect' | 'blend';

export interface PortfolioEvent {
  /** `acquire` brings units into the wallet, `dispose` removes them. */
  kind: 'acquire' | 'dispose';
  asset: AssetId;
  units: number;
  /** Opposite leg of a trade: what was given (acquire) or received (dispose). */
  consideration?: { asset: AssetId; units: number } | null;
  ts: number;
  source: PortfolioEventSource;
}

export interface PricedEvent extends PortfolioEvent {
  /** USD price of one unit for this event leg, or null when unpriced. */
  unitUsd: number | null;
}

export interface CostBasisEntry {
  asset: AssetId;
  units: number;
  costUsd: number;
  /** Average cost per unit; null while the asset is fully disposed. */
  avgUnitCostUsd: number | null;
  unpriced: boolean;
}

export interface CostBasisResult {
  entries: CostBasisEntry[];
  /** Sum of the cost still held, in USD. */
  costBasisUsd: number;
  /** `currentValueUsd - costBasisUsd`, or null while any input is unpriced. */
  unrealizedPnlUsd: number | null;
  realizedPnlUsd: number | null;
  unpricedAssets: AssetId[];
  /** True when a disposal exceeds everything the history ever acquired. */
  overSold: boolean;
}

export type CostBasisStatus = 'ok' | 'empty' | 'unpriced' | 'incomplete';

export interface CostBasisOutcome {
  status: CostBasisStatus;
  costBasisUsd: number | null;
  pnlUsd: number | null;
  /** Human-readable explanation rendered as the tile's tooltip. */
  reason: string;
}

/** Resolves the USD price of one unit of `asset` at (or nearest to) `ts`. */
export type PriceAt = (asset: AssetId, ts: number) => Promise<number | null>;

export const COST_BASIS_OK_REASON =
  'Average-cost basis built from Horizon payments, trades and liquidity-pool effects, plus Blend supply/withdraw events when available, each priced in USD at its event time.';
export const COST_BASIS_EMPTY_REASON =
  'No history events were found for this wallet, so no cost-basis PnL is shown.';
export const COST_BASIS_UNPRICED_REASON =
  'Some history events could not be priced in USD at their event time, so no cost-basis PnL is shown.';
export const COST_BASIS_INCOMPLETE_REASON =
  'The wallet history is incomplete (pagination stopped early or disposals exceed tracked acquisitions), so no cost-basis PnL is shown.';
export const COST_BASIS_LOAD_FAILED_REASON =
  'Portfolio history could not be loaded, so no cost-basis PnL is shown.';

const DAY_MS = 24 * 60 * 60 * 1000;

function toFiniteNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

/** Average-cost walkthrough of priced events, oldest first (input order is irrelevant). */
export function averageCostBasis(events: PricedEvent[], currentValueUsd: number): CostBasisResult {
  const pools = new Map<AssetId, { units: number; costUsd: number; unpriced: boolean }>();
  const unpricedAssets = new Set<AssetId>();
  let realizedPnlUsd: number | null = 0;
  let overSold = false;
  let pricedEventCount = 0;

  const pool = (asset: AssetId) => {
    let entry = pools.get(asset);
    if (!entry) {
      entry = { units: 0, costUsd: 0, unpriced: false };
      pools.set(asset, entry);
    }
    return entry;
  };

  [...events]
    .sort((a, b) => a.ts - b.ts)
    .forEach((event) => {
      const units = Math.abs(toFiniteNumber(event.units));
      if (units <= 0) return;
      const target = pool(event.asset);

      if (event.unitUsd === null) {
        target.unpriced = true;
        unpricedAssets.add(event.asset);
      } else {
        pricedEventCount += 1;
      }

      if (event.kind === 'acquire') {
        target.units += units;
        target.costUsd += event.unitUsd === null ? 0 : units * event.unitUsd;
        return;
      }

      const avg = target.units > 0 ? target.costUsd / target.units : null;
      const removedCost = avg === null ? 0 : Math.min(units, target.units) * avg;
      target.costUsd -= removedCost;
      if (!event.consideration && units > target.units) {
        // A plain outflow of units the history never acquired is a gap; the
        // same cannot be said of a trade leg whose consideration already
        // carried the cost of the acquired asset.
        overSold = true;
      }
      target.units = Math.max(0, target.units - units);

      if (event.unitUsd === null) {
        realizedPnlUsd = null;
      } else if (avg !== null && realizedPnlUsd !== null) {
        realizedPnlUsd += (event.unitUsd - avg) * units;
      }
    });

  const entries: CostBasisEntry[] = [...pools.entries()].map(([asset, state]) => ({
    asset,
    units: state.units,
    costUsd: state.costUsd,
    avgUnitCostUsd: state.units > 0 ? state.costUsd / state.units : null,
    unpriced: state.unpriced,
  }));

  const costBasisUsd = entries.reduce((sum, entry) => sum + entry.costUsd, 0);
  const pnlKnown = unpricedAssets.size === 0 && pricedEventCount > 0 && realizedPnlUsd !== null;

  return {
    entries,
    costBasisUsd,
    unrealizedPnlUsd: pnlKnown ? currentValueUsd - costBasisUsd : null,
    realizedPnlUsd,
    unpricedAssets: [...unpricedAssets],
    overSold,
  };
}

/** Turns a raw cost-basis result into the outcome the dashboard renders. */
export function summarizeCostBasis(result: CostBasisResult, currentValueUsd: number): CostBasisOutcome {
  if (result.entries.length === 0) {
    return { status: 'empty', costBasisUsd: null, pnlUsd: null, reason: COST_BASIS_EMPTY_REASON };
  }
  if (result.overSold) {
    return { status: 'incomplete', costBasisUsd: null, pnlUsd: null, reason: COST_BASIS_INCOMPLETE_REASON };
  }
  if (result.unrealizedPnlUsd === null) {
    return { status: 'unpriced', costBasisUsd: null, pnlUsd: null, reason: COST_BASIS_UNPRICED_REASON };
  }
  return {
    status: 'ok',
    costBasisUsd: result.costBasisUsd,
    pnlUsd: currentValueUsd - result.costBasisUsd,
    reason: COST_BASIS_OK_REASON,
  };
}

function priceKey(asset: AssetId, ts: number): string {
  return `${asset}|${Math.floor(ts / DAY_MS)}`;
}

/** USD price of one unit for an event leg, preferring the consideration leg. */
async function resolveUnitUsd(
  event: PortfolioEvent,
  priceAt: PriceAt,
  memo: Map<string, Promise<number | null>>,
): Promise<number | null> {
  const lookup = (asset: AssetId, ts: number): Promise<number | null> => {
    const key = priceKey(asset, ts);
    let pending = memo.get(key);
    if (!pending) {
      pending = Promise.resolve(priceAt(asset, ts)).catch(() => null);
      memo.set(key, pending);
    }
    return pending;
  };

  const consideration = event.consideration;
  if (consideration && consideration.units > 0 && event.units > 0) {
    const considerationUsd = await lookup(consideration.asset, event.ts);
    if (considerationUsd !== null) {
      return (considerationUsd * consideration.units) / event.units;
    }
  }

  return lookup(event.asset, event.ts);
}

/** Prices every event and reduces the history to one dashboard outcome. */
export async function buildCostBasisOutcome(
  events: PortfolioEvent[],
  currentValueUsd: number,
  priceAt: PriceAt,
): Promise<CostBasisOutcome> {
  if (events.length === 0) {
    return { status: 'empty', costBasisUsd: null, pnlUsd: null, reason: COST_BASIS_EMPTY_REASON };
  }

  const memo = new Map<string, Promise<number | null>>();
  const priced: PricedEvent[] = [];
  for (const event of events) {
    priced.push({ ...event, unitUsd: await resolveUnitUsd(event, priceAt, memo) });
  }

  return summarizeCostBasis(averageCostBasis(priced, currentValueUsd), currentValueUsd);
}
