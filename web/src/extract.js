// Reads text, images, bookmarks and the cover out of a PDF with pdf.js.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { ocrItems, pageTitle } from './ocrlayout.js';

const IDENTITY = [1, 0, 0, 1, 0, 0];
const MAX_IMAGE_SIDE = 1600;

function newCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function toJpeg(canvas) {
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.85));
  return new Uint8Array(await blob.arrayBuffer());
}

// pdf.js hands images over either as an ImageBitmap or as raw pixels.
async function encodeImage(img) {
  const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(img.width, img.height));
  let source = img.bitmap;
  if (!source) {
    const pixels = new ImageData(img.width, img.height);
    const out = pixels.data;
    const { data, kind, width, height } = img;
    for (let y = 0, i = 0; y < height; y++) {
      for (let x = 0; x < width; x++, i += 4) {
        if (kind === pdfjs.ImageKind.GRAYSCALE_1BPP) {
          const bit = data[y * ((width + 7) >> 3) + (x >> 3)] & (0x80 >> (x & 7));
          out[i] = out[i + 1] = out[i + 2] = bit ? 255 : 0;
          out[i + 3] = 255;
        } else {
          const n = kind === pdfjs.ImageKind.RGB_24BPP ? 3 : 4;
          const at = (y * width + x) * n;
          out[i] = data[at];
          out[i + 1] = data[at + 1];
          out[i + 2] = data[at + 2];
          out[i + 3] = n === 4 ? data[at + 3] : 255;
        }
      }
    }
    source = newCanvas(width, height);
    source.getContext('2d').putImageData(pixels, 0, 0);
  }
  const canvas = newCanvas(Math.round(img.width * scale) || 1, Math.round(img.height * scale) || 1);
  const context = canvas.getContext('2d');
  context.fillStyle = '#fff';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return toJpeg(canvas);
}

function findImages(operators, viewport) {
  const { OPS, Util } = pdfjs;
  const found = [];
  const stack = [];
  let matrix = IDENTITY;
  operators.fnArray.forEach((fn, n) => {
    const args = operators.argsArray[n];
    if (fn === OPS.save) stack.push(matrix);
    else if (fn === OPS.restore) matrix = stack.pop() || IDENTITY;
    else if (fn === OPS.transform) matrix = Util.transform(matrix, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(matrix);
      if (args[0]) matrix = Util.transform(matrix, args[0]);
    } else if (fn === OPS.paintFormXObjectEnd) matrix = stack.pop() || IDENTITY;
    else if (fn === OPS.paintImageXObject || fn === OPS.paintInlineImageXObject) {
      const m = Util.transform(viewport.transform, matrix);
      const xs = [m[4], m[0] + m[4], m[2] + m[4], m[0] + m[2] + m[4]];
      const ys = [m[5], m[1] + m[5], m[3] + m[5], m[1] + m[3] + m[5]];
      found.push({
        ref: args[0],
        x: Math.min(...xs),
        y: Math.min(...ys),
        w: Math.max(...xs) - Math.min(...xs),
        h: Math.max(...ys) - Math.min(...ys),
      });
    }
  });
  return found;
}

function getObject(page, ref) {
  if (typeof ref !== 'string') return Promise.resolve(ref);
  const store = ref.startsWith('g_') ? page.commonObjs : page.objs;
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 10000);
    store.get(ref, (value) => {
      clearTimeout(timer);
      resolve(value);
    });
  });
}

function fontStyle(page, name, cache) {
  if (!cache.has(name)) {
    let font = null;
    try {
      font = page.commonObjs.get(name);
    } catch {
      // Font not resolved: treat as regular text.
    }
    const full = font?.name || '';
    cache.set(name, {
      b: !!font?.bold || !!font?.black || /bold|black|heavy/i.test(full),
      i: !!font?.italic || /italic|oblique/i.test(full),
    });
  }
  return cache.get(name);
}

async function renderPage(page, side) {
  const base = page.getViewport({ scale: 1 });
  const scale = side / Math.max(base.width, base.height);
  const viewport = page.getViewport({ scale });
  const canvas = newCanvas(Math.round(viewport.width), Math.round(viewport.height));
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return { canvas, scale };
}

function isBlank(canvas) {
  const small = newCanvas(100, 140);
  const context = small.getContext('2d');
  context.drawImage(canvas, 0, 0, small.width, small.height);
  const { data } = context.getImageData(0, 0, small.width, small.height);
  let marked = 0;
  for (let i = 0; i < data.length; i += 4) if (data[i] + data[i + 1] + data[i + 2] < 600) marked++;
  return marked < 20;
}

// Fills in the text of a page that is only a picture. Returns once the page is
// queued, so several pages can be recognised at the same time.
async function scanPage(page, result, key, images, ocr, withImages) {
  // About 300 dpi for a normal book page, which is what Tesseract expects.
  const { canvas, scale } = await renderPage(page, Math.min(3000, Math.max(...page.view.slice(2)) * (300 / 72)));
  if (isBlank(canvas)) {
    result.blank = true;
    result.images = [];
    return null;
  }
  return ocr.recognize(canvas).then(async (lines) => {
    result.items = ocrItems(lines, scale);
    result.ocr = true;
    result.images = [];
    const chars = result.items.reduce((sum, it) => sum + it.str.length, 0);
    // Next to no text means an illustration or an opening page: keep it as a picture.
    if (chars < 40 && withImages) {
      result.title = pageTitle(result.items);
      const data = await encodeImage({ width: canvas.width, height: canvas.height, bitmap: canvas });
      images.set(key, { name: `pagina-${key.split(':')[1]}.jpg`, type: 'image/jpeg', data });
      result.items = [];
      result.images = [{ id: key, x: 0, y: 0, w: result.width, h: result.height }];
    }
    canvas.width = canvas.height = 0;
  });
}

