import { Command, Option } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import { Keypair } from '@stellar/stellar-sdk';
import { walletStorage } from '../../utils/wallet-storage.js';
import { rethrowCommandExit } from '../../utils/command-runner.js';
import { LEGACY_PASSWORD_OPTION_ERROR, readSecretsFromStdin } from '../../utils/secret-input.js';

export const createWalletCommand = new Command('create')
    .description('Create a new wallet and display public key')
    .option('-n, --name <name>', 'Wallet name')
    .option('--testnet', 'Use testnet (default)')
    .option('--mainnet', 'Use mainnet')
    .option('--no-encrypt', 'Store the secret key as plaintext (not recommended)')
    .option('--password-stdin', 'Read the encryption password from stdin')
    // Kept hidden only so the old, unsafe form fails with a helpful message.
    .addOption(new Option('--password <password>').hideHelp())
    .option('--json', 'Output as JSON')
    .action(async (options: any) => {
        if (options.password !== undefined) {
            if (options.json) {
                console.error(JSON.stringify({ error: LEGACY_PASSWORD_OPTION_ERROR }));
            } else {
                console.error(chalk.red(LEGACY_PASSWORD_OPTION_ERROR));
            }
            process.exit(1);
            return;
        }

        const spinner = ora('Creating new wallet...').start();

        try {
            if (options.mainnet && options.testnet) {
                throw new Error('Choose either --mainnet or --testnet, not both');
            }

            const passwordFromStdin = !!options.passwordStdin && options.encrypt !== false;
            // Reading stdin drains it, so any prompt after that could never be
            // answered. Make sure nothing still needs a prompt before reading.
            if (passwordFromStdin && !options.name) {
                throw new Error('--password-stdin needs --name, because stdin cannot also answer the name prompt');
            }

            const fromStdin = await readSecretsFromStdin({ password: passwordFromStdin });

            // 1. Generate Keypair
            const pair = Keypair.random();
            const secret = pair.secret();
            const publicKey = pair.publicKey();

            // 2. Determine wallet name
            let walletName = options.name;
            if (!walletName) {
                if (options.json) {
                    console.error(JSON.stringify({ error: 'Wallet name is required in JSON mode' }));
                    process.exit(1);
                }
                spinner.stop();
                const answers = await inquirer.prompt([
                    {
                        type: 'input',
                        name: 'name',
                        message: 'Enter wallet name:',
                        default: 'default',
                        validate: (input) => input.trim() !== '' ? true : 'Name is required'
                    }
                ]);
                walletName = answers.name;
                spinner.start('Creating new wallet...');
            }

            // 3. Check if wallet already exists
            if (await walletStorage.walletExists(walletName)) {
                if (options.json) {
                    console.log(JSON.stringify({ error: `Wallet '${walletName}' already exists` }));
                } else {
                    spinner.fail(chalk.red(`Wallet '${walletName}' already exists!`));
                }
                process.exit(1);
            }

            // 4. Save wallet
            const walletData = {
                publicKey,
                secretKey: secret,
                network: (options.mainnet ? 'mainnet' : 'testnet') as 'mainnet' | 'testnet',
                createdAt: new Date().toISOString()
            };

            // 5. Optional encryption
            let encryptionPassword: string | undefined;
            if (options.encrypt) {
                encryptionPassword = fromStdin.password || process.env.GALAXY_WALLET_PASSWORD;
                if (!encryptionPassword) {
                    if (options.json) {
                        console.error(JSON.stringify({
                            error: '--password-stdin or GALAXY_WALLET_PASSWORD is required in --json mode'
                        }));
                        process.exit(1);
                    }
                    spinner.stop();
                    const answers = await inquirer.prompt([
                        {
                            type: 'password',
                            name: 'password',
                            message: 'Enter a password to encrypt the wallet:',
                            mask: '*',
                            validate: (input: string) => input.length >= 8 ? true : 'Password must be at least 8 characters'
                        },
                        {
                            type: 'password',
                            name: 'confirm',
                            message: 'Confirm password:',
                            mask: '*'
                        }
                    ]);
                    if (answers.password !== answers.confirm) {
                        spinner.fail(chalk.red('Passwords do not match'));
                        process.exit(1);
                    }
                    encryptionPassword = answers.password;
                    spinner.start('Creating new wallet...');
                }
                await walletStorage.saveWalletEncrypted(walletName, walletData, encryptionPassword!);
            } else {
                await walletStorage.saveWallet(walletName, walletData);
            }

            if (options.json) {
                console.log(JSON.stringify({
                    success: true,
                    name: walletName,
                    publicKey,
                    network: walletData.network,
                    createdAt: walletData.createdAt,
                    encrypted: !!options.encrypt,
                    path: walletStorage.getWalletPath(walletName)
                }, null, 2));
            } else {
                spinner.succeed(chalk.green(`Wallet '${walletName}' created successfully!`));
                console.log(chalk.blue('\n🔑 Wallet Details:'));
                console.log(chalk.gray(`  Name: ${walletName}`));
                console.log(chalk.gray(`  Public Key: ${publicKey}`));
                console.log(chalk.gray(`  Network: ${walletData.network}`));
                console.log(chalk.gray(`  Encrypted: ${options.encrypt ? 'yes' : 'no'}`));
                if (options.encrypt) {
                    console.log(chalk.yellow('\n⚠️  Keep the password safe; it cannot be recovered.'));
                } else {
                    console.log(chalk.yellow('\n⚠️  The secret key is stored as plaintext.'));
                }
                console.log(chalk.gray(`  Saved to: ${walletStorage.getWalletPath(walletName)}`));
            }

        } catch (error) {
            // Inside the menu or REPL, process.exit() throws; it already reported the failure.
            rethrowCommandExit(error);
            if (options.json) {
                console.log(JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }));
            } else {
                spinner.fail(chalk.red('Failed to create wallet'));
                if (error instanceof Error) {
                    console.error(chalk.red(error.message));
                }
            }
            process.exit(1);
        } finally {
            // An intercepted exit returns to the session; never leave the spinner running.
            spinner.stop();
        }
    });
