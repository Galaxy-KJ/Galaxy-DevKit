import { scValToNative, xdr, rpc } from '@stellar/stellar-sdk';
import { Pool, Positions, PositionsEstimate } from '@blend-capital/blend-sdk';
import BigNumber from 'bignumber.js';
import { Asset, HealthFactor, Position, PositionBalance } from '../../types/defi-types.js';
import { BlendPoolConfig } from './blend-types.js';

export interface PoolFactorSummary {
  liquidationThreshold: string;
  maxLTV: string;
}

function formatFactor(num: BigNumber): string {
  const clean = num.decimalPlaces(4, BigNumber.ROUND_HALF_UP).toFixed();
  return clean.includes('.') ? clean.replace(/\.?0+$/, '') : clean;
}

export function derivePoolFactors(
  pool: Pool | null,
  poolConfig: BlendPoolConfig | null,
  collateralWeightSum?: BigNumber,
  weightedCFactorSum?: BigNumber,
  weightedLFactorSum?: BigNumber
): PoolFactorSummary {
  if (collateralWeightSum && collateralWeightSum.gt(0) && weightedCFactorSum && weightedLFactorSum) {
    return {
      maxLTV: formatFactor(weightedCFactorSum.dividedBy(collateralWeightSum)),
      liquidationThreshold: formatFactor(weightedLFactorSum.dividedBy(collateralWeightSum)),
    };
  }
  if (pool && pool.reserves.size > 0) {
    let cSum = new BigNumber(0);
    let lSum = new BigNumber(0);
    let count = 0;
    for (const [, reserve] of pool.reserves) {
      if (reserve.config && typeof reserve.config.c_factor === 'number') {
        cSum = cSum.plus(new BigNumber(reserve.config.c_factor).dividedBy(1e7));
        lSum = lSum.plus(new BigNumber(reserve.config.l_factor).dividedBy(1e7));
        count++;
      }
    }
    if (count > 0) {
      return {
        maxLTV: formatFactor(cSum.dividedBy(count)),
        liquidationThreshold: formatFactor(lSum.dividedBy(count)),
      };
    }
  }
  if (poolConfig && poolConfig.assets.length > 0) {
    let cSum = new BigNumber(0);
    let lSum = new BigNumber(0);
    for (const asset of poolConfig.assets) {
      cSum = cSum.plus(asset.collateralFactor);
      lSum = lSum.plus(asset.liquidationFactor);
    }
    return {
      maxLTV: formatFactor(cSum.dividedBy(poolConfig.assets.length)),
      liquidationThreshold: formatFactor(lSum.dividedBy(poolConfig.assets.length)),
    };
  }
  return { liquidationThreshold: '0.85', maxLTV: '0.75' };
}

export interface ComputedPositionDetails {
  position: Position;
  factors: PoolFactorSummary;
}

