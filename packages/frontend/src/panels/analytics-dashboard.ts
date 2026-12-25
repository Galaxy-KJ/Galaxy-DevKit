import { CustomMetricsClient, renderCustomMetricCards, type CustomMetricCard } from '../services/custom-metrics.client';
import { buildLineChart, buildLineChartTable } from '../charts/line-chart';
import { buildPieChart, buildPieChartTable } from '../charts/pie-chart';
import { PortfolioSnapshotStore } from '../services/portfolio-snapshots';
import {
  buildBlendRow,
  totalValue,
  allocation,
  type PositionRow,
} from '../services/analytics.client';
import {
  buildCostBasisOutcome,
  COST_BASIS_INCOMPLETE_REASON,
  COST_BASIS_LOAD_FAILED_REASON,
  type CostBasisOutcome,
  type PortfolioEvent,
  type PriceAt,
} from '../services/cost-basis';
import { HorizonHistoryClient } from '../services/horizon-history.client';
import { PriceHistoryClient } from '../services/price-history.client';
import { resolveNetwork } from '@galaxy-kj/core-stellar-sdk';
import {
  calculateRiskProfile,
  buildRiskAlerts,
  type RiskTone,
} from './risk-dashboard';
import type { BlendPositionResponse } from '../services/blend.client';
import { BlendClient } from '../services/blend.client';
import { TxTrackerService, type TrackedTransaction } from '../services/tx-tracker';

type BlendPosition = BlendPositionResponse & { supplyAPY?: string; borrowAPY?: string };

