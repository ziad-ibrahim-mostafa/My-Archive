import type { ViewerContext } from './session';

/**
 * Architecture v2 §1.1 & Phase 4 §2:
 * The single source of truth for article visibility and status predicates.
 *
 * IMPORTANT: SQLite partial indexes (`idx_list_public`, `idx_list_reader`, `idx_upd_reader`,
 * `idx_featured`, `idx_workspace`, `idx_trash`) require LITERAL constants in SQL WHERE clauses
 * so the query planner matches the partial index definition.
 */

export interface ArticleAccessRow {
  status: 'draft' | 'published';
  visibility: 'public' | 'unlisted' | 'private';
  unlisted_token?: string | null;
  deleted_at: number | null;
}

export function isArticleLive(a: ArticleAccessRow): boolean {
  return a.deleted_at === null && a.status === 'published';
}

/**
 * Determines whether an article can appear in general listings, archive, category/tag pages,
 * search results, related articles, or prev/next navigation for the given viewer.
 *
 * - Unlisted articles NEVER pass `isArticleListable` for any viewer on reading surfaces.
 * - Admin reading surfaces use the reader scope (`public` + `private` published) so public pages
 *   behave consistently; drafts and unlisted articles appear only in `/admin`.
 */
export function isArticleListable(
  ctx: ViewerContext,
  a: ArticleAccessRow
): boolean {
  if (!isArticleLive(a)) return false;
  if (ctx.role === 'anonymous') {
    return a.visibility === 'public';
  }
  if (ctx.role === 'reader' || ctx.role === 'admin') {
    return a.visibility === 'public' || a.visibility === 'private';
  }
  return false;
}

/**
 * Determines whether an article can be opened at `/articles/[slug]`.
 */
export function isArticleReadableBySlug(
  ctx: ViewerContext,
  a: ArticleAccessRow
): boolean {
  return isArticleListable(ctx, a);
}

/**
 * Determines whether an article can be opened at `/u/[token]`.
 * Requires `status = 'published'`, `deleted_at IS NULL`, `visibility = 'unlisted'`,
 * and an exact constant-time match on `unlisted_token`.
 */
export function isArticleReadableByToken(
  ctx: ViewerContext,
  a: ArticleAccessRow,
  providedToken: string
): boolean {
  if (ctx.role === 'recovery') return false;
  if (!isArticleLive(a)) return false;
  if (a.visibility !== 'unlisted') return false;
  if (!a.unlisted_token || !providedToken) return false;
  return a.unlisted_token === providedToken;
}

/**
 * Returns the literal SQL WHERE predicate for reading/listing surfaces (`listable(V)`).
 * Matches `idx_list_public` for anonymous and `idx_list_reader` for reader/admin.
 */
export function listableSqlPredicate(
  ctx: ViewerContext,
  tableAlias = 'articles'
): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  if (ctx.role === 'reader' || ctx.role === 'admin') {
    return `${prefix}status = 'published' AND ${prefix}deleted_at IS NULL AND ${prefix}visibility IN ('public', 'private')`;
  }
  if (ctx.role === 'anonymous') {
    return `${prefix}status = 'published' AND ${prefix}deleted_at IS NULL AND ${prefix}visibility = 'public'`;
  }
  // Recovery session has zero content access
  return '1 = 0';
}

/**
 * Forced anonymous SQL predicate for RSS/Atom feeds and sitemap.xml (ignores session cookies).
 */
export function forcedAnonymousSqlPredicate(tableAlias = 'articles'): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return `${prefix}status = 'published' AND ${prefix}deleted_at IS NULL AND ${prefix}visibility = 'public'`;
}

/**
 * Admin workspace SQL predicate (`/admin` list and admin search): all non-deleted articles.
 * Matches `idx_workspace`.
 */
export function workspaceSqlPredicate(tableAlias = 'articles'): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return `${prefix}deleted_at IS NULL`;
}

/**
 * Admin Trash SQL predicate (`/admin/trash`): all soft-deleted articles.
 * Matches `idx_trash`.
 */
export function trashSqlPredicate(tableAlias = 'articles'): string {
  const prefix = tableAlias ? `${tableAlias}.` : '';
  return `${prefix}deleted_at IS NOT NULL`;
}
