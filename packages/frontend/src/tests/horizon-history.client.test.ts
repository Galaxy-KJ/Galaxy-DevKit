import {
  HorizonHistoryClient,
  canonicalAsset,
  paymentEvents,
  tradeEvents,
  effectEvents,
  type HorizonRecord,
} from '../services/horizon-history.client';

const ADDRESS = 'GABC';
const T0 = '2026-01-02T03:04:05Z';

function jsonResponse(body: unknown): { ok: true; json(): Promise<unknown> } {
  return { ok: true as const, json: async () => body };
}

function page(records: HorizonRecord[]) {
  return { _embedded: { records } };
}

function fetchPageSequence(pages: Array<{ body: unknown }>) {
  const urls: string[] = [];
  const impl = (async (input: RequestInfo | URL) => {
    urls.push(String(input));
    const next = pages.shift();
    if (!next) throw new Error('unexpected extra request');
    return jsonResponse(next.body);
  }) as unknown as typeof fetch;
  return { impl, urls };
}

describe('canonicalAsset', () => {
  it('maps native lumens and keeps issued asset ids intact', () => {
    expect(canonicalAsset('native', undefined, undefined)).toBe('XLM');
    expect(canonicalAsset('credit_alphanum4', 'USDC', 'GBISS')).toBe('USDC:GBISS');
    expect(canonicalAsset('liquidity_pool_shares', undefined, undefined)).toBeNull();
  });
});

describe('record mappers', () => {
  it('maps an incoming payment to an acquire event', () => {
    const events = paymentEvents(
      {
        to: ADDRESS,
        from: 'GOTHER',
        asset_type: 'native',
        amount: '12.5',
        created_at: T0,
        transaction_successful: true,
      },
      ADDRESS,
    );
    expect(events).toEqual([
      { kind: 'acquire', asset: 'XLM', units: 12.5, ts: Date.parse(T0), source: 'payment' },
    ]);
  });

  it('maps an outgoing path payment to a dispose of the source asset', () => {
    const events = paymentEvents(
      {
        from: ADDRESS,
        to: 'GOTHER',
        type: 'path_payment_strict_send',
        source_asset_type: 'native',
        source_amount: '3',
        asset_type: 'credit_alphanum4',
        asset_code: 'USDC',
        asset_issuer: 'GBISS',
        amount: '1',
        created_at: T0,
      },
      ADDRESS,
    );
    expect(events).toEqual([
      { kind: 'dispose', asset: 'XLM', units: 3, ts: Date.parse(T0), source: 'payment' },
    ]);
  });

  it('skips failed payment transactions', () => {
    const events = paymentEvents(
      { to: ADDRESS, asset_type: 'native', amount: '1', created_at: T0, transaction_successful: false },
      ADDRESS,
    );
    expect(events).toEqual([]);
  });

  it('expands a trade into acquire and dispose legs from the account side', () => {
    const baseSide = tradeEvents(
      {
        base_account: ADDRESS,
        counter_account: 'GOTHER',
        base_asset_type: 'native',
        base_amount: '100',
        counter_asset_type: 'credit_alphanum4',
        counter_asset_code: 'USDC',
        counter_asset_issuer: 'GBISS',
        counter_amount: '10',
        ledger_close_time: T0,
      },
      ADDRESS,
    );

    expect(baseSide).toEqual([
      {
        kind: 'acquire',
        asset: 'USDC:GBISS',
        units: 10,
        consideration: { asset: 'XLM', units: 100 },
        ts: Date.parse(T0),
        source: 'trade',
      },
      {
        kind: 'dispose',
        asset: 'XLM',
        units: 100,
        consideration: { asset: 'USDC:GBISS', units: 10 },
        ts: Date.parse(T0),
        source: 'trade',
      },
    ]);

    const counterSide = tradeEvents(
      {
        counter_account: ADDRESS,
        base_account: 'GOTHER',
        base_asset_type: 'native',
        base_amount: '100',
        counter_asset_type: 'credit_alphanum4',
        counter_asset_code: 'USDC',
        counter_asset_issuer: 'GBISS',
        counter_amount: '10',
        ledger_close_time: T0,
      },
      ADDRESS,
    );
    expect(counterSide).toEqual([
      {
        kind: 'acquire',
        asset: 'XLM',
        units: 100,
        consideration: { asset: 'USDC:GBISS', units: 10 },
        ts: Date.parse(T0),
        source: 'trade',
      },
      {
        kind: 'dispose',
        asset: 'USDC:GBISS',
        units: 10,
        consideration: { asset: 'XLM', units: 100 },
        ts: Date.parse(T0),
        source: 'trade',
      },
    ]);
  });

  it('maps liquidity pool deposit and withdrawal effect reserves', () => {
    const deposits = effectEvents(
      {
        type: 'liquidity_pool_deposited',
        reserves_deposited: [
          { asset: 'native', amount: '40' },
          { asset: 'USDC:GBISS', amount: '5' },
        ],
        created_at: T0,
      },
      ADDRESS,
    );
    expect(deposits.map((event) => [event.kind, event.asset, event.units])).toEqual([
      ['acquire', 'XLM', 40],
      ['acquire', 'USDC:GBISS', 5],
    ]);

    const withdrawals = effectEvents(
      {
        type: 'liquidity_pool_withdrew',
        reserves_received: [{ asset: 'native', amount: '20' }],
        created_at: T0,
      },
      ADDRESS,
    );
    expect(withdrawals.map((event) => [event.kind, event.asset, event.units])).toEqual([
      ['dispose', 'XLM', 20],
    ]);
  });
});

