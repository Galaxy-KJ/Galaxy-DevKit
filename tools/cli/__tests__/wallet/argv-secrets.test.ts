/**
 * @fileoverview `wallet import` / `wallet create` must never take secrets from argv.
 * Covers the rejected argv forms, the stdin path and the hidden prompt path.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import { Readable } from 'stream';
import { Keypair } from '@stellar/stellar-sdk';
import type { Command } from 'commander';

jest.mock('ora', () => jest.fn(() => ({
    start: jest.fn().mockReturnThis(),
    stop: jest.fn().mockReturnThis(),
    succeed: jest.fn().mockReturnThis(),
    fail: jest.fn().mockReturnThis(),
    warn: jest.fn().mockReturnThis(),
    text: ''
})));

jest.mock('inquirer', () => ({ prompt: jest.fn() }));

const testDir = path.join(os.tmpdir(), '.galaxy-test-argv-secrets');
const walletsDir = path.join(testDir, 'wallets');

/** Load a fresh command instance so Commander option state never leaks between tests. */
function loadCommand(kind: 'import' | 'create'): { cmd: Command; storage: any; prompt: jest.Mock } {
    let cmd!: Command;
    let storage: any;
    let prompt!: jest.Mock;
    jest.isolateModules(() => {
        storage = require('../../src/utils/wallet-storage').walletStorage;
        storage.walletsDir = walletsDir;
        prompt = require('inquirer').prompt;
        cmd = kind === 'import'
            ? require('../../src/commands/wallet/import').importWalletCommand
            : require('../../src/commands/wallet/create').createWalletCommand;
    });
    return { cmd, storage, prompt };
}

