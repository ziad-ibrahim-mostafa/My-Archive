function toPdfStringOperand(str: string): string {
  // If string contains any non-ASCII code point (e.g. Arabic script), encode as UTF-16BE hex string <FEFF...>
  // per PDF 1.4 specification Section 3.8.1 (Text Strings) so Arabic characters are never replaced with '?'.
  if (/[^\x20-\x7E]/.test(str)) {
    const hexParts: string[] = ['FEFF'];
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      hexParts.push(code.toString(16).toUpperCase().padStart(4, '0'));
    }
    return `<${hexParts.join('')}>`;
  }
  const escaped = str
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
  return `(${escaped})`;
}

/**
 * Wraps long text lines to fit within a maximum character width.
 */
function wrapTextLines(text: string, maxChars = 76): string[] {
  const result: string[] = [];
  for (const rawLine of text.replace(/\r\n/g, '\n').split('\n')) {
    const line = rawLine.trimEnd();
    if (line.length <= maxChars) {
      result.push(line);
      continue;
    }
    const words = line.split(/\s+/);
    let current = '';
    for (const w of words) {
      if ((current + ' ' + w).trim().length > maxChars) {
        if (current) result.push(current);
        current = w;
      } else {
        current = current ? `${current} ${w}` : w;
      }
    }
    if (current) result.push(current);
  }
  return result;
}

export interface SimplePdfInput {
  title: string;
  slug: string;
  excerpt?: string;
  contentMd: string;
  publishedDateLabel?: string;
  categoryName?: string | null;
}

/**
 * Pure TypeScript PDF 1.4 generator producing a valid `%PDF-1.4` multi-page document
 * with standard xref table and trailer, suitable for direct `.pdf` file downloads
 * without external binary dependencies.
 */
export function buildSimplePdfBuffer(input: SimplePdfInput): Buffer {
  const headerTitle =
    /[^\x20-\x7E]/.test(input.title) && input.slug
      ? `${input.slug} (${input.title})`
      : input.title;

  const allLines: { text: string; size: number; bold?: boolean }[] = [];

  if (input.categoryName || input.publishedDateLabel) {
    const meta = [input.categoryName, input.publishedDateLabel]
      .filter(Boolean)
      .join('  |  ');
    allLines.push({ text: meta, size: 10, bold: true });
    allLines.push({ text: '', size: 10 });
  }

  for (const l of wrapTextLines(headerTitle, 56)) {
    allLines.push({ text: l, size: 18, bold: true });
  }
  allLines.push({ text: '', size: 10 });

  if (input.excerpt && input.excerpt.trim()) {
    for (const l of wrapTextLines(input.excerpt.trim(), 70)) {
      allLines.push({ text: l, size: 11, bold: false });
    }
    allLines.push({ text: '------------------------------------------------------------------------', size: 10 });
    allLines.push({ text: '', size: 10 });
  }

  for (const raw of input.contentMd.replace(/\r\n/g, '\n').split('\n')) {
    const trimmed = raw.trim();
    if (trimmed.startsWith('```')) continue;
    if (trimmed.startsWith('# ')) {
      allLines.push({ text: '', size: 10 });
      for (const l of wrapTextLines(trimmed.slice(2), 62)) {
        allLines.push({ text: l, size: 15, bold: true });
      }
    } else if (trimmed.startsWith('## ')) {
      allLines.push({ text: '', size: 10 });
      for (const l of wrapTextLines(trimmed.slice(3), 64)) {
        allLines.push({ text: l, size: 13, bold: true });
      }
    } else if (trimmed.startsWith('### ')) {
      for (const l of wrapTextLines(trimmed.slice(4), 68)) {
        allLines.push({ text: l, size: 12, bold: true });
      }
    } else {
      const cleaned = trimmed
        .replace(/\*\*([^*]+)\*\*/g, '$1')
        .replace(/\*([^*]+)\*/g, '$1')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');
      for (const l of wrapTextLines(cleaned, 76)) {
        allLines.push({ text: l, size: 11, bold: false });
      }
    }
  }

  // Paginate (approx 42 lines per A4 page)
  const LINES_PER_PAGE = 42;
  const pages: { text: string; size: number; bold?: boolean }[][] = [];
  for (let i = 0; i < allLines.length; i += LINES_PER_PAGE) {
    pages.push(allLines.slice(i, i + LINES_PER_PAGE));
  }
  if (pages.length === 0) {
    pages.push([{ text: headerTitle, size: 16, bold: true }]);
  }

  // Object layout:
  // 1: Catalog
  // 2: Pages
  // 3: Font F1 (Helvetica)
  // 4: Font F2 (Helvetica-Bold)
  // For each page k (0..N-1):
  //   pageObjId = 5 + k*2
  //   contentObjId = 6 + k*2
  const objects: { id: number; body: string }[] = [];
  const pageObjIds: number[] = [];

  pages.forEach((pageLines, idx) => {
    const pageObjId = 5 + idx * 2;
    const contentObjId = 6 + idx * 2;
    pageObjIds.push(pageObjId);

    let y = 780;
    const streamCmds: string[] = ['BT'];
    for (const item of pageLines) {
      const fontKey = item.bold ? '/F2' : '/F1';
      const operand = toPdfStringOperand(item.text);
      streamCmds.push(`${fontKey} ${item.size} Tf`);
      streamCmds.push(`1 0 0 1 54 ${y} Tm ${operand} Tj`);
      y -= Math.max(15, Math.round(item.size * 1.45));
    }
    streamCmds.push('ET');
    const streamData = streamCmds.join('\n');

    objects.push({
      id: pageObjId,
      body: `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${contentObjId} 0 R >>`,
    });
    objects.push({
      id: contentObjId,
      body: `<< /Length ${Buffer.byteLength(streamData, 'utf8')} >>\nstream\n${streamData}\nendstream`,
    });
  });

  const allObjects: { id: number; body: string }[] = [
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    {
      id: 2,
      body: `<< /Type /Pages /Kids [${pageObjIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageObjIds.length} >>`,
    },
    {
      id: 3,
      body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    },
    {
      id: 4,
      body: '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
    },
    ...objects,
  ];

  const chunks: string[] = ['%PDF-1.4\n%\xE2\xE3\xCF\xD3\n'];
  const offsets: number[] = [0]; // object 0 free

  let currentByteOffset = Buffer.byteLength(chunks[0]!, 'binary');

  for (const obj of allObjects) {
    offsets[obj.id] = currentByteOffset;
    const serialized = `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
    chunks.push(serialized);
    currentByteOffset += Buffer.byteLength(serialized, 'binary');
  }

  const xrefOffset = currentByteOffset;
  const totalCount = allObjects.length + 1;
  const xrefLines: string[] = [
    'xref',
    `0 ${totalCount}`,
    '0000000000 65535 f ',
  ];
  for (let i = 1; i < totalCount; i++) {
    const off = String(offsets[i] ?? 0).padStart(10, '0');
    xrefLines.push(`${off} 00000 n `);
  }
  xrefLines.push(
    'trailer',
    `<< /Size ${totalCount} /Root 1 0 R >>`,
    'startxref',
    String(xrefOffset),
    '%%EOF\n'
  );

  chunks.push(xrefLines.join('\n'));
  return Buffer.from(chunks.join(''), 'binary');
}
