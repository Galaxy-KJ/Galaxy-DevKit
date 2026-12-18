// Event-time USD pricing for cost-basis accounting.
//
// The wallet oracle stack prices assets from CoinGecko (see
// `packages/core/oracles/src/sources/real/CoinGeckoSource.ts` and the
// `OraclePusherService` provider), so historical legs resolve through the same
// provider's `/coins/{id}/history` endpoint: the market price recorded for the
// UTC calendar day containing the event. USD-pegged stablecoins are priced at
// exactly 1 USD without a request. Anything the mapping does not know is
// reported as unpriced (null) — never guessed — and per-day responses are
// cached with in-flight de-duplication so repeated events on one day cost one
// request at most.

const SYMBOL_TO_COIN_ID: Record<string, string> = {
  XLM: 'stellar',
  BTC: 'bitcoin',
  ETH: 'ethereum',
  USDC: 'usd-coin',
  USDT: 'tether',
  SOL: 'solana',
  ADA: 'cardano',
  DOT: 'polkadot',
  AVAX: 'avalanche-2',
  LINK: 'chainlink',
  UNI: 'uniswap',
  ATOM: 'cosmos',
  DOGE: 'dogecoin',
  LTC: 'litecoin',
  BCH: 'bitcoin-cash',
  XRP: 'ripple',
  AAVE: 'aave',
};

/** Stablecoins tracked at par; asset ids may carry an `:ISSUER` suffix. */
export const USD_PEGGED_SYMBOLS = new Set(['USDC', 'USDT']);

export interface PriceHistoryOptions {
  baseUrl?: string;
  fetchImpl?: typeof fetch;
  cacheTtlMs?: number;
  now?: () => number;
}

const DAY_MS = 24 * 60 * 60 * 1000;

function assetCode(asset: string): string {
  return (asset.split(':')[0] ?? asset).toUpperCase();
}

/** CoinGecko `history` dates are `dd-mm-yyyy` in UTC. */
export function historyDate(ts: number): string {
  const date = new Date(ts);
  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  const year = date.getUTCFullYear();
  return `${day}-${month}-${year}`;
}

export class PriceHistoryClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;
  private readonly cache = new Map<string, { expiresAt: number; price: Promise<number | null> }>();

  constructor(options: PriceHistoryOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'https://api.coingecko.com/api/v3').replace(/\/+$/, '');
    this.fetchImpl = options.fetchImpl ?? ((input: RequestInfo | URL) => fetch(input));
    this.now = options.now ?? (() => Date.now());
    this.cacheTtlMs = options.cacheTtlMs ?? 24 * 60 * 60 * 1000;
  }

  /** USD price of one unit of `asset` on the UTC day of `ts`, or null. */
  async priceAt(asset: string, ts: number): Promise<number | null> {
    const code = assetCode(asset);
    if (USD_PEGGED_SYMBOLS.has(code)) return 1;
    if (code === 'XLM' || code === 'NATIVE') return this.cached('stellar', ts);

    const coinId = SYMBOL_TO_COIN_ID[code];
    if (!coinId) return null;
    return this.cached(coinId, ts);
  }

  private cached(coinId: string, ts: number): Promise<number | null> {
    const dayBucket = Math.floor(ts / DAY_MS);
    const key = `${coinId}|${dayBucket}`;
    const hit = this.cache.get(key);
    if (hit && hit.expiresAt > this.now()) return hit.price;

    const price = this.fetchDailyPrice(coinId, ts).catch(() => null);
    this.cache.set(key, { expiresAt: this.now() + this.cacheTtlMs, price });
    return price;
  }

  private async fetchDailyPrice(coinId: string, ts: number): Promise<number | null> {
    const url =
      `${this.baseUrl}/coins/${encodeURIComponent(coinId)}/history` +
      `?date=${encodeURIComponent(historyDate(ts))}&localization=false`;
    const response = await this.fetchImpl(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) return null;

    const payload = (await response.json()) as {
      market_data?: { current_prices?: { usd?: unknown } };
    };
    const price = Number(payload?.market_data?.current_prices?.usd);
    return Number.isFinite(price) && price > 0 ? price : null;
  }
}
