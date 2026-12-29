/**
 * @fileoverview Experimental biometric-gated wallet signing command.
 *
 * SECURITY NOTE: the Galaxy CLI runs on Node.js and has no platform
 * biometric provider (Touch ID, Windows Hello, fprintd, ...). Earlier
 * versions of this command wired signing to `MockBiometricProvider` with
 * `authSuccess: true`, which made the "biometric" gate a no-op while
 * still presenting it as a security feature. That path has been removed.
 *
 * The command is now hidden behind `--experimental` and clearly states
 * that no biometric verification happens: signing is authorized by the
 * wallet decryption password only.
 */

import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import { Keypair, TransactionBuilder, Networks } from '@stellar/stellar-sdk';

import { walletStorage } from '../../utils/wallet-storage.js';

const BIOMETRIC_CONFIG_FILE = 'biometric-config.json';

function galaxyConfigDir(): string {
    return process.env.GALAXY_CONFIG_DIR || path.join(os.homedir(), '.galaxy');
}

async function getBiometricConfigPath(): Promise<string> {
    const dir = galaxyConfigDir();
    await fs.ensureDir(dir);
    return path.join(dir, BIOMETRIC_CONFIG_FILE);
}

/**
 * Guard for both subcommands. Without `--experimental` the command refuses
 * to run, so the command cannot be mistaken for a hardened feature.
 *
 * NOTE: Commander retains parsed option values on a subcommand object when
 * the same instance is reused across multiple `parseAsync` calls (e.g. the
 * interactive REPL). This function intentionally reads the value that
 * Commander has already populated into `options` for *this* invocation, so
 * the caller must reset `options.experimental` between invocations when
 * running in a REPL.  See `clearSignOptions()` / `clearSetupOptions()`.
 */
function requireExperimental(options: any): void {
    if (options.experimental) return;
    throw new Error(
        'The "galaxy wallet biometric" command is experimental and must be run with --experimental. ' +
        'The CLI currently has no platform biometric provider, so no biometric verification is performed; ' +
        'signing is authorized by the wallet password only.'
    );
}

function printNoBiometricWarning(): void {
    console.error(chalk.yellow('WARNING: no biometric verification will be performed.'));
    console.error(chalk.yellow('The Galaxy CLI has no Touch ID / Windows Hello / fingerprint provider.'));
    console.error(chalk.yellow('This command only gates signing behind the wallet password.'));
}

/** True when running in a non-interactive context (CI, --json, --non-interactive). */
function isNonInteractive(options: any): boolean {
    if (options.json) return true;
    const args = process.argv.slice(2);
    if (args.includes('--non-interactive')) return true;
    return !!(process.env.CI || process.env.NON_INTERACTIVE);
}

/** Validate network string; throw for unsupported values. */
function resolveNetwork(raw: string): 'testnet' | 'mainnet' {
    const lower = raw.toLowerCase();
    if (lower === 'testnet' || lower === 'mainnet') {
        return lower as 'testnet' | 'mainnet';
    }
    throw new Error(
        `Unsupported network "${raw}". Use "testnet" or "mainnet".`
    );
}

export const biometricCommand = new Command('biometric')
    .description('Experimental biometric-gated signing (no platform biometrics: password-gated)');

export const biometricSetupCommand = biometricCommand.command('setup')
    .description('Record biometric preference (experimental; no biometric check is performed)')
    .option('--experimental', 'Acknowledge the command is experimental and unverified by biometrics')
    .option('--json', 'Output as JSON')
    .action(async (options: any) => {
        const spinner = ora('Initializing biometric setup...').start();

        try {
            requireExperimental(options);

            printNoBiometricWarning();
            spinner.stop();

            // Explicit consent: the user must acknowledge that no biometric
            // verification exists before the preference is recorded.
            let confirm = true;
            if (!isNonInteractive(options)) {
                const answers = await inquirer.prompt([
                    {
                        type: 'confirm',
                        name: 'confirm',
                        message: 'Enable password-gated signing (no biometric verification) for this device?',
                        default: false
                    }
                ]);
                confirm = answers.confirm;
            }

            if (!confirm) {
                if (options.json) {
                    console.log(JSON.stringify({ success: false, cancelled: true }));
                } else {
                    console.log(chalk.yellow('Setup cancelled'));
                }
                return;
            }

            spinner.start('Saving configuration...');

            const configPath = await getBiometricConfigPath();
            await fs.writeJson(configPath, {
                enabled: true,
                // 'none' — never claim a provider we do not have.
                provider: 'none',
                experimental: true,
                biometricCheck: false,
                setupAt: new Date().toISOString()
            }, { spaces: 2, mode: 0o600 });
            await fs.chmod(configPath, 0o600);

            spinner.succeed(chalk.green('Configuration saved.'));

            if (options.json) {
                console.log(JSON.stringify({
                    success: true,
                    provider: 'none',
                    experimental: true,
                    biometricCheck: false
                }));
            } else {
                console.log(chalk.gray('Note: the CLI performs no biometric check; the wallet password gates signing.'));
            }
        } catch (error: any) {
            if (options.json) {
                console.log(JSON.stringify({ error: error instanceof Error ? error.message : String(error) }));
            } else {
                spinner.fail(chalk.red('Failed to set up biometric configuration'));
                console.error(chalk.red(error instanceof Error ? error.message : String(error)));
            }
            process.exit(1);
        }
    });

