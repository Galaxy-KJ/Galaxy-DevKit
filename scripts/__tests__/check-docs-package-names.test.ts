/**
 * Tests for scripts/check-docs-package-names.mjs, the CI check that keeps the
 * old `@galaxy/*` package scope out of the docs.
 */

import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const REPO_ROOT = join(__dirname, '..', '..');
const SCRIPT = join(REPO_ROOT, 'scripts', 'check-docs-package-names.mjs');

function run(...args: string[]) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { cwd: REPO_ROOT, encoding: 'utf8' });
}

describe('check-docs-package-names.mjs', () => {
  let sandbox: string;

  beforeEach(() => {
    sandbox = mkdtempSync(join(tmpdir(), 'galaxy-docs-names-'));
    mkdirSync(join(sandbox, 'examples'), { recursive: true });
    writeFileSync(join(sandbox, 'guide.md'), "```ts\nimport { StellarService } from '@galaxy-kj/core-stellar-sdk';\n```\n");
  });

  afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

  it('passes when only @galaxy-kj names are used', () => {
    const result = run(sandbox);
    expect(result.status).toBe(0);
  });

  it('fails on a deliberately added @galaxy/ import and names the file and line', () => {
    writeFileSync(join(sandbox, 'examples', 'bad.ts'), "// example\nimport { StellarService } from '@galaxy/core-stellar-sdk';\n");
    const result = run(sandbox);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('bad.ts:2');
    expect(result.stderr).toContain("@galaxy/core-stellar-sdk");
  });

  it('passes on the repository docs', () => {
    const result = run();
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
  });
});
