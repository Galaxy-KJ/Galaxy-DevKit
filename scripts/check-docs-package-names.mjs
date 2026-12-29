#!/usr/bin/env node

/**
 * check-docs-package-names.mjs
 *
 * Fails when documentation still uses the old `@galaxy/*` package scope.
 * The published packages are `@galaxy-kj/*`, so a copied `@galaxy/...`
 * import fails with "Cannot find module".
 *
 * Usage:
 *   node scripts/check-docs-package-names.mjs            # checks docs/ and README.md
 *   node scripts/check-docs-package-names.mjs <path...>  # checks the given files or folders
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OLD_SCOPE = /@galaxy\//;
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git']);
const BINARY_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.ico', '.svg', '.pdf', '.woff', '.woff2', '.zip']);

function collectFiles(target) {
  if (!fs.existsSync(target)) return [];
  const stat = fs.statSync(target);
  if (stat.isFile()) return [target];
  const files = [];
  for (const entry of fs.readdirSync(target, { withFileTypes: true })) {
    if (SKIP_DIRS.has(entry.name)) continue;
    const fullPath = path.join(target, entry.name);
    if (entry.isDirectory()) files.push(...collectFiles(fullPath));
    else if (entry.isFile() && !BINARY_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) files.push(fullPath);
  }
  return files;
}

const targets = process.argv.length > 2
  ? process.argv.slice(2).map(p => path.resolve(p))
  : [path.join(rootDir, 'docs'), path.join(rootDir, 'README.md')];

const findings = [];
for (const file of targets.flatMap(collectFiles)) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  lines.forEach((line, index) => {
    if (OLD_SCOPE.test(line)) {
      findings.push(`${path.relative(process.cwd(), file)}:${index + 1}: ${line.trim()}`);
    }
  });
}

if (findings.length > 0) {
  console.error(`Found ${findings.length} reference(s) to the old @galaxy/ package scope:\n`);
  for (const finding of findings) console.error(`  ${finding}`);
  console.error('\nUse the published @galaxy-kj/* package names instead (for example @galaxy-kj/core-stellar-sdk).');
  process.exit(1);
}

console.log('No @galaxy/ package references found in the docs.');
