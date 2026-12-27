import * as pdfWorker from 'pdfjs-dist/legacy/build/pdf.worker.mjs';
import { openPdf, readPdf } from './extract.js';
import { convert, ScannedPdfError } from './convert.js';
import { startOcr } from './ocr.js';

// Running the worker code on the page keeps the app a single file that works from disk.
globalThis.pdfjsWorker = pdfWorker;

const $ = (id) => document.getElementById(id);
let current = null;
let url = null;
let cancel = null;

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
  // A dropped file must not replace the book that is being converted.
  if (!file || $('file').disabled) return;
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
  $('file').disabled = true;
  cancel = new AbortController();
  $('cancel').hidden = false;
  let ocr = null;
  // Stopping the OCR workers leaves their jobs unanswered, so race against the signal.
  const aborted = new Promise((_, reject) => cancel.signal.addEventListener('abort', () => reject(cancel.signal.reason)));
  try {
    if ($('ocr').checked) {
      status('Preparando o reconhecimento de texto…');
      ocr = await Promise.race([startOcr($('language').value), aborted]);
    }
    const started = Date.now();
    const content = await Promise.race([aborted, readPdf(current.document_, {
      ocr,
      signal: cancel.signal,
      withImages: $('images').checked,
      withCover: $('cover').checked,
      onProgress: (n, total) => {
        $('progress').max = total;
        $('progress').value = n;
        const left = Math.round((((Date.now() - started) / (n - 1)) * (total - n + 1)) / 60000);
        status(`Lendo página ${n} de ${total}…${n > 8 && left >= 1 ? ` Faltam cerca de ${left} min.` : ''}`);
      },
    })]);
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
    const scanned = stats.ocrPages
      ? ` ${stats.ocrPages} página(s) lidas por OCR: confira o texto, pois pode haver erros.`
      : '';
    status(`Pronto: ${stats.chapters} capítulo(s), ${stats.images} imagem(ns).${scanned}${warning}`, 'done');
  } catch (error) {
    if (cancel.signal.aborted) return status('Conversão cancelada.');
    console.error(error);
    status(
      error instanceof ScannedPdfError
        ? $('ocr').checked
          ? 'Não foi possível reconhecer texto neste PDF. A digitalização pode estar ilegível.'
          : 'Este PDF é digitalizado. Marque a opção de OCR e converta de novo.'
        : `Falha na conversão: ${error.message || error}`,
      'error',
    );
  } finally {
    await ocr?.stop();
    $('cancel').hidden = true;
    $('file').disabled = false;
    $('go').disabled = false;
    $('progress').hidden = true;
  }
}

$('file').addEventListener('change', (e) => open(e.target.files[0]));
$('options').addEventListener('submit', run);
$('cancel').addEventListener('click', () => cancel?.abort());
for (const type of ['dragover', 'drop']) {
  document.addEventListener(type, (e) => {
    e.preventDefault();
    if (type === 'drop') open(e.dataTransfer.files[0]);
  });
}
