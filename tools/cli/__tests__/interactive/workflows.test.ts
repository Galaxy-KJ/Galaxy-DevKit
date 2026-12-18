/**
 * @fileoverview Tests for the guided setup-wallet and deploy-contract workflows
 * Prompts are scripted through a mocked inquirer; wallets and the session are
 * written to a temporary directory.
 */

import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import inquirer from 'inquirer';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import {
  runWorkflow,
  setupWalletWorkflow,
  deployContractWorkflow,
} from '../../src/commands/interactive/workflows';
import { getSessionManager, resetSessionManager } from '../../src/commands/interactive/session';
import { walletStorage } from '../../src/utils/wallet-storage';

jest.mock('ora', () =>
  jest.fn(() => ({
    start: jest.fn().mockReturnThis(),
    stop: jest.fn().mockReturnThis(),
    succeed: jest.fn().mockReturnThis(),
    fail: jest.fn().mockReturnThis(),
  }))
);

jest.mock('inquirer', () => ({ prompt: jest.fn() }));

const prompt = inquirer.prompt as unknown as jest.Mock;
const PASSWORD = 'correct horse battery';

/**
 * Answer each workflow question from `script`, running the question's own
 * validator first so the test fails if a scripted answer would be rejected.
 */
function scriptPrompts(script: Record<string, unknown>) {
  const asked: string[] = [];
  prompt.mockImplementation(async (questions: any[]) => {
    const [question] = questions;
    asked.push(question.name);
    if (!(question.name in script)) throw new Error(`Unexpected prompt: ${question.name}`);
    const answer = script[question.name];
    if (question.validate) {
      expect(await question.validate(answer)).toBe(true);
    }
    return { [question.name]: answer };
  });
  return asked;
}

function step(workflow: typeof setupWalletWorkflow, id: string) {
  const found = workflow.steps.find((s) => s.id === id);
  if (!found) throw new Error(`No step ${id}`);
  return found;
}

