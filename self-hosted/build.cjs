const { buildSync } = require('esbuild');
const fs = require('node:fs');
fs.mkdirSync('public', { recursive: true });
fs.copyFileSync('index.html', 'public/index.html');
buildSync({
  entryPoints: ['dashboard.tsx'],
  bundle: true,
  jsx: 'automatic',
  minify: true,
  outfile: 'public/app.js',
});
buildSync({
  entryPoints: ['main.ts'],
  bundle: true,
  platform: 'node',
  packages: 'external',
  outfile: 'server.cjs',
});
