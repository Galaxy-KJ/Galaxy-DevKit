import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import { Horizon, Networks } from '@stellar/stellar-sdk';
import { SocialRecovery } from '../../../../../packages/core/wallet/src/recovery/SocialRecovery.js';
import { SocialRecoveryConfig, GuardianTransactionSignature } from '../../../../../packages/core/wallet/src/recovery/types.js';

const RECOVERY_FILE = 'social-recovery.json';

async function getRecoveryPath() {
    const homeDir = os.homedir();
    const dir = path.join(homeDir, '.galaxy');
    await fs.ensureDir(dir);
    return path.join(dir, RECOVERY_FILE);
}

// Wrapper to handle persistence
class PersistedSocialRecovery extends SocialRecovery {
    constructor(config: any, server: any, networkPassphrase: any, encryptionKey: any) {
        super(config, server, networkPassphrase, encryptionKey);
    }

    // Load state from JSON, reviving Date fields
    loadState(data: any) {
        if (data.recoveryRequests) {
            const requests = data.recoveryRequests.map(([id, request]: [string, any]) => [
                id,
                {
                    ...request,
                    initiatedAt: new Date(request.initiatedAt),
                    executesAt: new Date(request.executesAt),
                    completedAt: request.completedAt ? new Date(request.completedAt) : undefined,
                    cancelledAt: request.cancelledAt ? new Date(request.cancelledAt) : undefined,
                },
            ]);
            (this as any).recoveryRequests = new Map(requests);
        }
        if (data.approvals) {
            const approvals = data.approvals.map(([id, list]: [string, any[]]) => [
                id,
                list.map((approval: any) => ({
                    ...approval,
                    approvedAt: new Date(approval.approvedAt),
                })),
            ]);
            (this as any).approvals = new Map(approvals);
        }
    }

    // Export state to JSON
    exportState() {
        return {
            recoveryRequests: Array.from((this as any).recoveryRequests.entries()),
            approvals: Array.from((this as any).approvals.entries()),
            config: (this as any).config
        };
    }
}

async function loadManager(options: any): Promise<PersistedSocialRecovery | null> {
    const recoveryPath = await getRecoveryPath();
    if (!await fs.pathExists(recoveryPath)) return null;

    // Prompt for password
    const { password } = await inquirer.prompt([
        {
            type: 'password',
            name: 'password',
            message: 'Enter recovery password (for encryption):',
            mask: '*'
        }
    ]);

    const data = await fs.readJson(recoveryPath);

    const serverUrl = options.network === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org';
    const server = new Horizon.Server(serverUrl);
    const networkPassphrase = options.network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

    const manager = new PersistedSocialRecovery(
        data.config,
        server,
        networkPassphrase,
        password
    );

    manager.loadState(data);
    return manager;
}

async function saveManager(manager: PersistedSocialRecovery) {
    const recoveryPath = await getRecoveryPath();
    await fs.writeJson(recoveryPath, manager.exportState(), { spaces: 2 });
}

function parseGuardianSignatures(values: string[]): GuardianTransactionSignature[] {
    return values.map((value) => {
        const separator = value.indexOf(':');
        if (separator <= 0 || separator === value.length - 1) {
            throw new Error(`Invalid signature format "${value}". Expected <guardian-public-key>:<base64-signature>`);
        }
        return {
            guardianPublicKey: value.slice(0, separator),
            signature: value.slice(separator + 1),
        };
    });
}

export const recoveryCommand = new Command('recovery')
    .description('Social recovery commands');