describe('wallet secrets are never read from argv', () => {
    const originalExit = process.exit;
    const originalStdin = Object.getOwnPropertyDescriptor(process, 'stdin')!;
    const originalEnvPw = process.env.GALAXY_WALLET_PASSWORD;
    let logSpy: jest.SpiedFunction<typeof console.log>;
    let errSpy: jest.SpiedFunction<typeof console.error>;

    // Counts how often a command starts reading stdin, so tests can prove a
    // guard rejected the input before any of it was consumed.
    let stdinReads = 0;

    function setStdin(text: string) {
        const stream = Readable.from([Buffer.from(text)]) as Readable & { isTTY?: boolean };
        stream.isTTY = false;
        const iterate = stream[Symbol.asyncIterator].bind(stream);
        (stream as any)[Symbol.asyncIterator] = () => {
            stdinReads++;
            return iterate();
        };
        Object.defineProperty(process, 'stdin', { value: stream, configurable: true });
    }

    function errors(): string {
        return errSpy.mock.calls.map(c => String(c[0])).join('\n');
    }

    function lastJson() {
        return JSON.parse(logSpy.mock.calls.map(c => c[0]).join('\n'));
    }

    beforeEach(async () => {
        await fs.ensureDir(walletsDir);
        stdinReads = 0;
        delete process.env.GALAXY_WALLET_PASSWORD;
        logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
        process.exit = jest.fn() as never;
    });

    afterEach(async () => {
        await fs.remove(testDir);
        logSpy.mockRestore();
        errSpy.mockRestore();
        process.exit = originalExit;
        Object.defineProperty(process, 'stdin', originalStdin);
        if (originalEnvPw === undefined) delete process.env.GALAXY_WALLET_PASSWORD;
        else process.env.GALAXY_WALLET_PASSWORD = originalEnvPw;
    });

    describe('wallet import', () => {
        it('rejects a secret key passed as a positional argument', async () => {
            const { cmd, storage } = loadCommand('import');
            const secret = Keypair.random().secret();

            await cmd.parseAsync(['node', 'import', secret, '--name', 'w', '--no-encrypt']);

            expect(process.exit).toHaveBeenCalledWith(1);
            expect(errors()).toMatch(/no longer supported/);
            expect(errors()).toMatch(/--secret-stdin/);
            expect(errors()).not.toContain(secret);
            expect(await storage.walletExists('w')).toBe(false);
        });

        it('rejects --password on argv', async () => {
            const { cmd, storage } = loadCommand('import');

            await cmd.parseAsync(['node', 'import', '--name', 'w', '--password', 'pw-pw-pw-pw', '--json']);

            expect(process.exit).toHaveBeenCalledWith(1);
            expect(errors()).toMatch(/--password option is no longer supported/);
            expect(errors()).not.toContain('pw-pw-pw-pw');
            expect(await storage.walletExists('w')).toBe(false);
        });

        it('imports with --secret-stdin', async () => {
            const { cmd, storage } = loadCommand('import');
            const pair = Keypair.random();
            setStdin(`${pair.secret()}\n`);

            await cmd.parseAsync(['node', 'import', '--secret-stdin', '--name', 'piped', '--no-encrypt', '--json']);

            expect(process.exit).not.toHaveBeenCalled();
            expect(lastJson()).toMatchObject({ success: true, name: 'piped', publicKey: pair.publicKey(), encrypted: false });
            expect((await storage.loadWallet('piped')).secretKey).toBe(pair.secret());
        });

        it('imports and encrypts with --secret-stdin and --password-stdin', async () => {
            const { cmd, storage } = loadCommand('import');
            const pair = Keypair.random();
            setStdin(`${pair.secret()}\npw-pw-pw-pw\n`);

            await cmd.parseAsync(['node', 'import', '--secret-stdin', '--password-stdin', '--name', 'enc', '--json']);

            expect(process.exit).not.toHaveBeenCalled();
            expect(lastJson()).toMatchObject({ success: true, encrypted: true });
            const raw = await fs.readFile(storage.getWalletPath('enc'), 'utf8');
            expect(raw).not.toContain(pair.secret());
        });

        it('requires --secret-stdin in --json mode', async () => {
            const { cmd } = loadCommand('import');

            await cmd.parseAsync(['node', 'import', '--name', 'w', '--no-encrypt', '--json']);

            expect(process.exit).toHaveBeenCalledWith(1);
            expect(errors()).toMatch(/--secret-stdin/);
        });

        it('falls back to the hidden prompt when no secret is given', async () => {
            const { cmd, storage, prompt } = loadCommand('import');
            const pair = Keypair.random();
            prompt.mockResolvedValueOnce({ secretKey: pair.secret() } as never);

            await cmd.parseAsync(['node', 'import', '--name', 'prompted', '--no-encrypt']);

            expect(process.exit).not.toHaveBeenCalled();
            const questions = prompt.mock.calls[0][0] as Array<{ type: string; name: string }>;
            expect(questions[0]).toMatchObject({ type: 'password', name: 'secretKey' });
            expect((await storage.loadWallet('prompted')).publicKey).toBe(pair.publicKey());
        });

        it('does not open a prompt on consumed stdin when encrypting with --secret-stdin only', async () => {
            const { cmd, storage, prompt } = loadCommand('import');
            setStdin(`${Keypair.random().secret()}\n`);

            await cmd.parseAsync(['node', 'import', '--secret-stdin', '--name', 'w']);

            expect(prompt).not.toHaveBeenCalled();
            expect(process.exit).toHaveBeenCalledWith(1);
            expect(errors()).toMatch(/--password-stdin/);
            expect(await storage.walletExists('w')).toBe(false);
        });
        it('refuses --password-stdin without --secret-stdin before reading stdin', async () => {
            const { cmd, prompt } = loadCommand('import');
            setStdin('pw-pw-pw-pw\n');

            await cmd.parseAsync(['node', 'import', '--password-stdin', '--name', 'w']);

            expect(prompt).not.toHaveBeenCalled();
            expect(process.exit).toHaveBeenCalledWith(1);
            expect(errors()).toMatch(/--password-stdin needs --secret-stdin/);
            expect(stdinReads).toBe(0);
        });

        it('refuses stdin secrets without --name instead of opening an unanswerable name prompt', async () => {
            const { cmd, prompt } = loadCommand('import');
            setStdin(`${Keypair.random().secret()}\n`);

            await cmd.parseAsync(['node', 'import', '--secret-stdin', '--no-encrypt']);

            expect(prompt).not.toHaveBeenCalled();
            expect(process.exit).toHaveBeenCalledWith(1);
            expect(errors()).toMatch(/need --name/);
            expect(stdinReads).toBe(0);
        });
    });

    describe('wallet create', () => {
        it('rejects --password on argv', async () => {
            const { cmd, storage } = loadCommand('create');

            await cmd.parseAsync(['node', 'create', '--name', 'c', '--password', 'pw-pw-pw-pw', '--json']);

            expect(process.exit).toHaveBeenCalledWith(1);
            expect(errors()).toMatch(/--password option is no longer supported/);
            expect(await storage.walletExists('c')).toBe(false);
        });

        it('encrypts with --password-stdin', async () => {
            const { cmd, storage } = loadCommand('create');
            setStdin('pw-pw-pw-pw\n');

            await cmd.parseAsync(['node', 'create', '--name', 'c', '--password-stdin', '--json']);

            expect(process.exit).not.toHaveBeenCalled();
            expect(lastJson()).toMatchObject({ success: true, name: 'c', encrypted: true });
            expect(await storage.walletExists('c')).toBe(true);
        });

        it('still accepts GALAXY_WALLET_PASSWORD', async () => {
            const { cmd } = loadCommand('create');
            process.env.GALAXY_WALLET_PASSWORD = 'pw-pw-pw-pw';

            await cmd.parseAsync(['node', 'create', '--name', 'envpw', '--json']);

            expect(process.exit).not.toHaveBeenCalled();
            expect(lastJson()).toMatchObject({ success: true, encrypted: true });
        });

        it('refuses --password-stdin without --name instead of opening an unanswerable name prompt', async () => {
            const { cmd, prompt } = loadCommand('create');
            setStdin('pw-pw-pw-pw\n');

            await cmd.parseAsync(['node', 'create', '--password-stdin']);

            expect(prompt).not.toHaveBeenCalled();
            expect(process.exit).toHaveBeenCalledWith(1);
            expect(errors()).toMatch(/needs --name/);
            expect(stdinReads).toBe(0);
        });

        it('falls back to the hidden password prompt', async () => {
            const { cmd, prompt } = loadCommand('create');
            prompt.mockResolvedValueOnce({ password: 'pw-pw-pw-pw', confirm: 'pw-pw-pw-pw' } as never);

            await cmd.parseAsync(['node', 'create', '--name', 'prompted']);

            expect(process.exit).not.toHaveBeenCalled();
            const questions = prompt.mock.calls[0][0] as Array<{ type: string; name: string }>;
            expect(questions[0]).toMatchObject({ type: 'password', name: 'password' });
        });
    });
});
