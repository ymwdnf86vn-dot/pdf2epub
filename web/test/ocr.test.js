import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ocrItems, pageTitle } from '../src/ocrlayout.js';

let row = 0;
const line = (text, x0, height, confidence = 90, y0 = (row += 100)) => ({
  text,
  confidence,
  bbox: { x0, y0, x1: x0 + 400, y1: y0 + height },
  rowAttributes: { rowHeight: height },
});

test('evens out OCR wobble, keeps headings and drops noise', () => {
  const items = ocrItems(
    [line('Capítulo', 100, 80), line('uma linha', 100, 40), line('outra linha', 103, 43), line('mais uma', 98, 38), line('~ |', 5, 40), line('ruido', 5, 40, 10)],
    1,
  );
  assert.deepEqual(items.map((i) => i.str), ['Capítulo', 'uma linha', 'outra linha', 'mais uma']);
  assert.equal(new Set(items.slice(1).map((i) => i.size)).size, 1);
  assert.equal(new Set(items.slice(1).map((i) => i.x)).size, 1);
  assert.ok(items[0].size > items[1].size * 1.5);
});

test('reads an overlapping title once and names opening pages', () => {
  const twice = ocrItems([line('Capitulo', 100, 80, 64, 0), line('pítulo 1', 140, 80, 89, 0)], 1);
  assert.deepEqual(twice.map((i) => i.str), ['pítulo 1']);
  const opening = ocrItems([line('Autorrespon-', 100, 80), line('sabilidade', 600, 80), line('550 Ã', 1100, 80, 50)], 1);
  assert.equal(pageTitle(opening), 'Autorresponsabilidade');
});
