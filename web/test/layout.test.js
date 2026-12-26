import assert from 'node:assert/strict';
import { test } from 'node:test';
import { buildBlocks, joinRuns, splitChapters } from '../src/layout.js';
import { convert, ScannedPdfError } from '../src/convert.js';

const item = (str, x, y, size = 10, w = str.length * size * 0.5) => ({ str, x, y, w, size });
const page = (items) => ({ width: 400, height: 600, items, images: [] });
const text = (block) => block.runs.map((r) => r.t).join('');
const join = (first, second, words = []) => {
  const runs = [{ t: first, b: false, i: false }];
  joinRuns(runs, [{ t: second, b: false, i: false }], new Set(words));
  return runs[0].t;
};

test('undoes end-of-line hyphenation and keeps real hyphens', () => {
  assert.equal(join('o relo-', 'joeiro'), 'o relojoeiro');
  assert.equal(join('o relo\u2010', 'joeiro'), 'o relojoeiro');
  assert.equal(join('um guarda-', 'chuva', ['guarda-chuva']), 'um guarda-chuva');
  assert.equal(join('Contou-', 'se depois'), 'Contou-se depois');
  assert.equal(join('qua-', 'se nada'), 'quase nada');
});

test('removes running headers and page numbers, and merges a paragraph across pages', () => {
  const pages = [1, 2, 3].map((n) =>
    page([
      item('Nome do Livro', 150, 30, 8),
      item(n === 1 ? 'uma frase que começa aqui e' : 'continua por mais uma linha e', 50, 100, 10, 300),
      item(n === 3 ? 'termina.' : 'segue sem parar na linha de baixo e', 50, 114, 10, n === 3 ? 40 : 300),
      item(String(n), 200, 580, 8),
    ]),
  );
  const blocks = buildBlocks(pages);
  assert.equal(blocks.length, 1);
  assert.doesNotMatch(text(blocks[0]), /Nome do Livro|\d/);
});

test('reads two columns one after the other', () => {
  const items = [];
  for (let n = 0; n < 12; n++) {
    items.push(item(`esquerda${n}`, 30, 100 + n * 14, 10, 150), item(`direita${n}`, 220, 100 + n * 14, 10, 150));
  }
  const all = buildBlocks([page(items)]).map(text).join(' ');
  assert.ok(all.indexOf('esquerda11') < all.indexOf('direita0'));
});

test('splits chapters at headings, or at the PDF bookmarks', () => {
  const blocks = buildBlocks([
    page([item('Um', 50, 80, 20), item('texto do primeiro.', 50, 120), item('Dois', 50, 200, 20), item('texto do segundo.', 50, 240)]),
  ]);
  assert.deepEqual(splitChapters(blocks).map((c) => c.title), ['Um', 'Dois']);
  const outline = [{ title: 'A', page: 0, y: 70 }, { title: 'B', page: 0, y: 190 }];
  assert.deepEqual(splitChapters(blocks, outline).map((c) => c.title), ['A', 'B']);
});

test('rejects a scanned PDF', async () => {
  await assert.rejects(convert({ pages: [page([])], images: new Map(), outline: [], cover: null }, {}), ScannedPdfError);
});
