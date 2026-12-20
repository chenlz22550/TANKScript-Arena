import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outFile = resolve(root, 'dist/worker.js');
mkdirSync(dirname(outFile), { recursive: true });

// `@tankscript/shared` re-exports ~485KB of seed scripts (`featuredModelScripts` / `seedScripts`)
// that are only needed by seed generators and tests, not by the runtime Worker bundle.
// Marking them side-effect-free lets esbuild tree-shake them when unused.
const sharedTreeShakePlugin = {
  name: 'shared-seed-treeshake',
  setup(pluginBuild) {
    pluginBuild.onResolve({ filter: /(?:featuredModelScripts|seedScripts)(?:\.js)?$/ }, (args) => ({
      path: resolve(args.resolveDir, args.path),
      sideEffects: false,
    }));
  },
};

await build({
  entryPoints: [resolve(root, 'src/index.ts')],
  outfile: outFile,
  bundle: true,
  format: 'esm',
  target: 'es2022',
  platform: 'neutral',
  minify: true,
  treeShaking: true,
  mainFields: ['module', 'main'],
  plugins: [sharedTreeShakePlugin],
});

console.log(`Built Cloudflare Worker bundle: ${outFile}`);