export interface DashboardDeps {
  loadPosition: (publicKey: string) => Promise<BlendPosition>;
  loadSoroswapRows: (publicKey: string) => Promise<PositionRow[]>;
  store: PortfolioSnapshotStore;
  tracker: TxTrackerService;
  now: () => number;
  network: string;
  loadCustomMetrics: () => Promise<CustomMetricCard[]>;
  /** Paginated wallet history reduced to cost-basis events. */
  loadHistoryEvents: (publicKey: string) => Promise<{ events: PortfolioEvent[]; complete: boolean }>;
  /** Event-time USD oracle used to price every history leg. */
  priceAt: PriceAt;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const REFRESH_INTERVAL_MS = 30_000;

function defaultDeps(): DashboardDeps {
  const client = new BlendClient();
  return {
    loadPosition: (publicKey) => client.getPosition(publicKey) as Promise<BlendPosition>,
    loadSoroswapRows: async () => [],
    store: new PortfolioSnapshotStore(),
    tracker: new TxTrackerService(),
    now: () => Date.now(),
    network: 'testnet',
    loadCustomMetrics: () => new CustomMetricsClient().cards(),
    loadHistoryEvents: async () => ({ events: [], complete: false }),
    priceAt: async () => null,
  };
}

function formatUsd(value: number): string {
  return `$${value.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function signed(value: number): string {
  const prefix = value > 0 ? '+' : value < 0 ? '−' : '';
  return `${prefix}${formatUsd(Math.abs(value))}`;
}

function toneOf(value: number): RiskTone {
  if (value > 0) return 'green';
  if (value < 0) return 'red';
  return 'yellow';
}

export class AnalyticsDashboardPanel {
  private readonly container: HTMLElement;
  private readonly deps: DashboardDeps;
  private requestId = 0;
  private refreshTimer: ReturnType<typeof setInterval> | null = null;
  private customRequestId = 0;
  private seriesKey = 'portfolio';
  private costBasisTile: HTMLElement | null = null;
  private costBasisValue: HTMLElement | null = null;

  constructor(container: string | HTMLElement, deps: Partial<DashboardDeps> = {}) {
    this.container = typeof container === 'string'
      ? (document.getElementById(container) as HTMLElement)
      : container;

    if (!this.container) {
      throw new Error('AnalyticsDashboardPanel container is required');
    }

    this.deps = { ...defaultDeps(), ...deps };
    // Real defaults for the cost-basis tile: a paginated Horizon history walk
    // plus the CoinGecko-backed event-time USD oracle, both cached client-side.
    if (!deps.loadHistoryEvents || !deps.priceAt) {
      const network = this.deps.network === 'mainnet' ? 'mainnet' : 'testnet';
      const history = new HorizonHistoryClient({ horizonUrl: resolveNetwork(network).horizonUrl });
      const prices = new PriceHistoryClient();
      if (!deps.loadHistoryEvents) {
        this.deps.loadHistoryEvents = (publicKey) => history.events(publicKey);
      }
      if (!deps.priceAt) {
        this.deps.priceAt = (asset, ts) => prices.priceAt(asset, ts);
      }
    }
    this.render();
  }

  private render(): void {
    this.container.innerHTML = `
      <section class="analytics-panel" aria-label="Portfolio analytics dashboard">
        <h2>Analytics</h2>
        <p class="analytics-subtitle">Portfolio value, DeFi positions and risk across protocols. Metrics marked <span class="sim-badge">simulated</span> use mock data where no on-chain source exists.</p>

        <div class="form-field">
          <label for="ad-wallet">Wallet Public Key (G...)</label>
          <input id="ad-wallet" type="text" placeholder="G..." autocomplete="off" />
        </div>

        <div class="actions">
          <button id="ad-load" type="button">Load Portfolio</button>
          <button id="ad-refresh" type="button">Refresh</button>
        </div>

        <p id="ad-status" class="status status-info" role="status" aria-live="polite">Enter a wallet and load its portfolio.</p>

        <section aria-label="Custom metrics">
          <h3>Custom metrics</h3>
          <button id="ad-load-custom" type="button">Load custom metrics</button>
          <div id="ad-custom-metrics" class="analytics-kpis" aria-live="polite">Sign in to load custom metrics.</div>
        </section>
        <div id="ad-body" hidden>
          <div id="ad-kpis" class="analytics-kpis"></div>
          <div class="analytics-charts">
            <figure id="ad-allocation" class="analytics-figure"></figure>
            <figure id="ad-history" class="analytics-figure"></figure>
          </div>
          <div id="ad-positions" class="analytics-section"></div>
          <div id="ad-risk" class="analytics-section"></div>
          <div id="ad-activity" class="analytics-section"></div>
        </div>
      </section>
    `;

    this.byId<HTMLButtonElement>('ad-load-custom').addEventListener('click', () => void this.refreshCustomMetrics());
    this.byId<HTMLButtonElement>('ad-load').addEventListener('click', () => void this.refresh());
    this.byId<HTMLButtonElement>('ad-refresh').addEventListener('click', () => void this.refresh());
  }

  /** Supply the active session token without persisting it in browser storage. */
  setMetricsJwt(jwt?: string): void {
    const client = new CustomMetricsClient(jwt);
    this.deps.loadCustomMetrics = () => client.cards();
    ++this.customRequestId;
    this.byId('ad-custom-metrics').textContent = jwt ? 'Load your custom metrics.' : 'Sign in to load custom metrics.';
  }

  async refreshCustomMetrics(): Promise<void> {
    const requestId = ++this.customRequestId;
    const host = this.byId('ad-custom-metrics');
    host.textContent = 'Loading custom metrics...';
    try {
      const cards = await this.deps.loadCustomMetrics();
      if (requestId === this.customRequestId) renderCustomMetricCards(host, cards);
    } catch (error) {
      if (requestId === this.customRequestId) host.textContent = error instanceof Error ? error.message : 'Custom metrics unavailable.';
    }
  }

  async refresh(): Promise<void> {
    const publicKey = this.byId<HTMLInputElement>('ad-wallet').value.trim();
    if (!publicKey) {
      this.setStatus('Enter a wallet public key first.', 'error');
      return;
    }

    // Snapshot history is keyed by wallet and network so switching either never
    // mixes one wallet's observed values into another's.
    this.seriesKey = `portfolio:${this.deps.network}:${publicKey}`;
    const requestId = ++this.requestId;
    this.setStatus('Loading portfolio…', 'info');
    try {
      const [position, soroswapRows] = await Promise.all([
        this.deps.loadPosition(publicKey),
        this.deps.loadSoroswapRows(publicKey).catch(() => [] as PositionRow[]),
      ]);

      // Ignore a result that a newer refresh (or wallet change) has superseded.
      if (requestId !== this.requestId) return;

      const rows = [buildBlendRow(position), ...soroswapRows];
      const total = totalValue(rows);
      this.deps.store.append(this.seriesKey, total, this.deps.now());

      this.renderKpis(total, position);
      this.renderCharts(rows);
      this.renderPositions(rows);
      this.renderRisk(position);
      this.renderActivity();

      this.byId('ad-body').hidden = false;
      this.setStatus('Portfolio loaded.', 'success');
      this.startAutoRefresh();

      // First paint never waits on the (paginated, cached) Horizon history walk;
      // the cost-basis tile fills in asynchronously once the events are priced.
      void this.updateCostBasis(publicKey, total);
    } catch (error) {
      if (requestId !== this.requestId) return;
      this.setStatus(error instanceof Error ? error.message : 'Failed to load portfolio.', 'error');
    }
  }

  private startAutoRefresh(): void {
    if (this.refreshTimer !== null) return;
    this.refreshTimer = setInterval(() => void this.refresh(), REFRESH_INTERVAL_MS);
  }

  destroy(): void {
    ++this.customRequestId;
    // Invalidate any in-flight cost-basis walk so it cannot repopulate a tile
    // of an already-destroyed panel.
    ++this.requestId;
    if (this.refreshTimer !== null) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
  }

  private renderKpis(total: number, position: BlendPosition): void {
    const observed = this.deps.store.delta(this.seriesKey);
    // Only a genuine 24h window counts; until the observed series spans a full
    // day the tile stays blank rather than claiming a 24h move it cannot back.
    const series = this.deps.store.series(this.seriesKey);
    const spans24h = series.length >= 2 && series[series.length - 1].ts - series[0].ts >= DAY_MS;
    const change24h = spans24h ? this.deps.store.deltaSince(this.seriesKey, DAY_MS, this.deps.now()) : null;
    const apy = position.supplyAPY ?? null;

    const host = this.byId('ad-kpis');
    host.innerHTML = '';

    // Cost-basis PnL starts blank: it is only ever filled from real priced
    // history, never from a fallback factor.
    const costBasis = kpi('PnL (cost basis)', '—', undefined, COST_BASIS_LOAD_FAILED_REASON);
    this.costBasisTile = costBasis.article;
    this.costBasisValue = costBasis.value;

    host.append(
      kpi('Total value', formatUsd(total)).article,
      kpi('24h change', change24h ? signed(change24h.absolute) : '—', change24h ? toneOf(change24h.absolute) : undefined).article,
      kpi('PnL (since first load)', observed ? signed(observed.absolute) : '—', observed ? toneOf(observed.absolute) : undefined, 'observed').article,
      costBasis.article,
      kpi('Current APY', apy ? `${apy}%` : 'Unavailable').article,
    );
  }

  private async updateCostBasis(publicKey: string, currentValueUsd: number): Promise<void> {
    const requestId = this.requestId;
    let outcome: CostBasisOutcome;
    try {
      const history = await this.deps.loadHistoryEvents(publicKey);
      outcome = await buildCostBasisOutcome(history.events, currentValueUsd, this.deps.priceAt);
      if (!history.complete) {
        outcome = {
          status: 'incomplete',
          costBasisUsd: null,
          pnlUsd: null,
          reason: COST_BASIS_INCOMPLETE_REASON,
        };
      }
    } catch {
      outcome = {
        status: 'incomplete',
        costBasisUsd: null,
        pnlUsd: null,
        reason: COST_BASIS_LOAD_FAILED_REASON,
      };
    }

    // A newer refresh or a destroyed panel must not backfill a stale tile.
    if (requestId !== this.requestId) return;
    this.applyCostBasis(outcome);
  }

  private applyCostBasis(outcome: CostBasisOutcome): void {
    const tile = this.costBasisTile;
    const value = this.costBasisValue;
    if (!tile || !value) return;

    tile.title = outcome.reason;
    if (outcome.pnlUsd === null) {
      value.textContent = '—';
      value.className = 'analytics-num';
      return;
    }

    value.textContent = signed(outcome.pnlUsd);
    value.className = `analytics-num analytics-tone--${toneOf(outcome.pnlUsd)}`;
  }

  private renderCharts(rows: PositionRow[]): void {
    const allocationFigure = this.byId('ad-allocation');
    const slices = allocation(rows).map((entry) => ({ label: entry.label, value: entry.value }));
    allocationFigure.innerHTML = '<figcaption>Allocation</figcaption>';
    allocationFigure.append(
      buildPieChart(slices, { ariaLabel: 'Asset allocation by protocol', emptyLabel: 'No positions yet' }),
      hiddenTable(buildPieChartTable(slices)),
    );

    const historyFigure = this.byId('ad-history');
    // A single observation cannot draw a trend line, so hold the empty state
    // until at least two snapshots exist.
    const series = this.deps.store.series(this.seriesKey);
    const points = series.length >= 2 ? series.map((s) => ({ ts: s.ts, value: s.value })) : [];
    historyFigure.innerHTML = '<figcaption>Portfolio value <span class="sim-badge sim-badge--observed">observed since first load</span></figcaption>';
    historyFigure.append(
      buildLineChart(points, { ariaLabel: 'Portfolio value over time', emptyLabel: 'observed since first load' }),
      hiddenTable(buildLineChartTable(points, { valueLabel: 'Value (USD)' })),
    );
  }

  private renderPositions(rows: PositionRow[]): void {
    const host = this.byId('ad-positions');
    // Static scaffolding only; dynamic values are assigned via textContent below.
    host.innerHTML = `
      <h3>Positions</h3>
      <div class="analytics-table-scroll">
        <table class="analytics-table">
          <thead>
            <tr><th scope="col">Protocol</th><th scope="col">Type</th><th scope="col">Value</th><th scope="col">Health (reported)</th><th scope="col">APY</th></tr>
          </thead>
          <tbody></tbody>
        </table>
      </div>`;

    const tbody = host.querySelector('tbody') as HTMLTableSectionElement;
    if (rows.length === 0) {
      const row = document.createElement('tr');
      const empty = td('No positions found.');
      empty.colSpan = 5;
      row.appendChild(empty);
      tbody.appendChild(row);
      return;
    }

    rows.forEach((row) => {
      const tr = document.createElement('tr');
      tr.append(
        td(row.protocol),
        td(row.type),
        td(formatUsd(row.value), 'analytics-num'),
        td(row.healthFactor !== null ? row.healthFactor.toFixed(2) : '—'),
        row.apy !== null ? td(row.apy) : td('unavailable', 'analytics-muted'),
      );
      tbody.appendChild(tr);
    });
  }

  private renderRisk(position: BlendPosition): void {
    const profile = calculateRiskProfile(position);
    const alerts = buildRiskAlerts(profile);
    const host = this.byId('ad-risk');

    host.innerHTML = `
      <h3>Risk indicators</h3>
      <div class="analytics-risk-grid">
        <div class="analytics-risk analytics-risk--${profile.tone}">
          <strong>Risk score</strong>
          <span class="analytics-num">${profile.riskScore}/100</span>
        </div>
        <div class="analytics-risk analytics-risk--${profile.tone}">
          <strong>Health factor (leverage)</strong>
          <span class="analytics-num">${Number.isFinite(profile.healthFactor) ? profile.healthFactor.toFixed(2) : '∞'}</span>
        </div>
        <div class="analytics-risk">
          <strong>IL exposure</strong>
          <span class="analytics-num">${(profile.leverageIndex * 12).toFixed(1)}% <span class="sim-badge">simulated</span></span>
        </div>
      </div>
      <ul class="analytics-alerts">
        ${alerts.map((alert) => `<li class="analytics-alert analytics-alert--${alert.tone}">${alert.message}</li>`).join('')}
      </ul>`;
  }

  private renderActivity(): void {
    const host = this.byId('ad-activity');
    const real = this.deps.tracker.list().slice(0, 5);
    host.innerHTML = '<h3>Activity feed</h3><ul class="analytics-activity"></ul>';
    const list = host.querySelector('.analytics-activity') as HTMLElement;

    real.forEach((tx) => list.appendChild(activityItem(describeTx(tx), tx.createdAt, false)));
    simulatedEvents(this.deps.now()).forEach((event) =>
      list.appendChild(activityItem(event.label, event.ts, true))
    );

    if (list.children.length === 0) {
      const empty = document.createElement('li');
      empty.className = 'analytics-activity-empty';
      empty.textContent = 'No recent activity.';
      list.appendChild(empty);
    }
  }

  private setStatus(message: string, tone: 'info' | 'success' | 'error'): void {
    const status = this.byId('ad-status');
    status.textContent = message;
    status.className = `status status-${tone}`;
  }

  private byId<T extends HTMLElement>(id: string): T {
    return this.container.querySelector(`#${id}`) as T;
  }
}

