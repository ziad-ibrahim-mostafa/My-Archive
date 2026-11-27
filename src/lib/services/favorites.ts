import { getDbForContext, requireCap, AuthorizationError } from '@/lib/auth/guards';
import { getWriteDb, runMigrations } from '@/lib/db';
import { listableSqlPredicate } from '@/lib/auth/policy';
import type { ViewerContext } from '@/lib/auth/session';
import { ValidationError } from './articles';

/** Homepage shows at most this many featured articles (Phase 3 §2.1). */
export const MAX_FEATURED = 3;
export const MAX_FAVORITE_NOTE_LENGTH = 500;
export const FAVORITES_PAGE_SIZE = 20;

export interface FavoriteItem {
  article_id: string;
  slug: string;
  title: string;
  excerpt: string;
  lang: 'ar' | 'en';
  dir: 'auto' | 'rtl' | 'ltr';
  status: 'draft' | 'published';
  visibility: 'public' | 'unlisted' | 'private';
  unlisted_token: string | null;
  category_name_ar: string | null;
  category_name_en: string | null;
  published_at: number;
  note: string;
  favorited_at: number;
}

export interface FavoritesPage {
  items: FavoriteItem[];
  /** Computed AFTER policy filtering: never reveals hidden items. */
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

function normalizeNote(note: unknown): string {
  if (note === undefined || note === null) return '';
  if (typeof note !== 'string') {
    throw new ValidationError('Favorite note must be a string.');
  }
  const trimmed = note.trim();
  if (trimmed.length > MAX_FAVORITE_NOTE_LENGTH) {
    throw new ValidationError(
      `Favorite note must be at most ${MAX_FAVORITE_NOTE_LENGTH} characters.`
    );
  }
  return trimmed;
}

/**
 * Idempotent add / edit-note (`PUT /api/favorites/:articleId`).
 * Admin only. Trashed articles cannot be newly favorited.
 */
export function setFavorite(
  ctx: ViewerContext,
  articleId: string,
  input: { note?: string } = {}
): { articleId: string; note: string; favorited: true } {
  requireCap(ctx, 'favorites:write');
  runMigrations();
  const { sqlite } = getWriteDb();
  const note = normalizeNote(input.note);

  const article = sqlite
    .prepare('SELECT id, deleted_at FROM articles WHERE id = ?')
    .get(articleId) as { id: string; deleted_at: number | null } | undefined;
  if (!article || article.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  const existing = sqlite
    .prepare('SELECT note FROM favorites WHERE article_id = ?')
    .get(articleId) as { note: string } | undefined;

  if (existing) {
    // Only overwrite the note when the caller actually sent one.
    if (input.note !== undefined) {
      sqlite
        .prepare('UPDATE favorites SET note = ? WHERE article_id = ?')
        .run(note, articleId);
      return { articleId, note, favorited: true };
    }
    return { articleId, note: existing.note, favorited: true };
  }

  sqlite
    .prepare(
      'INSERT INTO favorites (article_id, note, created_at) VALUES (?, ?, ?)'
    )
    .run(articleId, note, Date.now());
  return { articleId, note, favorited: true };
}

/** Idempotent remove (`DELETE /api/favorites/:articleId`). Admin only. */
export function removeFavorite(
  ctx: ViewerContext,
  articleId: string
): { articleId: string; favorited: false } {
  requireCap(ctx, 'favorites:write');
  runMigrations();
  const { sqlite } = getWriteDb();
  sqlite.prepare('DELETE FROM favorites WHERE article_id = ?').run(articleId);
  return { articleId, favorited: false };
}

/**
 * Favorites list (`/favorites` page + `GET /api/favorites`).
 * - Admin: every non-deleted favorited article, including drafts and unlisted (badge shown by UI).
 * - Reader: ONLY articles passing `listable(reader)`. Count and pagination are computed
 *   over the filtered set so no gap or hidden count is observable.
 * - Anonymous: 404. Recovery: 403.
 */
export function listFavorites(
  ctx: ViewerContext,
  opts: { page?: number; pageSize?: number } = {}
): FavoritesPage {
  requireCap(ctx, 'favorites:read');
  runMigrations();
  const { sqlite } = getDbForContext(ctx, 'read');

  const pageSize = Math.min(
    100,
    Math.max(1, Math.floor(opts.pageSize ?? FAVORITES_PAGE_SIZE))
  );
  const requestedPage = Math.max(1, Math.floor(opts.page ?? 1));

  const scope =
    ctx.role === 'admin'
      ? 'a.deleted_at IS NULL'
      : listableSqlPredicate(ctx, 'a');

  const total = (
    sqlite
      .prepare(
        `SELECT COUNT(*) AS c
         FROM favorites f
         JOIN articles a ON a.id = f.article_id
         WHERE ${scope}`
      )
      .get() as { c: number }
  ).c;

  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);

  const items = sqlite
    .prepare(
      `SELECT
         a.id AS article_id,
         s.slug AS slug,
         a.title, a.excerpt, a.lang, a.dir, a.status, a.visibility,
         ${ctx.role === 'admin' ? 'a.unlisted_token' : 'NULL'} AS unlisted_token,
         c.name_ar AS category_name_ar,
         c.name_en AS category_name_en,
         COALESCE(a.published_at, a.created_at) AS published_at,
         f.note AS note,
         f.created_at AS favorited_at
       FROM favorites f
       JOIN articles a ON a.id = f.article_id
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE ${scope}
       ORDER BY f.created_at DESC, a.seq DESC
       LIMIT ? OFFSET ?`
    )
    .all(pageSize, (page - 1) * pageSize) as FavoriteItem[];

  return { items, total, page, pageSize, totalPages };
}

/** Admin-only helper for workspace rows: ids of all favorited non-deleted articles. */
export function listFavoriteArticleIds(ctx: ViewerContext): string[] {
  requireCap(ctx, 'favorites:write');
  const { sqlite } = getDbForContext(ctx, 'read');
  return (
    sqlite
      .prepare(
        `SELECT f.article_id AS id FROM favorites f
         JOIN articles a ON a.id = f.article_id
         WHERE a.deleted_at IS NULL`
      )
      .all() as { id: string }[]
  ).map((r) => r.id);
}

export function countFeatured(ctx: ViewerContext): number {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');
  return (
    sqlite
      .prepare(
        `SELECT COUNT(*) AS c FROM articles
         WHERE is_featured = 1 AND status = 'published'
           AND deleted_at IS NULL AND visibility = 'public'`
      )
      .get() as { c: number }
  ).c;
}

/**
 * Feature / unfeature (`PUT /api/admin/articles/:id/featured`).
 * Rules (Phase 4 §2): only PUBLISHED + PUBLIC + non-deleted articles can be featured,
 * and at most MAX_FEATURED may be featured at once.
 * This is metadata only: it does NOT bump `version` or `content_updated_at`
 * (so "Recently updated" stays accurate).
 */
export function setFeatured(
  ctx: ViewerContext,
  articleId: string,
  featured: boolean
): { articleId: string; isFeatured: boolean; featuredCount: number } {
  requireCap(ctx, 'write');
  runMigrations();
  const { sqlite } = getWriteDb();

  const art = sqlite
    .prepare(
      `SELECT id, status, visibility, deleted_at, is_featured FROM articles WHERE id = ?`
    )
    .get(articleId) as
    | {
        id: string;
        status: string;
        visibility: string;
        deleted_at: number | null;
        is_featured: number;
      }
    | undefined;
  if (!art || art.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }
  if (typeof featured !== 'boolean') {
    throw new ValidationError('"featured" must be a boolean.');
  }

  const tx = sqlite.transaction(() => {
    if (featured && art.is_featured !== 1) {
      if (art.status !== 'published' || art.visibility !== 'public') {
        throw new ValidationError(
          'Only published public articles can be featured.'
        );
      }
      const current = (
        sqlite
          .prepare(
            `SELECT COUNT(*) AS c FROM articles
             WHERE is_featured = 1 AND status = 'published'
               AND deleted_at IS NULL AND visibility = 'public'`
          )
          .get() as { c: number }
      ).c;
      if (current >= MAX_FEATURED) {
        throw new ValidationError(
          `You can feature at most ${MAX_FEATURED} articles. Unfeature one first.`
        );
      }
    }
    sqlite
      .prepare('UPDATE articles SET is_featured = ? WHERE id = ?')
      .run(featured ? 1 : 0, articleId);
  });
  tx();

  const featuredCount = (
    sqlite
      .prepare(
        `SELECT COUNT(*) AS c FROM articles
         WHERE is_featured = 1 AND status = 'published'
           AND deleted_at IS NULL AND visibility = 'public'`
      )
      .get() as { c: number }
  ).c;
  return { articleId, isFeatured: featured, featuredCount };
}
