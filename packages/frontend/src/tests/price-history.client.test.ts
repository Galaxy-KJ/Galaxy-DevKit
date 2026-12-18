import { PriceHistoryClient, historyDate, USD_PEGGED_SYMBOLS } from '../services/price-history.client';

function ok(body: unknown): { ok: true; json(): Promise<unknown> } {
  return { ok: true as const, json: async () => body };
}

describe('historyDate', () => {
  it('formats the UTC calendar day in CoinGecko dd-mm-yyyy order', () => {
    expect(historyDate(Date.UTC(2026, 0, 2, 23, 59))).toBe('02-01-2026');
  });
});

describe('PriceHistoryClient', () => {
  it('prices USD-pegged stablecoins at par without any request', async () => {
    const impl = (async () => {
      throw new Error('no request expected');
    }) as unknown as typeof fetch;

    const client = new PriceHistoryClient({ fetchImpl: impl });
    expect(await client.priceAt('USDC:GBISS', Date.UTC(2026, 0, 1))).toBe(1);
    expect(USD_PEGGED_SYMBOLS.has('USDC')).toBe(true);
  });

  it('returns null for assets the oracle mapping does not know', async () => {
    const impl = (async () => {
      throw new Error('no request expected');
    }) as unknown as typeof fetch;

    const client = new PriceHistoryClient({ fetchImpl: impl });
    expect(await client.priceAt('WACKY:G123', Date.UTC(2026, 0, 1))).toBeNull();
  });

  it('reads the historical USD price for the event day', async () => {
    const urls: string[] = [];
    const impl = (async (input: RequestInfo | URL) => {
      urls.push(String(input));
      return ok({ market_data: { current_prices: { usd: 0.11 } } });
    }) as unknown as typeof fetch;

    const client = new PriceHistoryClient({ baseUrl: 'https://oracle.test/v3', fetchImpl: impl });
    const ts = Date.UTC(2026, 0, 2, 12);
    expect(await client.priceAt('XLM', ts)).toBeCloseTo(0.11);
    expect(urls).toEqual([
      'https://oracle.test/v3/coins/stellar/history?date=02-01-2026&localization=false',
    ]);
  });

  it('treats a missing or non-positive market price as unpriced', async () => {
    const bodies = [
      { market_data: { current_prices: { usd: 0 } } },
      { market_data: {} },
      {},
    ];
    const impl = (async () => ok(bodies.shift())) as unknown as typeof fetch;

    const client = new PriceHistoryClient({ fetchImpl: impl });
    const day = 24 * 60 * 60 * 1000;
    expect(await client.priceAt('XLM', 0)).toBeNull();
    expect(await client.priceAt('XLM', day)).toBeNull();
    expect(await client.priceAt('XLM', 2 * day)).toBeNull();
  });

  it('caches one lookup per asset day and swallows transport failures', async () => {
    let calls = 0;
    const impl = (async () => {
      calls += 1;
      if (calls === 1) return ok({ market_data: { current_prices: { usd: 3 } } });
      throw new Error('network down');
    }) as unknown as typeof fetch;

    const client = new PriceHistoryClient({ fetchImpl: impl });
    const ts = Date.UTC(2026, 4, 5, 9);
    expect(await client.priceAt('ETH', ts)).toBe(3);
    // Same UTC day: served from cache, no second request.
    expect(await client.priceAt('ETH:GXYZ', ts + 1000)).toBe(3);
    // A different day whose request fails resolves to null rather than throwing.
    expect(await client.priceAt('ETH', ts + 24 * 60 * 60 * 1000)).toBeNull();
    expect(calls).toBe(2);
  });

  it('reports a failed HTTP response as unpriced', async () => {
    const impl = (async () => ({
      ok: false as const,
      status: 429,
      json(): Promise<unknown> {
        return Promise.resolve({});
      },
    })) as unknown as typeof fetch;

    const client = new PriceHistoryClient({ fetchImpl: impl });
    expect(await client.priceAt('XLM', Date.UTC(2026, 0, 1))).toBeNull();
  });
});