export const biometricSignCommand = biometricCommand.command('sign')
    .description('Sign a transaction after wallet unlock (experimental; no biometric check is performed)')
    .argument('<transaction-xdr>', 'Transaction XDR to sign')
    .option('--wallet <name>', 'Wallet name to sign with')
    .option('--network <network>', 'Network (testnet/mainnet)', 'testnet')
    .option('--password <password>', 'Password to decrypt the wallet (if encrypted, or set GALAXY_WALLET_PASSWORD)')
    .option('--experimental', 'Acknowledge the command is experimental and unverified by biometrics')
    .option('--json', 'Output as JSON')
    .action(async (xdr: string, options: any) => {
        const spinner = ora('Checking biometric configuration...').start();

        try {
            requireExperimental(options);

            // 1. Configuration must exist (written by `setup --experimental`).
            const configPath = await getBiometricConfigPath();
            if (!await fs.pathExists(configPath)) {
                throw new Error('Biometric auth not configured. Run "galaxy wallet biometric setup --experimental" first.');
            }

            // 2. Validate network early so we never sign with an unexpected passphrase.
            const network = resolveNetwork(options.network ?? 'testnet');

            // 3. Resolve wallet name.
            spinner.stop();
            let walletName: string | undefined = options.wallet;
            if (!walletName) {
                // In non-interactive mode, --wallet is required.
                if (isNonInteractive(options)) {
                    throw new Error('--wallet is required in non-interactive / --json mode');
                }
                const accounts = await walletStorage.listWallets();
                if (accounts.length === 0) {
                    throw new Error('No wallets found.');
                }
                const answer = await inquirer.prompt([
                    {
                        type: 'list',
                        name: 'walletName',
                        message: 'Select wallet to sign with:',
                        choices: accounts.map(a => a.name)
                    }
                ]);
                walletName = answer.walletName;
            }

            if (!await walletStorage.walletExists(walletName)) {
                throw new Error(`Wallet '${walletName}' not found`);
            }

            // 4. Resolve decryption password for encrypted wallets.
            let password: string | undefined = options.password || process.env.GALAXY_WALLET_PASSWORD;
            if (await walletStorage.isWalletEncrypted(walletName) && !password) {
                // In non-interactive mode, password must be supplied explicitly.
                if (isNonInteractive(options)) {
                    throw new Error('--password (or GALAXY_WALLET_PASSWORD) is required for encrypted wallets in non-interactive / --json mode');
                }
                const answers = await inquirer.prompt([
                    {
                        type: 'password',
                        name: 'password',
                        message: `Enter password for '${walletName}':`,
                        mask: '*'
                    }
                ]);
                password = answers.password;
            }

            spinner.start('Unlocking wallet...');

            // 5. Load and decrypt through walletStorage.
            let wallet;
            try {
                wallet = await walletStorage.loadWalletDecrypted(walletName, password);
            } catch (e: any) {
                // Throw a sanitized message: include the wallet name and a safe
                // summary but never forward the raw decryption error, which may
                // contain key material from a malformed file.
                throw new Error(
                    `Failed to decrypt wallet '${walletName}': check the wallet password`
                );
            }
            if (!wallet) {
                throw new Error(`Wallet '${walletName}' could not be loaded`);
            }

            printNoBiometricWarning();

            // 6. Sign the transaction.
            spinner.text = 'Signing transaction...';
            const kp = Keypair.fromSecret(wallet.secretKey);
            const networkPassphrase = network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;
            const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
            tx.sign(kp);
            const signedXdr = tx.toXDR();

            spinner.succeed(chalk.green('Transaction signed.'));

            if (options.json) {
                console.log(JSON.stringify({
                    success: true,
                    wallet: walletName,
                    network,               // always the validated/normalized value
                    biometricCheck: false,
                    signedXdr
                }));
            } else {
                console.log(chalk.gray('Signed XDR:'));
                console.log(chalk.white(signedXdr));
            }
        } catch (error: any) {
            const detail = error instanceof Error ? error.message : String(error);
            if (options.json) {
                console.log(JSON.stringify({ error: detail }));
            } else {
                spinner.fail(chalk.red('Failed to sign with biometric auth'));
                console.error(chalk.red(detail));
            }
            process.exit(1);
        }
    });

/**
 * Reset sign-command options between invocations in long-lived programs
 * (e.g. the interactive REPL) so that a previous `--experimental` flag
 * cannot silently carry forward to the next call.
 *
 * Call this before each `biometricSignCommand.parseAsync(...)` invocation
 * when reusing the same Command instance across multiple parses.
 */
export function clearSignOptions(): void {
    biometricSignCommand.setOptionValueWithSource('experimental', undefined, 'default' as any);
    biometricSignCommand.setOptionValueWithSource('password', undefined, 'default' as any);
    biometricSignCommand.setOptionValueWithSource('wallet', undefined, 'default' as any);
    biometricSignCommand.setOptionValueWithSource('json', undefined, 'default' as any);
    biometricSignCommand.setOptionValueWithSource('network', 'testnet', 'default' as any);
}

/**
 * Reset setup-command options between invocations in long-lived programs.
 */
export function clearSetupOptions(): void {
    biometricSetupCommand.setOptionValueWithSource('experimental', undefined, 'default' as any);
    biometricSetupCommand.setOptionValueWithSource('json', undefined, 'default' as any);
}
