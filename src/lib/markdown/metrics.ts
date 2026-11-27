import crypto from 'node:crypto';

const ARABIC_CHAR_RE = /[\u0600-\u06FF]/;
const LATIN_CHAR_RE = /[A-Za-z]/;

export interface ContentMetrics {
  wordCount: number;
  readingTimeMin: number;
  detectedLang: 'ar' | 'en';
  contentHash: string;
}

/**
 * Computes word count, estimated reading time (180 WPM for Arabic, 220 WPM for English/Latin),
 * primary script detection, and SHA-256 content hash for deduplicating revision snapshots.
 */
export function computeContentMetrics(
  title: string,
  excerpt: string,
  contentMd: string
): ContentMetrics {
  const plainText = contentMd
    .replace(/```[\s\S]*?```/g, (block) => block.replace(/```\w*\n?/g, ' '))
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#>*_`~|-]+/g, ' ')
    .trim();

  const words = plainText.split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  let arabicWords = 0;
  let latinWords = 0;
  for (const w of words) {
    if (ARABIC_CHAR_RE.test(w)) {
      arabicWords++;
    } else if (LATIN_CHAR_RE.test(w)) {
      latinWords++;
    }
  }

  const minutesFloat = arabicWords / 180 + latinWords / 220 + (wordCount - arabicWords - latinWords) / 200;
  const readingTimeMin = Math.max(1, Math.ceil(minutesFloat));

  const combinedSample = `${title} ${excerpt} ${plainText}`;
  let arChars = 0;
  let enChars = 0;
  for (const ch of combinedSample) {
    if (ARABIC_CHAR_RE.test(ch)) arChars++;
    else if (LATIN_CHAR_RE.test(ch)) enChars++;
  }
  const detectedLang: 'ar' | 'en' = arChars >= enChars ? 'ar' : 'en';

  const contentHash = crypto
    .createHash('sha256')
    .update(`${title}\n---\n${excerpt}\n---\n${contentMd}`, 'utf8')
    .digest('hex');

  return {
    wordCount,
    readingTimeMin,
    detectedLang,
    contentHash,
  };
}

/**
 * Extracts inline canonical media IDs referenced as `./media/<id>.<ext>` in Markdown.
 * Rebuilt transactionally into `article_media` (`usage = 'inline'`) on every save.
 */
export function extractInlineMediaIds(contentMd: string): string[] {
  const ids = new Set<string>();
  const regex = /\.\/media\/([0-9A-Z]{26})\.[a-z0-9]+/gi;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(contentMd)) !== null) {
    if (match[1]) {
      ids.add(match[1].toUpperCase());
    }
  }
  return Array.from(ids);
}
