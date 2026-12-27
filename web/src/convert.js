import { buildBlocks, splitChapters } from './layout.js';
import { buildEpub } from './epub.js';

export class ScannedPdfError extends Error {}

export async function convert({ pages, images, outline, cover }, meta, { stripFurniture = true } = {}) {
  const chars = pages.map((p) => p.items.reduce((sum, it) => sum + it.str.trim().length, 0));
  const textPages = chars.filter((n) => n > 40).length;
  const scanned = pages.some((p) => p.ocr);
  if (textPages < pages.length * 0.2 && !(scanned && images.size)) throw new ScannedPdfError();

  // A title page that became the cover image would only repeat itself as text.
  const skipFirst = cover && pages.length > 1 && chars[0] < 300;
  const used = skipFirst ? [{ ...pages[0], items: [], images: [] }, ...pages.slice(1)] : pages;

  const blocks = buildBlocks(used, { stripFurniture });
  const chapters = splitChapters(blocks, outline, meta.title);
  const shown = new Set(blocks.filter((b) => b.type === 'img').map((b) => b.id));
  const kept = new Map([...images].filter(([id]) => shown.has(id)));

  return {
    blob: await buildEpub({ meta, chapters, images: kept, cover }),
    stats: {
      pages: pages.length,
      chapters: chapters.filter((c) => c.listed).length,
      images: kept.size,
      // Pages without text are lost unless they carry a picture.
      emptyPages: chars.filter((n, p) => n === 0 && !pages[p].blank && !pages[p].images.length && !(p === 0 && cover)).length,
      ocrPages: pages.filter((p) => p.ocr).length,
    },
  };
}