async function readPage(document_, number, images, withImages, ocr) {
  const page = await document_.getPage(number);
  const viewport = page.getViewport({ scale: 1 });
  const operators = await page.getOperatorList();
  const content = await page.getTextContent();
  const fonts = new Map();
  const items = [];
  for (const item of content.items) {
    if (!item.str) continue;
    const m = pdfjs.Util.transform(viewport.transform, item.transform);
    // Rotated text is almost always a watermark or a margin note.
    if (Math.abs(m[1]) > Math.abs(m[0])) continue;
    items.push({
      str: item.str,
      x: m[4],
      y: m[5],
      w: item.width,
      size: Math.hypot(m[2], m[3]),
      ...fontStyle(page, item.fontName, fonts),
    });
  }

  const placed = [];
  const chars = items.reduce((sum, it) => sum + it.str.trim().length, 0);
  const needsOcr = ocr && chars < 40;
  if (withImages && !needsOcr) {
    for (const spot of findImages(operators, viewport)) {
      if (spot.w < 40 || spot.h < 40) continue;
      // A full-page picture behind text is a background or a scan.
      if (chars > 200 && spot.w * spot.h > viewport.width * viewport.height * 0.8) continue;
      const img = await getObject(page, spot.ref);
      if (!img?.width) continue;
      const data = await encodeImage(img);
      // The same logo or ornament repeated on many pages is stored once and shown once.
      const key = `${img.width}x${img.height}:${data.length}`;
      if (images.has(key)) continue;
      images.set(key, { name: `img-${images.size + 1}.jpg`, type: 'image/jpeg', data });
      placed.push({ id: key, x: spot.x, y: spot.y, w: spot.w, h: spot.h });
    }
  }
  const result = { width: viewport.width, height: viewport.height, items, images: placed };
  const pending = needsOcr ? await scanPage(page, result, `scan:${number}`, images, ocr, withImages) : null;
  page.cleanup();
  return { result, pending };
}

async function readOutline(document_) {
  const entries = [];
  const outline = (await document_.getOutline()) || [];
  // A single root bookmark is usually the book title: use its children.
  const roots = outline.length === 1 && outline[0].items.length ? outline[0].items : outline;
  for (const item of roots) {
    try {
      const dest = typeof item.dest === 'string' ? await document_.getDestination(item.dest) : item.dest;
      if (!dest) continue;
      const index = typeof dest[0] === 'number' ? dest[0] : await document_.getPageIndex(dest[0]);
      const page = await document_.getPage(index + 1);
      const viewport = page.getViewport({ scale: 1 });
      const top = dest[1]?.name === 'XYZ' ? dest[3] : dest[1]?.name === 'FitH' ? dest[2] : null;
      const y = top == null ? 0 : viewport.convertToViewportPoint(0, top)[1];
      entries.push({ title: item.title.trim(), page: index, y });
    } catch {
      // A broken bookmark is not worth failing the conversion.
    }
  }
  return entries.sort((a, b) => a.page - b.page || a.y - b.y);
}

async function renderCover(document_) {
  const page = await document_.getPage(1);
  const { canvas } = await renderPage(page, 1200);
  return { name: 'capa.jpg', type: 'image/jpeg', data: await toJpeg(canvas) };
}

export async function openPdf(data, password) {
  const document_ = await pdfjs.getDocument({ data, password, isEvalSupported: false }).promise;
  const { info } = await document_.getMetadata().catch(() => ({ info: {} }));
  return { document_, title: info?.Title?.trim() || '', author: info?.Author?.trim() || '' };
}

export async function readPdf(document_, { withImages, withCover, ocr = null, signal, onProgress }) {
  const images = new Map();
  const pages = [];
  const queue = new Set();
  for (let n = 1; n <= document_.numPages; n++) {
    signal?.throwIfAborted();
    onProgress(n, document_.numPages);
    const { result, pending } = await readPage(document_, n, images, withImages, ocr);
    pages.push(result);
    if (pending) {
      const job = pending.finally(() => queue.delete(job));
      job.catch(() => {});
      queue.add(job);
      // Rendered pages are large: keep only a few waiting in memory.
      if (queue.size > ocr.size) await Promise.race(queue);
    }
  }
  await Promise.all(queue);
  signal?.throwIfAborted();
  let outline = await readOutline(document_);
  // Scans have no bookmarks: use the opening pages. The first few are the book's own title pages.
  if (outline.length < 2) {
    outline = pages.flatMap((p, n) => (p.title && n >= 5 ? [{ title: p.title, page: n, y: 0 }] : []));
  }
  return {
    pages,
    images,
    outline,
    cover: withCover ? await renderCover(document_) : null,
  };
}