interface KpiView {
  article: HTMLElement;
  value: HTMLElement;
}

function kpi(label: string, value: string, tone?: RiskTone, badge?: string): KpiView {
  const article = document.createElement('article');
  article.className = 'analytics-kpi';

  const labelEl = document.createElement('span');
  labelEl.className = 'analytics-kpi-label';
  labelEl.textContent = label;

  const valueEl = document.createElement('strong');
  valueEl.className = `analytics-num${tone ? ` analytics-tone--${tone}` : ''}`;
  valueEl.textContent = value;

  article.append(labelEl);

  if (badge === 'observed') {
    labelEl.append(' ', simBadge('observed'));
  } else if (badge) {
    // Tooltip-carrying tile (cost basis): the reason explains what the value
    // is built from, or why nothing could be shown for this wallet.
    article.title = badge;
    const hint = document.createElement('span');
    hint.className = 'analytics-kpi-hint';
    hint.textContent = '?';
    hint.title = badge;
    article.append(hint);
  }

  article.append(valueEl);
  return { article, value: valueEl };
}

function simBadge(text: string): HTMLSpanElement {
  const span = document.createElement('span');
  span.className = text === 'observed' ? 'sim-badge sim-badge--observed' : 'sim-badge';
  span.textContent = text;
  return span;
}

