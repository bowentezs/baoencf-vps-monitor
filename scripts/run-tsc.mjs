import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const candidates = [
  join(root, 'worker', 'node_modules', 'typescript', 'bin', 'tsc'),
  join(root, 'node_modules', 'typescript', 'bin', 'tsc'),
  join(root, 'frontend', 'node_modules', 'typescript', 'bin', 'tsc'),
];

const tscBin = candidates.find((candidate) => existsSync(candidate));
if (!tscBin) {
  console.error('TypeScript compiler (typescript/bin/tsc) was not found in worker, root, or frontend node_modules.');
  process.exit(1);
}

const result = spawnSync(process.execPath, [resolve(tscBin), ...process.argv.slice(2)], {
  cwd: process.cwd(),
  stdio: 'inherit',
});

if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}

process.exit(result.status ?? 1);