describe('setup-wallet workflow', () => {
  let tmpDir: string;
  let originalWalletsDir: string;
  let log: jest.SpyInstance;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-workflow-'));
    originalWalletsDir = (walletStorage as any).walletsDir;
    (walletStorage as any).walletsDir = path.join(tmpDir, 'wallets');
    resetSessionManager();
    getSessionManager({ statePath: path.join(tmpDir, 'session.json') });
    prompt.mockReset();
    delete process.env.GALAXY_WALLET_PASSWORD;
    log = jest.spyOn(console, 'log').mockImplementation(() => {});
    jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    (walletStorage as any).walletsDir = originalWalletsDir;
    resetSessionManager();
    delete process.env.GALAXY_WALLET_PASSWORD;
    await fs.remove(tmpDir);
  });

  it('creates an encrypted wallet that wallet list shows and makes it the active wallet', async () => {
    const asked = scriptPrompts({
      action: 'create',
      walletName: 'dev-wallet',
      network: 'testnet',
      encrypt: true,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      setAsActive: true,
    });

    await runWorkflow(setupWalletWorkflow);

    expect(asked).toEqual(['action', 'walletName', 'network', 'encrypt', 'password', 'confirmPassword', 'setAsActive']);
    const wallets = await walletStorage.listWallets();
    expect(wallets).toHaveLength(1);
    const [wallet] = wallets;
    expect(wallet).toMatchObject({ name: 'dev-wallet', network: 'testnet', encrypted: true });
    expect(StrKey.isValidEd25519PublicKey(wallet.publicKey)).toBe(true);
    expect(wallet.publicKey).not.toBe(`G${'A'.repeat(55)}`);

    // The stored secret decrypts with the chosen password and matches the public key.
    const decrypted = await walletStorage.loadWalletDecrypted('dev-wallet', PASSWORD);
    expect(Keypair.fromSecret(decrypted!.secretKey).publicKey()).toBe(wallet.publicKey);

    const session = getSessionManager();
    expect(session.getActiveWallet()).toBe(wallet.publicKey);
    expect(session.getActiveWalletName()).toBe('dev-wallet');
    expect(session.getNetwork()).toBe('testnet');
    expect(log.mock.calls.flat().join('\n')).not.toContain(PASSWORD);
  });

  it('creates a plaintext mainnet wallet and leaves the session alone when not set as active', async () => {
    scriptPrompts({
      action: 'create',
      walletName: 'cold',
      network: 'mainnet',
      encrypt: false,
      setAsActive: false,
    });

    await runWorkflow(setupWalletWorkflow);

    const saved = await walletStorage.loadWallet('cold');
    expect(saved).toMatchObject({ network: 'mainnet' });
    expect(Keypair.fromSecret((saved as any).secretKey).publicKey()).toBe(saved!.publicKey);
    expect(getSessionManager().getActiveWallet()).toBeNull();
    expect(getSessionManager().getNetwork()).toBe('testnet');
  });

  it('uses GALAXY_WALLET_PASSWORD instead of prompting, like wallet create', async () => {
    process.env.GALAXY_WALLET_PASSWORD = PASSWORD;
    const asked = scriptPrompts({
      action: 'create',
      walletName: 'env-wallet',
      network: 'testnet',
      encrypt: true,
      setAsActive: true,
    });

    await runWorkflow(setupWalletWorkflow);

    expect(asked).not.toContain('password');
    expect(await walletStorage.isWalletEncrypted('env-wallet')).toBe(true);
    await expect(walletStorage.loadWalletDecrypted('env-wallet', PASSWORD)).resolves.toBeTruthy();
  });

  it('imports a wallet from its secret key', async () => {
    const pair = Keypair.random();
    scriptPrompts({
      action: 'import',
      walletName: 'imported',
      network: 'testnet',
      secretKey: pair.secret(),
      encrypt: true,
      password: PASSWORD,
      confirmPassword: PASSWORD,
      setAsActive: true,
    });

    await runWorkflow(setupWalletWorkflow);

    const saved = await walletStorage.loadWalletDecrypted('imported', PASSWORD);
    expect(saved).toMatchObject({ publicKey: pair.publicKey(), secretKey: pair.secret() });
    expect(saved!.importedAt).toBeDefined();
    expect(getSessionManager().getActiveWallet()).toBe(pair.publicKey());
  });

  it('does not save anything or change the session for a Ledger', async () => {
    const asked = scriptPrompts({ action: 'ledger' });

    await runWorkflow(setupWalletWorkflow);

    expect(asked).toEqual(['action']);
    expect(await walletStorage.listWallets()).toEqual([]);
    expect(getSessionManager().getActiveWallet()).toBeNull();
  });

  it('never sets the active wallet when saving fails', async () => {
    const existing = Keypair.random();
    await walletStorage.saveWallet('taken', {
      publicKey: existing.publicKey(),
      secretKey: existing.secret(),
      network: 'testnet',
      createdAt: new Date().toISOString(),
    });

    await expect(
      setupWalletWorkflow.execute({ action: 'create', walletName: 'taken', network: 'testnet', encrypt: false, setAsActive: true })
    ).rejects.toThrow("Wallet 'taken' already exists");

    expect(getSessionManager().getActiveWallet()).toBeNull();
    expect((await walletStorage.loadWallet('taken'))!.publicKey).toBe(existing.publicKey());
  });

  it('validates the wallet name, secret key and password confirmation at the prompt', async () => {
    await walletStorage.saveWallet('taken', {
      publicKey: Keypair.random().publicKey(),
      secretKey: Keypair.random().secret(),
      network: 'testnet',
      createdAt: new Date().toISOString(),
    });
    const name = step(setupWalletWorkflow, 'walletName').validate!;
    await expect(name('', {})).resolves.toBe('Wallet name is required');
    await expect(name('../escape', {})).resolves.toMatch(/Wallet name must be/);
    await expect(name('taken', {})).resolves.toBe("Wallet 'taken' already exists");
    await expect(name('fresh', {})).resolves.toBe(true);

    const secret = step(setupWalletWorkflow, 'secretKey').validate!;
    expect(secret(Keypair.random().publicKey(), {})).toMatch(/valid Stellar secret key/);
    expect(secret(Keypair.random().secret(), {})).toBe(true);

    expect(step(setupWalletWorkflow, 'password').validate!('short', {})).toMatch(/at least 8/);
    const confirm = step(setupWalletWorkflow, 'confirmPassword').validate!;
    expect(confirm('different', { password: PASSWORD })).toBe('Passwords do not match');
    expect(confirm(PASSWORD, { password: PASSWORD })).toBe(true);
  });
});

describe('deploy-contract workflow', () => {
  afterEach(() => jest.restoreAllMocks());

  it('prints no made-up gas estimate', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    expect(deployContractWorkflow.steps.map((s) => s.id)).not.toContain('estimateGas');

    await deployContractWorkflow.execute({ contractPath: './contract.wasm', network: 'testnet', initArgs: false });

    const output = log.mock.calls.flat().join('\n');
    expect(output).not.toMatch(/stroops|Estimated/);
    expect(output).toContain('galaxy deploy contract <name> --network testnet');
  });
});
