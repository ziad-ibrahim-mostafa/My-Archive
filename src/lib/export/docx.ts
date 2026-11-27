import { buildZipBuffer } from './zip';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function hasArabicScript(text: string): boolean {
  return /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/.test(text);
}

export interface ArticleDocxInput {
  title: string;
  excerpt?: string;
  contentMd: string;
  lang: 'ar' | 'en';
  dir: 'auto' | 'rtl' | 'ltr';
  publishedDateLabel?: string;
  categoryName?: string | null;
  tags?: string[];
}

interface InlineRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
}

function parseInlineMarkdown(line: string): InlineRun[] {
  // Normalize links `[label](url)` -> `label (url)` and images `![alt](url)` -> `[Image: alt]`
  const normalized = line
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_m, alt) => `[${alt || 'Image'}]`)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1 ($2)');

  const runs: InlineRun[] = [];
  const tokenRegex = /(\*\*([^*]+)\*\*|`([^`]+)`|\*([^*]+)\*)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(normalized)) !== null) {
    if (match.index > lastIndex) {
      runs.push({ text: normalized.slice(lastIndex, match.index) });
    }
    if (match[2] !== undefined) {
      runs.push({ text: match[2], bold: true });
    } else if (match[3] !== undefined) {
      runs.push({ text: match[3], code: true });
    } else if (match[4] !== undefined) {
      runs.push({ text: match[4], italic: true });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < normalized.length) {
    runs.push({ text: normalized.slice(lastIndex) });
  }

  return runs.length > 0 ? runs : [{ text: normalized }];
}

function renderRunXml(
  run: InlineRun,
  opts: {
    sizeHalfPt?: number;
    colorHex?: string;
    forceBold?: boolean;
    isRtl?: boolean;
  } = {}
): string {
  const size = opts.sizeHalfPt ?? 24; // 12pt default
  const bold = opts.forceBold || run.bold;
  const font = run.code ? 'IBM Plex Mono' : 'IBM Plex Sans Arabic';
  const rPr: string[] = [
    `<w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:cs="${font}"/>`,
    `<w:sz w:val="${size}"/>`,
    `<w:szCs w:val="${size}"/>`,
  ];
  if (bold) {
    rPr.push('<w:b/>', '<w:bCs/>');
  }
  if (run.italic) {
    rPr.push('<w:i/>', '<w:iCs/>');
  }
  if (opts.colorHex) {
    rPr.push(`<w:color w:val="${opts.colorHex}"/>`);
  }
  if (run.code) {
    rPr.push('<w:shd w:val="clear" w:color="auto" w:fill="F3F1EC"/>');
  }
  if (opts.isRtl && !run.code) {
    rPr.push('<w:rtl/>');
  }

  return `<w:r><w:rPr>${rPr.join('')}</w:rPr><w:t xml:space="preserve">${escapeXml(
    run.text
  )}</w:t></w:r>`;
}

function renderParagraphXml(
  runs: InlineRun[],
  opts: {
    isRtl: boolean;
    sizeHalfPt?: number;
    colorHex?: string;
    forceBold?: boolean;
    spacingBefore?: number;
    spacingAfter?: number;
    borderBottom?: boolean;
    borderSideQuote?: boolean;
    shadedCodeBlock?: boolean;
  }
): string {
  const pPr: string[] = [];
  if (opts.isRtl && !opts.shadedCodeBlock) {
    pPr.push('<w:bidi/>');
    pPr.push('<w:jc w:val="both"/>');
  } else {
    pPr.push('<w:jc w:val="left"/>');
  }

  const before = opts.spacingBefore ?? 100;
  const after = opts.spacingAfter ?? 160;
  pPr.push(`<w:spacing w:before="${before}" w:after="${after}" w:line="320" w:lineRule="auto"/>`);

  if (opts.borderBottom) {
    pPr.push(
      '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="6" w:color="E4E1DA"/></w:pBdr>'
    );
  } else if (opts.borderSideQuote) {
    const side = opts.isRtl ? 'right' : 'left';
    pPr.push(
      `<w:pBdr><w:${side} w:val="single" w:sz="18" w:space="12" w:color="9C3D1C"/></w:pBdr>`
    );
    pPr.push('<w:ind w:left="360" w:right="360"/>');
  } else if (opts.shadedCodeBlock) {
    pPr.push('<w:shd w:val="clear" w:color="auto" w:fill="F3F1EC"/>');
    pPr.push('<w:ind w:left="240" w:right="240"/>');
  }

  const runsXml = runs
    .map((r) =>
      renderRunXml(r, {
        sizeHalfPt: opts.sizeHalfPt,
        colorHex: opts.colorHex,
        forceBold: opts.forceBold,
        isRtl: opts.isRtl && !opts.shadedCodeBlock,
      })
    )
    .join('');

  return `<w:p><w:pPr>${pPr.join('')}</w:pPr>${runsXml}</w:p>`;
}

/**
 * Generates a valid Microsoft Word `.docx` OpenXML package buffer from an article.
 * Preserves Arabic RTL (`<w:bidi/>`) vs English LTR paragraph direction, headings,
 * blockquotes, lists, and LTR code blocks.
 */
export function buildArticleDocxBuffer(input: ArticleDocxInput): Buffer {
  const defaultRtl =
    input.dir === 'rtl' ||
    (input.dir === 'auto' &&
      (input.lang === 'ar' || hasArabicScript(input.title)));

  const paragraphs: string[] = [];

  // 1. Category & Date metadata header
  const metaParts: string[] = [];
  if (input.categoryName) metaParts.push(input.categoryName);
  if (input.publishedDateLabel) metaParts.push(input.publishedDateLabel);
  if (metaParts.length > 0) {
    paragraphs.push(
      renderParagraphXml([{ text: metaParts.join('  ·  ') }], {
        isRtl: defaultRtl,
        sizeHalfPt: 20,
        colorHex: '9C3D1C',
        forceBold: true,
        spacingBefore: 0,
        spacingAfter: 120,
      })
    );
  }

  // 2. Article Title
  paragraphs.push(
    renderParagraphXml([{ text: input.title }], {
      isRtl: defaultRtl,
      sizeHalfPt: 44, // 22pt
      forceBold: true,
      spacingBefore: 40,
      spacingAfter: 180,
    })
  );

  // 3. Excerpt / Standfirst
  if (input.excerpt && input.excerpt.trim().length > 0) {
    paragraphs.push(
      renderParagraphXml([{ text: input.excerpt.trim() }], {
        isRtl: defaultRtl,
        sizeHalfPt: 26, // 13pt
        colorHex: '6B6760',
        spacingBefore: 0,
        spacingAfter: 240,
        borderBottom: true,
      })
    );
  }

  // 4. Parse Markdown body line-by-line
  const lines = input.contentMd.replace(/\r\n/g, '\n').split('\n');
  let inCodeFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();

    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }

    if (inCodeFence) {
      paragraphs.push(
        renderParagraphXml([{ text: rawLine, code: true }], {
          isRtl: false,
          sizeHalfPt: 20,
          spacingBefore: 20,
          spacingAfter: 20,
          shadedCodeBlock: true,
        })
      );
      continue;
    }

    if (trimmed.length === 0) {
      continue;
    }

    const lineRtl =
      input.dir === 'rtl'
        ? true
        : input.dir === 'ltr'
          ? false
          : hasArabicScript(trimmed) || defaultRtl;

    if (trimmed.startsWith('# ')) {
      paragraphs.push(
        renderParagraphXml(parseInlineMarkdown(trimmed.slice(2)), {
          isRtl: lineRtl,
          sizeHalfPt: 36,
          forceBold: true,
          spacingBefore: 320,
          spacingAfter: 140,
          borderBottom: true,
        })
      );
    } else if (trimmed.startsWith('## ')) {
      paragraphs.push(
        renderParagraphXml(parseInlineMarkdown(trimmed.slice(3)), {
          isRtl: lineRtl,
          sizeHalfPt: 32,
          forceBold: true,
          spacingBefore: 280,
          spacingAfter: 120,
          borderBottom: true,
        })
      );
    } else if (trimmed.startsWith('### ')) {
      paragraphs.push(
        renderParagraphXml(parseInlineMarkdown(trimmed.slice(4)), {
          isRtl: lineRtl,
          sizeHalfPt: 27,
          forceBold: true,
          spacingBefore: 220,
          spacingAfter: 100,
        })
      );
    } else if (trimmed.startsWith('> ')) {
      paragraphs.push(
        renderParagraphXml(parseInlineMarkdown(trimmed.slice(2)), {
          isRtl: lineRtl,
          sizeHalfPt: 24,
          colorHex: '6B6760',
          borderSideQuote: true,
        })
      );
    } else if (/^-\s+\[([ xX])\]\s+/.test(trimmed)) {
      const checked = /^-\s+\[[xX]\]/.test(trimmed);
      const text = trimmed.replace(/^-\s+\[[ xX]\]\s+/, '');
      paragraphs.push(
        renderParagraphXml(
          [{ text: checked ? '☑ ' : '☐ ' }, ...parseInlineMarkdown(text)],
          {
            isRtl: lineRtl,
            sizeHalfPt: 24,
            spacingBefore: 60,
            spacingAfter: 80,
          }
        )
      );
    } else if (/^[-*]\s+/.test(trimmed)) {
      const text = trimmed.replace(/^[-*]\s+/, '');
      paragraphs.push(
        renderParagraphXml([{ text: '• ' }, ...parseInlineMarkdown(text)], {
          isRtl: lineRtl,
          sizeHalfPt: 24,
          spacingBefore: 60,
          spacingAfter: 80,
        })
      );
    } else if (/^\d+\.\s+/.test(trimmed)) {
      paragraphs.push(
        renderParagraphXml(parseInlineMarkdown(trimmed), {
          isRtl: lineRtl,
          sizeHalfPt: 24,
          spacingBefore: 60,
          spacingAfter: 80,
        })
      );
    } else if (trimmed.startsWith('|') && trimmed.endsWith('|')) {
      // Skip Markdown table separator lines like `| --- | --- |`
      if (/^\|[\s\-:|]+\|$/.test(trimmed)) continue;
      const cells = trimmed
        .slice(1, -1)
        .split('|')
        .map((c) => c.trim())
        .join('   |   ');
      paragraphs.push(
        renderParagraphXml(parseInlineMarkdown(cells), {
          isRtl: lineRtl,
          sizeHalfPt: 22,
          spacingBefore: 40,
          spacingAfter: 60,
          shadedCodeBlock: false,
        })
      );
    } else {
      paragraphs.push(
        renderParagraphXml(parseInlineMarkdown(trimmed), {
          isRtl: lineRtl,
          sizeHalfPt: 24,
        })
      );
    }
  }

  // 5. Tags footer if present
  if (input.tags && input.tags.length > 0) {
    paragraphs.push(
      renderParagraphXml(
        [{ text: input.tags.map((t) => `#${t}`).join('   ') }],
        {
          isRtl: defaultRtl,
          sizeHalfPt: 20,
          colorHex: '6B6760',
          spacingBefore: 240,
          spacingAfter: 80,
        }
      )
    );
  }

  const contentTypesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

  const relsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

  const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    ${paragraphs.join('\n    ')}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>
      ${defaultRtl ? '<w:bidi/>' : ''}
    </w:sectPr>
  </w:body>
</w:document>`;

  return buildZipBuffer([
    { path: '[Content_Types].xml', data: contentTypesXml },
    { path: '_rels/.rels', data: relsXml },
    { path: 'word/document.xml', data: documentXml },
  ]);
}
