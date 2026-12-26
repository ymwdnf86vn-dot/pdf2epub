import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { openPdf, readPdf } from './extract.js';
import { convert, ScannedPdfError } from './convert.js';

// Running the worker code on the page keeps the app a single file that works from disk.
globalThis.pdfjsWorker = pdfWorker;

const $ = (id) => document.getElementById(id);
let current = null;
let url = null;

function status(message, kind = '') {
  $('status').textContent = message;
  $('status').className = kind;
}

function reset() {
  if (url) URL.revokeObjectURL(url);
  url = null;
  $('download').hidden = true;
  $('progress').hidden = true;
}

async function open(file) {
  if (!file) return;
  reset();
  current = null;
  $('options').hidden = true;
  status(`Abrindo ${file.name}…`);
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    let pdf;
    try {
      pdf = await openPdf(data.slice());
    } catch (error) {
      if (error.name !== 'PasswordException') throw error;
      const password = prompt('Este PDF tem senha. Digite a senha:');
      if (password === null) return status('Abertura cancelada.');
      pdf = await openPdf(data.slice(), password);
    }
    const base = file.name.replace(/\.pdf$/i, '');
    current = { ...pdf, base };
    $('title').value = pdf.title || base;
    $('author').value = pdf.author;
    $('options').hidden = false;
    status(`${file.name}: ${pdf.document_.numPages} páginas. Confira os dados e converta.`);
  } catch (error) {
    console.error(error);
    status(`Não foi possível abrir o PDF: ${error.message}`, 'error');
  }
}

async function run(event) {
  event.preventDefault();
  if (!current) return;
  reset();
  $('go').disabled = true;
  $('progress').hidden = false;
  try {
    const content = await readPdf(current.document_, {
      withImages: $('images').checked,
      withCover: $('cover').checked,
      onProgress: (n, total) => {
        $('progress').max = total;
        $('progress').value = n;
        status(`Lendo página ${n} de ${total}…`);
      },
    });
    status('Montando o EPUB…');
    const meta = {
      title: $('title').value.trim() || current.base,
      author: $('author').value.trim(),
      language: $('language').value,
    };
    const { blob, stats } = await convert(content, meta, { stripFurniture: $('furniture').checked });
    url = URL.createObjectURL(blob);
    const link = $('download');
    link.href = url;
    link.download = `${current.base}.epub`;
    link.hidden = false;
    const warning = stats.emptyPages
      ? ` Atenção: ${stats.emptyPages} página(s) sem texto ficaram de fora (podem ser digitalizadas ou desenhos).`
      : '';
    status(`Pronto: ${stats.chapters} capítulo(s), ${stats.images} imagem(ns).${warning}`, 'done');
  } catch (error) {
    console.error(error);
    status(
      error instanceof ScannedPdfError
        ? 'Este PDF é digitalizado (as páginas são fotos, sem texto). É preciso passar um OCR nele antes de converter.'
        : `Falha na conversão: ${error.message}`,
      'error',
    );
  } finally {
    $('go').disabled = false;
    $('progress').hidden = true;
  }
}

$('file').addEventListener('change', (e) => open(e.target.files[0]));
$('options').addEventListener('submit', run);
for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (e) => {
    e.preventDefault();
    if (type === 'drop') open(e.dataTransfer.files[0]);
  });
}
