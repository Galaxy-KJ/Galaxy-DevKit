/**
 * @fileoverview Helpers for running registered Commander commands more than
 * once in the same process (the guided menu, the REPL and the prompt fallback).
 *
 * Commander keeps parsed option values on the command objects themselves, and
 * the wallet commands are module-level singletons. Without a reset, a value from
 * one run (for example `--no-encrypt`) silently carries into the next run that
 * did not pass it. Command handlers also call `process.exit()` on failure, which
 * is right for a one-shot CLI call but ends a whole interactive session.
 */

import { Command } from 'commander';

/** Internal Commander 12 fields that hold per-parse state. */
interface CommandParseState {
  _optionValues: Record<string, unknown>;
  _optionValueSources: Record<string, string | undefined>;
  args: string[];
  processedArgs: unknown[];
}

type StatefulCommand = Command & CommandParseState;

const initialStates = new WeakMap<Command, { values: Record<string, unknown>; sources: Record<string, string | undefined> }>();

/**
 * Record the pre-parse option state of `commands` and all their sub-commands.
 * Call this before any of them is parsed. Commands already recorded keep their
 * first snapshot, so calling it again later is harmless.
 */
export function captureInitialCommandState(commands: readonly Command[]): void {
  for (const cmd of commands) {
    if (!initialStates.has(cmd)) {
      const c = cmd as StatefulCommand;
      initialStates.set(cmd, {
        values: { ...c._optionValues },
        sources: { ...c._optionValueSources },
      });
    }
    captureInitialCommandState(cmd.commands);
  }
}

/**
 * Put `commands` and all their sub-commands back to the option state recorded
 * by {@link captureInitialCommandState}, so a run only sees the options it was
 * given plus the declared defaults.
 */
export function resetCommandState(commands: readonly Command[]): void {
  for (const cmd of commands) {
    const initial = initialStates.get(cmd);
    if (initial) {
      const c = cmd as StatefulCommand;
      c._optionValues = { ...initial.values };
      c._optionValueSources = { ...initial.sources };
      c.args = [];
      c.processedArgs = [];
    }
    resetCommandState(cmd.commands);
  }
}

/**
 * Thrown in place of `process.exit()` while a command runs inside an
 * interactive session. The command has already reported its own error.
 */
export class CommandExitError extends Error {
  readonly code = 'galaxy.commandExit';

  constructor(readonly exitCode: number) {
    super(`Command exited with code ${exitCode}`);
    this.name = 'CommandExitError';
  }
}

export function isCommandExitError(err: unknown): err is CommandExitError {
  return err instanceof CommandExitError
    || (err instanceof Error && (err as Error & { code?: string }).code === 'galaxy.commandExit');
}

/**
 * Run `fn` with `process.exit()` turned into a thrown {@link CommandExitError},
 * so a failing command returns control to the interactive caller instead of
 * ending the session. `process.exit` is restored afterwards.
 */
export async function runWithoutProcessExit<T>(fn: () => Promise<T>): Promise<T> {
  const originalExit = process.exit;
  process.exit = ((code?: number | string | null) => {
    throw new CommandExitError(typeof code === 'number' ? code : Number(code ?? 0) || 0);
  }) as typeof process.exit;
  try {
    return await fn();
  } finally {
    process.exit = originalExit;
  }
}

/**
 * Re-throw a {@link CommandExitError} from a command's own catch block, so the
 * command does not report the same failure twice.
 */
export function rethrowCommandExit(err: unknown): void {
  if (isCommandExitError(err)) throw err;
}

export interface ReusableExecutorOptions {
  /**
   * Keep failing commands from ending the process. Use it for interactive
   * sessions; leave it off where the process should exit with the command.
   */
  interactive?: boolean;
}

/**
 * Build an executor that runs `args` (without the `node script` prefix)
 * against `program`'s registered commands, with fresh option state each time.
 */
export function createReusableExecutor(
  program: Command,
  options: ReusableExecutorOptions = {},
): (args: string[]) => Promise<void> {
  captureInitialCommandState(program.commands);

  return async (args: string[]) => {
    resetCommandState(program.commands);

    // Commander v12 has no .clone() — rebuild a temp instance and re-attach
    // registered sub-commands so existing handlers run unchanged.
    const temp = new Command();
    temp.name(program.name());
    temp.exitOverride();
    temp.configureOutput({
      writeOut: (str) => process.stdout.write(str),
      writeErr: (str) => process.stderr.write(str),
    });
    for (const cmd of program.commands) {
      temp.addCommand(cmd);
    }

    const run = () => temp.parseAsync(args, { from: 'user' });
    try {
      await (options.interactive ? runWithoutProcessExit(run) : run());
    } catch (err: unknown) {
      const code = (err as Error & { code?: string }).code ?? '';
      if (code === 'commander.helpDisplayed' || code === 'commander.help') return;
      throw err;
    }
  };
}
