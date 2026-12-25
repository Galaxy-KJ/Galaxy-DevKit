import {
  Account,
  BASE_FEE,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
} from '@stellar/stellar-sdk';
import { ProposalStatus } from '@galaxy-kj/core-wallet';
import {
  getNetworkConfig,
  getNetworkFor,
  networkConfig,
  validateNetworkConfig,
} from '../network-config';
import { monitoringConfig } from '../monitoring-config';
import {
  getApprovalService,
  resetApprovalServiceForTests,
} from '../../services/approval-service';

const ENV_KEYS = [
  'STELLAR_NETWORK',
  'STELLAR_HORIZON_URL',
  'STELLAR_RPC_URL',
  'STELLAR_NETWORK_PASSPHRASE',
  'STELLAR_HORIZON_URL_MAINNET',
  'STELLAR_RPC_URL_MAINNET',
  'STELLAR_NETWORK_PASSPHRASE_MAINNET',
] as const;

function buildSampleTx(sourcePublicKey: string, passphrase: string) {
  const account = new Account(sourcePublicKey, '100');
  return new TransactionBuilder(account, {
    fee: BASE_FEE,
    networkPassphrase: passphrase,
  })
    .addOperation(
      Operation.manageData({
        name: 'galaxy',
        value: 'network-config-test',
      })
    )
    .setTimeout(60)
    .build();
}

describe('network-config & mainnet ApprovalService', () => {
  const savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
    resetApprovalServiceForTests();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
    resetApprovalServiceForTests();
  });

  it('defaults to Stellar testnet when no env vars are set', () => {
    const cfg = getNetworkConfig();
    expect(cfg.network).toBe('testnet');
    expect(cfg.horizonUrl).toBe('https://horizon-testnet.stellar.org');
    expect(cfg.rpcUrl).toBe('https://soroban-testnet.stellar.org');
    expect(cfg.networkPassphrase).toBe(Networks.TESTNET);
    expect(monitoringConfig.horizon.url).toBe('https://horizon-testnet.stellar.org');
  });

  it('resolves mainnet URLs and Networks.PUBLIC when STELLAR_NETWORK=mainnet', () => {
    process.env.STELLAR_NETWORK = 'mainnet';
    const cfg = getNetworkConfig();
    expect(cfg.network).toBe('mainnet');
    expect(cfg.horizonUrl).toBe('https://horizon.stellar.org');
    expect(cfg.rpcUrl).toBe('https://soroban.stellar.org');
    expect(cfg.networkPassphrase).toBe(Networks.PUBLIC);
    expect(networkConfig.networkPassphrase).toBe(Networks.PUBLIC);
    expect(monitoringConfig.horizon.url).toBe('https://horizon.stellar.org');
  });

  it('honors custom mainnet URL overrides and getNetworkFor()', () => {
    process.env.STELLAR_NETWORK = 'mainnet';
    process.env.STELLAR_HORIZON_URL = 'https://horizon.custom-mainnet.example';
    process.env.STELLAR_RPC_URL = 'https://rpc.custom-mainnet.example';

    const cfg = getNetworkConfig();
    expect(cfg.horizonUrl).toBe('https://horizon.custom-mainnet.example');
    expect(cfg.rpcUrl).toBe('https://rpc.custom-mainnet.example');
    expect(getNetworkFor('testnet').networkPassphrase).toBe(Networks.TESTNET);
    expect(getNetworkFor('mainnet').horizonUrl).toBe('https://horizon.custom-mainnet.example');
  });

  it('fails fast when STELLAR_NETWORK=mainnet points to testnet passphrase or URLs', () => {
    expect(() =>
      validateNetworkConfig({
        STELLAR_NETWORK: 'mainnet',
        STELLAR_NETWORK_PASSPHRASE: Networks.TESTNET,
      })
    ).toThrow(/STELLAR_NETWORK=mainnet cannot use testnet\/futurenet passphrase/);

    expect(() =>
      validateNetworkConfig({
        STELLAR_NETWORK: 'mainnet',
        STELLAR_HORIZON_URL: 'https://horizon-testnet.stellar.org',
      })
    ).toThrow(/STELLAR_NETWORK=mainnet cannot use testnet\/futurenet Horizon URL/);

    expect(() =>
      validateNetworkConfig({
        STELLAR_NETWORK: 'mainnet',
        STELLAR_RPC_URL: 'https://soroban-testnet.stellar.org',
      })
    ).toThrow(/STELLAR_NETWORK=mainnet cannot use testnet\/futurenet RPC URL/);
  });

  it('rejects unknown STELLAR_NETWORK names and malformed URLs', () => {
    expect(() => validateNetworkConfig({ STELLAR_NETWORK: 'devnet' })).toThrow(
      /Invalid STELLAR_NETWORK/
    );
    expect(() =>
      validateNetworkConfig({ STELLAR_HORIZON_URL: 'not-a-valid-url' })
    ).toThrow(/STELLAR_HORIZON_URL must be a valid URL/);
  });

  it('uses Networks.PUBLIC for approval proposals when mainnet env vars are set', async () => {
    process.env.STELLAR_NETWORK = 'mainnet';
    const walletKeypair = Keypair.random();
    const signer1 = Keypair.random();
    const signer2 = Keypair.random();

    const approvalService = getApprovalService();
    const mainnetTx = buildSampleTx(walletKeypair.publicKey(), Networks.PUBLIC);

    const proposalId = await approvalService.propose({
      organizationId: 'org-mainnet',
      walletAddress: walletKeypair.publicKey(),
      transactionXdr: mainnetTx.toXDR(),
      creatorPublicKey: signer1.publicKey(),
      multisigConfig: undefined,
    });

    // A signature over the testnet hash must be rejected because proposal uses Networks.PUBLIC
    const testnetTx = buildSampleTx(walletKeypair.publicKey(), Networks.TESTNET);
    const wrongNetSig = signer1.sign(testnetTx.hash()).toString('base64');
    await expect(
      approvalService.approve({
        proposalId,
        signerPublicKey: signer1.publicKey(),
        signature: wrongNetSig,
      })
    ).rejects.toThrow(/Invalid signature/i);

    // A signature over the Networks.PUBLIC hash must be accepted on the default-config proposal
    const publicSig1 = signer1.sign(mainnetTx.hash()).toString('base64');
    const partialView = await approvalService.approve({
      proposalId,
      signerPublicKey: signer1.publicKey(),
      signature: publicSig1,
    });
    expect(partialView.currentWeight).toBe(1);

    // Threshold medium=2 with single default creator weight=1 vs custom 2-signer wallet:
    // Verify signature over Networks.PUBLIC hash is accepted on a 1-of-1 wallet
    const wallet2 = Keypair.random();
    const tx2 = buildSampleTx(wallet2.publicKey(), Networks.PUBLIC);
    const proposal2 = await approvalService.propose({
      organizationId: 'org-mainnet',
      walletAddress: wallet2.publicKey(),
      transactionXdr: tx2.toXDR(),
      creatorPublicKey: signer2.publicKey(),
      multisigConfig: {
        networkPassphrase: '',
        proposalExpirationSeconds: 3600,
        threshold: { masterWeight: 0, low: 1, medium: 1, high: 1 },
        signers: [{ publicKey: signer2.publicKey(), weight: 1 }],
      },
    });
    const publicSig2 = signer2.sign(tx2.hash()).toString('base64');
    const approved = await approvalService.approve({
      proposalId: proposal2,
      signerPublicKey: signer2.publicKey(),
      signature: publicSig2,
    });
    expect(approved.status).toBe(ProposalStatus.EXECUTED);
  });
});