recoveryCommand.command('setup')
    .description('Configure social recovery guardians')
    .requiredOption('--guardians <addresses>', 'Comma-separated guardian addresses')
    .option('--threshold <n>', 'Recovery threshold (default: >50%)', parseInt)
    .option('--network <network>', 'Network', 'testnet')
    .action(async (options: any) => {
        const spinner = ora('Configuring social recovery...').start();

        try {
            // 1. Parse guardians
            const guardianKeys = options.guardians.split(',').map((s: string) => s.trim());
            const guardians = guardianKeys.map((key: string) => ({
                publicKey: key,
                name: `Guardian ${key.substring(0, 4)}`,
                status: 'active',
                verified: true
            }));

            const config: Partial<SocialRecoveryConfig> = {
                guardians,
                minGuardians: 2,
                maxGuardians: 10,
                threshold: options.threshold,
                timeLockHours: 24
            };

            spinner.stop();
            // Prompt for password
            const { password } = await inquirer.prompt([
                {
                    type: 'password',
                    name: 'password',
                    message: 'Set recovery password (for encryption):',
                    mask: '*'
                }
            ]);

            spinner.start('Saving configuration...');

            const serverUrl = options.network === 'mainnet' ? 'https://horizon.stellar.org' : 'https://horizon-testnet.stellar.org';
            const server = new Horizon.Server(serverUrl);
            const networkPassphrase = options.network === 'mainnet' ? Networks.PUBLIC : Networks.TESTNET;

            const manager = new PersistedSocialRecovery(config, server, networkPassphrase, password);

            // Optionally configure the wallet account so guardians are signers.
            spinner.stop();
            const { configureOnChain } = await inquirer.prompt([
                {
                    type: 'confirm',
                    name: 'configureOnChain',
                    message: 'Set guardians as account signers on-chain now? (needs the current wallet secret key)',
                    default: false
                }
            ]);

            if (configureOnChain) {
                const { walletSecret } = await inquirer.prompt([
                    {
                        type: 'password',
                        name: 'walletSecret',
                        message: 'Current wallet secret key:',
                        mask: '*'
                    }
                ]);
                spinner.start('Configuring account signers...');
                const transactionHash = await manager.setupWalletForRecovery(walletSecret);
                console.log(chalk.gray(`Account configured. Transaction: ${transactionHash}`));
            }

            spinner.start('Saving configuration...');

            // Save
            await saveManager(manager);

            spinner.succeed(chalk.green('Social recovery configured!'));
            console.log(chalk.gray(`Guardians: ${guardians.length}`));
            console.log(chalk.gray(`Threshold: ${manager.exportState().config.threshold}`));

        } catch (error) {
            spinner.fail(chalk.red('Setup failed'));
            if (error instanceof Error) console.error(chalk.red(error.message));
        }
    });

recoveryCommand.command('initiate')
    .description('Start recovery process')
    .requiredOption('--target <wallet-public-key>', 'Wallet to recover')
    .requiredOption('--new-owner <public-key>', 'New owner public key')
    .option('--test', 'Run a dry-run recovery without on-chain execution', false)
    .option('--test-mode', 'Run a dry-run recovery without on-chain execution (alias for --test)', false)
    .option('--network <network>', 'Network', 'testnet')
    .action(async (options: any) => {
        const spinner = ora('Initiating recovery...').start();

        try {
            spinner.stop(); // Stop spinner to allow prompt
            const manager = await loadManager(options);
            if (!manager) {
                console.error(chalk.red('Recovery not configured. Run "galaxy wallet recovery setup" first.'));
                return;
            }

            const testMode = options.test === true || options.testMode === true;

            if (testMode) {
                console.log(chalk.yellow.bold('WARNING: Test mode enabled. This recovery is a dry run and skips on-chain validation.'));
            }

            spinner.start('Creating recovery request...');

            const request = await manager.initiateRecovery(
                options.target,
                options.newOwner,
                testMode
            );

            // Save state
            await saveManager(manager);

            spinner.succeed(chalk.green('Recovery initiated!'));
            console.log(chalk.blue('Recovery Request Details:'));
            console.log(`  ID: ${request.id}`);
            console.log(`  Target: ${request.walletPublicKey}`);
            console.log(`  New Owner: ${request.newOwnerKey}`);
            console.log(`  Status: ${request.status}`);
            console.log(`  Execute After: ${request.executesAt.toISOString()}`);
            console.log('');
            const config = manager.exportState().config;
            console.log(chalk.blue('Time lock:'));
            console.log(`  Executes after: ${request.executesAt.toISOString()}`);
            console.log('');
            console.log(chalk.blue('Guardians who must approve:'));
            for (const guardian of config.guardians) {
                console.log(`  - ${guardian.publicKey}`);
            }
            console.log(`  Threshold: ${config.threshold} of ${config.guardians.length}`);
            console.log('');
            console.log(chalk.gray('Guardians sign the approval payload shown by:'));
            console.log(chalk.gray(`  galaxy wallet recovery approve --request ${request.id} --guardian <guardian-public-key>`));

        } catch (error) {
            spinner.fail(chalk.red('Failed to initiate recovery'));
            if (error instanceof Error) console.error(chalk.red(error.message));
        }
    });

