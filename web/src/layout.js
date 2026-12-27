// Turns positioned PDF text into reflowable blocks. No DOM or pdf.js here.
//
// page = { width, height, items: [{str,x,y,w,size,b,i}], images: [{id,x,y,w,h}] }
// with the origin at the top left of the page.

const SENTENCE_END = /[.!?…:]["'”’»)\]]*$/;
const PAGE_NUMBER = /^[-–—\s]*(\d{1,4}|[ivxlc]{1,7})[-–—\s]*$/i;
const BULLET = /^([•●▪◦‣]|[-–—]\s|\d{1,3}[.)]\s|[a-z]\)\s)/;

const median = (values) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)];
};

const rowCount = (items) => new Set(items.map((it) => Math.round(it.y / 4))).size;

// Finds a vertical gap in the middle of the page that separates two columns.
function findGutter(items, width) {
  if (items.length < 20) return null;
  let best = null;
  for (let x = width * 0.35; x <= width * 0.65; x += width * 0.01) {
    const crossing = items.filter((it) => it.x < x && it.x + it.w > x).length;
    const left = items.filter((it) => it.x + it.w <= x).length;
    const right = items.filter((it) => it.x >= x).length;
    if (crossing > items.length * 0.08 || left < items.length * 0.25 || right < items.length * 0.25) continue;
    // Columns are tall: a header split into pieces must not count as two of them.
    if (rowCount(items.filter((it) => it.x + it.w <= x)) < 6 || rowCount(items.filter((it) => it.x >= x)) < 6) continue;
    if (!best || crossing < best.crossing) best = { x, crossing };
  }
  return best ? best.x : null;
}

function toLine(items, column) {
  items.sort((a, b) => a.x - b.x);
  const size = median(items.flatMap((it) => Array(Math.max(1, it.str.length)).fill(it.size)));
  const runs = [];
  let end = null;
  for (const it of items) {
    let text = it.str.replace(/\s+/g, ' ');
    if (end !== null && it.x - end > size * 0.15 && !/\s$/.test(runs.at(-1).t) && !/^\s/.test(text)) {
      text = ' ' + text;
    }
    const last = runs.at(-1);
    if (last && last.b === !!it.b && last.i === !!it.i) last.t += text;
    else runs.push({ t: text, b: !!it.b, i: !!it.i });
    end = it.x + it.w;
  }
  runs[0].t = runs[0].t.trimStart();
  runs.at(-1).t = runs.at(-1).t.trimEnd();
  return {
    runs,
    text: runs.map((r) => r.t).join(''),
    x: items[0].x,
    right: end,
    y: median(items.map((it) => it.y)),
    size,
    column,
  };
}

function groupLines(items, column) {
  const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
  const groups = [];
  for (const it of sorted) {
    const group = groups.at(-1);
    if (group && Math.abs(it.y - group[0].y) <= Math.max(it.size, group[0].size) * 0.5) group.push(it);
    else groups.push([it]);
  }
  return groups.map((g) => toLine(g, column)).filter((l) => l.text);
}

// Lines of one page in reading order.
export function pageLines(page) {
  const items = page.items.filter((it) => it.str.trim());
  const gutter = findGutter(items, page.width);
  if (gutter === null) return groupLines(items, 0);

  const full = groupLines(items.filter((it) => it.x < gutter && it.x + it.w > gutter), 0);
  const left = groupLines(items.filter((it) => it.x + it.w <= gutter), 1);
  const right = groupLines(items.filter((it) => it.x >= gutter), 2);
  const ordered = [];
  let from = -Infinity;
  // Full-width lines (titles, abstracts) cut the page into horizontal bands.
  for (const divider of [...full, null]) {
    const to = divider ? divider.y : Infinity;
    for (const column of [left, right]) ordered.push(...column.filter((l) => l.y > from && l.y <= to));
    if (divider) ordered.push(divider);
    from = to;
  }
  return ordered;
}

export function bodySize(pages) {
  const chars = new Map();
  for (const lines of pages) {
    for (const line of lines) {
      const size = Math.round(line.size * 2) / 2;
      chars.set(size, (chars.get(size) || 0) + line.text.length);
    }
  }
  let best = 12;
  let most = 0;
  for (const [size, count] of chars) if (count > most) [best, most] = [size, count];
  return best;
}

