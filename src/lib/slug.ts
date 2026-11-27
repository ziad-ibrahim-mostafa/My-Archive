import crypto from 'node:crypto';
import type { Database as SqliteDatabase } from 'better-sqlite3';

const ARABIC_DIACRITICS_RE = /[\u064B-\u065F\u0670\u0640]/g;
const ARABIC_SCRIPT_RE = /[\u0600-\u06FF]/;

const ARABIC_DIGIT_MAP: Record<string, string> = {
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

/**
 * Rule-based readable transliteration map (Architecture v2 §5.1).
 */
const ARABIC_CHAR_MAP: Record<string, string> = {
  ا: 'a',
  أ: 'a',
  إ: 'i',
  آ: 'a',
  ٱ: 'a',
  ب: 'b',
  ت: 't',
  ث: 'th',
  ج: 'j',
  ح: 'h',
  خ: 'kh',
  د: 'd',
  ذ: 'dh',
  ر: 'r',
  ز: 'z',
  س: 's',
  ش: 'sh',
  ص: 's',
  ض: 'd',
  ط: 't',
  ظ: 'z',
  ع: 'a',
  غ: 'gh',
  ف: 'f',
  ق: 'q',
  ك: 'k',
  ل: 'l',
  م: 'm',
  ن: 'n',
  ه: 'h',
  ة: 'a',
  و: 'w',
  ي: 'y',
  ى: 'a',
  ء: '',
  ؤ: 'w',
  ئ: 'y',
};

const BASE32_LOWER = '23456789abcdefghjkmnpqrstuvwxyz';

export function generateShortSlugId(length = 8): string {
  const bytes = crypto.randomBytes(length);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += BASE32_LOWER.charAt((bytes[i] ?? 0) % BASE32_LOWER.length);
  }
  return out;
}

function transliterateWord(word: string): string {
  let w = word.replace(ARABIC_DIACRITICS_RE, '');

  // Convert Arabic-Indic and Persian digits
  w = w.replace(/[٠-٩۰-۹]/g, (d) => ARABIC_DIGIT_MAP[d] ?? d);

  if (!ARABIC_SCRIPT_RE.test(w)) {
    return w.toLowerCase();
  }

  // Handle leading definite article "ال" -> "al-"
  let prefix = '';
  if (w.startsWith('ال') && w.length > 3) {
    prefix = 'al-';
    w = w.slice(2);
  } else if (
    (w.startsWith('وال') ||
      w.startsWith('بال') ||
      w.startsWith('كال') ||
      w.startsWith('فال')) &&
    w.length > 4
  ) {
    const firstChar = ARABIC_CHAR_MAP[w[0] ?? ''] ?? '';
    prefix = `${firstChar}al-`;
    w = w.slice(3);
  } else if (w.startsWith('لل') && w.length > 3) {
    prefix = 'lil-';
    w = w.slice(2);
  }

  // Common short Arabic prepositions/conjunctions for better readability
  if (w === 'في') return `${prefix}fi`;
  if (w === 'من') return `${prefix}min`;
  if (w === 'عن') return `${prefix}an`;
  if (w === 'على') return `${prefix}ala`;
  if (w === 'إلى' || w === 'الى') return `${prefix}ila`;
  if (w === 'مع') return `${prefix}maa`;

  let out = '';
  for (let i = 0; i < w.length; i++) {
    const ch = w[i]!;
    if (ARABIC_CHAR_MAP[ch] !== undefined) {
      // Medial/final ي or و acts more often as vowel i/u when preceded by a consonant
      if (ch === 'ي' && i > 0) {
        out += 'i';
      } else if (ch === 'و' && i > 0) {
        out += 'u';
      } else {
        out += ARABIC_CHAR_MAP[ch];
      }
    } else {
      out += ch.toLowerCase();
    }
  }

  return `${prefix}${out}`;
}

/**
 * Validates whether a manually provided custom slug meets the strict ASCII-only schema rules.
 */
export function isValidAsciiSlug(slug: string): boolean {
  if (slug.length < 1 || slug.length > 80) return false;
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug);
}

export interface SlugGenerationResult {
  slug: string;
  usedFallback: boolean;
}

/**
 * Generates a readable ASCII slug from an Arabic, English, or mixed title,
 * applying the Phase 2 v2 §5.1 vowel quality check and falling back to `{prefix}-{8charId}`
 * when consonant-heavy Arabic transliteration produces poor readability.
 */
export function generateAsciiSlugCandidate(
  title: string,
  options: { categorySlug?: string | null; fallbackId?: string } = {}
): SlugGenerationResult {
  const normalizedTitle = title
    .normalize('NFKC')
    .replace(ARABIC_DIACRITICS_RE, '')
    .trim();

  const hasArabic = ARABIC_SCRIPT_RE.test(normalizedTitle);

  const rawWords = normalizedTitle
    .split(/[\s/_.,:;!?()[\]{}"'`~@#$%^&*+=|\\<>،؛؟]+/)
    .filter(Boolean);

  const transliteratedWords = rawWords
    .map(transliterateWord)
    .join('-')
    .split('-')
    .map((part) => part.replace(/[^a-z0-9]/g, ''))
    .filter(Boolean)
    .slice(0, 6);

  let candidate = transliteratedWords.join('-').slice(0, 60).replace(/-+$/g, '');

  // Quality check (Architecture v2 §5.1):
  // Reject if shorter than 3 chars, empty, or if > 40% of words lack vowels or contain 3+ consecutive consonant clusters from unvocalized Arabic
  const words = candidate.split('-').filter(Boolean);
  const vowellessCount = words.filter(
    (w) =>
      !/[aeiouy0-9]/.test(w) ||
      (hasArabic && /[bcdfghjklmnpqrstvwxz]{3,}/.test(w))
  ).length;
  const vowellessRatio = words.length > 0 ? vowellessCount / words.length : 1;

  if (
    candidate.length < 3 ||
    words.length === 0 ||
    (hasArabic && vowellessRatio > 0.4)
  ) {
    const prefix =
      options.categorySlug && isValidAsciiSlug(options.categorySlug)
        ? options.categorySlug.slice(0, 24)
        : 'a';
    const shortId = options.fallbackId ?? generateShortSlugId(8);
    candidate = `${prefix}-${shortId}`;
    return {
      slug: candidate,
      usedFallback: true,
    };
  }

  return {
    slug: candidate,
    usedFallback: false,
  };
}

/**
 * Ensures the slug is globally unique across all current and historical slugs in `article_slugs`
 * (excluding the current draft's own slug when updating an unpublished draft).
 */
export function ensureUniqueArticleSlug(
  sqlite: SqliteDatabase,
  baseSlug: string,
  excludeUnpublishedArticleId?: string
): string {
  const cleanBase = baseSlug
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 72);

  const root = cleanBase.length >= 1 ? cleanBase : `a-${generateShortSlugId(8)}`;

  for (let suffix = 1; suffix <= 500; suffix++) {
    const candidate = suffix === 1 ? root : `${root}-${suffix}`;
    const existing = sqlite
      .prepare('SELECT article_id, is_current FROM article_slugs WHERE slug = ?')
      .get(candidate) as
      | { article_id: string; is_current: number }
      | undefined;

    if (!existing) {
      return candidate;
    }

    if (
      excludeUnpublishedArticleId &&
      existing.article_id === excludeUnpublishedArticleId
    ) {
      return candidate;
    }
  }

  return `${root}-${generateShortSlugId(6)}`;
}
