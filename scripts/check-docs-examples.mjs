#!/usr/bin/env node

/**
 * check-docs-examples.mjs
 *
 * Type-checks docs/examples/**\/*.ts against the workspace package sources
 * (through the root tsconfig `paths`), so examples that import a module or
 * symbol that does not exist fail CI.
 *
 * Only errors inside docs/ fail this check. Errors that tsc reports inside
 * package sources the examples import are covered by each package's own
 * type-check and build, so they are listed as a count but do not fail here.
 */

import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
const tsc = require.resolve('typescript/bin/tsc');

const result = spawnSync(process.execPath, [tsc, '-p', 'docs/examples', '--pretty', 'false'], {
  cwd: rootDir,
  encoding: 'utf8',
});
if (result.error) throw result.error;

const output = `${result.stdout}${result.stderr}`;
// Diagnostics start with "<file>(line,col): error TS..."; config errors start with "error TS".
const diagnostics = output.split('\n').filter(line => /^(\S.*\(\d+,\d+\): )?error TS\d+/.test(line));
const isDocsError = line => !/^\S.*\(\d+,\d+\): /.test(line) || line.replace(/\\/g, '/').startsWith('docs/');
const docsErrors = diagnostics.filter(isDocsError);
const packageErrors = diagnostics.length - docsErrors.length;

if (docsErrors.length > 0) {
  console.error(`docs/examples do not type-check (${docsErrors.length} error(s)):\n`);
  for (const line of docsErrors) console.error(`  ${line}`);
  process.exit(1);
}

if (result.status !== 0 && diagnostics.length === 0) {
  console.error(output);
  process.exit(result.status ?? 1);
}

console.log('docs/examples type-check against the workspace packages.');
if (packageErrors > 0) {
  console.log(`(${packageErrors} error(s) reported inside imported package sources were not counted; see each package's own type-check.)`);
}
