const ARABIC_DIACRITICS_TATWEEL_RE = /[\u064B-\u065F\u0670\u0640]/g;
const ARABIC_WORD_RE = /^[\u0600-\u06FF]+$/;

const DIGIT_MAP: Record<string, string> = {
  '٠': '0',
  '١': '1',
  '٢': '2',
  '٣': '3',
  '٤': '4',
  '٥': '5',
  '٦': '6',
  '٧': '7',
  '٨': '8',
  '٩': '9',
  '۰': '0',
  '۱': '1',
  '۲': '2',
  '۳': '3',
  '۴': '4',
  '۵': '5',
  '۶': '6',
  '۷': '7',
  '۸': '8',
  '۹': '9',
};

const ARABIC_CLITIC_PREFIXES = ['وال', 'بال', 'كال', 'فال', 'ال', 'لل'];

export interface NormalizeOptions {
  forIndexing?: boolean;
  stripClitics?: boolean;
  hamzaMode?: 'strip' | 'carrier';
}

/**
 * Deterministic bilingual Arabic + English + technical identifier normalizer (Phase 4 §2).
 * Applied both at index time (with clitic & camelCase expansion) and query time.
 */
export function normalizeSearchTokens(
  rawText: string,
  options: NormalizeOptions = {}
): string[] {
  const forIndexing = options.forIndexing ?? true;
  const stripClitics = options.stripClitics ?? true;
  const hamzaMode = options.hamzaMode ?? 'strip';

  // 1. Strip markdown image/link wrappers while keeping alt/link labels
  let text = rawText
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, ' $1 ')
    .normalize('NFKC');

  // 2. Expand camelCase before lowercasing when indexing (e.g. useEffect -> useEffect use Effect)
  if (forIndexing) {
    text = text.replace(/\b([a-z0-9]+(?:[A-Z][a-z0-9]+)+)\b/g, (match) => {
      const split = match.replace(/([a-z0-9])([A-Z])/g, '$1 $2');
      return `${match} ${split}`;
    });
  }

  text = text.toLowerCase();

  // 3. Technical aliases (before punctuation stripping)
  text = text
    .replace(/\bc\+\+(?=\s|$|[.,;:!?()[\]{}"'`،؛؟/-])/g, 'cpp')
    .replace(/\bc#(?=\s|$|[.,;:!?()[\]{}"'`،؛؟/-])/g, 'csharp')
    .replace(
      /(^|[\s([{"'`،؛؟-])\.net(?=\s|$|[.,;:!?()[\]{}"'`،؛؟/-])/g,
      '$1dotnet'
    )
    .replace(/\bnode\.js\b/g, 'nodejs')
    .replace(/\bnext\.js\b/g, 'nextjs');

  // 4. Strip Arabic diacritics and tatweel
  text = text.replace(ARABIC_DIACRITICS_TATWEEL_RE, '');

  // 5. Normalize Alef, Teh Marbuta, Alef Maksura
  text = text
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ة/g, 'ه')
    .replace(/ى/g, 'ي');

  // 6. Normalize Hamza carriers
  if (hamzaMode === 'strip') {
    text = text.replace(/[ؤئء]/g, '');
  } else {
    text = text.replace(/ؤ/g, 'و').replace(/ئ/g, 'ي').replace(/ء/g, '');
  }

  // 7. Normalize Arabic-Indic & Persian digits to ASCII 0-9
  text = text.replace(/[٠-٩۰-۹]/g, (d) => DIGIT_MAP[d] ?? d);

  // 8. Tokenize and handle Arabic definite-article clitics (ال, وال, بال, كال, فال, لل)
  const rawTokens = text
    .split(/[\s/_.,:;!?()[\]{}"'`~@#$%^&*+=|\\<>،؛؟-]+/)
    .filter(Boolean);

  const outputTokens: string[] = [];
  for (const token of rawTokens) {
    outputTokens.push(token);

    if (stripClitics && ARABIC_WORD_RE.test(token)) {
      for (const prefix of ARABIC_CLITIC_PREFIXES) {
        if (token.startsWith(prefix) && token.length - prefix.length >= 3) {
          const stripped = token.slice(prefix.length);
          if (forIndexing) {
            outputTokens.push(stripped);
          } else {
            // At query time, replace the prefixed token with its stripped base form
            outputTokens[outputTokens.length - 1] = stripped;
          }
          break;
        }
      }
    }
  }

  return outputTokens;
}

export function normalizeSearchText(
  rawText: string,
  options: NormalizeOptions = {}
): string {
  return normalizeSearchTokens(rawText, options).join(' ');
}
