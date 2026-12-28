/**
 * @fileoverview Re-running registered commands in one process (guided menu,
 * REPL, prompt fallback) must not leak option values between runs, and a
 * failing command must not end an interactive session.
 */

import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { Command } from 'commander';
import fs from 'fs-extra';
import path from 'path';
import os from 'os';
import {
    CommandExitError,
    captureInitialCommandState,
    createReusableExecutor,
    isCommandExitError,
    resetCommandState,
    runWithoutProcessExit,
} from '../../src/utils/command-runner';

const spinnerStops: string[] = [];
jest.mock('ora', () => jest.fn((text: string) => ({
    start: jest.fn().mockReturnThis(),
    stop: jest.fn(() => { spinnerStops.push(text); return undefined; }),
    succeed: jest.fn().mockReturnThis(),
    fail: jest.fn().mockReturnThis(),
    warn: jest.fn().mockReturnThis(),
    text: ''
})));

jest.mock('inquirer', () => ({ prompt: jest.fn() }));

/** A small tree shaped like `galaxy wallet create`. */
function buildProgram(onRun: (opts: Record<string, unknown>) => void): Command {
    const create = new Command('create')
        .option('-n, --name <name>')
        .option('--no-encrypt')
        .option('--json')
        .action((opts: Record<string, unknown>) => onRun({ ...opts }));
    const wallet = new Command('wallet').addCommand(create);
    const program = new Command('galaxy');
    program.addCommand(wallet);
    return program;
}

describe('command state reset', () => {
    it('does not carry --no-encrypt into a later run that did not pass it', async () => {
        const runs: Record<string, unknown>[] = [];
        const program = buildProgram(o => runs.push(o));
        const execute = createReusableExecutor(program, { interactive: true });

        await execute(['wallet', 'create', '--name', 'a', '--no-encrypt', '--json']);
        await execute(['wallet', 'create', '--name', 'b']);

        expect(runs[0]).toMatchObject({ name: 'a', encrypt: false, json: true });
        expect(runs[1]).toEqual({ name: 'b', encrypt: true });
    });

    it('restores nested sub-commands to their declared defaults', async () => {
        const runs: Record<string, unknown>[] = [];
        const program = buildProgram(o => runs.push(o));
        captureInitialCommandState(program.commands);

        await program.parseAsync(['wallet', 'create', '--name', 'x', '--no-encrypt'], { from: 'user' });
        resetCommandState(program.commands);
        const create = program.commands[0].commands[0];

        expect(create.opts()).toEqual({ encrypt: true });
        expect(create.getOptionValueSource('encrypt')).toBe('default');
    });

    it('keeps the first snapshot when captured again after a parse', async () => {
        const program = buildProgram(() => {});
        captureInitialCommandState(program.commands);
        await program.parseAsync(['wallet', 'create', '--no-encrypt'], { from: 'user' });

        captureInitialCommandState(program.commands);
        resetCommandState(program.commands);

        expect(program.commands[0].commands[0].opts()).toEqual({ encrypt: true });
    });
});

describe('process.exit inside interactive runs', () => {
    const originalExit = process.exit;

    afterEach(() => {
        process.exit = originalExit;
    });

    it('turns process.exit into a CommandExitError and restores it afterwards', async () => {
        await expect(runWithoutProcessExit(async () => {
            process.exit(1);
        })).rejects.toMatchObject({ name: 'CommandExitError', exitCode: 1 });
        expect(process.exit).toBe(originalExit);
    });

    it('restores process.exit after a successful run', async () => {
        await expect(runWithoutProcessExit(async () => 'ok')).resolves.toBe('ok');
        expect(process.exit).toBe(originalExit);
    });

    it('lets the interactive executor report a failing command instead of exiting', async () => {
        const program = new Command('galaxy');
        program.addCommand(new Command('boom').action(() => { process.exit(1); }));
        const fakeExit = jest.fn() as never;
        process.exit = fakeExit;
        const execute = createReusableExecutor(program, { interactive: true });

        const err = await execute(['boom']).catch(e => e);

        expect(isCommandExitError(err)).toBe(true);
        expect((err as CommandExitError).exitCode).toBe(1);
        expect(fakeExit).not.toHaveBeenCalled();
        expect(process.exit).toBe(fakeExit);
    });

    it('still exits the process from the standalone executor', async () => {
        const program = new Command('galaxy');
        program.addCommand(new Command('boom').action(() => { process.exit(1); }));
        const fakeExit = jest.fn() as never;
        process.exit = fakeExit;

        await createReusableExecutor(program)(['boom']);

        expect(fakeExit).toHaveBeenCalledWith(1);
    });
});

