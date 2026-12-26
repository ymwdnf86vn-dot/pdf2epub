import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

const { outputFiles } = await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  minify: true,
  format: 'esm',
  charset: 'utf8',
  target: ['es2022', 'safari16'],
  legalComments: 'inline',
  external: ['fs', 'http', 'https', 'url', 'canvas', 'path', 'zlib'],
  write: false,
});
const script = outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = readFileSync('src/index.html', 'utf8').replace('<!-- APP -->', () => `<script type="module">\n${script}</script>`);
writeFileSync('pdf-para-epub.html', html);
console.log(`pdf-para-epub.html: ${(html.length / 1e6).toFixed(2)} MB`);
