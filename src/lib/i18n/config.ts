export const LOCALES = ['ar', 'en'] as const;
export type AppLocale = (typeof LOCALES)[number];

export const DEFAULT_LOCALE: AppLocale = 'ar';
export const LOCALE_COOKIE_NAME = 'locale';

export function isValidLocale(value: unknown): value is AppLocale {
  return value === 'ar' || value === 'en';
}

export function getLocaleDirection(locale: AppLocale): 'rtl' | 'ltr' {
  return locale === 'ar' ? 'rtl' : 'ltr';
}

/**
 * Fixed Intl locale tags enforcing Gregorian calendar and Western numerals (0-9)
 * across both Arabic and English interface modes.
 */
export function getIntlLocaleTag(locale: AppLocale): string {
  return locale === 'ar'
    ? 'ar-u-ca-gregory-nu-latn'
    : 'en-GB-u-ca-gregory-nu-latn';
}

/**
 * Formats a timestamp (epoch ms or Date) into the canonical date format:
 * - English: "24 Nov 2026"
 * - Arabic:  "24 نوفمبر 2026" (using Western digits 0-9)
 */
export function formatAppDate(
  dateOrMs: number | Date,
  locale: AppLocale
): string {
  const date = typeof dateOrMs === 'number' ? new Date(dateOrMs) : dateOrMs;
  return new Intl.DateTimeFormat(getIntlLocaleTag(locale), {
    day: 'numeric',
    month: locale === 'ar' ? 'long' : 'short',
    year: 'numeric',
    numberingSystem: 'latn',
    timeZone: 'UTC',
  }).format(date);
}

/**
 * Formats an integer or decimal using Western numerals (0-9) in both locales.
 */
export function formatAppNumber(value: number, locale: AppLocale): string {
  return new Intl.NumberFormat(getIntlLocaleTag(locale), {
    numberingSystem: 'latn',
  }).format(value);
}

/**
 * Grammatically accurate bilingual reading-time formatter (Western numerals 0-9):
 * - Arabic: "قراءة دقيقة واحدة" (1), "قراءة دقيقتين" (2), "قراءة 3–10 دقائق", "قراءة 11+ دقيقة"
 * - English: "1 min read"
 */
export function formatReadTimeLabel(minutes: number, locale: AppLocale): string {
  const m = Math.max(1, Math.round(minutes));
  const num = formatAppNumber(m, locale);
  if (locale === 'ar') {
    if (m === 1) return 'قراءة دقيقة واحدة';
    if (m === 2) return 'قراءة دقيقتين';
    const mod100 = m % 100;
    if (mod100 >= 3 && mod100 <= 10) return `قراءة ${num} دقائق`;
    return `قراءة ${num} دقيقة`;
  }
  return `${num} min read`;
}

/**
 * Grammatically accurate bilingual article count formatter (Western numerals 0-9):
 * - Arabic: "0 مقالات", "مقال واحد" (1), "مقالان" (2), "3–10 مقالات", "11+ مقالًا"
 * - English: "1 article", "5 articles"
 */
export function formatArticlesCountLabel(
  count: number,
  locale: AppLocale
): string {
  const c = Math.max(0, Math.round(count));
  const num = formatAppNumber(c, locale);
  if (locale === 'ar') {
    if (c === 0) return '0 مقالات';
    if (c === 1) return 'مقال واحد';
    if (c === 2) return 'مقالان';
    const mod100 = c % 100;
    if (mod100 >= 3 && mod100 <= 10) return `${num} مقالات`;
    return `${num} مقالًا`;
  }
  return c === 1 ? '1 article' : `${num} articles`;
}

/**
 * Grammatically accurate bilingual search results count formatter (Western numerals 0-9):
 * - Arabic: "0 نتائج", "نتيجة واحدة" (1), "نتيجتان" (2), "3–10 نتائج", "11+ نتيجة"
 * - English: "1 result", "33 results"
 */
export function formatResultsCountLabel(
  count: number,
  locale: AppLocale
): string {
  const c = Math.max(0, Math.round(count));
  const num = formatAppNumber(c, locale);
  if (locale === 'ar') {
    if (c === 0) return '0 نتائج';
    if (c === 1) return 'نتيجة واحدة';
    if (c === 2) return 'نتيجتان';
    const mod100 = c % 100;
    if (mod100 >= 3 && mod100 <= 10) return `${num} نتائج`;
    return `${num} نتيجة`;
  }
  return c === 1 ? '1 result' : `${num} results`;
}
