import { Command, Option } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import inquirer from 'inquirer';
import { Keypair } from '@stellar/stellar-sdk';
import { walletStorage } from '../../utils/wallet-storage.js';
import { rethrowCommandExit } from '../../utils/command-runner.js';
import {
    LEGACY_PASSWORD_OPTION_ERROR,
    LEGACY_SECRET_ARG_ERROR,
    readSecretsFromStdin,
} from '../../utils/secret-input.js';

export const importWalletCommand = new Command('import')
    .description('Import wallet from secret key')
    .option('-n, --name <name>', 'Wallet name')
    .option('--testnet', 'Use testnet (default)')
    .option('--mainnet', 'Use mainnet')
    .option('--no-encrypt', 'Store the secret key as plaintext (not recommended)')
    .option('--secret-stdin', 'Read the secret key from stdin (first line)')
    .option('--password-stdin', 'Read the encryption password from stdin (second line when used with --secret-stdin)')
    // Kept hidden only so the old, unsafe form fails with a helpful message.
    .addOption(new Option('--password <password>').hideHelp())
    .option('--json', 'Output as JSON')
    .allowExcessArguments(true)
    .action(async (options: any, command: Command) => {
        // Refuse secrets passed on argv before doing anything else.
        const legacyError = command.args.length > 0
            ? LEGACY_SECRET_ARG_ERROR
            : options.password !== undefined
                ? LEGACY_PASSWORD_OPTION_ERROR
                : undefined;
        if (legacyError) {
            if (options.json) {
                console.error(JSON.stringify({ error: legacyError }));
            } else {
                console.error(chalk.red(legacyError));
            }
            process.exit(1);
            return;
        }

        const spinner = ora('Importing wallet...').start();

        try {
            if (options.mainnet && options.testnet) {
                throw new Error('Choose either --mainnet or --testnet, not both');
            }

            const secretFromStdin = !!options.secretStdin;
            const passwordFromStdin = !!options.passwordStdin && options.encrypt !== false;
            // Reading stdin drains it, so any prompt after that could never be
            // answered. Make sure nothing still needs a prompt before reading.
            if (passwordFromStdin && !secretFromStdin) {
                throw new Error(
                    '--password-stdin needs --secret-stdin (secret key on the first line, password on the second), ' +
                    'because stdin cannot also answer the secret key prompt'
                );
            }
            if ((secretFromStdin || passwordFromStdin) && !options.name) {
                throw new Error('--secret-stdin and --password-stdin need --name, because stdin cannot also answer the name prompt');
            }
            if (secretFromStdin && options.encrypt !== false && !passwordFromStdin && !process.env.GALAXY_WALLET_PASSWORD) {
                throw new Error(
                    'With --secret-stdin, also pass --password-stdin (password on the second line) ' +
                    'or set GALAXY_WALLET_PASSWORD, or use --no-encrypt'
                );
            }

            const fromStdin = await readSecretsFromStdin({
                secret: secretFromStdin,
                password: passwordFromStdin,
            });

            // 1. Get secret key from stdin or a hidden prompt
            let actualSecretKey = fromStdin.secret;
            if (!actualSecretKey) {
                if (options.json) {
                    console.error(JSON.stringify({ error: 'Secret key is required in JSON mode: use --secret-stdin' }));
                    process.exit(1);
                }
                spinner.stop();
                const answers = await inquirer.prompt([
                    {
                        type: 'password',
                        name: 'secretKey',
                        message: 'Enter secret key:',
                        mask: '*',
                        validate: (input) => input.trim() !== '' ? true : 'Secret key is required'
                    }
                ]);
                actualSecretKey = answers.secretKey;
                spinner.start('Importing wallet...');
            }

            // 2. Validate Secret Key
            let pair;
            try {
                pair = Keypair.fromSecret(actualSecretKey);
            } catch {
                if (options.json) {
                    console.log(JSON.stringify({ error: 'Invalid secret key format' }));
                } else {
                    spinner.fail(chalk.red('Invalid secret key format'));
                }
                process.exit(1);
            }

            const publicKey = pair.publicKey();

            // 3. Determine wallet name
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
                        default: 'imported-wallet',
                        validate: (input) => input.trim() !== '' ? true : 'Name is required'
                    }
                ]);
                walletName = answers.name;
                spinner.start('Importing wallet...');
            }

            // 4. Check if wallet already exists
            if (await walletStorage.walletExists(walletName)) {
                if (options.json) {
                    console.log(JSON.stringify({ error: `Wallet '${walletName}' already exists` }));
                } else {
                    spinner.fail(chalk.red(`Wallet '${walletName}' already exists!`));
                }
                process.exit(1);
            }

            // 5. Save wallet
            const walletData = {
                publicKey,
                secretKey: actualSecretKey as string,
                network: (options.mainnet ? 'mainnet' : 'testnet') as 'mainnet' | 'testnet',
                createdAt: new Date().toISOString(),
                importedAt: new Date().toISOString()
            };

            // 6. Optional encryption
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
                    spinner.start('Importing wallet...');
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
                    importedAt: walletData.importedAt,
                    encrypted: !!options.encrypt,
                    path: walletStorage.getWalletPath(walletName)
                }, null, 2));
            } else {
                spinner.succeed(chalk.green(`Wallet '${walletName}' imported successfully!`));
                console.log(chalk.blue('\n🔑 Wallet Details:'));
                console.log(chalk.gray(`  Name: ${walletName}`));
                console.log(chalk.gray(`  Public Key: ${publicKey}`));
                console.log(chalk.gray(`  Network: ${walletData.network}`));
                console.log(chalk.gray(`  Encrypted: ${options.encrypt ? 'yes' : 'no'}`));
                console.log(chalk.gray(`  Saved to: ${walletStorage.getWalletPath(walletName)}`));
            }

        } catch (error) {
            // Inside the menu or REPL, process.exit() throws; it already reported the failure.
            rethrowCommandExit(error);
            if (options.json) {
                console.log(JSON.stringify({ error: error instanceof Error ? error.message : 'Unknown error' }));
            } else {
                spinner.fail(chalk.red('Failed to import wallet'));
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
