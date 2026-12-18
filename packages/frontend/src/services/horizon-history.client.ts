// Paginated, cached Horizon account-history reader that reduces a wallet's
// payments, trades and effects into cost-basis events.
//
// Paging: each resource is requested ascending with `cursor` continuation and
// a page cap; hitting the cap marks the history incomplete instead of
// silently truncating it. Caching: every (horizon base URL, resource, wallet)
// triple is cached for a TTL with in-flight request de-duplication, so the
// 30s dashboard auto-refresh never re-walks Horizon for a warm wallet.

import type { AssetId, PortfolioEvent } from './cost-basis';

export interface HorizonRecord {
  [field: string]: unknown;
}

export interface HorizonHistoryResult {
  records: HorizonRecord[];
  /** False when the page cap was hit before Horizon reported the end. */
  complete: boolean;
}

export interface PortfolioHistoryResult {
  events: PortfolioEvent[];
  complete: boolean;
}

export interface HorizonHistoryOptions {
  horizonUrl: string;
  fetchImpl?: typeof fetch;
  /** Page size requested from Horizon (1-200). */
  limit?: number;
  /** Maximum pages walked per resource before declaring the history incomplete. */
  maxPages?: number;
  /** Cache lifetime for a fully walked resource (default 5 minutes). */
  cacheTtlMs?: number;
  now?: () => number;
  /** Optional Blend supply/withdraw event source, appended when available. */
  blendEvents?: (address: string) => Promise<PortfolioEvent[]>;
}

type HistoryResource = 'payments' | 'trades' | 'effects';

