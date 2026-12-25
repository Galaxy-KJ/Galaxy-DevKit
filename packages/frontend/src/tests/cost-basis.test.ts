import {
  averageCostBasis,
  summarizeCostBasis,
  buildCostBasisOutcome,
  type PortfolioEvent,
  type PricedEvent,
} from '../services/cost-basis';

function priced(
  kind: 'acquire' | 'dispose',
  asset: string,
  units: number,
  unitUsd: number | null,
  ts: number,
  source: PortfolioEvent['source'] = 'payment',
): PricedEvent {
  return { kind, asset, units, unitUsd, ts, source };
}

const T0 = 1_700_000_000_000;
const T1 = T0 + 60_000;
const T2 = T0 + 120_000;

describe('averageCostBasis', () => {
  it('walks a buy, partial sell and transfer-in history to the expected basis', () => {
    const result = averageCostBasis(
      [
        priced('acquire', 'XLM', 100, 0.1, T0),
        priced('dispose', 'XLM', 40, 0.2, T1),
        priced('acquire', 'XLM', 50, 0.15, T2),
      ],
      22,
    );

    const xlm = result.entries.find((entry) => entry.asset === 'XLM')!;
    expect(xlm.units).toBe(110);
    // 100 * 0.10 - 40 * 0.10 + 50 * 0.15 = 13.50
    expect(xlm.costUsd).toBeCloseTo(13.5);
    expect(result.costBasisUsd).toBeCloseTo(13.5);
    expect(result.unrealizedPnlUsd).toBeCloseTo(22 - 13.5);
    expect(result.realizedPnlUsd).toBeCloseTo((0.2 - 0.1) * 40);
    expect(summarizeCostBasis(result, 22)).toMatchObject({
      status: 'ok',
      costBasisUsd: 13.5,
      pnlUsd: 8.5,
    });
  });

  it('prices a trade leg through its consideration, not a second asset pool', () => {
    const result = averageCostBasis(
      [
        // Bought 10 XYZ by paying 5 USDC: unit cost is 5 / 10 = 0.5 USD.
        priced('acquire', 'XYZ', 10, 0.5, T0, 'trade'),
        priced('dispose', 'USDC', 5, 1, T0, 'trade'),
      ],
      9,
    );

    const xyz = result.entries.find((entry) => entry.asset === 'XYZ')!;
    expect(xyz.units).toBe(10);
    expect(xyz.costUsd).toBeCloseTo(5);
    const usdc = result.entries.find((entry) => entry.asset === 'USDC')!;
    expect(usdc.units).toBe(0);
    expect(result.costBasisUsd).toBeCloseTo(5);
    expect(result.unrealizedPnlUsd).toBeCloseTo(4);
  });

  it('keeps separate average-cost pools per asset', () => {
    const result = averageCostBasis(
      [
        priced('acquire', 'XLM', 10, 0.2, T0),
        priced('acquire', 'ARST', 4, 3, T0),
        priced('dispose', 'XLM', 10, 0.3, T1),
      ],
      12,
    );

    expect(result.costBasisUsd).toBeCloseTo(12); // only the ARST pool survives
    expect(result.realizedPnlUsd).toBeCloseTo((0.3 - 0.2) * 10);
    expect(summarizeCostBasis(result, 12).status).toBe('ok');
  });
});

