/**
 * @fileoverview Tests for the shared wallet creation helper used by
 * `galaxy wallet create` and the interactive setup-wallet workflow
 */

import fs from 'fs-extra';
import os from 'os';
import path from 'path';
import { Keypair } from '@stellar/stellar-sdk';
import { WalletStorage } from '../../src/utils/wallet-storage';
import { saveNewWallet, validateWalletName, validateWalletPassword } from '../../src/utils/wallet-creation';

describe('saveNewWallet', () => {
  let tmpDir: string;
  let storage: WalletStorage;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'galaxy-wallet-creation-'));
    storage = new WalletStorage();
    (storage as any).walletsDir = path.join(tmpDir, 'wallets');
  });

  afterEach(async () => {
    await fs.remove(tmpDir);
  });

  it('generates a fresh keypair for every wallet', async () => {
    const a = await saveNewWallet({ name: 'a', network: 'testnet', storage });
    const b = await saveNewWallet({ name: 'b', network: 'testnet', storage });
    expect(a.publicKey).not.toBe(b.publicKey);
    expect(a).toMatchObject({ name: 'a', network: 'testnet', encrypted: false, path: storage.getWalletPath('a') });
    const saved = await storage.loadWallet('a');
    expect(Keypair.fromSecret((saved as any).secretKey).publicKey()).toBe(a.publicKey);
    expect((saved as any).importedAt).toBeUndefined();
  });

  it('encrypts with a password and imports a given secret', async () => {
    const pair = Keypair.random();
    const wallet = await saveNewWallet({ name: 'imp', network: 'mainnet', password: 'long enough', secretKey: ` ${pair.secret()} `, storage });
    expect(wallet).toMatchObject({ publicKey: pair.publicKey(), network: 'mainnet', encrypted: true });
    const saved = await storage.loadWalletDecrypted('imp', 'long enough');
    expect(saved).toMatchObject({ secretKey: pair.secret(), network: 'mainnet' });
    expect(saved!.importedAt).toBe(saved!.createdAt);
  });

  it('writes nothing for an invalid secret, an existing name or a short password', async () => {
    await expect(saveNewWallet({ name: 'bad', network: 'testnet', secretKey: 'SNOTAKEY', storage })).rejects.toThrow('Invalid secret key format');
    expect(await storage.walletExists('bad')).toBe(false);

    const first = await saveNewWallet({ name: 'dup', network: 'testnet', storage });
    await expect(saveNewWallet({ name: 'dup', network: 'testnet', storage })).rejects.toThrow("Wallet 'dup' already exists");
    expect((await storage.loadWallet('dup'))!.publicKey).toBe(first.publicKey);

    await expect(saveNewWallet({ name: 'weak', network: 'testnet', password: 'short', storage })).rejects.toThrow(/at least 8/);
    expect(await storage.walletExists('weak')).toBe(false);
  });

  it('validates names and passwords for prompts', () => {
    expect(validateWalletName('ok-name_1.x', storage)).toBe(true);
    expect(validateWalletName('  ', storage)).toBe('Wallet name is required');
    expect(validateWalletName('../x', storage)).toMatch(/Wallet name must be/);
    expect(validateWalletPassword('12345678')).toBe(true);
    expect(validateWalletPassword('1234567')).toBe('Password must be at least 8 characters');
  });
});
