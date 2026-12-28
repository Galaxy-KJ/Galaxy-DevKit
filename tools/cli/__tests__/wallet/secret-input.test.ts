/**
 * @fileoverview Tests for the stdin secret helpers used by `wallet create|import`
 */

import { describe, it, expect } from '@jest/globals';
import { Readable } from 'stream';
import {
    readStdinLines,
    readSecretsFromStdin,
    LEGACY_SECRET_ARG_ERROR,
    LEGACY_PASSWORD_OPTION_ERROR,
} from '../../src/utils/secret-input';

function fakeStdin(text: string, isTTY = false) {
    const stream = Readable.from([Buffer.from(text)]) as Readable & { isTTY?: boolean };
    stream.isTTY = isTTY;
    return stream;
}

describe('secret-input helpers', () => {
    it('reads lines from stdin without trimming them or dropping blank ones', async () => {
        await expect(readStdinLines(fakeStdin('  SABC  \r\n\nhunter22\n'))).resolves.toEqual(['  SABC  ', '', 'hunter22']);
    });

    it('decodes UTF-8 characters split across chunks', async () => {
        const bytes = Buffer.from('abcdefgh\u00e9\n', 'utf8');
        const stream = Readable.from([bytes.subarray(0, 9), bytes.subarray(9)]) as Readable & { isTTY?: boolean };
        stream.isTTY = false;
        await expect(readSecretsFromStdin({ password: true }, stream)).resolves.toEqual({ password: 'abcdefgh\u00e9' });
    });

    it('keeps surrounding whitespace in the password but trims the secret key', async () => {
        await expect(readSecretsFromStdin({ secret: true, password: true }, fakeStdin('  SSECRET \n password123 \n')))
            .resolves.toEqual({ secret: 'SSECRET', password: ' password123 ' });
    });

    it('reports a blank password line instead of shifting the next line into its slot', async () => {
        await expect(readSecretsFromStdin({ secret: true, password: true }, fakeStdin('SSECRET\n\npassword123\n')))
            .rejects.toThrow(/second line/);
    });

    it('refuses to read from an interactive terminal', async () => {
        await expect(readStdinLines(fakeStdin('x', true))).rejects.toThrow(/stdin is a terminal/);
    });

    it('returns nothing and does not read stdin when nothing is requested', async () => {
        await expect(readSecretsFromStdin({}, fakeStdin('', true))).resolves.toEqual({});
    });

    it('reads only the secret', async () => {
        await expect(readSecretsFromStdin({ secret: true }, fakeStdin('SSECRET\n'))).resolves.toEqual({ secret: 'SSECRET' });
    });

    it('reads only the password', async () => {
        await expect(readSecretsFromStdin({ password: true }, fakeStdin('pw-pw-pw-pw\n'))).resolves.toEqual({ password: 'pw-pw-pw-pw' });
    });

    it('reads secret then password from two lines', async () => {
        await expect(readSecretsFromStdin({ secret: true, password: true }, fakeStdin('SSECRET\npw-pw-pw-pw\n')))
            .resolves.toEqual({ secret: 'SSECRET', password: 'pw-pw-pw-pw' });
    });

    it('errors when stdin is empty', async () => {
        await expect(readSecretsFromStdin({ secret: true }, fakeStdin(''))).rejects.toThrow(/no secret key/);
        await expect(readSecretsFromStdin({ password: true }, fakeStdin(''))).rejects.toThrow(/no password/);
    });

    it('errors when the password line is missing after the secret', async () => {
        await expect(readSecretsFromStdin({ secret: true, password: true }, fakeStdin('SSECRET\n')))
            .rejects.toThrow(/second line/);
    });

    it('legacy error messages point to the safe alternatives', () => {
        expect(LEGACY_SECRET_ARG_ERROR).toMatch(/--secret-stdin/);
        expect(LEGACY_PASSWORD_OPTION_ERROR).toMatch(/--password-stdin/);
        expect(LEGACY_PASSWORD_OPTION_ERROR).toMatch(/GALAXY_WALLET_PASSWORD/);
    });
});
