/**
 * @fileoverview Safe input helpers for wallet secrets.
 * @description Secret keys and encryption passwords must never be accepted
 *   as command-line arguments: argv ends up in shell history, `ps` output and
 *   CI logs. These helpers read secrets from stdin instead and produce a clear
 *   error when someone still uses the old argv forms.
 */

export const LEGACY_SECRET_ARG_ERROR =
    'Passing the secret key as a command-line argument is no longer supported: it leaks to ' +
    'shell history, `ps` output and CI logs.\n' +
    'Use one of these instead:\n' +
    '  galaxy wallet import                                  # hidden prompt\n' +
    '  galaxy wallet import --secret-stdin < secret.txt      # scripts / CI\n' +
    'If you already ran the command with the key in it, treat that key as exposed and ' +
    'remove it from your shell history.';

export const LEGACY_PASSWORD_OPTION_ERROR =
    'The --password option is no longer supported: the password leaks to shell history, ' +
    '`ps` output and CI logs.\n' +
    'Use one of these instead:\n' +
    '  - the hidden prompt (default in interactive mode)\n' +
    '  - the GALAXY_WALLET_PASSWORD environment variable\n' +
    '  - --password-stdin, e.g. `printf %s "$PW" | galaxy wallet create --name vault --password-stdin`';

/** Minimal readable-stream shape so tests can pass a fake stream. */
export interface SecretInputStream extends AsyncIterable<Buffer | string> {
    isTTY?: boolean;
}

/**
 * Read all of stdin and return its lines. Each line keeps its exact content
 * (only the line terminator is removed) and blank lines keep their position,
 * so a missing value is reported instead of shifting the next line into its
 * slot. Refuses to read from an interactive terminal, since that would echo
 * the secret on screen.
 */
export async function readStdinLines(
    stream: SecretInputStream = process.stdin as unknown as SecretInputStream
): Promise<string[]> {
    if (stream.isTTY) {
        throw new Error(
            'stdin is a terminal. Pipe the value in (for example `printf %s "$SECRET" | galaxy ...`) ' +
            'or drop the --*-stdin flag to use the hidden prompt.'
        );
    }

    // Join raw bytes before decoding so a multi-byte UTF-8 character split
    // across chunks is not turned into replacement characters.
    const buffers: Buffer[] = [];
    for await (const chunk of stream) {
        buffers.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    }
    const text = Buffer.concat(buffers).toString('utf8');
    if (text.length === 0) return [];

    const lines = text.split(/\r?\n/);
    // A trailing newline ends the last line; it does not start a new one.
    if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
    return lines;
}

export interface StdinSecretsRequest {
    secret?: boolean;
    password?: boolean;
}

export interface StdinSecrets {
    secret?: string;
    password?: string;
}

/**
 * Read the requested secrets from stdin. When both are requested, the first
 * line is the secret key and the second line is the password.
 */
export async function readSecretsFromStdin(
    request: StdinSecretsRequest,
    stream?: SecretInputStream
): Promise<StdinSecrets> {
    if (!request.secret && !request.password) return {};

    const lines = await readStdinLines(stream);
    const result: StdinSecrets = {};
    let index = 0;

    if (request.secret) {
        // Stellar secret keys never contain whitespace, so trimming is safe here.
        result.secret = (lines[index++] ?? '').trim();
        if (!result.secret) throw new Error('--secret-stdin was set but no secret key was read from stdin');
    }
    if (request.password) {
        // Passwords are used exactly as given: the env var and hidden-prompt
        // paths keep surrounding spaces, so stdin must too.
        result.password = lines[index++] ?? '';
        if (result.password.length === 0) {
            throw new Error(
                request.secret
                    ? '--password-stdin was set but no password was found on the second line of stdin'
                    : '--password-stdin was set but no password was read from stdin'
            );
        }
    }

    return result;
}
