// Builds the web app into dist/.
//   node build.mjs --serve   dev server on http://localhost:5173 (App Check debug token)
//   node build.mjs --prod    production build for Firebase Hosting (no debug token in the bundle)
import * as esbuild from 'esbuild';
import { cp, mkdir, rm, access, readFile } from 'node:fs/promises';
import { watch } from 'node:fs';

const serve = process.argv.includes('--serve');
const prod = process.argv.includes('--prod');

try { await access('src/config.ts'); } catch {
  console.error('Missing src/config.ts. Copy src/config.example.ts to src/config.ts and fill it in.');
  process.exit(1);
}

await rm('dist', { recursive: true, force: true });
await mkdir('dist', { recursive: true });
await cp('public', 'dist', { recursive: true });

const options = {
  entryPoints: { app: 'src/main.ts' },
  bundle: true,
  outdir: 'dist',
  format: 'esm',
  target: 'chrome130',
  sourcemap: !prod,
  minify: prod,
  // __DEV__ = false lets esbuild drop the debug-token branch (and the token) from production bundles.
  define: { __DEV__: JSON.stringify(!prod) },
  logLevel: 'info',
};

if (serve) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
  // Keep dist/ in step with public/ (CSS, HTML) while the dev server runs.
  watch('public', { recursive: true }, () => {
    cp('public', 'dist', { recursive: true }).catch((e) => console.error('Copying public/ failed:', e.message));
  });
  const { port } = await ctx.serve({ servedir: 'dist', port: 5173 });
  console.log(`Glance dev server: http://localhost:${port}`);
} else {
  await esbuild.build(options);
  if (prod) {
    const cfg = await readFile('src/config.ts', 'utf8');
    const appCheckDebugToken = cfg.match(/appCheckDebugToken\s*=\s*['"]([^'"]+)['"]/)?.[1];
    const js = await readFile('dist/app.js', 'utf8');
    if (appCheckDebugToken && js.includes(appCheckDebugToken)) {
      console.error('ERROR: the App Check debug token ended up in dist/app.js. Do not deploy.');
      process.exit(1);
    }
  }
}