export function buildPositionFromPositions(
  positions: Positions,
  address: string,
  pool: Pool | null,
  poolOracle: any,
  poolConfig: BlendPoolConfig | null
): ComputedPositionDetails {
  const reserveEntries = pool ? Array.from(pool.reserves.entries()) : [];
  const supplied: PositionBalance[] = [];
  const borrowed: PositionBalance[] = [];

  if (!pool || reserveEntries.length === 0 || !poolOracle) {
    for (const [reserveId, amount] of positions.collateral) {
      if (amount > 0n) supplied.push({ asset: { type: 'credit_alphanum4', code: `R${reserveId}`, issuer: '' }, amount: amount.toString(), valueUSD: '0' });
    }
    for (const [reserveId, amount] of positions.supply) {
      if (amount > 0n) supplied.push({ asset: { type: 'credit_alphanum4', code: `S${reserveId}`, issuer: '' }, amount: amount.toString(), valueUSD: '0' });
    }
    for (const [reserveId, amount] of positions.liabilities) {
      if (amount > 0n) borrowed.push({ asset: { type: 'credit_alphanum4', code: `D${reserveId}`, issuer: '' }, amount: amount.toString(), valueUSD: '0' });
    }
    return {
      position: { address, supplied, borrowed, healthFactor: borrowed.length > 0 ? '0' : '∞', collateralValue: '0', debtValue: '0' },
      factors: derivePoolFactors(pool, poolConfig),
    };
  }

  let estimate: PositionsEstimate | null = null;
  if (typeof poolOracle.getPriceFloat === 'function') {
    estimate = PositionsEstimate.build(pool, poolOracle, positions);
  }

  let totalCollateralUSD = new BigNumber(0);
  let totalDebtUSD = new BigNumber(0);
  let effectiveCollateralUSD = new BigNumber(0);
  let effectiveLiabilityUSD = new BigNumber(0);
  let weightedCFactor = new BigNumber(0);
  let weightedLFactor = new BigNumber(0);
  const oracleScale = 10 ** poolOracle.decimals;

  const resolveAssetMeta = (assetId: string): Asset => {
    const found = poolConfig ? poolConfig.assets.find(a => a.assetAddress === assetId) : undefined;
    return found ? found.asset : { type: 'credit_alphanum4', code: assetId.substring(0, 4), issuer: assetId };
  };

  for (const [idx, bTokens] of positions.collateral) {
    if (bTokens <= 0n) continue;
    const [assetId, reserve] = reserveEntries[idx];
    const rawPrice = poolOracle.getPrice(assetId);
    if (!rawPrice) continue;
    const price = new BigNumber(rawPrice.toString()).dividedBy(oracleScale);
    const scale = 10 ** reserve.config.decimals;
    const amtBN = new BigNumber(reserve.toAssetFromBToken(bTokens).toString()).dividedBy(scale);
    const valUSD = amtBN.multipliedBy(price);
    const effUSD = new BigNumber(reserve.toEffectiveAssetFromBToken(bTokens).toString()).dividedBy(scale).multipliedBy(price);
    supplied.push({ asset: resolveAssetMeta(assetId), amount: amtBN.toString(), valueUSD: valUSD.toFixed(4) });
    totalCollateralUSD = totalCollateralUSD.plus(valUSD);
    effectiveCollateralUSD = effectiveCollateralUSD.plus(effUSD);
    weightedCFactor = weightedCFactor.plus(valUSD.multipliedBy(new BigNumber(reserve.config.c_factor).dividedBy(1e7)));
    weightedLFactor = weightedLFactor.plus(valUSD.multipliedBy(new BigNumber(reserve.config.l_factor).dividedBy(1e7)));
  }

  for (const [idx, bTokens] of positions.supply) {
    if (bTokens <= 0n) continue;
    const [assetId, reserve] = reserveEntries[idx];
    const rawPrice = poolOracle.getPrice(assetId);
    if (!rawPrice) continue;
    const price = new BigNumber(rawPrice.toString()).dividedBy(oracleScale);
    const amtBN = new BigNumber(reserve.toAssetFromBToken(bTokens).toString()).dividedBy(10 ** reserve.config.decimals);
    supplied.push({ asset: resolveAssetMeta(assetId), amount: amtBN.toString(), valueUSD: amtBN.multipliedBy(price).toFixed(4) });
  }

  for (const [idx, dTokens] of positions.liabilities) {
    if (dTokens <= 0n) continue;
    const [assetId, reserve] = reserveEntries[idx];
    const rawPrice = poolOracle.getPrice(assetId);
    if (!rawPrice) continue;
    const price = new BigNumber(rawPrice.toString()).dividedBy(oracleScale);
    const scale = 10 ** reserve.config.decimals;
    const amtBN = new BigNumber(reserve.toAssetFromDToken(dTokens).toString()).dividedBy(scale);
    const valUSD = amtBN.multipliedBy(price);
    const effUSD = new BigNumber(reserve.toEffectiveAssetFromDToken(dTokens).toString()).dividedBy(scale).multipliedBy(price);
    borrowed.push({ asset: resolveAssetMeta(assetId), amount: amtBN.toString(), valueUSD: valUSD.toFixed(4) });
    totalDebtUSD = totalDebtUSD.plus(valUSD);
    effectiveLiabilityUSD = effectiveLiabilityUSD.plus(effUSD);
  }

  if (estimate) {
    effectiveCollateralUSD = new BigNumber(estimate.totalEffectiveCollateral);
    effectiveLiabilityUSD = new BigNumber(estimate.totalEffectiveLiabilities);
    totalDebtUSD = new BigNumber(estimate.totalBorrowed);
  }

  const hf = effectiveLiabilityUSD.isZero()
    ? '∞'
    : effectiveCollateralUSD.dividedBy(effectiveLiabilityUSD).toFixed(4);
  const factors = derivePoolFactors(pool, poolConfig, totalCollateralUSD, weightedCFactor, weightedLFactor);
  return {
    position: { address, supplied, borrowed, healthFactor: hf, collateralValue: totalCollateralUSD.toFixed(4), debtValue: totalDebtUSD.toFixed(4) },
    factors,
  };
}

export function extractHealthFactorFromSimulation(
  simulation: unknown,
  pool: Pool | null,
  poolOracle: any,
  poolConfig: BlendPoolConfig | null
): HealthFactor {
  const defaultFactors = derivePoolFactors(pool, poolConfig);
  if (!simulation || typeof simulation !== 'object') {
    throw new Error('Unable to extract health factor from empty or invalid simulation payload');
  }
  const sim = simulation as Record<string, any>;
  if (typeof sim.totalEffectiveCollateral === 'number' && typeof sim.totalEffectiveLiabilities === 'number') {
    if (sim.totalEffectiveLiabilities <= 0) return { value: '∞', ...defaultFactors, isHealthy: true };
    const ratio = new BigNumber(sim.totalEffectiveCollateral).dividedBy(sim.totalEffectiveLiabilities);
    return { value: ratio.toFixed(4), ...defaultFactors, isHealthy: ratio.gte(1) };
  }
  if (sim.collateral instanceof Map && sim.liabilities instanceof Map) {
    const { position, factors } = buildPositionFromPositions(sim as unknown as Positions, '', pool, poolOracle, poolConfig);
    return { value: position.healthFactor, ...factors, isHealthy: position.healthFactor === '∞' || parseFloat(position.healthFactor) >= 1.0 };
  }
  if (typeof sim.collateralValue === 'string' && typeof sim.debtValue === 'string') {
    const debt = new BigNumber(sim.debtValue);
    if (debt.lte(0)) return { value: '∞', ...defaultFactors, isHealthy: true };
    const hfStr = new BigNumber(sim.collateralValue).dividedBy(debt).toFixed(4);
    return { value: hfStr, ...defaultFactors, isHealthy: parseFloat(hfStr) >= 1.0 };
  }
  if (sim.result && sim.result.retval) {
    const positions = Positions.fromScVal(sim.result.retval);
    const { position, factors } = buildPositionFromPositions(positions, '', pool, poolOracle, poolConfig);
    return { value: position.healthFactor, ...factors, isHealthy: position.healthFactor === '∞' || parseFloat(position.healthFactor) >= 1.0 };
  }
  throw new Error('Unsupported simulation payload for health factor extraction');
}

