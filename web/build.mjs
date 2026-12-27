import { build } from 'esbuild';
import { readFileSync, writeFileSync } from 'node:fs';

// tesseract.js names a language passed as {code, data} after its data instead of its code,
// so initialising embedded language files fails.
function fixLanguageName(worker) {
  const wrong = '"string"==typeof t?t:t.data}';
  if (!worker.includes(wrong)) throw new Error('tesseract.js changed: review fixLanguageName');
  return worker.replace(wrong, '"string"==typeof t?t:t.code}');
}

const { outputFiles } = await build({
  entryPoints: ['src/main.js'],
  bundle: true,
  minify: true,
  format: 'esm',
  charset: 'utf8',
  target: ['es2022', 'safari16'],
  legalComments: 'inline',
  // The OCR engine and worker are embedded as text, the language data as bytes.
  loader: { '.gz': 'binary' },
  plugins: [
    {
      name: 'as-text',
      setup(b) {
        b.onLoad({ filter: /(worker\.min|\.wasm)\.js$/ }, (args) => {
          let contents = readFileSync(args.path, 'utf8');
          if (args.path.endsWith('worker.min.js')) contents = fixLanguageName(contents);
          return { contents, loader: 'text' };
        });
      },
    },
  ],
  external: ['fs', 'http', 'https', 'url', 'canvas', 'path', 'zlib'],
  write: false,
});
const script = outputFiles[0].text.replace(/<\/script/gi, '<\\/script');
const html = readFileSync('src/index.html', 'utf8').replace('<!-- APP -->', () => `<script type="module">\n${script}</script>`);
writeFileSync('pdf-para-epub.html', html);
console.log(`pdf-para-epub.html: ${(html.length / 1e6).toFixed(2)} MB`);