recoveryCommand.command('approve')
    .description('Approve a recovery request with a guardian signature')
    .requiredOption('--request <id>', 'Recovery request ID')
    .requiredOption('--guardian <public-key>', 'Guardian public key')
    .option('--signature <base64>', 'Base64 Ed25519 signature over the approval payload')
    .option('--network <network>', 'Network', 'testnet')
    .action(async (options: any) => {
        const spinner = ora('Processing guardian approval...').start();

        try {
            spinner.stop();
            const manager = await loadManager(options);
            if (!manager) {
                console.error(chalk.red('Recovery not configured. Run "galaxy wallet recovery setup" first.'));
                return;
            }

            if (!options.signature) {
                const payload = manager.getApprovalPayload(options.request);
                console.log(chalk.blue('Approval payload (sign these exact bytes with the guardian key):'));
                console.log(payload);
                console.log('');
                console.log(chalk.gray('Then run:'));
                console.log(chalk.gray(`  galaxy wallet recovery approve --request ${options.request} --guardian ${options.guardian} --signature <base64>`));
                return;
            }

            spinner.start('Verifying guardian signature...');
            const approval = await manager.guardianApprove(
                options.request,
                options.guardian,
                options.signature
            );

            await saveManager(manager);

            spinner.succeed(chalk.green('Guardian approval verified and recorded!'));
            console.log(`  Guardian: ${approval.guardianPublicKey}`);
            console.log(`  Verified: ${approval.verified}`);
            console.log(`  Approved At: ${approval.approvedAt.toISOString()}`);

        } catch (error) {
            spinner.fail(chalk.red('Approval failed'));
            if (error instanceof Error) console.error(chalk.red(error.message));
        }
    });

recoveryCommand.command('prepare')
    .description('Build the setOptions transaction guardians must sign')
    .requiredOption('--request <id>', 'Recovery request ID')
    .option('--network <network>', 'Network', 'testnet')
    .action(async (options: any) => {
        const spinner = ora('Preparing recovery transaction...').start();

        try {
            spinner.stop();
            const manager = await loadManager(options);
            if (!manager) {
                console.error(chalk.red('Recovery not configured. Run "galaxy wallet recovery setup" first.'));
                return;
            }

            spinner.start('Building transaction...');
            const { xdr, hash } = await manager.prepareRecoveryTransaction(options.request);
            await saveManager(manager);

            spinner.succeed(chalk.green('Recovery transaction prepared!'));
            console.log(`  Hash: ${hash}`);
            console.log(`  XDR: ${xdr}`);
            console.log('');
            console.log(chalk.gray('Guardians sign the 32-byte hash with their Ed25519 key.'));

        } catch (error) {
            spinner.fail(chalk.red('Preparation failed'));
            if (error instanceof Error) console.error(chalk.red(error.message));
        }
    });

recoveryCommand.command('execute')
    .description('Execute a recovery using guardian signatures only')
    .requiredOption('--request <id>', 'Recovery request ID')
    .option('--signature <guardian:base64>', 'Guardian transaction signature (repeatable)', (value: string, previous: string[]) => [...previous, value], [])
    .option('--network <network>', 'Network', 'testnet')
    .action(async (options: any) => {
        const spinner = ora('Executing recovery...').start();

        try {
            spinner.stop();
            const manager = await loadManager(options);
            if (!manager) {
                console.error(chalk.red('Recovery not configured. Run "galaxy wallet recovery setup" first.'));
                return;
            }

            const signatures = parseGuardianSignatures(options.signature || []);

            spinner.start('Submitting guardian-signed transaction...');
            const result = await manager.completeRecovery(options.request, signatures);

            await saveManager(manager);

            spinner.succeed(chalk.green('Recovery executed!'));
            console.log(`  Success: ${result.success}`);
            if (result.transactionHash) {
                console.log(`  Transaction: ${result.transactionHash}`);
            }

        } catch (error) {
            spinner.fail(chalk.red('Execution failed'));
            if (error instanceof Error) console.error(chalk.red(error.message));
        }
    });
