// Minimal EPUB 3 writer (with an NCX for older readers) and its ZIP container.

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n >>> 0;
});

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function zip(files) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const { name, data, store } of files) {
    const raw = typeof data === 'string' ? encoder.encode(data) : data;
    const compress = !store && typeof CompressionStream === 'function';
    const body = compress ? await deflate(raw) : raw;
    const nameBytes = encoder.encode(name);
    const shared = [
      [20, 2], [0x0800, 2], [compress ? 8 : 0, 2], [0, 2], [0x21, 2],
      [crc32(raw), 4], [body.length, 4], [raw.length, 4], [nameBytes.length, 2], [0, 2],
    ];
    const local = record([[0x04034b50, 4], ...shared]);
    central.push(record([[0x02014b50, 4], [20, 2], ...shared, [0, 2], [0, 2], [0, 2], [0, 4], [offset, 4]]), nameBytes);
    parts.push(local, nameBytes, body);
    offset += local.length + nameBytes.length + body.length;
  }
  const size = central.reduce((sum, part) => sum + part.length, 0);
  const end = record([
    [0x06054b50, 4], [0, 2], [0, 2], [files.length, 2], [files.length, 2], [size, 4], [offset, 4], [0, 2],
  ]);
  return new Blob([...parts, ...central, end], { type: 'application/epub+zip' });
}

function record(fields) {
  const bytes = new Uint8Array(fields.reduce((sum, [, n]) => sum + n, 0));
  const view = new DataView(bytes.buffer);
  let at = 0;
  for (const [value, length] of fields) {
    if (length === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += length;
  }
  return bytes;
}

export const escapeXml = (text) =>
  String(text)
    // Characters XML 1.0 forbids; PDFs with broken font maps produce them.
    .replace(/[^\t\n\r\x20-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const CSS = `body { margin: 0 3%; line-height: 1.4; }
p { margin: 0; text-indent: 1.3em; text-align: justify; }
h1, h2, h3 { text-align: center; line-height: 1.2; margin: 1.5em 0 1em; }
h1 + p, h2 + p, h3 + p, figure + p { text-indent: 0; }
figure { margin: 1em 0; text-align: center; }
img { max-width: 100%; max-height: 100%; }
`;

const page = (title, lang, body) => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${lang}" lang="${lang}">
<head><meta charset="utf-8"/><title>${escapeXml(title)}</title><link rel="stylesheet" type="text/css" href="style.css"/></head>
<body>
${body}
</body>
</html>
`;

function inline(runs) {
  return runs
    .map((run) => {
      let html = escapeXml(run.t);
      if (run.i) html = `<em>${html}</em>`;
      if (run.b) html = `<strong>${html}</strong>`;
      return html;
    })
    .join('');
}

function renderBlock(block, images) {
  if (block.type === 'img') {
    const image = images.get(block.id);
    return image ? `<figure><img src="images/${image.name}" alt=""/></figure>` : '';
  }
  // Bold is already implied by the heading style.
  if (block.type === 'h') return `<h${block.level}>${inline(block.runs.map((r) => ({ ...r, b: false })))}</h${block.level}>`;
  return `<p>${inline(block.runs)}</p>`;
}

/**
 * meta: {title, author, language, id}
 * chapters: [{title, blocks, listed}]
 * images: Map id -> {name, type, data}
 * cover: {name, type, data} or null
 */
export function buildEpub({ meta, chapters, images = new Map(), cover = null }) {
  const lang = escapeXml(meta.language || 'pt-BR');
  const title = meta.title || 'Sem título';
  const id = escapeXml(meta.id || `urn:uuid:${crypto.randomUUID()}`);
  const modified = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const names = chapters.map((_, n) => `capitulo-${String(n + 1).padStart(3, '0')}.xhtml`);
  const toc = chapters
    .map((chapter, n) => ({ title: chapter.title || title, href: names[n], listed: chapter.listed }))
    .filter((entry) => entry.listed);

  const files = [
    { name: 'mimetype', data: 'application/epub+zip', store: true },
    {
      name: 'META-INF/container.xml',
      data: `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>`,
    },
    { name: 'OEBPS/style.css', data: CSS },
  ];
  const manifest = [
    '<item id="css" href="style.css" media-type="text/css"/>',
    '<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>',
    '<item id="ncx" href="toc.ncx" media-type="application/x-dtbncx+xml"/>',
  ];
  const spine = [];

  if (cover) {
    files.push({ name: `OEBPS/images/${cover.name}`, data: cover.data, store: true });
    files.push({
      name: 'OEBPS/capa.xhtml',
      data: page(title, lang, `<figure><img src="images/${cover.name}" alt="Capa"/></figure>`),
    });
    manifest.push(
      `<item id="cover-image" href="images/${cover.name}" media-type="${cover.type}" properties="cover-image"/>`,
      '<item id="cover" href="capa.xhtml" media-type="application/xhtml+xml"/>',
    );
    spine.push('<itemref idref="cover"/>');
  }

  chapters.forEach((chapter, n) => {
    const body = chapter.blocks.map((b) => renderBlock(b, images)).filter(Boolean).join('\n');
    files.push({ name: `OEBPS/${names[n]}`, data: page(chapter.title || title, lang, body) });
    manifest.push(`<item id="c${n}" href="${names[n]}" media-type="application/xhtml+xml"/>`);
    spine.push(`<itemref idref="c${n}"/>`);
  });

  let index = 0;
  for (const image of images.values()) {
    files.push({ name: `OEBPS/images/${image.name}`, data: image.data, store: true });
    manifest.push(`<item id="i${index++}" href="images/${image.name}" media-type="${image.type}"/>`);
  }

  files.push({
    name: 'OEBPS/nav.xhtml',
    data: page(
      'Sumário',
      lang,
      `<nav epub:type="toc"><h1>Sumário</h1><ol>
${toc.map((e) => `<li><a href="${e.href}">${escapeXml(e.title)}</a></li>`).join('\n')}
</ol></nav>`,
    ),
  });
  files.push({
    name: 'OEBPS/toc.ncx',
    data: `<?xml version="1.0" encoding="UTF-8"?>
<ncx xmlns="http://www.daisy.org/z3986/2005/ncx/" version="2005-1">
<head><meta name="dtb:uid" content="${id}"/></head>
<docTitle><text>${escapeXml(title)}</text></docTitle>
<navMap>
${toc.map((e, n) => `<navPoint id="n${n}" playOrder="${n + 1}"><navLabel><text>${escapeXml(e.title)}</text></navLabel><content src="${e.href}"/></navPoint>`).join('\n')}
</navMap>
</ncx>`,
  });
  files.push({
    name: 'OEBPS/content.opf',
    data: `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="pub-id" xml:lang="${lang}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="pub-id">${id}</dc:identifier>
<dc:title>${escapeXml(title)}</dc:title>
<dc:language>${lang}</dc:language>
${meta.author ? `<dc:creator>${escapeXml(meta.author)}</dc:creator>` : ''}
<meta property="dcterms:modified">${modified}</meta>
${cover ? '<meta name="cover" content="cover-image"/>' : ''}
</metadata>
<manifest>
${manifest.join('\n')}
</manifest>
<spine toc="ncx">
${spine.join('\n')}
</spine>
</package>`,
  });

  return zip(files);
}
