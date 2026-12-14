// Bundles the sandboxed preload (our bridge + the SmartSpectra preload) and the renderer.
import { build } from 'esbuild';
await build({ entryPoints: ['src/preload.ts'], bundle: true, platform: 'node', format: 'cjs', external: ['electron'], outfile: 'app/preload.cjs', logLevel: 'warning' });
await build({ entryPoints: ['src/renderer.ts'], bundle: true, platform: 'browser', format: 'iife', outfile: 'app/renderer.js', logLevel: 'warning' });
console.log('built app/preload.cjs and app/renderer.js');