describe('summarizeCostBasis', () => {
  it('reports empty when the history carries no usable events', () => {
    const outcome = summarizeCostBasis(averageCostBasis([], 5), 5);
    expect(outcome.status).toBe('empty');
    expect(outcome.pnlUsd).toBeNull();
  });

  it('refuses to show a pnl when an acquisition could not be priced', () => {
    const result = averageCostBasis(
      [priced('acquire', 'XLM', 100, null, T0), priced('dispose', 'XLM', 10, 0.2, T1)],
      30,
    );
    expect(result.unrealizedPnlUsd).toBeNull();
    expect(result.unpricedAssets).toEqual(['XLM']);
    const outcome = summarizeCostBasis(result, 30);
    expect(outcome.status).toBe('unpriced');
    expect(outcome.pnlUsd).toBeNull();
    expect(outcome.reason).toContain('priced');
  });

  it('flags a disposal that exceeds everything the history acquired', () => {
    const result = averageCostBasis([priced('acquire', 'XLM', 10, 0.2, T0), priced('dispose', 'XLM', 25, 0.2, T1)], 5);
    expect(result.overSold).toBe(true);
    const outcome = summarizeCostBasis(result, 5);
    expect(outcome.status).toBe('incomplete');
    expect(outcome.pnlUsd).toBeNull();
    expect(outcome.reason).toContain('incomplete');
  });
});

describe('buildCostBasisOutcome', () => {
  it('prices events through the injected oracle and derives the pnl', async () => {
    const events: PortfolioEvent[] = [
      // Swap 5 USDC for 10 XYZ at T0, then transfer in 50 XLM at T1.
      {
        kind: 'acquire',
        asset: 'XYZ',
        units: 10,
        consideration: { asset: 'USDC', units: 5 },
        ts: T0,
        source: 'trade',
      },
      {
        kind: 'dispose',
        asset: 'USDC',
        units: 5,
        consideration: { asset: 'XYZ', units: 10 },
        ts: T0,
        source: 'trade',
      },
      { kind: 'acquire', asset: 'XLM', units: 50, ts: T1, source: 'payment' },
    ];

    const priceAt = async (asset: string): Promise<number | null> =>
      asset === 'USDC' ? 1 : asset === 'XLM' ? 0.15 : null;

    const outcome = await buildCostBasisOutcome(events, 25, priceAt);
    // Basis = 5 USDC spent + 50 XLM * 0.15 = 12.5, so PnL = 12.5.
    expect(outcome.status).toBe('ok');
    expect(outcome.costBasisUsd).toBeCloseTo(12.5);
    expect(outcome.pnlUsd).toBeCloseTo(12.5);
  });

  it('falls back to pricing the traded asset itself when the leg is unpriced', async () => {
    const events: PortfolioEvent[] = [
      {
        kind: 'acquire',
        asset: 'XYZ',
        units: 10,
        consideration: { asset: 'UNKNOWN', units: 4 },
        ts: T0,
        source: 'trade',
      },
    ];

    const outcome = await buildCostBasisOutcome(events, 10, async (asset) => (asset === 'XYZ' ? 2 : null));
    expect(outcome.status).toBe('ok');
    expect(outcome.costBasisUsd).toBeCloseTo(20);
    expect(outcome.pnlUsd).toBeCloseTo(-10);
  });

  it('returns empty for wallets without history and never invents a basis', async () => {
    const outcome = await buildCostBasisOutcome([], 100, async () => 1);
    expect(outcome).toMatchObject({ status: 'empty', costBasisUsd: null, pnlUsd: null });
  });

  it('marks the outcome unpriced when the oracle cannot value an acquisition', async () => {
    const events: PortfolioEvent[] = [{ kind: 'acquire', asset: 'XLM', units: 100, ts: T0, source: 'payment' }];
    const outcome = await buildCostBasisOutcome(events, 100, async () => null);
    expect(outcome.status).toBe('unpriced');
    expect(outcome.pnlUsd).toBeNull();
    expect(outcome.reason).toContain('priced');
  });

  it('asks the oracle once per asset and UTC day', async () => {
    const events: PortfolioEvent[] = [
      { kind: 'acquire', asset: 'XLM', units: 10, ts: T0, source: 'payment' },
      { kind: 'acquire', asset: 'XLM', units: 20, ts: T0 + 1000, source: 'payment' },
    ];

    const calls: string[] = [];
    const outcome = await buildCostBasisOutcome(events, 10, async (asset) => {
      calls.push(asset);
      return 0.2;
    });

    expect(calls).toEqual(['XLM']);
    expect(outcome.costBasisUsd).toBeCloseTo(6);
  });
});