describe('HorizonHistoryClient', () => {
  it('follows cursors until a short page and reports a complete walk', async () => {
    const fullPage = page(
      Array.from({ length: 2 }, (_, i) => ({ paging_token: `t${i}`, to: ADDRESS, asset_type: 'native', amount: '1', created_at: T0 })),
    );
    const { impl, urls } = fetchPageSequence([
      { body: fullPage },
      { body: page([{ paging_token: 't9', to: ADDRESS, asset_type: 'native', amount: '2', created_at: T0 }]) },
    ]);

    const client = new HorizonHistoryClient({ horizonUrl: 'https://horizon.test/', fetchImpl: impl, limit: 2 });
    const result = await client.payments(ADDRESS);

    expect(result.complete).toBe(true);
    expect(result.records).toHaveLength(3);
    expect(urls[0]).toBe('https://horizon.test/accounts/GABC/payments?order=asc&limit=2');
    expect(urls[1]).toBe('https://horizon.test/accounts/GABC/payments?order=asc&limit=2&cursor=t1');
  });

  it('stops at the page cap and reports the history as incomplete', async () => {
    const fullPage = page([{ paging_token: 't0', to: ADDRESS, asset_type: 'native', amount: '1', created_at: T0 }]);
    const { impl, urls } = fetchPageSequence([{ body: fullPage }, { body: fullPage }]);

    const client = new HorizonHistoryClient({ horizonUrl: 'https://horizon.test/', fetchImpl: impl, limit: 1, maxPages: 2 });
    const result = await client.payments(ADDRESS);

    expect(result.complete).toBe(false);
    expect(result.records).toHaveLength(2);
    expect(urls).toHaveLength(2);
  });

  it('serves a warm wallet from cache without re-walking Horizon', async () => {
    const fullPage = page([{ paging_token: 't0', to: ADDRESS, asset_type: 'native', amount: '1', created_at: T0 }]);
    const { impl, urls } = fetchPageSequence([{ body: fullPage }]);

    const client = new HorizonHistoryClient({ horizonUrl: 'https://horizon.test/', fetchImpl: impl, limit: 2 });
    await client.trades(ADDRESS);
    await client.trades(ADDRESS);

    expect(urls).toHaveLength(1);
  });

  it('de-duplicates concurrent walks for the same resource', async () => {
    let pendingResolve: ((value: unknown) => void) | undefined;
    const impl = (async () =>
      new Promise<{ ok: true; json(): Promise<unknown> }>((resolve) => {
        pendingResolve = resolve as (value: unknown) => void;
      })) as unknown as typeof fetch;

    const client = new HorizonHistoryClient({ horizonUrl: 'https://horizon.test/', fetchImpl: impl, limit: 2 });
    const first = client.effects(ADDRESS);
    const second = client.effects(ADDRESS);

    pendingResolve?.(jsonResponse(page([])));
    const [a, b] = await Promise.all([first, second]);
    expect(a).toEqual(b);
    expect(a.records).toEqual([]);
  });

  it('reduces payments, trades and effects into cost-basis events', async () => {
    const impl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      const body = url.includes('/payments')
        ? page([{ to: ADDRESS, asset_type: 'native', amount: '10', created_at: T0 }])
        : url.includes('/trades')
          ? page([
              {
                base_account: ADDRESS,
                base_asset_type: 'native',
                base_amount: '4',
                counter_asset_type: 'credit_alphanum4',
                counter_asset_code: 'USDC',
                counter_asset_issuer: 'GBISS',
                counter_amount: '2',
                ledger_close_time: T0,
              },
            ])
          : page([
              {
                type: 'liquidity_pool_withdrew',
                reserves_received: [{ asset: 'native', amount: '1' }],
                created_at: T0,
              },
            ]);
      return jsonResponse(body);
    }) as unknown as typeof fetch;

    const client = new HorizonHistoryClient({ horizonUrl: 'https://horizon.test/', fetchImpl: impl, limit: 50 });
    const history = await client.events(ADDRESS);

    expect(history.complete).toBe(true);
    expect(history.events).toEqual([
      { kind: 'acquire', asset: 'XLM', units: 10, ts: Date.parse(T0), source: 'payment' },
      {
        kind: 'acquire',
        asset: 'USDC:GBISS',
        units: 2,
        consideration: { asset: 'XLM', units: 4 },
        ts: Date.parse(T0),
        source: 'trade',
      },
      {
        kind: 'dispose',
        asset: 'XLM',
        units: 4,
        consideration: { asset: 'USDC:GBISS', units: 2 },
        ts: Date.parse(T0),
        source: 'trade',
      },
      { kind: 'dispose', asset: 'XLM', units: 1, ts: Date.parse(T0), source: 'effect' },
    ]);
  });

  it('appends Blend events when the source is available and flags failures', async () => {
    const empty = jsonResponse(page([]));
    const failing = {
      ok: false as const,
      status: 500,
      json(): Promise<unknown> {
        return Promise.resolve({});
      },
    };
    const impl = (async (input: RequestInfo | URL) =>
      String(input).includes('/payments') ? failing : empty) as unknown as typeof fetch;

    const blendEvents = [
      { kind: 'acquire' as const, asset: 'USDC:GBISS', units: 7, ts: Date.parse(T0), source: 'blend' as const },
    ];

    const okClient = new HorizonHistoryClient({
      horizonUrl: 'https://horizon.test/',
      fetchImpl: impl,
      limit: 50,
      blendEvents: async () => blendEvents,
    });
    const withBlend = await okClient.events(ADDRESS);
    expect(withBlend.complete).toBe(false);
    expect(withBlend.events).toContainEqual(blendEvents[0]);

    const brokenBlend = new HorizonHistoryClient({
      horizonUrl: 'https://horizon.test/',
      fetchImpl: impl,
      limit: 50,
      blendEvents: async () => {
        throw new Error('blend unavailable');
      },
    });
    const degraded = await brokenBlend.events(ADDRESS);
    expect(degraded.complete).toBe(false);
    expect(degraded.events).toEqual([]);
  });
});