function td(text: string, className?: string): HTMLTableCellElement {
  const cell = document.createElement('td');
  if (className) cell.className = className;
  cell.textContent = text;
  return cell;
}

function hiddenTable(table: HTMLTableElement): HTMLElement {
  const wrap = document.createElement('div');
  wrap.className = 'visually-hidden';
  wrap.appendChild(table);
  return wrap;
}

function activityItem(label: string, ts: number, simulated: boolean): HTMLLIElement {
  const li = document.createElement('li');
  li.className = 'analytics-activity-item';

  const labelSpan = document.createElement('span');
  labelSpan.textContent = label;
  if (simulated) labelSpan.append(' ', simBadge('simulated'));

  const time = document.createElement('time');
  time.dateTime = new Date(ts).toISOString();
  time.textContent = new Date(ts).toLocaleString();

  li.append(labelSpan, time);
  return li;
}

function describeTx(tx: TrackedTransaction): string {
  return `Sent ${tx.amount} to ${tx.destination.slice(0, 6)}… (${tx.status})`;
}

function simulatedEvents(now: number): { label: string; ts: number }[] {
  return [
    { label: 'Supplied 250 USDC to Blend', ts: now - 45 * 60 * 1000 },
    { label: 'Swapped 100 XLM → USDC on Soroswap', ts: now - 3 * 60 * 60 * 1000 },
  ];
}
