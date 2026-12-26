// Reads text, images, bookmarks and the cover out of a PDF with pdf.js.
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';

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

async function readPage(document_, number, images, withImages) {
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
  if (withImages) {
    const chars = items.reduce((sum, it) => sum + it.str.length, 0);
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
  page.cleanup();
  return { width: viewport.width, height: viewport.height, items, images: placed };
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
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: 1200 / Math.max(base.width, base.height) });
  const canvas = newCanvas(Math.round(viewport.width), Math.round(viewport.height));
  await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
  return { name: 'capa.jpg', type: 'image/jpeg', data: await toJpeg(canvas) };
}

export async function openPdf(data, password) {
  const document_ = await pdfjs.getDocument({ data, password, isEvalSupported: false }).promise;
  const { info } = await document_.getMetadata().catch(() => ({ info: {} }));
  return { document_, title: info?.Title?.trim() || '', author: info?.Author?.trim() || '' };
}

export async function readPdf(document_, { withImages, withCover, onProgress }) {
  const images = new Map();
  const pages = [];
  for (let n = 1; n <= document_.numPages; n++) {
    onProgress(n, document_.numPages);
    pages.push(await readPage(document_, n, images, withImages));
  }
  return {
    pages,
    images,
    outline: await readOutline(document_),
    cover: withCover ? await renderCover(document_) : null,
  };
}
