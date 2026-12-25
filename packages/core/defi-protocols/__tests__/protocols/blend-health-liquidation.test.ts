import { Address, Contract, Keypair, nativeToScVal, rpc } from '@stellar/stellar-sdk';
import { Positions, PositionsEstimate } from '@blend-capital/blend-sdk';

jest.mock('@stellar/stellar-sdk', () => {
  const actual = jest.requireActual('@stellar/stellar-sdk');
  return {
    ...actual,
    rpc: {
      ...actual.rpc,
      assembleTransaction: jest.fn(() => ({
        build: () => ({ sign: jest.fn(), toXDR: () => 'xdr' }),
      })),
    },
  };
});
import { BlendProtocol } from '../../src/protocols/blend/blend-protocol.js';
import {
  buildPositionFromPositions,
  computeLiquidationProfitUSD,
  derivePoolFactors,
  extractCollateralFromTxResult,
  extractHealthFactorFromSimulation
} from '../../src/protocols/blend/blend-calculations.js';
import { Asset, ProtocolConfig } from '../../src/types/defi-types.js';

describe('BlendProtocol health factor, position, and liquidation calculations (#538)', () => {
  const borrowerKp = Keypair.random();
  const liquidatorKp = Keypair.random();
  const borrower = borrowerKp.publicKey();
  const liquidator = liquidatorKp.publicKey();
  const xlmContract = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
  const usdcContract = 'CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA';
  const xlmAsset: Asset = { code: 'XLM', type: 'native' };
  const usdcAsset: Asset = {
    code: 'USDC',
    issuer: 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5',
    type: 'credit_alphanum4'
  };

  const makeReserve = (assetId: string, cFactor: number, lFactor: number) => ({
    assetId,
    config: { decimals: 7, c_factor: cFactor, l_factor: lFactor },
    estSupplyApy: 0.04,
    estBorrowApy: 0.08,
    toAssetFromBToken: (b: bigint) => b,
    toEffectiveAssetFromBToken: (b: bigint) => (b * BigInt(cFactor)) / 10_000_000n,
    toAssetFromBTokenFloat: (b: bigint) => Number(b) / 1e7,
    toEffectiveAssetFromBTokenFloat: (b: bigint) => (Number(b) / 1e7) * (cFactor / 1e7),
    toAssetFromDToken: (d: bigint) => d,
    toEffectiveAssetFromDToken: (d: bigint) => (d * 10_000_000n) / BigInt(lFactor),
    toAssetFromDTokenFloat: (d: bigint) => Number(d) / 1e7,
    toEffectiveAssetFromDTokenFloat: (d: bigint) => (Number(d) / 1e7) / (lFactor / 1e7),
  });

  const createFixturePool = (prices: Record<string, bigint | undefined>) => {
    const reserves = new Map<string, any>([
      [xlmContract, makeReserve(xlmContract, 9_000_000, 9_500_000)],
      [usdcContract, makeReserve(usdcContract, 8_000_000, 9_000_000)],
    ]);
    const oracle = {
      decimals: 7,
      getPrice: (id: string) => prices[id],
      getPriceFloat: (id: string) => (prices[id] !== undefined ? Number(prices[id]) / 1e7 : undefined),
    };
    return {
      pool: { reserves, loadOracle: jest.fn().mockResolvedValue(oracle) } as any,
      oracle,
    };
  };

  const config: ProtocolConfig = {
    protocolId: 'blend',
    name: 'Blend Protocol',
    network: {
      network: 'testnet',
      horizonUrl: 'https://horizon-testnet.stellar.org',
      sorobanRpcUrl: 'https://soroban-testnet.stellar.org',
      passphrase: 'Test SDF Network ; September 2015',
    },
    contractAddresses: {
      pool: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC4',
      oracle: 'CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABSC5',
    },
    metadata: {},
  };

  it('computes healthy position, real collateral/debt USD, and real pool factors', async () => {
    const { pool, oracle } = createFixturePool({
      [xlmContract]: 2_000_000n,
      [usdcContract]: 10_000_000n,
    });
    const positions = new Positions(
      new Map([[1, 500_000_000n]]),
      new Map([[0, 10_000_000_000n]]),
      new Map([[0, 100_000_000n]])
    );
    const { position, factors } = buildPositionFromPositions(positions, borrower, pool, oracle, null);
    expect(position.collateralValue).toBe('200.0000');
    expect(position.debtValue).toBe('50.0000');
    expect(Number(position.healthFactor)).toBeGreaterThan(1);
    expect(factors.maxLTV).toBe('0.9');
    expect(factors.liquidationThreshold).toBe('0.95');

    const hf = extractHealthFactorFromSimulation(positions, pool, oracle, null);
    expect(hf.isHealthy).toBe(true);
    expect(hf.maxLTV).toBe('0.9');
    expect(hf.liquidationThreshold).toBe('0.95');
  });

  it('computes unhealthy position and zero-debt infinite health factor (∞)', () => {
    const { pool, oracle } = createFixturePool({
      [xlmContract]: 1_000_000n,
      [usdcContract]: 10_000_000n,
    });
    const unhealthyPos = new Positions(
      new Map([[1, 950_000_000n]]),
      new Map([[0, 10_000_000_000n]]),
      new Map()
    );
    const unhealthyHf = extractHealthFactorFromSimulation(unhealthyPos, pool, oracle, null);
    expect(unhealthyHf.isHealthy).toBe(false);
    expect(Number(unhealthyHf.value)).toBeLessThan(1);

    const zeroDebtPos = new Positions(new Map(), new Map([[0, 5_000_000_000n]]), new Map());
    const zeroDebtHf = extractHealthFactorFromSimulation(zeroDebtPos, pool, oracle, null);
    expect(zeroDebtHf.value).toBe('∞');
    expect(zeroDebtHf.isHealthy).toBe(true);

    const est = new PositionsEstimate(0, 100, 0, 90, 90, 0, 0.04, 0.04, 0);
    expect(extractHealthFactorFromSimulation(est, pool, oracle, null)).toMatchObject({
      value: '∞',
      isHealthy: true,
    });
  });

  it('parses collateral received from liquidation events/returnValue and computes oracle profitUSD or null', async () => {
    const { pool } = createFixturePool({
      [xlmContract]: 2_000_000n,
      [usdcContract]: 10_000_000n,
    });
    const protocol = new BlendProtocol(config);
    (protocol as any).initialized = true;
    (protocol as any).poolContract = new Contract(config.contractAddresses.pool);
    (protocol as any).blendPool = pool;
    (protocol as any).horizonServer = {
      loadAccount: jest.fn().mockResolvedValue({
        accountId: () => liquidator,
        sequenceNumber: () => '100',
        incrementSequenceNumber: jest.fn(),
      }),
    };
    const transferEvent = {
      contractId: xlmContract,
      topic: [
        nativeToScVal('transfer', { type: 'symbol' }),
        new Address(config.contractAddresses.pool).toScVal(),
        new Address(liquidator).toScVal(),
      ],
      value: nativeToScVal(5_500_000_000n, { type: 'i128' }),
    };
    (protocol as any).sorobanServer = {
      simulateTransaction: jest.fn().mockResolvedValue({ id: '1', result: { retval: {} } }),
      sendTransaction: jest.fn().mockResolvedValue({ hash: 'liq-tx-1', status: 'PENDING' }),
      getTransaction: jest.fn().mockResolvedValue({
        status: 'SUCCESS',
        ledger: 120,
        events: [transferEvent],
      }),
    };
    jest.spyOn(protocol, 'getHealthFactor').mockResolvedValue({
      value: '0.8200',
      liquidationThreshold: '0.925',
      maxLTV: '0.85',
      isHealthy: false,
    });

    const res = await protocol.liquidate(
      liquidator,
      liquidatorKp.secret(),
      borrower,
      usdcAsset,
      '1000000000',
      xlmAsset
    );
    expect(res.collateralAmount).toBe('5500000000');
    expect(res.profitUSD).toBe('10.0000');

    const noPricePool = createFixturePool({ [xlmContract]: undefined, [usdcContract]: 10_000_000n }).pool;
    const missingOracle = await computeLiquidationProfitUSD(
      noPricePool, usdcContract, '1000000000', xlmContract, '5500000000'
    );
    expect(missingOracle.profitUSD).toBeNull();
    expect(missingOracle.reason).toContain('Oracle price unavailable');
    const missingDebt = await computeLiquidationProfitUSD(
      noPricePool, xlmContract, '1000000000', usdcContract, '5500000000'
    );
    expect(missingDebt.profitUSD).toBeNull();
    const brokenPool = { reserves: new Map(), loadOracle: jest.fn().mockRejectedValue(new Error('rpc down')) } as any;
    expect((await computeLiquidationProfitUSD(brokenPool, usdcContract, '10', xlmContract, '10')).profitUSD).toBeNull();
    expect(derivePoolFactors(pool, null)).toEqual({ maxLTV: '0.85', liquidationThreshold: '0.925' });
    expect(extractHealthFactorFromSimulation(new PositionsEstimate(50, 200, 60, 120, 120, 0.5, 0.04, 0.04, 0.08), pool, null, null)).toMatchObject({ value: '2.0000', isHealthy: true });
    expect(() => extractHealthFactorFromSimulation({}, pool, null, null)).toThrow();

    expect(
      (protocol as any).parseLiquidationResult({ status: 'SUCCESS', returnValue: { collateralAmount: '999' } })
    ).toBe('999');
    expect(
      (protocol as any).parseHealthFactorData({ collateralValue: '150', debtValue: '100', healthFactor: '1.5' })
    ).toMatchObject({ value: '1.5000', isHealthy: true });
    expect(
      (protocol as any).parseHealthFactorData({ collateralValue: '150', debtValue: '0' })
    ).toMatchObject({ value: '∞', isHealthy: true });
    expect(
      derivePoolFactors(null, {
        poolAddress: 'P', name: 'N', oracleAddress: 'O',
        assets: [{ asset: xlmAsset, assetAddress: xlmContract, collateralFactor: '0.8', liquidationFactor: '0.9', reserveFactor: '0.1', maxBorrowRate: '0.5' }]
      })
    ).toEqual({ maxLTV: '0.8', liquidationThreshold: '0.9' });
    expect((await computeLiquidationProfitUSD(null, usdcContract, '10', xlmContract, '10')).profitUSD).toBeNull();
    expect(derivePoolFactors(null, null)).toEqual({ liquidationThreshold: '0.85', maxLTV: '0.75' });
    expect(() => extractHealthFactorFromSimulation(null, null, null, null)).toThrow();

    const fallbackPos = buildPositionFromPositions(
      new Positions(new Map([[0, 10n]]), new Map([[0, 20n]]), new Map([[0, 30n]])),
      borrower, null, null, null
    );
    expect(fallbackPos.position.healthFactor).toBe('0');
    expect(extractCollateralFromTxResult({
      status: 'SUCCESS', returnValue: 0,
      events: [
        { contractId: usdcContract, topic: ['transfer', 'A', 'B'], value: 10 },
        { contractId: xlmContract, topic: ['transfer', 'A', borrower], value: 10 },
        { contractId: xlmContract, topic: ['noop'], value: 10 },
      ]
    } as any, xlmContract, liquidator)).toBe('0');
  });
});