describe('guided wallet create run twice in one session', () => {
    const testDir = path.join(os.tmpdir(), '.galaxy-test-command-runner');
    const walletsDir = path.join(testDir, 'wallets');
    const originalEnvPw = process.env.GALAXY_WALLET_PASSWORD;
    let logSpy: jest.SpiedFunction<typeof console.log>;
    let errSpy: jest.SpiedFunction<typeof console.error>;

    beforeEach(async () => {
        await fs.ensureDir(walletsDir);
        logSpy = jest.spyOn(console, 'log').mockImplementation(() => {});
        errSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    });

    afterEach(async () => {
        await fs.remove(testDir);
        logSpy.mockRestore();
        errSpy.mockRestore();
        if (originalEnvPw === undefined) delete process.env.GALAXY_WALLET_PASSWORD;
        else process.env.GALAXY_WALLET_PASSWORD = originalEnvPw;
    });

    function loadProgram(): { program: Command; storage: any } {
        let program!: Command;
        let storage: any;
        jest.isolateModules(() => {
            storage = require('../../src/utils/wallet-storage').walletStorage;
            storage.walletsDir = walletsDir;
            const { createWalletCommand } = require('../../src/commands/wallet/create');
            program = new Command('galaxy');
            program.addCommand(new Command('wallet').addCommand(createWalletCommand));
        });
        return { program, storage };
    }

    it('encrypts the second wallet after a plaintext one', async () => {
        const { program, storage } = loadProgram();
        const execute = createReusableExecutor(program, { interactive: true });
        process.env.GALAXY_WALLET_PASSWORD = 'pw-pw-pw-pw';

        await execute(['wallet', 'create', '--name', 'plain', '--no-encrypt', '--json']);
        await execute(['wallet', 'create', '--name', 'secure', '--json']);

        const plain = await fs.readJson(storage.getWalletPath('plain'));
        const secure = await fs.readJson(storage.getWalletPath('secure'));
        expect(plain.secretKey).toMatch(/^S/);
        expect(secure.secretKey).toBeUndefined();
        expect(JSON.stringify(secure)).not.toMatch(/"S[A-Z2-7]{55}"/);
    });

    it('stops the spinner when an intercepted exit returns to the session', async () => {
        const { program } = loadProgram();
        const execute = createReusableExecutor(program, { interactive: true });
        spinnerStops.length = 0;

        await execute(['wallet', 'create', '--name', 'spindup', '--no-encrypt', '--json']);
        // Ignore the successful attempt's own cleanup; only the failed run proves the finally block runs.
        spinnerStops.length = 0;

        const err = await execute(['wallet', 'create', '--name', 'spindup', '--no-encrypt', '--json']).catch(e => e);

        expect(isCommandExitError(err)).toBe(true);
        expect((err as CommandExitError).exitCode).toBe(1);
        expect(spinnerStops.length).toBeGreaterThan(0);
    });

    it('keeps the session going when a wallet already exists', async () => {
        const { program } = loadProgram();
        const execute = createReusableExecutor(program, { interactive: true });

        await execute(['wallet', 'create', '--name', 'dup', '--no-encrypt', '--json']);
        const err = await execute(['wallet', 'create', '--name', 'dup', '--no-encrypt', '--json']).catch(e => e);

        expect(isCommandExitError(err)).toBe(true);
        expect(logSpy.mock.calls.map(c => String(c[0])).join('\n')).toMatch(/already exists/);
        // The failure is reported once, not again by the command's own catch.
        expect(logSpy.mock.calls.filter(c => /Command exited/.test(String(c[0])))).toHaveLength(0);
    });
});
