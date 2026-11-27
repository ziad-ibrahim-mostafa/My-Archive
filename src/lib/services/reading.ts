import { getDbForContext } from '@/lib/auth/guards';
import {
  forcedAnonymousSqlPredicate,
  listableSqlPredicate,
} from '@/lib/auth/policy';
import type { ViewerContext } from '@/lib/auth/session';
import {
  resolveArticleBySlug,
  resolveArticleByUnlistedToken,
  type ArticleRecord,
} from './articles';

export interface ArticleSummaryCard {
  seq: number;
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  lang: 'ar' | 'en';
  dir: 'auto' | 'rtl' | 'ltr';
  visibility: 'public' | 'unlisted' | 'private';
  is_featured: number;
  reading_time_min: number;
  word_count: number;
  published_at: number;
  content_updated_at: number;
  category_id: string | null;
  category_slug: string | null;
  category_name_ar: string | null;
  category_name_en: string | null;
  tags: { id: string; slug: string; name: string }[];
}

export interface CategoryWithCount {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  description_ar: string;
  description_en: string;
  article_count: number;
}

export interface HomepageDiscoveryData {
  featured: ArticleSummaryCard[];
  latest: ArticleSummaryCard[];
  recentlyUpdated: ArticleSummaryCard[];
  categories: CategoryWithCount[];
}

