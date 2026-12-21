/**
 * @fileoverview Local wallet creation shared by commands and workflows
 * @description Generates (or imports) a Stellar keypair and saves it with
 * WalletStorage, encrypted when a password is given. Used by
 * `galaxy wallet create` and the interactive `setup-wallet` workflow so both
 * produce the same wallet file.
 */

import { Keypair } from '@stellar/stellar-sdk';
import { walletStorage, type WalletData, type WalletStorage } from './wallet-storage.js';

export type WalletNetwork = WalletData['network'];

export const MIN_WALLET_PASSWORD_LENGTH = 8;

export interface SaveNewWalletOptions {
    name: string;
    network: WalletNetwork;
    /** Encrypts the secret key with this password. Without it the key is stored as plaintext. */
    password?: string;
    /** Import this secret key instead of generating a new keypair. */
    secretKey?: string;
    /** Storage to write to; defaults to the shared wallet storage. */
    storage?: WalletStorage;
}

export interface SavedWallet {
    name: string;
    publicKey: string;
    network: WalletNetwork;
    createdAt: string;
    encrypted: boolean;
    path: string;
}

/** Inquirer-style validator: true, or the reason the wallet name is invalid. */
export function validateWalletName(name: string, storage: WalletStorage = walletStorage): true | string {
    if (!name.trim()) return 'Wallet name is required';
    try {
        storage.getWalletPath(name);
        return true;
    } catch (error) {
        return (error as Error).message;
    }
}

/** Inquirer-style validator for a wallet encryption password. */
export function validateWalletPassword(password: string): true | string {
    return password.length >= MIN_WALLET_PASSWORD_LENGTH
        ? true
        : `Password must be at least ${MIN_WALLET_PASSWORD_LENGTH} characters`;
}

/**
 * Generate (or import) a keypair and save it as a new local wallet.
 * Throws if a wallet with the same name exists or the secret key is invalid;
 * nothing is written in that case.
 */
export async function saveNewWallet(options: SaveNewWalletOptions): Promise<SavedWallet> {
    const storage = options.storage ?? walletStorage;
    const { name, network, password } = options;

    let keypair: Keypair;
    if (options.secretKey === undefined) {
        keypair = Keypair.random();
    } else {
        try {
            keypair = Keypair.fromSecret(options.secretKey.trim());
        } catch {
            throw new Error('Invalid secret key format');
        }
    }

    if (await storage.walletExists(name)) {
        throw new Error(`Wallet '${name}' already exists`);
    }

    const createdAt = new Date().toISOString();
    const walletData: WalletData = {
        publicKey: keypair.publicKey(),
        secretKey: keypair.secret(),
        network,
        createdAt,
        ...(options.secretKey !== undefined ? { importedAt: createdAt } : {}),
    };

    if (password !== undefined) {
        await storage.saveWalletEncrypted(name, walletData, password);
    } else {
        await storage.saveWallet(name, walletData);
    }

    return {
        name,
        publicKey: walletData.publicKey,
        network,
        createdAt,
        encrypted: password !== undefined,
        path: storage.getWalletPath(name),
    };
}
