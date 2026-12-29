import { resolveStellarNetworkConfig } from '../config';
import { MarketHandler } from '../handlers/market-handler';

describe('resolveStellarNetworkConfig', () => {
  it('defaults to testnet Horizon URL', () => {
    expect(resolveStellarNetworkConfig({})).toEqual({
      network: 'testnet',
      horizonUrl: 'https://horizon-testnet.stellar.org',
    });
  });

  it('resolves mainnet Horizon URL when STELLAR_NETWORK=mainnet', () => {
    expect(resolveStellarNetworkConfig({ STELLAR_NETWORK: 'mainnet' })).toEqual({
      network: 'mainnet',
      horizonUrl: 'https://horizon.stellar.org',
    });
  });

  it('fails fast when STELLAR_NETWORK=mainnet uses a testnet Horizon URL', () => {
    expect(() =>
      resolveStellarNetworkConfig({
        STELLAR_NETWORK: 'mainnet',
        STELLAR_HORIZON_URL: 'https://horizon-testnet.stellar.org',
      })
    ).toThrow(/STELLAR_NETWORK=mainnet cannot use testnet Horizon URL/);
  });

  it('propagates mainnet defaults into MarketHandler when no explicit options are provided', () => {
    const prevNetwork = process.env.STELLAR_NETWORK;
    const prevHorizon = process.env.STELLAR_HORIZON_URL;
    try {
      process.env.STELLAR_NETWORK = 'mainnet';
      delete process.env.STELLAR_HORIZON_URL;

      const serverMock = { on: jest.fn() } as any;
      const roomManagerMock = {} as any;
      const broadcasterMock = {
        onSubscriberCountChange: jest.fn(() => () => undefined),
      } as any;

      const handler = new MarketHandler(serverMock, roomManagerMock, broadcasterMock);
      expect((handler as any).network).toBe('mainnet');
      expect((handler as any).horizonUrl).toBe('https://horizon.stellar.org');
    } finally {
      if (prevNetwork === undefined) delete process.env.STELLAR_NETWORK;
      else process.env.STELLAR_NETWORK = prevNetwork;
      if (prevHorizon === undefined) delete process.env.STELLAR_HORIZON_URL;
      else process.env.STELLAR_HORIZON_URL = prevHorizon;
    }
  });
});
