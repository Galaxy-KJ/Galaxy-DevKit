/**
 * @fileoverview Tests for `galaxy wallet biometric` commands.
 *
 * Covers the security regressions this command must not reintroduce:
 *  - signing must be gated behind --experimental (never a mock auth gate),
 *  - wallets must be loaded (and decrypted) through walletStorage,
 *  - wrong password / missing wallet must fail with a clear error.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import {
    Account,
    Asset,
    BASE_FEE,
    Keypair,
    Networks,
    Operation,
    TransactionBuilder
} from '@stellar/stellar-sdk';

jest.mock('inquirer', () => ({ prompt: jest.fn() }));

jest.mock('ora', () => {
    const spinner: any = {
        start: () => spinner,
        stop: () => spinner,
        succeed: () => spinner,
        fail: () => spinner,
        warn: () => spinner,
        text: ''
    };
    return jest.fn(() => spinner);
});

import { biometricSetupCommand, biometricSignCommand } from '../../src/commands/wallet/biometric';
import { walletStorage } from '../../src/utils/wallet-storage';
import inquirer from 'inquirer';

const PROMPT = inquirer.prompt as unknown as jest.Mock;

describe('wallet biometric command', () => {
    const testDir = path.join(os.tmpdir(), '.galaxy-test-biometric');
    const configFile = path.join(testDir, 'biometric-config.json');
    const originalExit = process.exit;
    let logSpy: jest.SpiedFunction<typeof console.log>;
    let errSpy: jest.SpiedFunction<typeof console.error>;

    beforeEach(async () => {
        (walletStorage as any).walletsDir = path.join(testDir, 'wallets');
        await fs.ensureDir((walletStorage as any).walletsDir);
        await fs.ensureDir(testDir);
        process.env.GALAXY_CONFIG_DIR = testDir;
        delete process.env.GALAXY_WALLET_PASSWORD;
        PROMPT.mockReset();
        logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        process.exit = jest.fn() as never;

        // Commander retains parsed option values between parseAsync calls on the
        // same Command instance.  Reset the options that the sign command holds
        // so each test starts from a clean slate.
        biometricSignCommand.setOptionValueWithSource('password', undefined, 'default' as any);
        biometricSignCommand.setOptionValueWithSource('wallet', undefined, 'default' as any);
        biometricSignCommand.setOptionValueWithSource('experimental', undefined, 'default' as any);
        biometricSignCommand.setOptionValueWithSource('json', undefined, 'default' as any);
        biometricSignCommand.setOptionValueWithSource('network', 'testnet', 'default' as any);
    });

    afterEach(async () => {
        await fs.remove(testDir);
        logSpy.mockRestore();
        errSpy.mockRestore();
        process.exit = originalExit;
        delete process.env.GALAXY_CONFIG_DIR;
        delete process.env.GALAXY_WALLET_PASSWORD;
    });

    function lastJson() {
        const printed = logSpy.mock.calls.map(c => c[0]).join('\n');
        const lines = printed.split('\n').filter(l => l.trim().startsWith('{'));
        return JSON.parse(lines[lines.length - 1]);
    }

    async function writeConfig() {
        await fs.writeJson(configFile, {
            enabled: true,
            provider: 'none',
            experimental: true,
            biometricCheck: false,
            setupAt: new Date().toISOString()
        });
    }

    async function storeEncryptedWallet(name: string, password: string) {
        const pair = Keypair.random();
        await walletStorage.saveWalletEncrypted(name, {
            publicKey: pair.publicKey(),
            secretKey: pair.secret(),
            network: 'testnet',
            createdAt: new Date().toISOString()
        }, password);
        return pair;
    }

    function buildUnsignedXdr(sourceKeypair: Keypair): string {
        const account = new Account(sourceKeypair.publicKey(), '123');
        return new TransactionBuilder(account, {
            fee: BASE_FEE,
            networkPassphrase: Networks.TESTNET
        })
            .addOperation(Operation.payment({
                destination: Keypair.random().publicKey(),
                asset: Asset.native(),
                amount: '1'
            }))
            .setTimeout(30)
            .build()
            .toXDR();
    }

    describe('setup', () => {
        it('refuses to run without --experimental and writes no config', async () => {
            await biometricSetupCommand.parseAsync(['node', 'setup', '--json']);

            expect(lastJson().error).toMatch(/--experimental/);
            expect(process.exit).toHaveBeenCalledWith(1);
            expect(await fs.pathExists(configFile)).toBe(false);
        });

        it('records provider "none" and marks the config experimental', async () => {
            PROMPT.mockResolvedValueOnce({ confirm: true });

            await biometricSetupCommand.parseAsync(['node', 'setup', '--experimental', '--json']);

            const result = lastJson();
            expect(result.success).toBe(true);
            expect(result.provider).toBe('none');
            expect(result.biometricCheck).toBe(false);

            const saved = await fs.readJson(configFile);
            expect(saved.provider).toBe('none');
            expect(saved.experimental).toBe(true);
        });

        it('prints an explicit no-biometric warning', async () => {
            PROMPT.mockResolvedValueOnce({ confirm: true });

            await biometricSetupCommand.parseAsync(['node', 'setup', '--experimental', '--json']);

            const errors = errSpy.mock.calls.map(c => c.join(' ')).join('\n');
            expect(errors).toMatch(/no biometric verification/i);
        });
    });

    describe('sign', () => {
        it('refuses to run without --experimental even when everything else is in place', async () => {
            const pair = await storeEncryptedWallet('vault', 'pw-pw-pw-pw');
            await writeConfig();
            const xdr = buildUnsignedXdr(pair);

            await biometricSignCommand.parseAsync([
                'node', 'sign', xdr,
                '--wallet', 'vault', '--password', 'pw-pw-pw-pw', '--json'
            ]);

            expect(lastJson().error).toMatch(/--experimental/);
            expect(process.exit).toHaveBeenCalledWith(1);
        });

        it('fails when biometric setup has not been run', async () => {
            const pair = await storeEncryptedWallet('vault', 'pw-pw-pw-pw');
            const xdr = buildUnsignedXdr(pair);

            await biometricSignCommand.parseAsync([
                'node', 'sign', xdr,
                '--wallet', 'vault', '--password', 'pw-pw-pw-pw',
                '--experimental', '--json'
            ]);

            expect(lastJson().error).toMatch(/not configured/);
            expect(process.exit).toHaveBeenCalledWith(1);
        });

        it('fails when the wallet does not exist', async () => {
            await writeConfig();
            const pair = Keypair.random();
            const xdr = buildUnsignedXdr(pair);

            await biometricSignCommand.parseAsync([
                'node', 'sign', xdr,
                '--wallet', 'ghost', '--password', 'pw-pw-pw-pw',
                '--experimental', '--json'
            ]);

            expect(lastJson().error).toMatch(/Wallet 'ghost' not found/);
            expect(process.exit).toHaveBeenCalledWith(1);
        });

        it('requires --password for encrypted wallets in --json mode', async () => {
            const pair = await storeEncryptedWallet('vault', 'pw-pw-pw-pw');
            await writeConfig();
            const xdr = buildUnsignedXdr(pair);

            // If the command incorrectly falls through to interactive prompt instead
            // of throwing, this ensures the test still fails rather than hanging.
            PROMPT.mockRejectedValue(new Error('interactive prompt must not be called in --json mode'));

            await biometricSignCommand.parseAsync([
                'node', 'sign', xdr,
                '--wallet', 'vault', '--experimental', '--json'
            ]);

            const result = lastJson();
            // If this assertion fires, log what was actually printed for diagnosis.
            if (!result.error) {
                throw new Error(
                    `Expected error key in JSON output but got: ${JSON.stringify(result)}\n` +
                    `All console.log calls: ${JSON.stringify(logSpy.mock.calls)}`
                );
            }
            expect(result.error).toMatch(/--password/);
            expect(process.exit).toHaveBeenCalledWith(1);
        });

        it('fails with a clear error when the wallet password is wrong', async () => {
            const pair = await storeEncryptedWallet('vault', 'right-password');
            await writeConfig();
            const xdr = buildUnsignedXdr(pair);

            await biometricSignCommand.parseAsync([
                'node', 'sign', xdr,
                '--wallet', 'vault', '--password', 'totally-wrong',
                '--experimental', '--json'
            ]);

            expect(lastJson().error).toMatch(/Failed to decrypt wallet 'vault'/);
            expect(process.exit).toHaveBeenCalledWith(1);
        });

        it('signs an encrypted wallet transaction when unlocked with the correct password', async () => {
            const pair = await storeEncryptedWallet('vault', 'pw-pw-pw-pw');
            await writeConfig();
            const xdr = buildUnsignedXdr(pair);

            const unsigned = TransactionBuilder.fromXDR(xdr, Networks.TESTNET);
            expect(unsigned.signatures.length).toBe(0);

            await biometricSignCommand.parseAsync([
                'node', 'sign', xdr,
                '--wallet', 'vault', '--password', 'pw-pw-pw-pw',
                '--experimental', '--json'
            ]);

            const result = lastJson();
            expect(result.success).toBe(true);
            expect(result.wallet).toBe('vault');
            expect(result.biometricCheck).toBe(false);
            expect(result.signedXdr).toBeDefined();

            const signed = TransactionBuilder.fromXDR(result.signedXdr, Networks.TESTNET);
            expect(signed.signatures.length).toBe(1);
        });

        it('signs a plaintext wallet transaction without a password', async () => {
            const pair = Keypair.random();
            await walletStorage.saveWallet('plain', {
                publicKey: pair.publicKey(),
                secretKey: pair.secret(),
                network: 'testnet',
                createdAt: new Date().toISOString()
            });
            await writeConfig();
            const xdr = buildUnsignedXdr(pair);

            await biometricSignCommand.parseAsync([
                'node', 'sign', xdr,
                '--wallet', 'plain', '--experimental', '--json'
            ]);

            const result = lastJson();
            expect(result.success).toBe(true);
            const signed = TransactionBuilder.fromXDR(result.signedXdr, Networks.TESTNET);
            expect(signed.signatures.length).toBe(1);
        });

        it('prints an explicit no-biometric warning before signing', async () => {
            const pair = await storeEncryptedWallet('vault', 'pw-pw-pw-pw');
            await writeConfig();
            const xdr = buildUnsignedXdr(pair);

            await biometricSignCommand.parseAsync([
                'node', 'sign', xdr,
                '--wallet', 'vault', '--password', 'pw-pw-pw-pw',
                '--experimental', '--json'
            ]);

            const errors = errSpy.mock.calls.map(c => c.join(' ')).join('\n');
            expect(errors).toMatch(/no biometric verification/i);
        });
    });

    describe('mock-provider regression guard', () => {
        it('does not import or use mock biometric providers or hard-coded auth success', async () => {
            const sourcePath = path.resolve(__dirname, '../../src/commands/wallet/biometric.ts');
            const source = await fs.readFile(sourcePath, 'utf8');

            // Strip block comments and line comments before checking, so the
            // SECURITY NOTE in the file header does not trigger false positives.
            const stripped = source
                .replace(/\/\*[\s\S]*?\*\//g, '')   // remove /* ... */
                .replace(/\/\/[^\n]*/g, '');          // remove // ... lines

            expect(stripped).not.toMatch(/MockBiometricProvider/);
            expect(stripped).not.toMatch(/authSuccess\s*:\s*true/);
            // Confirm the import of the real provider is also absent from executable code.
            expect(stripped).not.toMatch(/from.*MockProvider/);
        });
    });
});
