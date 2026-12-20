import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outFile = resolve(root, 'dist/worker.js');
mkdirSync(dirname(outFile), { recursive: true });

await build({
  entryPoints: [resolve(root, 'src/index.ts')],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'neutral',
  minify: true,
  mainFields: ['module', 'main'],
});

console.log(`Built Cloudflare Worker bundle: ${outFile}`);