const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function fetchTagsForArticleIds(
  sqlite: ReturnType<typeof getDbForContext>['sqlite'],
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

function hydrateSummaryCards(
  sqlite: ReturnType<typeof getDbForContext>['sqlite'],
  rows: Omit<ArticleSummaryCard, 'tags'>[]
): ArticleSummaryCard[] {
  const ids = rows.map((r) => r.id);
  const tagMap = fetchTagsForArticleIds(sqlite, ids);
  return rows.map((r) => ({
    ...r,
    tags: tagMap.get(r.id) ?? [],
  }));
}

const SUMMARY_SELECT_COLUMNS = `
  a.seq,
  a.id,
  s.slug AS slug,
  a.title,
  a.excerpt,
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
  c.name_en AS category_name_en
`;

/**
 * 1. Homepage Discovery Aggregation (Phase 3 §2.1):
 * - Featured: up to 3 public featured articles
 * - Latest: up to 8 viewer-listable articles
 * - Recently Updated: up to 5 viewer-listable articles where (content_updated_at - published_at > 7 days),
 *   excluding any article already shown in Latest
 * - Categories: viewer-scoped counts (categories with 0 visible articles for anonymous are hidden)
 */
export function getHomepageDiscovery(
  ctx: ViewerContext
): HomepageDiscoveryData {
  const { sqlite } = getDbForContext(ctx, 'read');
  const listableWhere = listableSqlPredicate(ctx, 'a');

  // 1. Featured (always public published, matches idx_featured)
  const featuredRows =
    ctx.role === 'recovery'
      ? []
      : (sqlite
          .prepare(
            `SELECT ${SUMMARY_SELECT_COLUMNS}
             FROM articles a
             JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
             LEFT JOIN categories c ON c.id = a.category_id
             WHERE a.is_featured = 1
               AND a.status = 'published'
               AND a.deleted_at IS NULL
               AND a.visibility = 'public'
             ORDER BY a.published_at DESC, a.seq DESC
             LIMIT 3`
          )
          .all() as Omit<ArticleSummaryCard, 'tags'>[]);

  // 2. Latest (up to 8 listable articles)
  const latestRows = sqlite
    .prepare(
      `SELECT ${SUMMARY_SELECT_COLUMNS}
       FROM articles a
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE ${listableWhere}
       ORDER BY a.published_at DESC, a.seq DESC
       LIMIT 8`
    )
    .all() as Omit<ArticleSummaryCard, 'tags'>[];

  const latestIds = new Set(latestRows.map((r) => r.id));

  // 3. Recently Updated: content_updated_at - published_at > 7 days, excluding items in Latest
  const updatedCandidates = sqlite
    .prepare(
      `SELECT ${SUMMARY_SELECT_COLUMNS}
       FROM articles a
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE ${listableWhere}
         AND (a.content_updated_at - COALESCE(a.published_at, a.created_at)) > ?
       ORDER BY a.content_updated_at DESC, a.seq DESC
       LIMIT 15`
    )
    .all(SEVEN_DAYS_MS) as Omit<ArticleSummaryCard, 'tags'>[];

  const recentlyUpdatedRows = updatedCandidates
    .filter((r) => !latestIds.has(r.id))
    .slice(0, 5);

  // 4. Categories with viewer-scoped counts (Architecture v2 §1.4: no hidden-article count leaks)
  const categoryRows = sqlite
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

  return {
    featured: hydrateSummaryCards(sqlite, featuredRows),
    latest: hydrateSummaryCards(sqlite, latestRows),
    recentlyUpdated: hydrateSummaryCards(sqlite, recentlyUpdatedRows),
    categories: categoryRows,
  };
}

/**
 * 2. Chronological Archive Grouped by Year & Month (`/articles`)
 */
export interface ArchiveYearGroup {
  year: number;
  months: {
    month: number; // 1..12
    articles: ArticleSummaryCard[];
  }[];
}

export function getChronologicalArchive(
  ctx: ViewerContext
): {
  totalCount: number;
  years: ArchiveYearGroup[];
} {
  const { sqlite } = getDbForContext(ctx, 'read');
  const listableWhere = listableSqlPredicate(ctx, 'a');

  const rows = sqlite
    .prepare(
      `SELECT ${SUMMARY_SELECT_COLUMNS}
       FROM articles a
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE ${listableWhere}
       ORDER BY a.published_at DESC, a.seq DESC`
    )
    .all() as Omit<ArticleSummaryCard, 'tags'>[];

  const cards = hydrateSummaryCards(sqlite, rows);
  const yearMap = new Map<number, Map<number, ArticleSummaryCard[]>>();

  for (const card of cards) {
    const dt = new Date(card.published_at);
    const year = dt.getUTCFullYear();
    const month = dt.getUTCMonth() + 1;

    let monthMap = yearMap.get(year);
    if (!monthMap) {
      monthMap = new Map<number, ArticleSummaryCard[]>();
      yearMap.set(year, monthMap);
    }
    const list = monthMap.get(month) ?? [];
    list.push(card);
    monthMap.set(month, list);
  }

  const years: ArchiveYearGroup[] = Array.from(yearMap.entries())
    .sort((a, b) => b[0] - a[0])
    .map(([year, monthMap]) => ({
      year,
      months: Array.from(monthMap.entries())
        .sort((a, b) => b[0] - a[0])
        .map(([month, articles]) => ({
          month,
          articles,
        })),
    }));

  return {
    totalCount: cards.length,
    years,
  };
}

/**
 * 3. Related Articles & Chronological Prev/Next (Strictly Viewer-Listable Only)
 */
export function getRelatedArticles(
  ctx: ViewerContext,
  article: ArticleRecord,
  options: { forcePublicOnly?: boolean } = {}
): ArticleSummaryCard[] {
  const { sqlite } = getDbForContext(ctx, 'read');
  const whereClause = options.forcePublicOnly
    ? forcedAnonymousSqlPredicate('a')
    : listableSqlPredicate(ctx, 'a');

  const tagIds = article.tags.map((t) => t.id);

  // Score related candidates by: (shared_tags * 2) + (same_category * 1)
  const candidates = sqlite
    .prepare(
      `SELECT ${SUMMARY_SELECT_COLUMNS}
       FROM articles a
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE ${whereClause}
         AND a.id <> ?
       ORDER BY a.published_at DESC, a.seq DESC
       LIMIT 60`
    )
    .all(article.id) as Omit<ArticleSummaryCard, 'tags'>[];

  const hydrated = hydrateSummaryCards(sqlite, candidates);
  const tagSet = new Set(tagIds);

  const scored = hydrated
    .map((cand) => {
      let score = 0;
      if (article.category_id && cand.category_id === article.category_id) {
        score += 1;
      }
      for (const tg of cand.tags) {
        if (tagSet.has(tg.id)) {
          score += 2;
        }
      }
      return { cand, score };
    })
    .filter((item) => item.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score || b.cand.published_at - a.cand.published_at
    );

  return scored.slice(0, 3).map((s) => s.cand);
}

export interface AdjacentArticleLink {
  slug: string;
  title: string;
  lang: 'ar' | 'en';
  dir: 'auto' | 'rtl' | 'ltr';
}

export function getPrevNextArticles(
  ctx: ViewerContext,
  article: ArticleRecord
): {
  prev: AdjacentArticleLink | null;
  next: AdjacentArticleLink | null;
} {
  const { sqlite } = getDbForContext(ctx, 'read');
  const whereClause = listableSqlPredicate(ctx, 'a');
  const pubAt = article.published_at ?? article.created_at;

  // Previous (older chronologically)
  const prevRow = sqlite
    .prepare(
      `SELECT s.slug, a.title, a.lang, a.dir
       FROM articles a
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       WHERE ${whereClause}
         AND a.id <> ?
         AND (
           COALESCE(a.published_at, a.created_at) < ?
           OR (COALESCE(a.published_at, a.created_at) = ? AND a.seq < ?)
         )
       ORDER BY COALESCE(a.published_at, a.created_at) DESC, a.seq DESC
       LIMIT 1`
    )
    .get(article.id, pubAt, pubAt, article.seq) as
    | AdjacentArticleLink
    | undefined;

  // Next (newer chronologically)
  const nextRow = sqlite
    .prepare(
      `SELECT s.slug, a.title, a.lang, a.dir
       FROM articles a
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       WHERE ${whereClause}
         AND a.id <> ?
         AND (
           COALESCE(a.published_at, a.created_at) > ?
           OR (COALESCE(a.published_at, a.created_at) = ? AND a.seq > ?)
         )
       ORDER BY COALESCE(a.published_at, a.created_at) ASC, a.seq ASC
       LIMIT 1`
    )
    .get(article.id, pubAt, pubAt, article.seq) as
    | AdjacentArticleLink
    | undefined;

  return {
    prev: prevRow ?? null,
    next: nextRow ?? null,
  };
}

export function isArticleFavorited(
  ctx: ViewerContext,
  articleId: string
): boolean {
  if (ctx.role !== 'admin' && ctx.role !== 'reader') {
    return false;
  }
  const { sqlite } = getDbForContext(ctx, 'read');
  const row = sqlite
    .prepare('SELECT article_id FROM favorites WHERE article_id = ?')
    .get(articleId);
  return Boolean(row);
}

/**
 * 4. Full Article Reader Page Resolver (`/articles/[slug]`)
 */
export function resolvePublicOrReaderArticlePage(
  ctx: ViewerContext,
  slug: string
) {
  const resolved = resolveArticleBySlug(ctx, slug);
  if (resolved.kind !== 'match') {
    return resolved;
  }

  const { article } = resolved;
  const { prev, next } = getPrevNextArticles(ctx, article);
  const related = getRelatedArticles(ctx, article);
  const isFavorited = isArticleFavorited(ctx, article.id);

  return {
    kind: 'match' as const,
    article,
    prev,
    next,
    related,
    isFavorited,
  };
}

/**
 * 5. Unlisted Secret URL Article Page Resolver (`/u/[token]`)
 * - Never includes Prev/Next
 * - Related articles strictly limited to public articles
 * - Favorite indicator only returned for admin (never for reader/anonymous on unlisted pages)
 */
export function resolveUnlistedArticlePage(
  ctx: ViewerContext,
  token: string
) {
  const article = resolveArticleByUnlistedToken(ctx, token);
  if (!article) return null;

  const related = getRelatedArticles(ctx, article, { forcePublicOnly: true });
  const isFavorited =
    ctx.role === 'admin' ? isArticleFavorited(ctx, article.id) : false;

  return {
    article,
    related,
    isFavorited,
  };
}

/**
 * 6. Forced-Anonymous Public Articles Feed (Used by sitemap.xml and feed.xml)
 * Strictly ignores any session cookie and queries only `published + public + non-deleted`.
 */
export function listForcedPublicArticles(limit = 100): ArticleSummaryCard[] {
  const anonCtx: ViewerContext = {
    role: 'anonymous',
    isStepUpFresh: false,
    origin: 'http://localhost',
  };
  const { sqlite } = getDbForContext(anonCtx, 'read');
  const whereClause = forcedAnonymousSqlPredicate('a');

  const rows = sqlite
    .prepare(
      `SELECT ${SUMMARY_SELECT_COLUMNS}
       FROM articles a
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE ${whereClause}
       ORDER BY a.published_at DESC, a.seq DESC
       LIMIT ?`
    )
    .all(limit) as Omit<ArticleSummaryCard, 'tags'>[];

  return hydrateSummaryCards(sqlite, rows);
}
