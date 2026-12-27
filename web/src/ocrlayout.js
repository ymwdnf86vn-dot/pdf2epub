// Turns Tesseract lines (in pixels) into the text items the layout code reads (in PDF points).
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

export function ocrItems(lines, scale) {
  const items = [];
  for (const line of lines) {
    const str = line.text.replace(/\s+/g, ' ').trim();
    // Specks and page borders come out as low-confidence lines without real words.
    if (!/[\p{L}\p{N}]/u.test(str) || line.confidence < 35) continue;
    const { x0, y0, x1, y1 } = line.bbox;
    items.push({
      str,
      x: x0 / scale,
      y: (line.baseline?.y0 != null ? (line.baseline.y0 + line.baseline.y1) / 2 : y1) / scale,
      w: (x1 - x0) / scale,
      size: (line.rowAttributes?.rowHeight || line.rowAttributes?.row_height || y1 - y0) / scale,
      b: false,
      i: false,
    });
  }
  if (!items.length) return items;

  // Measured heights wobble from line to line; only a clearly larger line is a heading.
  const body = median(items.map((it) => it.size));
  for (const item of items) {
    if (item.size > body * 0.7 && item.size < body * 1.3) item.size = body;
  }
  // Scans are never perfectly straight: align the left edge so indents stand out.
  for (const item of items) {
    const near = items.filter((other) => Math.abs(other.x - item.x) < body * 0.7);
    item.edge = near.length >= 3 ? median(near.map((other) => other.x)) : item.x;
  }
  return items.map(({ edge, ...item }) => ({ ...item, x: edge }));
}
