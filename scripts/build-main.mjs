import esbuild from 'esbuild';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');

const external = [
  'electron',
  'sharp',
  '7zip-bin',
  'chokidar',
  'pdf-lib',
  'qrcode',
  'js-yaml',
  'papaparse',
  'diff',
  'zod',
];

fs.mkdirSync(path.join(root, 'dist', 'main'), { recursive: true });
fs.mkdirSync(path.join(root, 'dist', 'preload'), { recursive: true });

await Promise.all([
  esbuild.build({
    entryPoints: [path.join(root, 'src', 'main', 'index.ts')],
    outfile: path.join(root, 'dist', 'main', 'index.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: true,
    external,
    logLevel: 'info',
    define: {
      'process.env.NODE_ENV': JSON.stringify(process.env.NODE_ENV || 'production'),
    },
  }),
  esbuild.build({
    entryPoints: [path.join(root, 'src', 'main', 'services', 'disk-scan-worker.ts')],
    outfile: path.join(root, 'dist', 'main', 'disk-scan-worker.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: true,
    external: ['electron'],
    logLevel: 'info',
  }),
  esbuild.build({
    entryPoints: [path.join(root, 'src', 'preload', 'index.ts')],
    outfile: path.join(root, 'dist', 'preload', 'index.cjs'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    sourcemap: true,
    external: ['electron'],
    logLevel: 'info',
  }),
]);

console.log('[build-main] Built dist/main/index.cjs, dist/main/disk-scan-worker.cjs, and dist/preload/index.cjs');
