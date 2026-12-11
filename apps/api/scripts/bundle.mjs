// Produces runnable ESM for node: the repo's tsconfig uses moduleResolution "Bundler" with
// extensionless imports, which plain tsc output cannot run. Third-party packages stay external
// (installed in the image); only our source and @rag/shared (TypeScript source) are bundled.
import { build } from 'esbuild';
import { readFileSync } from 'node:fs';

const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
const external = Object.keys(pkg.dependencies).filter((d) => d !== '@rag/shared');
// transformers.js loads these natively; they must resolve from node_modules at runtime.
external.push('onnxruntime-node', 'onnxruntime-web', 'sharp');

await build({
  entryPoints: {
    server: 'src/server.ts',
    worker: 'src/worker.ts',
    migrate: 'src/db/migrate-cli.ts',
    prefetch: 'src/embeddings/prefetch.ts',
  },
  outdir: 'dist',
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node22',
  sourcemap: true,
  external,
  logLevel: 'info',
});
