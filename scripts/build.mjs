import { build as bundle } from 'esbuild';
import { build } from 'vite';
export async function buildDesktop() {
  await bundle({ entryPoints: ['src/main/index.ts'], outfile: 'out/main/index.js', bundle: true, platform: 'node', format: 'esm', packages: 'external', sourcemap: true });
  await bundle({ entryPoints: ['src/preload/index.ts'], outfile: 'out/preload/index.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
}
if (process.argv[1]?.endsWith('build.mjs')) { await buildDesktop(); await build(); }
