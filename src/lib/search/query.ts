import type { Database as SqliteDatabase } from 'better-sqlite3';
import { getDbForContext } from '@/lib/auth/guards';
import { listableSqlPredicate } from '@/lib/auth/policy';
import type { ViewerContext } from '@/lib/auth/session';
import {
  normalizeSearchText,
  normalizeSearchTokens,
} from '@/lib/search/normalize';
import { getSearchHamzaMode } from '@/lib/services/articles';
import type { ArticleSummaryCard, CategoryWithCount } from '@/lib/services/reading';

export type SearchSortOption = 'relevance' | 'newest' | 'oldest' | 'updated';

export interface SearchQueryInput {
  q?: string;
  category?: string;
  tags?: string[];
  from?: string;
  to?: string;
  sort?: SearchSortOption;
  page?: number;
  pageSize?: number;
}

export interface HighlightSegment {
  text: string;
  match: boolean;
}

export interface SearchResultItem extends ArticleSummaryCard {
  rank: number | null;
  titleSegments: HighlightSegment[];
  titleHtml: string;
  snippetSegments: HighlightSegment[];
  snippetHtml: string;
}

export interface SearchResponse {
  items: SearchResultItem[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
  effectiveSort: SearchSortOption;
  query: string;
  appliedFilters: {
    category: string | null;
    tags: string[];
    from: string | null;
    to: string | null;
    sort: SearchSortOption;
  };
}

export interface TagWithCount {
  id: string;
  slug: string;
  name: string;
  article_count: number;
}

export interface CategoryPageData {
  category: {
    id: string;
    slug: string;
    name_ar: string;
    name_en: string;
    description_ar: string;
    description_en: string;
  };
  search: SearchResponse;
}

export interface TagPageData {
  tag: {
    id: string;
    slug: string;
    name: string;
  };
  search: SearchResponse;
}

function sanitizeFtsLiteral(token: string): string {
  return token.replace(/["*^():\\]/g, '').trim();
}

/**
 * Converts untrusted user search input into an injection-proof FTS5 MATCH string.
 * Quoted phrases stay phrases; unquoted terms become quoted prefix literals joined by implicit AND.
 * Operators like NEAR, OR, NOT, -, *, () cannot cause syntax errors.
 */
export function buildFtsMatchQuery(
  rawQuery: string,
  hamzaMode: 'strip' | 'carrier' = 'strip'
): {
  ftsQuery: string | null;
  hasRawInput: boolean;
  highlightTerms: string[];
} {
  const trimmed = rawQuery.trim();
  if (!trimmed) {
    return { ftsQuery: null, hasRawInput: false, highlightTerms: [] };
  }

  const clauses: string[] = [];
  const highlightSet = new Set<string>();

  // Extract balanced "..." phrases first; any unmatched trailing quote is ignored cleanly
  const remainderParts: string[] = [];
  let lastIndex = 0;
  const phraseRe = /"([^"]+)"/g;
  let match: RegExpExecArray | null;

  while ((match = phraseRe.exec(trimmed)) !== null) {
    if (match.index > lastIndex) {
      remainderParts.push(trimmed.slice(lastIndex, match.index));
    }
    const phraseRaw = match[1] ?? '';
    const unstrippedTokens = normalizeSearchTokens(phraseRaw, {
      forIndexing: false,
      stripClitics: false,
      hamzaMode,
    })
      .map(sanitizeFtsLiteral)
      .filter(Boolean);

    const strippedTokens = normalizeSearchTokens(phraseRaw, {
      forIndexing: false,
      stripClitics: true,
      hamzaMode,
    })
      .map(sanitizeFtsLiteral)
      .filter(Boolean);

    if (unstrippedTokens.length > 0 || strippedTokens.length > 0) {
      const rawJoined = unstrippedTokens.join(' ');
      const strippedJoined = strippedTokens.join(' ');

      for (const tok of unstrippedTokens) highlightSet.add(tok);
      for (const tok of strippedTokens) highlightSet.add(tok);

      if (rawJoined && strippedJoined && rawJoined !== strippedJoined) {
        clauses.push(`("${rawJoined}" OR "${strippedJoined}")`);
      } else {
        const single = rawJoined || strippedJoined;
        if (single) clauses.push(`"${single}"`);
      }
    }

    lastIndex = phraseRe.lastIndex;
  }

  if (lastIndex < trimmed.length) {
    remainderParts.push(trimmed.slice(lastIndex));
  }

  const unquotedText = remainderParts.join(' ');
  const unquotedTokens = normalizeSearchTokens(unquotedText, {
    forIndexing: false,
    stripClitics: true,
    hamzaMode,
  });

  for (const rawTok of unquotedTokens) {
    const safeTok = sanitizeFtsLiteral(rawTok);
    if (!safeTok) continue;
    highlightSet.add(safeTok);
    clauses.push(`"${safeTok}"*`);
  }

  return {
    ftsQuery: clauses.length > 0 ? clauses.join(' ') : null,
    hasRawInput: true,
    highlightTerms: Array.from(highlightSet),
  };
}

export function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function segmentsToSafeHtml(segments: HighlightSegment[]): string {
  return segments
    .map((seg) =>
      seg.match ? `<mark>${escapeHtml(seg.text)}</mark>` : escapeHtml(seg.text)
    )
    .join('');
}

function stripMarkdownLightly(md: string): string {
  return md
    .replace(/```[a-zA-Z0-9_-]*\s*\n?/g, ' ')
    .replace(/```/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, ' $1 ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, ' $1 ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^\s*[-*+]\s+\[[ xX]\]\s+/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '')
    .replace(/[`*_~]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function wordMatchesHighlightTerms(
  word: string,
  terms: string[],
  hamzaMode: 'strip' | 'carrier'
): boolean {
  if (terms.length === 0) return false;
  const wordTokens = normalizeSearchTokens(word, {
    forIndexing: true,
    stripClitics: true,
    hamzaMode,
  });
  for (const wt of wordTokens) {
    for (const term of terms) {
      if (wt.startsWith(term)) {
        return true;
      }
    }
  }
  return false;
}

function highlightWordArray(
  words: string[],
  terms: string[],
  hamzaMode: 'strip' | 'carrier'
): { segments: HighlightSegment[]; matchedCount: number } {
  const segments: HighlightSegment[] = [];
  let matchedCount = 0;

  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const isMatch = wordMatchesHighlightTerms(w, terms, hamzaMode);
    if (isMatch) matchedCount++;

    const last = segments[segments.length - 1];
    if (last && last.match === isMatch) {
      last.text += ` ${w}`;
    } else {
      if (segments.length > 0) {
        if (!last?.match && !isMatch) {
          last!.text += ` ${w}`;
        } else {
          segments.push({ text: ' ', match: false });
          segments.push({ text: w, match: isMatch });
        }
      } else {
        segments.push({ text: w, match: isMatch });
      }
    }
  }

  return { segments, matchedCount };
}

export function buildTitleHighlight(
  title: string,
  terms: string[],
  hamzaMode: 'strip' | 'carrier'
): HighlightSegment[] {
  if (!title) return [];
  if (terms.length === 0) return [{ text: title, match: false }];

  const parts = title.split(/(\s+)/);
  const segments: HighlightSegment[] = [];

  for (const part of parts) {
    if (!part) continue;
    if (/^\s+$/.test(part)) {
      const prev = segments[segments.length - 1];
      if (prev && !prev.match) {
        prev.text += part;
      } else {
        segments.push({ text: part, match: false });
      }
      continue;
    }

    const isMatch = wordMatchesHighlightTerms(part, terms, hamzaMode);
    const prev = segments[segments.length - 1];
    if (prev && prev.match === isMatch) {
      prev.text += part;
    } else {
      segments.push({ text: part, match: isMatch });
    }
  }

  return segments;
}

export function buildSnippetHighlight(
  excerpt: string,
  contentMd: string,
  terms: string[],
  hamzaMode: 'strip' | 'carrier'
): HighlightSegment[] {
  const cleanExcerpt = excerpt.trim();
  const cleanBody = stripMarkdownLightly(contentMd);

  const excerptWords = cleanExcerpt ? cleanExcerpt.split(/\s+/).filter(Boolean) : [];
  const bodyWords = cleanBody ? cleanBody.split(/\s+/).filter(Boolean) : [];

  if (terms.length > 0) {
    // Prefer excerpt if any term matches there
    if (excerptWords.length > 0) {
      const exMatchIdx = excerptWords.findIndex((w) =>
        wordMatchesHighlightTerms(w, terms, hamzaMode)
      );
      if (exMatchIdx !== -1) {
        const start = Math.max(0, exMatchIdx - 8);
        const sliced = extractWindowWords(excerptWords, start, 220);
        const { segments } = highlightWordArray(sliced.words, terms, hamzaMode);
        return addEllipsisSegments(segments, sliced.hasPrefix, sliced.hasSuffix);
      }
    }

    // Otherwise locate first matching window in stripped body
    if (bodyWords.length > 0) {
      const bodyMatchIdx = bodyWords.findIndex((w) =>
        wordMatchesHighlightTerms(w, terms, hamzaMode)
      );
      if (bodyMatchIdx !== -1) {
        const start = Math.max(0, bodyMatchIdx - 10);
        const sliced = extractWindowWords(bodyWords, start, 220);
        const { segments } = highlightWordArray(sliced.words, terms, hamzaMode);
        return addEllipsisSegments(segments, sliced.hasPrefix, sliced.hasSuffix);
      }
    }
  }

  // Fallback: leading excerpt or body characters (no match or tag/category-only match)
  const fallbackWords = excerptWords.length > 0 ? excerptWords : bodyWords;
  if (fallbackWords.length === 0) return [];
  const sliced = extractWindowWords(fallbackWords, 0, 200);
  const { segments } = highlightWordArray(sliced.words, terms, hamzaMode);
  return addEllipsisSegments(segments, false, sliced.hasSuffix);
}

function extractWindowWords(
  words: string[],
  startIdx: number,
  maxChars: number
): { words: string[]; hasPrefix: boolean; hasSuffix: boolean } {
  const result: string[] = [];
  let charCount = 0;

  for (let i = startIdx; i < words.length && result.length < 38; i++) {
    const w = words[i]!;
    if (result.length > 0 && charCount + w.length + 1 > maxChars) {
      return {
        words: result,
        hasPrefix: startIdx > 0,
        hasSuffix: true,
      };
    }
    result.push(w);
    charCount += w.length + (result.length > 1 ? 1 : 0);
  }

  return {
    words: result,
    hasPrefix: startIdx > 0,
    hasSuffix: startIdx + result.length < words.length,
  };
}

function addEllipsisSegments(
  segments: HighlightSegment[],
  hasPrefix: boolean,
  hasSuffix: boolean
): HighlightSegment[] {
  const out = [...segments];
  if (hasPrefix && out.length > 0) {
    if (!out[0]!.match) {
      out[0] = { text: `… ${out[0]!.text}`, match: false };
    } else {
      out.unshift({ text: '… ', match: false });
    }
  }
  if (hasSuffix && out.length > 0) {
    const lastIdx = out.length - 1;
    if (!out[lastIdx]!.match) {
      out[lastIdx] = { text: `${out[lastIdx]!.text} …`, match: false };
    } else {
      out.push({ text: ' …', match: false });
    }
  }
  return out;
}

function parseUtcDateStart(dateStr?: string | null): number | null {
  if (!dateStr) return null;
  const trimmed = dateStr.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return null;
  const ms = Date.parse(`${trimmed}T00:00:00.000Z`);
  return Number.isFinite(ms) ? ms : null;
}

function parseUtcDateExclusiveEnd(dateStr?: string | null): number | null {
  const start = parseUtcDateStart(dateStr);
  if (start === null) return null;
  return start + 24 * 60 * 60 * 1000;
}

function fetchTagsMap(
  sqlite: SqliteDatabase,
  articleIds: string[]
): Map<string, { id: string; slug: string; name: string }[]> {
  const map = new Map<string, { id: string; slug: string; name: string }[]>();
  if (articleIds.length === 0) return map;

  const placeholders = articleIds.map(() => '?').join(', ');
  const rows = sqlite
    .prepare(
      `SELECT at.article_id, t.id, t.slug, t.name
       FROM article_tags at
       JOIN tags t ON t.id = at.tag_id
       WHERE at.article_id IN (${placeholders})
       ORDER BY t.name ASC`
    )
    .all(...articleIds) as {
    article_id: string;
    id: string;
    slug: string;
    name: string;
  }[];

  for (const r of rows) {
    const list = map.get(r.article_id) ?? [];
    list.push({ id: r.id, slug: r.slug, name: r.name });
    map.set(r.article_id, list);
  }
  return map;
}

/**
 * Full-text bilingual search & filtered article query (Phase 4 §2).
 * Strictly enforces viewer visibility (`listableSqlPredicate`) and uses the read-only SQLite connection.
 */
export function searchArticles(
  ctx: ViewerContext,
  input: SearchQueryInput = {}
): SearchResponse {
  const rawQuery = (input.q ?? '').trim();
  const categorySlug = input.category?.trim().toLowerCase() || null;
  const cleanTags = Array.from(
    new Set(
      (input.tags ?? [])
        .map((t) => t.trim().toLowerCase())
        .filter((t) => t.length > 0 && t.length <= 60)
    )
  ).slice(0, 10);

  const fromStr = input.from?.trim() || null;
  const toStr = input.to?.trim() || null;
  const fromMs = parseUtcDateStart(fromStr);
  const toMs = parseUtcDateExclusiveEnd(toStr);

  const pageSize = Math.min(Math.max(Math.trunc(input.pageSize ?? 20), 1), 50);
  const requestedPage = Math.max(Math.trunc(input.page ?? 1), 1);

  const emptySort: SearchSortOption =
    input.sort && input.sort !== 'relevance' ? input.sort : 'newest';

  if (ctx.role === 'recovery') {
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize,
      totalPages: 0,
      effectiveSort: emptySort,
      query: rawQuery,
      appliedFilters: {
        category: categorySlug,
        tags: cleanTags,
        from: fromMs !== null ? fromStr : null,
        to: toMs !== null ? toStr : null,
        sort: emptySort,
      },
    };
  }

  const { sqlite } = getDbForContext(ctx, 'read');
  const hamzaMode = getSearchHamzaMode(sqlite);
  const { ftsQuery, hasRawInput, highlightTerms } = buildFtsMatchQuery(
    rawQuery,
    hamzaMode
  );

  // Determine effective sort
  const requestedSort: SearchSortOption =
    input.sort ?? (ftsQuery ? 'relevance' : 'newest');
  const effectiveSort: SearchSortOption =
    requestedSort === 'relevance' && !ftsQuery ? 'newest' : requestedSort;

  // User typed only punctuation / FTS operators (e.g. "***" or '""')
  if (hasRawInput && !ftsQuery) {
    return {
      items: [],
      total: 0,
      page: 1,
      pageSize,
      totalPages: 0,
      effectiveSort,
      query: rawQuery,
      appliedFilters: {
        category: categorySlug,
        tags: cleanTags,
        from: fromMs !== null ? fromStr : null,
        to: toMs !== null ? toStr : null,
        sort: effectiveSort,
      },
    };
  }

  const listableWhere = listableSqlPredicate(ctx, 'a');
  const whereClauses: string[] = [listableWhere];
  const filterParams: unknown[] = [];

  if (categorySlug) {
    whereClauses.push('c.slug = ?');
    filterParams.push(categorySlug);
  }

  for (const tagSlug of cleanTags) {
    whereClauses.push(
      `EXISTS (
        SELECT 1 FROM article_tags at_f
        JOIN tags t_f ON t_f.id = at_f.tag_id
        WHERE at_f.article_id = a.id AND t_f.slug = ?
      )`
    );
    filterParams.push(tagSlug);
  }

  if (fromMs !== null) {
    whereClauses.push('COALESCE(a.published_at, a.created_at) >= ?');
    filterParams.push(fromMs);
  }

  if (toMs !== null) {
    whereClauses.push('COALESCE(a.published_at, a.created_at) < ?');
    filterParams.push(toMs);
  }

  const fromClause = ftsQuery
    ? `FROM (
         SELECT rowid, bm25(articles_fts, 10.0, 4.0, 5.0, 3.0, 1.0) AS rank
         FROM articles_fts
         WHERE articles_fts MATCH ?
       ) f
       JOIN articles a ON a.seq = f.rowid
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id`
    : `FROM articles a
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id`;

  const allWhereParams = ftsQuery
    ? [ftsQuery, ...filterParams]
    : [...filterParams];

  const whereSql = `WHERE ${whereClauses.join(' AND ')}`;

  const countRow = sqlite
    .prepare(`SELECT COUNT(*) AS total ${fromClause} ${whereSql}`)
    .get(...allWhereParams) as { total: number };

  const total = countRow.total ?? 0;
  const totalPages = total === 0 ? 0 : Math.ceil(total / pageSize);
  const page = totalPages === 0 ? 1 : Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;

  let orderBySql =
    'ORDER BY COALESCE(a.published_at, a.created_at) DESC, a.seq DESC';
  if (effectiveSort === 'relevance' && ftsQuery) {
    orderBySql =
      'ORDER BY f.rank ASC, COALESCE(a.published_at, a.created_at) DESC, a.seq DESC';
  } else if (effectiveSort === 'oldest') {
    orderBySql =
      'ORDER BY COALESCE(a.published_at, a.created_at) ASC, a.seq ASC';
  } else if (effectiveSort === 'updated') {
    orderBySql = 'ORDER BY a.content_updated_at DESC, a.seq DESC';
  }

  const rankExpr = ftsQuery ? 'f.rank AS rank' : 'NULL AS rank';

  const rows = sqlite
    .prepare(
      `SELECT
         a.seq,
         a.id,
         s.slug AS slug,
         a.title,
         a.excerpt,
         a.content_md,
         a.lang,
         a.dir,
         a.visibility,
         a.is_featured,
         a.reading_time_min,
         a.word_count,
         COALESCE(a.published_at, a.created_at) AS published_at,
         a.content_updated_at,
         a.category_id,
         c.slug AS category_slug,
         c.name_ar AS category_name_ar,
         c.name_en AS category_name_en,
         ${rankExpr}
       ${fromClause}
       ${whereSql}
       ${orderBySql}
       LIMIT ? OFFSET ?`
    )
    .all(...allWhereParams, pageSize, offset) as (Omit<
    ArticleSummaryCard,
    'tags'
  > & {
    content_md: string;
    rank: number | null;
  })[];

  const tagMap = fetchTagsMap(
    sqlite,
    rows.map((r) => r.id)
  );

  const items: SearchResultItem[] = rows.map((row) => {
    const titleSegments = buildTitleHighlight(
      row.title,
      highlightTerms,
      hamzaMode
    );
    const snippetSegments = buildSnippetHighlight(
      row.excerpt,
      row.content_md,
      highlightTerms,
      hamzaMode
    );

    return {
      seq: row.seq,
      id: row.id,
      slug: row.slug,
      title: row.title,
      excerpt: row.excerpt,
      lang: row.lang,
      dir: row.dir,
      visibility: row.visibility,
      is_featured: row.is_featured,
      reading_time_min: row.reading_time_min,
      word_count: row.word_count,
      published_at: row.published_at,
      content_updated_at: row.content_updated_at,
      category_id: row.category_id,
      category_slug: row.category_slug,
      category_name_ar: row.category_name_ar,
      category_name_en: row.category_name_en,
      tags: tagMap.get(row.id) ?? [],
      rank: row.rank,
      titleSegments,
      titleHtml: segmentsToSafeHtml(titleSegments),
      snippetSegments,
      snippetHtml: segmentsToSafeHtml(snippetSegments),
    };
  });

  return {
    items,
    total,
    page,
    pageSize,
    totalPages,
    effectiveSort,
    query: rawQuery,
    appliedFilters: {
      category: categorySlug,
      tags: cleanTags,
      from: fromMs !== null ? fromStr : null,
      to: toMs !== null ? toStr : null,
      sort: effectiveSort,
    },
  };
}

/**
 * Lists categories visible to `ctx`, with counts strictly scoped to `listableSqlPredicate`.
 * Categories with 0 visible articles are hidden so anonymous users never see empty/private categories.
 */
export function listVisibleCategories(
  ctx: ViewerContext
): CategoryWithCount[] {
  if (ctx.role === 'recovery') return [];
  const { sqlite } = getDbForContext(ctx, 'read');
  const listableWhere = listableSqlPredicate(ctx, 'a');

  return sqlite
    .prepare(
      `SELECT
         c.id,
         c.slug,
         c.name_ar,
         c.name_en,
         c.description_ar,
         c.description_en,
         COUNT(a.id) AS article_count
       FROM categories c
       LEFT JOIN articles a
         ON a.category_id = c.id
         AND (${listableWhere})
       GROUP BY c.id
       HAVING COUNT(a.id) > 0
       ORDER BY c.sort_order ASC, c.name_ar ASC`
    )
    .all() as CategoryWithCount[];
}

/**
 * Lists tags attached to at least 1 article visible to `ctx`.
 * Tags used solely on private, unlisted, draft, or trashed articles never appear to anonymous visitors.
 */
export function listVisibleTags(ctx: ViewerContext): TagWithCount[] {
  if (ctx.role === 'recovery') return [];
  const { sqlite } = getDbForContext(ctx, 'read');
  const listableWhere = listableSqlPredicate(ctx, 'a');

  return sqlite
    .prepare(
      `SELECT
         t.id,
         t.slug,
         t.name,
         COUNT(DISTINCT a.id) AS article_count
       FROM tags t
       JOIN article_tags at ON at.tag_id = t.id
       JOIN articles a ON a.id = at.article_id
       WHERE ${listableWhere}
       GROUP BY t.id
       HAVING COUNT(DISTINCT a.id) > 0
       ORDER BY article_count DESC, t.name ASC`
    )
    .all() as TagWithCount[];
}

/**
 * Resolves `/categories/[slug]`. Returns `null` if the category does not exist OR has 0 articles visible to `ctx`.
 */
export function getCategoryPageData(
  ctx: ViewerContext,
  slug: string,
  options: {
    sort?: Exclude<SearchSortOption, 'relevance'>;
    page?: number;
    pageSize?: number;
  } = {}
): CategoryPageData | null {
  if (ctx.role === 'recovery') return null;
  const { sqlite } = getDbForContext(ctx, 'read');
  const cleanSlug = slug.trim().toLowerCase();

  const category = sqlite
    .prepare(
      `SELECT id, slug, name_ar, name_en, description_ar, description_en
       FROM categories WHERE slug = ?`
    )
    .get(cleanSlug) as CategoryPageData['category'] | undefined;

  if (!category) return null;

  const search = searchArticles(ctx, {
    category: category.slug,
    sort: options.sort ?? 'newest',
    page: options.page ?? 1,
    pageSize: options.pageSize ?? 20,
  });

  if (search.total === 0) return null;

  return {
    category,
    search,
  };
}

/**
 * Resolves `/tags/[slug]`. Returns `null` if the tag does not exist OR has 0 articles visible to `ctx`.
 */
export function getTagPageData(
  ctx: ViewerContext,
  slug: string,
  options: {
    sort?: Exclude<SearchSortOption, 'relevance'>;
    page?: number;
    pageSize?: number;
  } = {}
): TagPageData | null {
  if (ctx.role === 'recovery') return null;
  const { sqlite } = getDbForContext(ctx, 'read');
  const cleanSlug = slug.trim().toLowerCase();

  const tag = sqlite
    .prepare('SELECT id, slug, name FROM tags WHERE slug = ?')
    .get(cleanSlug) as TagPageData['tag'] | undefined;

  if (!tag) return null;

  const search = searchArticles(ctx, {
    tags: [tag.slug],
    sort: options.sort ?? 'newest',
    page: options.page ?? 1,
    pageSize: options.pageSize ?? 20,
  });

  if (search.total === 0) return null;

  return {
    tag,
    search,
  };
}

/**
 * Normalizes a display string cleanly for search hints or diagnostics.
 */
export { normalizeSearchText };
