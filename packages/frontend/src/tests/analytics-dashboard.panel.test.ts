/**
 * @jest-environment jest-environment-jsdom
 */

import { AnalyticsDashboardPanel, type DashboardDeps } from '../panels/analytics-dashboard';
import { PortfolioSnapshotStore } from '../services/portfolio-snapshots';
import { TxTrackerService } from '../services/tx-tracker';
import type { PortfolioEvent } from '../services/cost-basis';

const mountedPanels: AnalyticsDashboardPanel[] = [];

function mountPanel(overrides: Partial<DashboardDeps> = {}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const deps: Partial<DashboardDeps> = {
    loadPosition: async () => ({
      collateralValue: '150',
      debtValue: '50',
      healthFactor: '1.8',
      supplyAPY: '4.20',
    }),
    loadSoroswapRows: async () => [],
    store: new PortfolioSnapshotStore(),
    tracker: new TxTrackerService(),
    now: () => 1_000_000,
    network: 'testnet',
    loadHistoryEvents: async () => ({ events: [], complete: true }),
    priceAt: async () => null,
    ...overrides,
  };
  const panel = new AnalyticsDashboardPanel(container, deps);
  mountedPanels.push(panel);
  return { container, panel };
}

function kpiTile(container: HTMLElement, label: string): HTMLElement | undefined {
  return [...container.querySelectorAll<HTMLElement>('.analytics-kpi')].find((el) =>
    el.textContent?.includes(label)
  );
}

/** Flushes pending microtasks so asynchronous tile updates settle. */
async function flushMicrotasks(times = 30): Promise<void> {
  for (let i = 0; i < times; i += 1) await Promise.resolve();
}


const SERIES_KEY = 'portfolio:testnet:GABC';