// Drops running headers, footers and page numbers.
export function removeFurniture(pages, heights, body) {
  const inMargin = (line, height) => line.y < height * 0.1 || line.y > height * 0.9;
  const key = (line) => line.text.toLowerCase().replace(/\d+/g, '#').trim();
  const seen = new Map();
  pages.forEach((lines, p) => {
    for (const k of new Set(lines.filter((l) => inMargin(l, heights[p])).map(key))) {
      seen.set(k, (seen.get(k) || 0) + 1);
    }
  });
  return pages.map((lines, p) =>
    lines.filter((line, n) => {
      // Scans and short pages put the number above the usual margin.
      const outer = (n === 0 && line.y < heights[p] * 0.15) || (n === lines.length - 1 && line.y > heights[p] * 0.75);
      if (outer && PAGE_NUMBER.test(line.text)) return false;
      if (!inMargin(line, heights[p])) return true;
      if (PAGE_NUMBER.test(line.text)) return false;
      return !(line.size <= body * 1.1 && seen.get(key(line)) >= 3);
    }),
  );
}

function vocabulary(pages) {
  const words = new Set();
  for (const lines of pages) {
    for (const line of lines) {
      // The word cut by a trailing hyphen is not a word of its own.
      const text = line.text.replace(/\u2010/g, '-').replace(/\p{L}+-$/u, '');
      for (const word of text.match(/\p{L}+(-\p{L}+)*/gu) || []) words.add(word.toLowerCase());
    }
  }
  return words;
}

const CLITICS = /^(se|lhe|lhes|me|te|nos|vos|lo|la|los|las)$/i;

// Appends a line to a paragraph, undoing end-of-line hyphenation.
export function joinRuns(target, runs, words) {
  const next = runs.map((r) => ({ ...r }));
  const last = target.at(-1);
  if (!last) return target.push(...next);

  if (/\u00ad$/.test(last.t)) {
    last.t = last.t.slice(0, -1);
  } else if (/\p{L}[-\u2010]$/u.test(last.t) && /^\p{L}/u.test(next[0].t)) {
    const head = last.t.match(/(\p{L}+(?:[-\u2010]\p{L}+)*)[-\u2010]$/u)[1].replace(/\u2010/g, '-');
    const tail = next[0].t.match(/^\p{L}+/u)[0];
    const joined = (head + tail).toLowerCase();
    const hyphenated = `${head}-${tail}`.toLowerCase();
    let keep;
    if (words.has(joined)) keep = false;
    else if (words.has(hyphenated)) keep = true;
    else keep = /^\p{Lu}/u.test(tail) || (CLITICS.test(tail) && /[rsz]$|[áéêíóô]$|[aeo]m$|ou$|eu$|iu$/i.test(head));
    if (!keep) last.t = last.t.slice(0, -1);
  } else if (!/[\s—/-]$/.test(last.t)) {
    last.t += ' ';
  }
  for (const run of next) {
    const tail = target.at(-1);
    if (tail.b === run.b && tail.i === run.i) tail.t += run.t;
    else target.push(run);
  }
}