const DEFAULT_LIMIT = 50;
const DEFAULT_MAX_PAGES = 10;
const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry {
  expiresAt: number;
  result?: HorizonHistoryResult;
  inflight?: Promise<HorizonHistoryResult>;
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function positiveNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** `native` -> `XLM`; `CODE:ISSUER` stays as-is; unrepresentable assets -> null. */
export function canonicalAsset(type: unknown, code: unknown, issuer: unknown): AssetId | null {
  const assetType = str(type);
  if (assetType === 'native') return 'XLM';
  const assetCode = str(code);
  if (!assetType || !assetCode) return null;
  const assetIssuer = str(issuer);
  return assetIssuer ? `${assetCode}:${assetIssuer}` : assetCode;
}

function horizonTimestamp(record: HorizonRecord): number | null {
  const raw = str(record.created_at) ?? str(record.ledger_close_time) ?? str(record.closed_at);
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function event(
  partial: Omit<PortfolioEvent, 'source'>,
  source: PortfolioEvent['source'],
): PortfolioEvent | null {
  const ts = partial.ts;
  if (!Number.isFinite(ts) || !(partial.units > 0)) return null;
  return { ...partial, source };
}

/** Horizon payment (including path payments) -> acquire/dispose events. */
export function paymentEvents(record: HorizonRecord, address: string): PortfolioEvent[] {
  if (record.transaction_successful === false) return [];

  const ts = horizonTimestamp(record);
  if (ts === null) return [];

  const to = str(record.to);
  const from = str(record.from);
  const events: PortfolioEvent[] = [];

  if (to === address) {
    const asset = canonicalAsset(record.asset_type, record.asset_code, record.asset_issuer);
    const units = positiveNumber(record.amount);
    if (asset) {
      const created = event({ kind: 'acquire', asset, units, ts }, 'payment');
      if (created) events.push(created);
    }
  }

  if (from === address) {
    // Path payments spend `source_asset`/`source_amount`; plain payments spend
    // `asset`/`amount`.
    const sourceAssetType = record.source_asset_type === undefined ? record.asset_type : record.source_asset_type;
    const sourceAssetCode = record.source_asset_code === undefined ? record.asset_code : record.source_asset_code;
    const sourceAssetIssuer = record.source_asset_issuer === undefined ? record.asset_issuer : record.source_asset_issuer;
    const asset = canonicalAsset(sourceAssetType, sourceAssetCode, sourceAssetIssuer);
    const units = record.source_amount === undefined ? positiveNumber(record.amount) : positiveNumber(record.source_amount);
    if (asset) {
      const created = event({ kind: 'dispose', asset, units, ts }, 'payment');
      if (created) events.push(created);
    }
  }

  return events;
}

interface TradeSide {
  asset: AssetId | null;
  units: number;
}

function tradeSide(prefix: 'base' | 'counter', record: HorizonRecord): TradeSide {
  const typeKey = `${prefix}_asset_type`;
  const codeKey = `${prefix}_asset_code`;
  const issuerKey = `${prefix}_asset_issuer`;
  return {
    asset: canonicalAsset(record[typeKey], record[codeKey], record[issuerKey]),
    units: positiveNumber(record[`${prefix}_amount`]),
  };
}

/** Horizon trade -> acquire of the received asset plus dispose of the given one. */
export function tradeEvents(record: HorizonRecord, address: string): PortfolioEvent[] {
  const ts = horizonTimestamp(record);
  if (ts === null) return [];

  const base = tradeSide('base', record);
  const counter = tradeSide('counter', record);

  let buy: TradeSide;
  let sell: TradeSide;
  if (str(record.base_account) === address) {
    // The base side sold base and received counter.
    buy = counter;
    sell = base;
  } else if (str(record.counter_account) === address) {
    buy = base;
    sell = counter;
  } else {
    return [];
  }

  const events: PortfolioEvent[] = [];
  if (buy.asset && sell.asset) {
    const acquire = event(
      {
        kind: 'acquire',
        asset: buy.asset,
        units: buy.units,
        consideration: { asset: sell.asset, units: sell.units },
        ts,
      },
      'trade',
    );
    const dispose = event(
      {
        kind: 'dispose',
        asset: sell.asset,
        units: sell.units,
        consideration: { asset: buy.asset, units: buy.units },
        ts,
      },
      'trade',
    );
    if (acquire) events.push(acquire);
    if (dispose) events.push(dispose);
  }
  return events;
}

interface EffectReserve {
  asset?: string;
  amount?: string | number;
}

/** Horizon effect -> liquidity-pool deposit/withdraw legs. */
export function effectEvents(record: HorizonRecord, address: string): PortfolioEvent[] {
  void address;
  const ts = horizonTimestamp(record);
  if (ts === null) return [];

  const reserves =
    record.type === 'liquidity_pool_deposited'
      ? Array.isArray(record.reserves_deposited) ? (record.reserves_deposited as EffectReserve[]) : []
      : record.type === 'liquidity_pool_withdrew'
        ? Array.isArray(record.reserves_received) ? (record.reserves_received as EffectReserve[]) : []
        : [];

  const kind: PortfolioEvent['kind'] | null =
    record.type === 'liquidity_pool_deposited' ? 'acquire'
      : record.type === 'liquidity_pool_withdrew' ? 'dispose'
        : null;
  if (!kind) return [];

  const events: PortfolioEvent[] = [];
  reserves.forEach((reserve) => {
    const rawAsset = str(reserve.asset);
    if (!rawAsset) return;
    const asset = rawAsset === 'native' ? 'XLM' : rawAsset;
    const created = event({ kind, asset, units: positiveNumber(reserve.amount), ts }, 'effect');
    if (created) events.push(created);
  });
  return events;
}

export class HorizonHistoryClient {
  private readonly horizonUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly limit: number;
  private readonly maxPages: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly blendEvents?: (address: string) => Promise<PortfolioEvent[]>;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: HorizonHistoryOptions) {
    this.horizonUrl = options.horizonUrl.replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL) => fetch(input));
    this.limit = Math.min(200, Math.max(1, Math.floor(options.limit ?? DEFAULT_LIMIT)));
    this.maxPages = Math.max(1, Math.floor(options.maxPages ?? DEFAULT_MAX_PAGES));
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.now = options.now ?? (() => Date.now());
    this.blendEvents = options.blendEvents;
  }

  async payments(address: string): Promise<HorizonHistoryResult> {
    return this.fetchResource(address, 'payments');
  }

  async trades(address: string): Promise<HorizonHistoryResult> {
    return this.fetchResource(address, 'trades');
  }

  async effects(address: string): Promise<HorizonHistoryResult> {
    return this.fetchResource(address, 'effects');
  }

  /**
   * Reduced cost-basis events for a wallet. A failing resource degrades the
   * result to `complete: false` instead of discarding the other resources.
   */
  async events(address: string): Promise<PortfolioHistoryResult> {
    const resources: HistoryResource[] = ['payments', 'trades', 'effects'];
    const settled = await Promise.all(
      resources.map(async (resource) => {
        try {
          return await this.fetchResource(address, resource);
        } catch {
          return { records: [], complete: false } satisfies HorizonHistoryResult;
        }
      }),
    );

    const mappers: Array<(record: HorizonRecord) => PortfolioEvent[]> = [
      (record) => paymentEvents(record, address),
      (record) => tradeEvents(record, address),
      (record) => effectEvents(record, address),
    ];

    const events: PortfolioEvent[] = [];
    settled.forEach((result, index) => {
      result.records.forEach((record) => {
        events.push(...mappers[index](record));
      });
    });

    let complete = settled.every((result) => result.complete);

    if (this.blendEvents) {
      try {
        events.push(...(await this.blendEvents(address)));
      } catch {
        complete = false;
      }
    }

    return { events, complete };
  }

  private fetchResource(address: string, resource: HistoryResource): Promise<HorizonHistoryResult> {
    const key = `${this.horizonUrl}|${resource}|${address}`;
    const cached = this.cache.get(key);
    if (cached?.result && cached.expiresAt > this.now()) return Promise.resolve(cached.result);
    if (cached?.inflight) return cached.inflight;

    const inflight = this.loadResource(address, resource)
      .then((result) => {
        this.cache.set(key, { expiresAt: this.now() + this.cacheTtlMs, result });
        return result;
      })
      .catch((error: unknown) => {
        this.cache.delete(key);
        throw error;
      });

    this.cache.set(key, { expiresAt: 0, inflight });
    return inflight;
  }

  private async loadResource(address: string, resource: HistoryResource): Promise<HorizonHistoryResult> {
    const records: HorizonRecord[] = [];
    let cursor = '';
    let pages = 0;
    let truncated = false;

    for (;;) {
      const url =
        `${this.horizonUrl}/accounts/${encodeURIComponent(address)}/${resource}` +
        `?order=asc&limit=${this.limit}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`;
      const response = await this.fetchImpl(url, { headers: { Accept: 'application/json' } });
      if (!response.ok) {
        throw new Error(`Horizon ${resource} request failed with HTTP ${response.status}`);
      }
      const page = (await response.json()) as {
        _embedded?: { records?: HorizonRecord[] };
      };
      const batch = Array.isArray(page?._embedded?.records) ? page._embedded.records : [];

      records.push(...batch);
      pages += 1;

      if (batch.length < this.limit) break;
      const nextCursor = str(batch[batch.length - 1]?.paging_token);
      if (pages >= this.maxPages) {
        truncated = true;
        break;
      }
      if (!nextCursor) break;
      cursor = nextCursor;
    }

    // `truncated` is only set when the page cap stopped the walk; Horizon itself
    // signalled exhaustion whenever the loop broke without it.
    return { records, complete: !truncated };
  }
}