describe('AnalyticsDashboardPanel', () => {
  beforeEach(() => {
    localStorage.clear();
    document.body.innerHTML = '';
  });

  afterEach(() => {
    // Stop the auto-refresh timers so no interval outlives the test.
    while (mountedPanels.length) mountedPanels.pop()!.destroy();
  });

  it('renders the controls and stays hidden until a portfolio loads', () => {
    const { container } = mountPanel();
    expect(container.querySelector('#ad-load')).not.toBeNull();
    expect(container.querySelector<HTMLElement>('#ad-body')!.hidden).toBe(true);
  });

  it('warns when refreshing without a wallet', async () => {
    const { container, panel } = mountPanel();
    await panel.refresh();
    expect(container.querySelector('#ad-status')!.textContent).toContain('Enter a wallet');
    expect(container.querySelector('#ad-status')!.className).toContain('status-error');
  });

  it('renders positions, charts and risk once loaded', async () => {
    const { container, panel } = mountPanel();
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await panel.refresh();

    expect(container.querySelector<HTMLElement>('#ad-body')!.hidden).toBe(false);
    expect(container.querySelector('.analytics-table tbody tr')!.textContent).toContain('Blend');
    expect(container.querySelectorAll('svg[role="img"]').length).toBe(2);
    expect(container.querySelector('#ad-risk')!.textContent).toContain('Risk score');
  });

  it('renders no simulated pnl tile and keeps real tiles unbadged', async () => {
    const { container, panel } = mountPanel();
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await panel.refresh();
    await flushMicrotasks();

    expect(container.textContent).not.toContain('PnL (simulated)');

    const totalValueTile = kpiTile(container, 'Total value');
    expect(totalValueTile!.querySelector('.sim-badge')).toBeNull();
    const costBasisTile = kpiTile(container, 'PnL (cost basis)');
    expect(costBasisTile).toBeDefined();
    expect(costBasisTile!.querySelector('.sim-badge')).toBeNull();
    expect(costBasisTile!.querySelector('.analytics-kpi-hint')).not.toBeNull();
  });

  it('leaves the cost-basis tile blank with an explanatory tooltip until history resolves', async () => {
    let releaseHistory: (() => void) | undefined;
    const history = new Promise<{ events: PortfolioEvent[]; complete: boolean }>((resolve) => {
      releaseHistory = () => resolve({ events: [], complete: true });
    });

    const { container, panel } = mountPanel({ loadHistoryEvents: async () => history });
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await panel.refresh();

    // First paint already happened: the tile stays blank and explains itself.
    const pendingTile = kpiTile(container, 'PnL (cost basis)')!;
    expect(pendingTile.querySelector('strong')!.textContent).toBe('—');
    expect(pendingTile.title).toContain('history');

    releaseHistory?.();
    await flushMicrotasks();

    const settledTile = kpiTile(container, 'PnL (cost basis)')!;
    expect(settledTile.querySelector('strong')!.textContent).toBe('—');
    expect(settledTile.title).toContain('No history events');
  });

  it('fills the cost-basis tile from real priced history once it resolves', async () => {
    const events: PortfolioEvent[] = [
      { kind: 'acquire', asset: 'XLM', units: 100, ts: 1, source: 'payment' },
      { kind: 'dispose', asset: 'XLM', units: 40, ts: 2, source: 'payment' },
      { kind: 'acquire', asset: 'XLM', units: 50, ts: 3, source: 'payment' },
    ];

    const { container, panel } = mountPanel({
      loadHistoryEvents: async () => ({ events, complete: true }),
      priceAt: async () => 0.1,
    });
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await panel.refresh();
    await flushMicrotasks();

    // Total value is 100 (150 collateral - 50 debt); basis is 11 USD.
    const tile = kpiTile(container, 'PnL (cost basis)')!;
    expect(tile.querySelector('strong')!.textContent).toBe('+$89.00');
    expect(tile.querySelector('strong')!.className).toContain('analytics-tone--green');
  });

  it('keeps the cost-basis tile blank when the priced history is incomplete or unpriced', async () => {
    const events: PortfolioEvent[] = [
      { kind: 'acquire', asset: 'XLM', units: 100, ts: 1, source: 'payment' },
    ];

    const incomplete = mountPanel({
      loadHistoryEvents: async () => ({ events, complete: false }),
      priceAt: async () => 0.1,
    });
    incomplete.container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await incomplete.panel.refresh();
    await flushMicrotasks();
    const incompleteTile = kpiTile(incomplete.container, 'PnL (cost basis)')!;
    expect(incompleteTile.querySelector('strong')!.textContent).toBe('—');
    expect(incompleteTile.title).toContain('incomplete');

    const unpriced = mountPanel({
      loadHistoryEvents: async () => ({ events, complete: true }),
      priceAt: async () => null,
    });
    unpriced.container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await unpriced.panel.refresh();
    await flushMicrotasks();
    const unpricedTile = kpiTile(unpriced.container, 'PnL (cost basis)')!;
    expect(unpricedTile.querySelector('strong')!.textContent).toBe('—');
    expect(unpricedTile.title).toContain('priced');
  });

  it('keeps the cost-basis tile blank when the history request fails', async () => {
    const { container, panel } = mountPanel({
      loadHistoryEvents: async () => {
        throw new Error('horizon down');
      },
    });
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await panel.refresh();
    await flushMicrotasks();

    const tile = kpiTile(container, 'PnL (cost basis)')!;
    expect(tile.querySelector('strong')!.textContent).toBe('—');
    expect(tile.title).toContain('could not be loaded');
    // The portfolio itself still rendered.
    expect(container.querySelector('#ad-status')!.textContent).toContain('Portfolio loaded.');
  });

  it('records a snapshot per refresh so the observed series grows', async () => {
    const store = new PortfolioSnapshotStore();
    const { container, panel } = mountPanel({ store });
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';

    await panel.refresh();
    await panel.refresh();

    expect(store.series(SERIES_KEY)).toHaveLength(2);
  });

  it('leaves 24h change blank until the observed series spans a day', async () => {
    const { container, panel } = mountPanel();
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await panel.refresh();

    const tile = [...container.querySelectorAll('.analytics-kpi')].find((el) =>
      el.textContent?.includes('24h change')
    );
    expect(tile!.querySelector('strong')!.textContent).toBe('—');
  });

  it('shows a real 24h change once the series spans a day', async () => {
    const store = new PortfolioSnapshotStore();
    store.append(SERIES_KEY, 900, 1_000_000 - 25 * 60 * 60 * 1000);
    const { container, panel } = mountPanel({ store });
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await panel.refresh();

    const tile = [...container.querySelectorAll('.analytics-kpi')].find((el) =>
      el.textContent?.includes('24h change')
    );
    expect(tile!.querySelector('strong')!.textContent).not.toBe('—');
  });

  it('surfaces load failures in the status line', async () => {
    const { container, panel } = mountPanel({
      loadPosition: async () => {
        throw new Error('network down');
      },
    });
    container.querySelector<HTMLInputElement>('#ad-wallet')!.value = 'GABC';
    await panel.refresh();

    expect(container.querySelector('#ad-status')!.textContent).toContain('network down');
  });
});


describe('Custom metric cards', () => {
  afterEach(() => { while (mountedPanels.length) mountedPanels.pop()!.destroy(); });
  it('renders server values and dimensions as text without USD conversion', async () => {
    const { panel, container } = mountPanel({ loadCustomMetrics: async () => [{ id: 'metric', name: '<img src=x onerror=alert(1)>', unit: 'XLM', value: 12, delta: 2, target: 10, trend: 'improving', dimensions: { asset: 'XLM' } }] });
    await panel.refreshCustomMetrics();
    const host = container.querySelector('#ad-custom-metrics')!;
    expect(host.textContent).toContain('12 XLM');
    expect(host.textContent).toContain('target: 10');
    expect(host.querySelector('img')).toBeNull();
  });
  it('clears previous user values when the session changes', async () => {
    const { panel, container } = mountPanel({ loadCustomMetrics: async () => [] });
    await panel.refreshCustomMetrics();
    panel.setMetricsJwt(undefined);
    expect(container.querySelector('#ad-custom-metrics')!.textContent).toContain('Sign in');
  });
});