// Returns a flat list of {type:'h'|'p'|'img', page, y, ...} blocks.
export function buildBlocks(rawPages, { stripFurniture = true } = {}) {
  let pages = rawPages.map(pageLines);
  const body = bodySize(pages);
  if (stripFurniture) pages = removeFurniture(pages, rawPages.map((p) => p.height), body);
  const words = vocabulary(pages);

  const isHeading = (line) => line.size >= body * 1.15 && line.text.length < 200;
  const headingSizes = [...new Set(pages.flat().filter(isHeading).map((l) => Math.round(l.size)))].sort((a, b) => b - a);

  const blocks = [];
  let previous = null; // last text line, possibly on an earlier page
  pages.forEach((lines, p) => {
    const margins = new Map();
    for (const column of new Set(lines.map((l) => l.column))) {
      const own = lines.filter((l) => l.column === column && !isHeading(l));
      const counts = new Map();
      for (const l of own) counts.set(Math.round(l.x), (counts.get(Math.round(l.x)) || 0) + 1);
      const left = [...counts].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0]?.[0] ?? 0;
      margins.set(column, { left, right: Math.max(0, ...own.map((l) => l.right)) });
    }
    const spacing =
      median(lines.slice(1).map((l, n) => l.y - lines[n].y).filter((d) => d > 0 && d < body * 3)) || body * 1.3;

    const images = [...(rawPages[p].images || [])].sort((a, b) => a.y - b.y);
    const flushImages = (until) => {
      while (images.length && images[0].y <= until) {
        const image = images.shift();
        blocks.push({ type: 'img', id: image.id, page: p, y: image.y });
      }
    };

    for (const line of lines) {
      flushImages(line.y);
      const last = blocks.findLast((b) => b.type !== 'img');
      if (isHeading(line)) {
        const level = Math.min(3, headingSizes.indexOf(Math.round(line.size)) + 1);
        const wraps =
          blocks.at(-1)?.type === 'h' && blocks.at(-1).level === level && previous &&
          previous.page === p && line.y - previous.y < line.size * 2.6;
        if (wraps) joinRuns(blocks.at(-1).runs, line.runs, words);
        else blocks.push({ type: 'h', level, page: p, y: line.y, runs: line.runs.map((r) => ({ ...r })) });
        previous = { ...line, page: p, heading: true };
        continue;
      }

      const margin = margins.get(line.column);
      const indented = line.x - margin.left > line.size * 0.8;
      let fresh = !previous || previous.heading || last?.type !== 'p' || BULLET.test(line.text);
      if (!fresh) {
        const samePlace = previous.page === p && previous.column === line.column;
        const endsSentence = SENTENCE_END.test(previous.text);
        const short = previous.right < previous.marginRight - previous.size * 3;
        if (samePlace) {
          // A hanging list item continues on an indented line.
          const hanging = BULLET.test(last.runs[0].t) && indented;
          fresh =
            line.y - previous.y > spacing * 1.4 ||
            (indented && !hanging && line.x - previous.x > line.size * 0.8) ||
            (endsSentence && short);
        } else {
          fresh = endsSentence && (short || indented);
        }
      }
      if (fresh) blocks.push({ type: 'p', page: p, y: line.y, runs: line.runs.map((r) => ({ ...r })) });
      else joinRuns(last.runs, line.runs, words);
      previous = { ...line, page: p, marginRight: margin.right };
    }
    flushImages(Infinity);
    // Text does not run on across a page that is only a picture.
    if (!lines.length && rawPages[p].images?.some((i) => i.h > rawPages[p].height * 0.8)) previous = null;
  });
  return blocks;
}

const plain = (block) => (block.runs || []).map((r) => r.t).join('').trim();
const MAX_CHAPTER_CHARS = 120000;

// outline = [{title, page, y}] taken from the PDF bookmarks.
export function splitChapters(blocks, outline = [], title = 'Início') {
  const starts = new Map();
  if (outline.length >= 2) {
    for (const entry of outline) {
      const at = blocks.findIndex(
        (b) => b.page > entry.page || (b.page === entry.page && b.y >= entry.y - 30),
      );
      // When bookmarks land on the same block, the last one is the closest to the text.
      if (at >= 0) starts.set(at, entry.title);
    }
  } else {
    const levels = [1, 2, 3].filter((lv) => blocks.filter((b) => b.type === 'h' && b.level === lv).length >= 2);
    blocks.forEach((b, n) => {
      if (b.type === 'h' && b.level <= (levels[0] ?? 1)) starts.set(n, plain(b));
    });
  }

  const chapters = [];
  let size = 0;
  blocks.forEach((block, n) => {
    const length = plain(block).length;
    if (starts.has(n)) {
      chapters.push({ title: starts.get(n), blocks: [], listed: true });
      size = 0;
    } else if (!chapters.length) {
      chapters.push({ title, blocks: [], listed: true });
    } else if (size > MAX_CHAPTER_CHARS && block.type !== 'img') {
      // E-readers get slow with very large files.
      chapters.push({ title: chapters.at(-1).title, blocks: [], listed: false });
      size = 0;
    }
    chapters.at(-1).blocks.push(block);
    size += length;
  });
  return chapters;
}