function decodeScValOrRaw(item: unknown): unknown {
  if (!item) return undefined;
  try {
    return typeof item === 'string' ? scValToNative(xdr.ScVal.fromXDR(item, 'base64')) : scValToNative(item as xdr.ScVal);
  } catch {
    return item;
  }
}

function toAmountString(val: unknown): string | null {
  if (typeof val === 'bigint') return val >= 0n ? val.toString() : null;
  if (typeof val === 'number') return Number.isSafeInteger(val) && val >= 0 ? BigInt(val).toString() : null;
  if (typeof val === 'string' && /^\d+$/.test(val)) return val;
  if (val && typeof val === 'object' && 'collateralAmount' in (val as Record<string, unknown>)) {
    return toAmountString((val as Record<string, unknown>).collateralAmount);
  }
  return null;
}

export function extractCollateralFromTxResult(
  result: rpc.Api.GetTransactionResponse,
  collateralContractAddress?: string,
  liquidatorAddress?: string
): string {
  const anyRes = result as Record<string, any>;
  if (anyRes && anyRes.returnValue !== undefined) {
    const parsed = toAmountString(decodeScValOrRaw(anyRes.returnValue));
    if (parsed && parsed !== '0') return parsed;
  }
  const rawEvents: any[] = anyRes && Array.isArray(anyRes.events) ? anyRes.events : [];
  let matchedSum = 0n;
  let found = false;
  for (const evt of rawEvents) {
    const contractStr = typeof evt.contractId === 'string' ? evt.contractId : evt.contractId?.contractId?.();
    const topics = Array.isArray(evt.topic) ? evt.topic.map(decodeScValOrRaw) : [];
    const evtName = String(topics[0] ?? '').toLowerCase();
    if (!['transfer', 'withdraw_collateral', 'fill_auction', 'liquidate'].includes(evtName)) continue;
    if (collateralContractAddress && contractStr && evtName === 'transfer' && contractStr !== collateralContractAddress) continue;
    if (liquidatorAddress && evtName === 'transfer' && typeof topics[2] === 'string' && topics[2] !== liquidatorAddress) continue;
    const amtStr = toAmountString(decodeScValOrRaw(evt.value));
    if (amtStr) {
      matchedSum += BigInt(amtStr);
      found = true;
    }
  }
  return found ? matchedSum.toString() : '0';
}

export async function computeLiquidationProfitUSD(
  pool: Pool | null,
  debtAssetAddress: string,
  debtAmountRaw: string,
  collateralAssetAddress: string,
  collateralAmountRaw: string
): Promise<{ profitUSD: string | null; reason?: string }> {
  if (!pool) return { profitUSD: null, reason: 'Blend pool oracle is unavailable' };
  let oracle: any;
  try {
    oracle = await pool.loadOracle();
  } catch (err) {
    return { profitUSD: null, reason: `Failed to load Blend pool oracle: ${(err as Error).message}` };
  }
  const debtRaw = oracle.getPrice(debtAssetAddress);
  if (!debtRaw) return { profitUSD: null, reason: `Oracle price unavailable for debt asset ${debtAssetAddress}` };
  const colRaw = oracle.getPrice(collateralAssetAddress);
  if (!colRaw) return { profitUSD: null, reason: `Oracle price unavailable for collateral asset ${collateralAssetAddress}` };

  const oracleScale = 10 ** oracle.decimals;
  const debtDecimals = pool.reserves.get(debtAssetAddress)?.config.decimals ?? 7;
  const colDecimals = pool.reserves.get(collateralAssetAddress)?.config.decimals ?? 7;
  const debtUSD = new BigNumber(debtAmountRaw).dividedBy(10 ** debtDecimals).multipliedBy(new BigNumber(debtRaw.toString()).dividedBy(oracleScale));
  const colUSD = new BigNumber(collateralAmountRaw).dividedBy(10 ** colDecimals).multipliedBy(new BigNumber(colRaw.toString()).dividedBy(oracleScale));
  return { profitUSD: colUSD.minus(debtUSD).toFixed(4) };
}
