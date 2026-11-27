import type { Database as SqliteDatabase } from 'better-sqlite3';
import { getWriteDb, runMigrations } from '@/lib/db';
import { createUlid } from '@/lib/ulid';
import { generateRandomToken } from '@/lib/auth/crypto';
import type { ViewerContext } from '@/lib/auth/session';
import {
  AuthorizationError,
  getDbForContext,
  requireCap,
} from '@/lib/auth/guards';
import {
  isArticleReadableBySlug,
  isArticleReadableByToken,
  listableSqlPredicate,
  trashSqlPredicate,
  workspaceSqlPredicate,
} from '@/lib/auth/policy';
import {
  ensureUniqueArticleSlug,
  generateAsciiSlugCandidate,
  isValidAsciiSlug,
} from '@/lib/slug';
import {
  computeContentMetrics,
  extractInlineMediaIds,
} from '@/lib/markdown/metrics';
import { normalizeSearchText } from '@/lib/search/normalize';

export class VersionConflictError extends Error {
  public readonly currentVersion: number;
  public readonly expectedVersion: number;
  public readonly liveArticle: {
    version: number;
    title: string;
    excerpt: string;
    contentMd: string;
  };

  constructor(
    expectedVersion: number,
    liveArticle: {
      version: number;
      title: string;
      excerpt: string;
      contentMd: string;
    }
  ) {
    super(
      `Version conflict: expected v${expectedVersion}, but article is at v${liveArticle.version}.`
    );
    this.name = 'VersionConflictError';
    this.expectedVersion = expectedVersion;
    this.currentVersion = liveArticle.version;
    this.liveArticle = liveArticle;
  }
}

export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

const AUTO_REVISION_THROTTLE_MS = 10 * 60 * 1000; // 10 minutes

export interface ArticleRecord {
  seq: number;
  id: string;
  slug: string;
  title: string;
  excerpt: string;
  content_md: string;
  lang: 'ar' | 'en';
  dir: 'auto' | 'rtl' | 'ltr';
  category_id: string | null;
  category_slug: string | null;
  category_name_ar: string | null;
  category_name_en: string | null;
  status: 'draft' | 'published';
  visibility: 'public' | 'unlisted' | 'private';
  unlisted_token: string | null;
  is_featured: number;
  reading_time_min: number;
  word_count: number;
  version: number;
  slug_is_custom: number;
  first_published_at: number | null;
  published_at: number | null;
  content_updated_at: number;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  tags: { id: string; slug: string; name: string }[];
  attachments: {
    id: string;
    storage_key: string;
    kind: 'image' | 'file';
    mime_type: string;
    original_filename: string;
    size_bytes: number;
    sort_order: number;
  }[];
  working_copy: {
    title: string;
    excerpt: string;
    content_md: string;
    base_version: number;
    updated_at: number;
  } | null;
  slug_history: string[];
}

/**
 * Reads the configured Hamza normalization mode from `settings` (`strip` default).
 */
export function getSearchHamzaMode(
  sqlite: SqliteDatabase
): 'strip' | 'carrier' {
  const row = sqlite
    .prepare("SELECT value FROM settings WHERE key = 'search_hamza_mode'")
    .get() as { value: string } | undefined;
  return row?.value === 'carrier' ? 'carrier' : 'strip';
}

/**
 * Rebuilds the `articles_fts` index row for `articleSeq` inside the active transaction.
 * If the article is soft-deleted (`deleted_at IS NOT NULL`) or hard-deleted, removes it from FTS.
 */
export function syncArticleFts(
  sqlite: SqliteDatabase,
  articleSeq: number
): void {
  sqlite.prepare('DELETE FROM articles_fts WHERE rowid = ?').run(articleSeq);

  const row = sqlite
    .prepare(
      `SELECT
         a.seq,
         a.id,
         a.title,
         a.excerpt,
         a.content_md,
         a.deleted_at,
         c.name_ar AS cat_ar,
         c.name_en AS cat_en
       FROM articles a
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE a.seq = ?`
    )
    .get(articleSeq) as
    | {
        seq: number;
        id: string;
        title: string;
        excerpt: string;
        content_md: string;
        deleted_at: number | null;
        cat_ar: string | null;
        cat_en: string | null;
      }
    | undefined;

  if (!row || row.deleted_at !== null) {
    return;
  }

  const hamzaMode = getSearchHamzaMode(sqlite);

  const tagRows = sqlite
    .prepare(
      `SELECT t.name FROM article_tags at
       JOIN tags t ON t.id = at.tag_id
       WHERE at.article_id = ?`
    )
    .all(row.id) as { name: string }[];

  const tagsText = tagRows.map((t) => t.name).join(' ');
  const categoryText = [row.cat_ar, row.cat_en].filter(Boolean).join(' ');

  sqlite
    .prepare(
      `INSERT INTO articles_fts (rowid, title, excerpt, tags, category, body)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      row.seq,
      normalizeSearchText(row.title, { forIndexing: true, hamzaMode }),
      normalizeSearchText(row.excerpt, { forIndexing: true, hamzaMode }),
      normalizeSearchText(tagsText, { forIndexing: true, hamzaMode }),
      normalizeSearchText(categoryText, { forIndexing: true, hamzaMode }),
      normalizeSearchText(row.content_md, { forIndexing: true, hamzaMode })
    );
}

/**
 * Rebuilds `article_media` (`usage = 'inline'`) from `./media/<id>.<ext>` links in Markdown.
 * Only links media IDs that actually exist in `media_assets`.
 */
function syncInlineArticleMedia(
  sqlite: SqliteDatabase,
  articleId: string,
  contentMd: string
): void {
  sqlite
    .prepare(
      "DELETE FROM article_media WHERE article_id = ? AND usage = 'inline'"
    )
    .run(articleId);

  const mediaIds = extractInlineMediaIds(contentMd);
  if (mediaIds.length === 0) return;

  const checkAsset = sqlite.prepare(
    'SELECT id FROM media_assets WHERE id = ?'
  );
  const insertLink = sqlite.prepare(
    `INSERT OR IGNORE INTO article_media (article_id, media_id, usage, sort_order)
     VALUES (?, ?, 'inline', ?)`
  );

  mediaIds.forEach((mediaId, idx) => {
    if (checkAsset.get(mediaId)) {
      insertLink.run(articleId, mediaId, idx);
    }
  });
}

/**
 * Rebuilds `article_media` (`usage = 'attachment'`) from the explicit drawer attachment list.
 */
function syncAttachmentArticleMedia(
  sqlite: SqliteDatabase,
  articleId: string,
  attachmentMediaIds: string[]
): void {
  sqlite
    .prepare(
      "DELETE FROM article_media WHERE article_id = ? AND usage = 'attachment'"
    )
    .run(articleId);

  const uniqueIds = Array.from(
    new Set(
      attachmentMediaIds
        .map((id) => id.trim().toUpperCase())
        .filter((id) => id.length > 0)
    )
  );
  if (uniqueIds.length === 0) return;

  const checkAsset = sqlite.prepare(
    'SELECT id FROM media_assets WHERE id = ?'
  );
  const insertLink = sqlite.prepare(
    `INSERT OR IGNORE INTO article_media (article_id, media_id, usage, sort_order)
     VALUES (?, ?, 'attachment', ?)`
  );

  uniqueIds.forEach((mediaId, idx) => {
    if (!checkAsset.get(mediaId)) {
      throw new ValidationError(`Referenced media asset "${mediaId}" does not exist.`);
    }
    insertLink.run(articleId, mediaId, idx);
  });
}

/**
 * Ensures tag names exist in `tags` and replaces `article_tags` links for `articleId`.
 */
function syncArticleTags(
  sqlite: SqliteDatabase,
  articleId: string,
  tagNames: string[],
  now: number
): void {
  sqlite
    .prepare('DELETE FROM article_tags WHERE article_id = ?')
    .run(articleId);

  const cleanNames = Array.from(
    new Set(
      tagNames
        .map((n) => n.trim().replace(/^#+/, '').trim())
        .filter((n) => n.length > 0 && n.length <= 50)
    )
  );

  if (cleanNames.length === 0) return;

  const findTag = sqlite.prepare(
    'SELECT id FROM tags WHERE name = ? COLLATE NOCASE'
  );
  const findTagSlug = sqlite.prepare('SELECT id FROM tags WHERE slug = ?');
  const insertTag = sqlite.prepare(
    'INSERT INTO tags (id, slug, name, created_at) VALUES (?, ?, ?, ?)'
  );
  const linkTag = sqlite.prepare(
    'INSERT OR IGNORE INTO article_tags (article_id, tag_id) VALUES (?, ?)'
  );

  for (const name of cleanNames) {
    let existing = findTag.get(name) as { id: string } | undefined;
    if (!existing) {
      const tagId = createUlid(now);
      const slugCandidate = generateAsciiSlugCandidate(name, {
        fallbackId: tagId.slice(-8).toLowerCase(),
      }).slug.slice(0, 50);
      let finalSlug = slugCandidate;
      let suffix = 2;
      while (findTagSlug.get(finalSlug)) {
        finalSlug = `${slugCandidate.slice(0, 45)}-${suffix++}`;
      }
      insertTag.run(tagId, finalSlug, name, now);
      existing = { id: tagId };
    }
    linkTag.run(articleId, existing.id);
  }
}

function writeRevisionSnapshot(
  sqlite: SqliteDatabase,
  input: {
    articleId: string;
    version: number;
    title: string;
    excerpt: string;
    contentMd: string;
    contentHash: string;
    metaJson: string;
    reason: 'auto' | 'manual' | 'publish' | 'unpublish' | 'pre_restore';
    now: number;
  }
): string | null {
  const latest = sqlite
    .prepare(
      `SELECT id, content_hash, reason, created_at
       FROM article_revisions
       WHERE article_id = ?
       ORDER BY created_at DESC, rowid DESC
       LIMIT 1`
    )
    .get(input.articleId) as
    | {
        id: string;
        content_hash: string;
        reason: string;
        created_at: number;
      }
    | undefined;

  if (input.reason === 'auto') {
    if (latest && latest.content_hash === input.contentHash) {
      return null;
    }
    const latestAuto = sqlite
      .prepare(
        `SELECT created_at FROM article_revisions
         WHERE article_id = ? AND reason = 'auto'
         ORDER BY created_at DESC LIMIT 1`
      )
      .get(input.articleId) as { created_at: number } | undefined;

    if (
      latestAuto &&
      input.now - latestAuto.created_at < AUTO_REVISION_THROTTLE_MS
    ) {
      return null;
    }
  } else if (input.reason === 'manual') {
    if (
      latest &&
      latest.reason === 'manual' &&
      latest.content_hash === input.contentHash
    ) {
      return latest.id;
    }
  }

  const revId = createUlid(input.now);
  sqlite
    .prepare(
      `INSERT INTO article_revisions (
        id, article_id, version, title, excerpt, content_md,
        meta_json, content_hash, reason, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      revId,
      input.articleId,
      input.version,
      input.title,
      input.excerpt,
      input.contentMd,
      input.metaJson,
      input.contentHash,
      input.reason,
      input.now
    );

  return revId;
}

function hydrateArticleRecord(
  sqlite: SqliteDatabase,
  articleId: string
): ArticleRecord | null {
  const row = sqlite
    .prepare(
      `SELECT
         a.*,
         s.slug AS current_slug,
         c.slug AS category_slug,
         c.name_ar AS category_name_ar,
         c.name_en AS category_name_en
       FROM articles a
       LEFT JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       LEFT JOIN categories c ON c.id = a.category_id
       WHERE a.id = ?`
    )
    .get(articleId) as
    | (Omit<
        ArticleRecord,
        'slug' | 'tags' | 'attachments' | 'working_copy' | 'slug_history'
      > & {
        current_slug: string | null;
      })
    | undefined;

  if (!row) return null;

  const tags = sqlite
    .prepare(
      `SELECT t.id, t.slug, t.name
       FROM article_tags at
       JOIN tags t ON t.id = at.tag_id
       WHERE at.article_id = ?
       ORDER BY t.name ASC`
    )
    .all(articleId) as { id: string; slug: string; name: string }[];

  const attachments = sqlite
    .prepare(
      `SELECT
         m.id,
         m.storage_key,
         m.kind,
         m.mime_type,
         m.original_filename,
         m.size_bytes,
         am.sort_order
       FROM article_media am
       JOIN media_assets m ON m.id = am.media_id
       WHERE am.article_id = ? AND am.usage = 'attachment'
       ORDER BY am.sort_order ASC, m.created_at ASC`
    )
    .all(articleId) as ArticleRecord['attachments'];

  const workingCopy = sqlite
    .prepare(
      `SELECT title, excerpt, content_md, base_version, updated_at
       FROM article_working_copies
       WHERE article_id = ?`
    )
    .get(articleId) as
    | {
        title: string;
        excerpt: string;
        content_md: string;
        base_version: number;
        updated_at: number;
      }
    | undefined;

  const historyRows = sqlite
    .prepare(
      `SELECT slug FROM article_slugs
       WHERE article_id = ? AND is_current = 0
       ORDER BY created_at DESC`
    )
    .all(articleId) as { slug: string }[];

  return {
    ...row,
    slug: row.current_slug ?? `a-${row.id.slice(-8).toLowerCase()}`,
    tags,
    attachments,
    working_copy: workingCopy ?? null,
    slug_history: historyRows.map((h) => h.slug),
  };
}

/**
 * 1. Create Article (Defaults: status='draft', visibility='private')
 */
export interface CreateArticleInput {
  title: string;
  excerpt?: string;
  contentMd?: string;
  slug?: string;
  lang?: 'ar' | 'en';
  dir?: 'auto' | 'rtl' | 'ltr';
  categoryId?: string | null;
  tags?: string[];
  attachmentMediaIds?: string[];
  visibility?: 'public' | 'unlisted' | 'private';
  isFeatured?: boolean;
  publishedAt?: number | null;
}

export function createArticle(
  ctx: ViewerContext,
  input: CreateArticleInput
): ArticleRecord {
  requireCap(ctx, 'write');
  runMigrations();
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const title = input.title.trim();
  if (title.length < 1 || title.length > 300) {
    throw new ValidationError('Article title must be between 1 and 300 characters.');
  }

  const excerpt = (input.excerpt ?? '').trim();
  if (excerpt.length > 600) {
    throw new ValidationError('Article excerpt cannot exceed 600 characters.');
  }

  const contentMd = input.contentMd ?? '';
  if (contentMd.length > 2_000_000) {
    throw new ValidationError('Article content cannot exceed 2,000,000 characters.');
  }

  const visibility = input.visibility ?? 'private';
  const isFeatured =
    visibility === 'public' && input.isFeatured ? 1 : 0;

  if (isFeatured === 1) {
    const currentFeaturedCount = (
      sqlite
        .prepare(
          `SELECT COUNT(*) AS c FROM articles
           WHERE is_featured = 1 AND deleted_at IS NULL AND visibility = 'public'`
        )
        .get() as { c: number }
    ).c;
    if (currentFeaturedCount >= 3) {
      throw new ValidationError(
        'You can feature at most 3 articles. Unfeature one first.'
      );
    }
  }

  let categorySlug: string | null = null;
  if (input.categoryId) {
    const cat = sqlite
      .prepare('SELECT id, slug FROM categories WHERE id = ?')
      .get(input.categoryId) as { id: string; slug: string } | undefined;
    if (!cat) {
      throw new ValidationError('Selected category does not exist.');
    }
    categorySlug = cat.slug;
  }

  const articleId = createUlid(now);
  let slugIsCustom = 0;
  let desiredSlug: string;

  if (input.slug && input.slug.trim().length > 0) {
    const cleanCustom = input.slug.trim().toLowerCase();
    if (!isValidAsciiSlug(cleanCustom)) {
      throw new ValidationError(
        'Custom slug must contain only lowercase ASCII letters, digits, and single hyphens (max 80 chars).'
      );
    }
    const existing = sqlite
      .prepare('SELECT article_id FROM article_slugs WHERE slug = ?')
      .get(cleanCustom);
    if (existing) {
      throw new ValidationError(
        `Slug "${cleanCustom}" is already in use (or reserved by a historical redirect).`
      );
    }
    desiredSlug = cleanCustom;
    slugIsCustom = 1;
  } else {
    const candidate = generateAsciiSlugCandidate(title, {
      categorySlug,
      fallbackId: articleId.slice(-8).toLowerCase(),
    });
    desiredSlug = ensureUniqueArticleSlug(sqlite, candidate.slug);
  }

  const metrics = computeContentMetrics(title, excerpt, contentMd);
  const lang = input.lang ?? metrics.detectedLang;
  const dir = input.dir ?? 'auto';
  const unlistedToken =
    visibility === 'unlisted' ? generateRandomToken(16) : null;

  const tx = sqlite.transaction(() => {
    const insertRes = sqlite
      .prepare(
        `INSERT INTO articles (
          id, title, excerpt, content_md, lang, dir, category_id,
          status, visibility, unlisted_token, is_featured,
          reading_time_min, word_count, version, slug_is_custom,
          first_published_at, published_at, content_updated_at,
          created_at, updated_at, deleted_at
        ) VALUES (
          ?, ?, ?, ?, ?, ?, ?,
          'draft', ?, ?, ?,
          ?, ?, 1, ?,
          NULL, ?, ?,
          ?, ?, NULL
        )`
      )
      .run(
        articleId,
        title,
        excerpt,
        contentMd,
        lang,
        dir,
        input.categoryId ?? null,
        visibility,
        unlistedToken,
        isFeatured,
        metrics.readingTimeMin,
        metrics.wordCount,
        slugIsCustom,
        input.publishedAt ?? null,
        now,
        now,
        now
      );

    const seq = Number(insertRes.lastInsertRowid);

    sqlite
      .prepare(
        `INSERT INTO article_slugs (slug, article_id, is_current, created_at)
         VALUES (?, ?, 1, ?)`
      )
      .run(desiredSlug, articleId, now);

    if (input.tags) {
      syncArticleTags(sqlite, articleId, input.tags, now);
    }

    if (input.attachmentMediaIds) {
      syncAttachmentArticleMedia(sqlite, articleId, input.attachmentMediaIds);
    }

    syncInlineArticleMedia(sqlite, articleId, contentMd);

    writeRevisionSnapshot(sqlite, {
      articleId,
      version: 1,
      title,
      excerpt,
      contentMd,
      contentHash: metrics.contentHash,
      metaJson: JSON.stringify({
        slug: desiredSlug,
        categoryId: input.categoryId ?? null,
        tags: input.tags ?? [],
        visibility,
        status: 'draft',
      }),
      reason: 'auto',
      now,
    });

    syncArticleFts(sqlite, seq);
  });
  tx();

  return hydrateArticleRecord(sqlite, articleId)!;
}

/**
 * 2. Update Draft or Article Metadata (with Optimistic Concurrency Control)
 */
export interface UpdateArticleInput {
  expectedVersion: number;
  title?: string;
  excerpt?: string;
  contentMd?: string;
  slug?: string;
  confirmSlugChange?: boolean;
  lang?: 'ar' | 'en';
  dir?: 'auto' | 'rtl' | 'ltr';
  categoryId?: string | null;
  tags?: string[];
  attachmentMediaIds?: string[];
  visibility?: 'public' | 'unlisted' | 'private';
  isFeatured?: boolean;
  publishedAt?: number | null;
}

export function updateArticle(
  ctx: ViewerContext,
  articleId: string,
  input: UpdateArticleInput
): ArticleRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current || current.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  if (current.version !== input.expectedVersion) {
    throw new VersionConflictError(input.expectedVersion, {
      version: current.version,
      title: current.title,
      excerpt: current.excerpt,
      contentMd: current.content_md,
    });
  }

  const nextVisibility = input.visibility ?? current.visibility;
  const goingPublic =
    nextVisibility === 'public' &&
    current.visibility !== 'public' &&
    current.status === 'published';

  if (goingPublic) {
    requireCap(ctx, 'write', { requireStepUp: true });
  }

  // If the article is already published, text edits must go through working_copy or publish
  const hasContentFieldsInInput =
    input.title !== undefined ||
    input.excerpt !== undefined ||
    input.contentMd !== undefined;

  if (current.status === 'published' && hasContentFieldsInInput) {
    const contentActuallyDiffers =
      (input.title !== undefined && input.title.trim() !== current.title) ||
      (input.excerpt !== undefined && input.excerpt.trim() !== current.excerpt) ||
      (input.contentMd !== undefined && input.contentMd !== current.content_md);

    if (contentActuallyDiffers) {
      throw new ValidationError(
        'Published article text edits must be saved to the working copy (PUT /working-copy) and applied via Publish Changes.'
      );
    }
  }

  const nextTitle =
    input.title !== undefined ? input.title.trim() : current.title;
  if (nextTitle.length < 1 || nextTitle.length > 300) {
    throw new ValidationError('Article title must be between 1 and 300 characters.');
  }

  const nextExcerpt =
    input.excerpt !== undefined ? input.excerpt.trim() : current.excerpt;
  if (nextExcerpt.length > 600) {
    throw new ValidationError('Article excerpt cannot exceed 600 characters.');
  }

  const nextContentMd =
    input.contentMd !== undefined ? input.contentMd : current.content_md;
  if (nextContentMd.length > 2_000_000) {
    throw new ValidationError('Article content cannot exceed 2,000,000 characters.');
  }

  const nextCategoryId =
    input.categoryId !== undefined ? input.categoryId : current.category_id;
  let categorySlug = current.category_slug;
  if (nextCategoryId !== current.category_id) {
    if (nextCategoryId === null) {
      categorySlug = null;
    } else {
      const cat = sqlite
        .prepare('SELECT id, slug FROM categories WHERE id = ?')
        .get(nextCategoryId) as { id: string; slug: string } | undefined;
      if (!cat) {
        throw new ValidationError('Selected category does not exist.');
      }
      categorySlug = cat.slug;
    }
  }

  // Visibility & unlisted_token rules (Phase 4 §5):
  // - To 'unlisted': generate fresh token if not already unlisted
  // - From 'unlisted': delete token (NULL) so old links never resurrect
  // - Away from 'public': automatically clear is_featured = 0
  let nextUnlistedToken = current.unlisted_token;
  if (nextVisibility === 'unlisted' && current.visibility !== 'unlisted') {
    nextUnlistedToken = generateRandomToken(16);
  } else if (nextVisibility !== 'unlisted') {
    nextUnlistedToken = null;
  }

  const requestedFeatured =
    input.isFeatured !== undefined
      ? input.isFeatured
        ? 1
        : 0
      : current.is_featured;
  const nextIsFeatured = nextVisibility === 'public' ? requestedFeatured : 0;

  if (nextIsFeatured === 1 && current.is_featured !== 1) {
    const currentFeaturedCount = (
      sqlite
        .prepare(
          `SELECT COUNT(*) AS c FROM articles
           WHERE is_featured = 1 AND deleted_at IS NULL AND visibility = 'public' AND id <> ?`
        )
        .get(articleId) as { c: number }
    ).c;
    if (currentFeaturedCount >= 3) {
      throw new ValidationError(
        'You can feature at most 3 articles. Unfeature one first.'
      );
    }
  }

  // Content update timestamp only advances when title, excerpt, or body changes
  const contentChanged =
    nextTitle !== current.title ||
    nextExcerpt !== current.excerpt ||
    nextContentMd !== current.content_md;
  const nextContentUpdatedAt = contentChanged ? now : current.content_updated_at;

  const metrics = computeContentMetrics(nextTitle, nextExcerpt, nextContentMd);
  const nextLang = input.lang ?? current.lang;
  const nextDir = input.dir ?? current.dir;
  const nextPublishedAt =
    input.publishedAt !== undefined
      ? input.publishedAt
      : current.status === 'published' && current.published_at === null
        ? now
        : current.published_at;

  const isSlugLocked = current.first_published_at !== null;
  let nextSlug = current.slug;
  let nextSlugIsCustom = current.slug_is_custom;

  if (input.slug !== undefined && input.slug.trim() !== current.slug) {
    const requestedSlug = input.slug.trim().toLowerCase();
    if (!isValidAsciiSlug(requestedSlug)) {
      throw new ValidationError(
        'Custom slug must contain only lowercase ASCII letters, digits, and single hyphens (max 80 chars).'
      );
    }

    if (isSlugLocked && !input.confirmSlugChange) {
      throw new ValidationError(
        'This article has already been published. Changing its locked slug requires confirmSlugChange=true (the previous slug will be preserved as a 301 redirect).'
      );
    }

    const collision = sqlite
      .prepare('SELECT article_id, is_current FROM article_slugs WHERE slug = ?')
      .get(requestedSlug) as
      | { article_id: string; is_current: number }
      | undefined;

    if (collision && collision.article_id !== articleId) {
      throw new ValidationError(
        `Slug "${requestedSlug}" is already used or reserved by another article.`
      );
    }

    nextSlug = requestedSlug;
    nextSlugIsCustom = 1;
  } else if (!isSlugLocked && nextSlugIsCustom === 0 && nextTitle !== current.title) {
    const candidate = generateAsciiSlugCandidate(nextTitle, {
      categorySlug,
      fallbackId: articleId.slice(-8).toLowerCase(),
    });
    nextSlug = ensureUniqueArticleSlug(sqlite, candidate.slug, articleId);
  }

  const nextVersion = current.version + 1;

  const tx = sqlite.transaction(() => {
    const upd = sqlite
      .prepare(
        `UPDATE articles
         SET title = ?,
             excerpt = ?,
             content_md = ?,
             lang = ?,
             dir = ?,
             category_id = ?,
             visibility = ?,
             unlisted_token = ?,
             is_featured = ?,
             reading_time_min = ?,
             word_count = ?,
             version = ?,
             slug_is_custom = ?,
             published_at = ?,
             content_updated_at = ?,
             updated_at = ?
         WHERE id = ? AND version = ?`
      )
      .run(
        nextTitle,
        nextExcerpt,
        nextContentMd,
        nextLang,
        nextDir,
        nextCategoryId,
        nextVisibility,
        nextUnlistedToken,
        nextIsFeatured,
        metrics.readingTimeMin,
        metrics.wordCount,
        nextVersion,
        nextSlugIsCustom,
        nextPublishedAt,
        nextContentUpdatedAt,
        now,
        articleId,
        current.version
      );

    if (upd.changes === 0) {
      const latestRow = hydrateArticleRecord(sqlite, articleId)!;
      throw new VersionConflictError(input.expectedVersion, {
        version: latestRow.version,
        title: latestRow.title,
        excerpt: latestRow.excerpt,
        contentMd: latestRow.content_md,
      });
    }

    if (nextSlug !== current.slug) {
      if (!isSlugLocked) {
        // Unpublished draft: replace the draft slug row without creating redirect clutter
        sqlite
          .prepare('DELETE FROM article_slugs WHERE article_id = ?')
          .run(articleId);
        sqlite
          .prepare(
            'INSERT INTO article_slugs (slug, article_id, is_current, created_at) VALUES (?, ?, 1, ?)'
          )
          .run(nextSlug, articleId, now);
      } else {
        // Published article: keep old slug with is_current=0 forever for 301 redirects
        sqlite
          .prepare(
            'UPDATE article_slugs SET is_current = 0 WHERE article_id = ? AND is_current = 1'
          )
          .run(articleId);
        sqlite
          .prepare(
            'INSERT OR REPLACE INTO article_slugs (slug, article_id, is_current, created_at) VALUES (?, ?, 1, ?)'
          )
          .run(nextSlug, articleId, now);
      }
    }

    if (input.tags !== undefined) {
      syncArticleTags(sqlite, articleId, input.tags, now);
    }

    if (input.attachmentMediaIds !== undefined) {
      syncAttachmentArticleMedia(sqlite, articleId, input.attachmentMediaIds);
    }

    if (contentChanged) {
      syncInlineArticleMedia(sqlite, articleId, nextContentMd);
      writeRevisionSnapshot(sqlite, {
        articleId,
        version: nextVersion,
        title: nextTitle,
        excerpt: nextExcerpt,
        contentMd: nextContentMd,
        contentHash: metrics.contentHash,
        metaJson: JSON.stringify({
          slug: nextSlug,
          categoryId: nextCategoryId,
          tags: input.tags ?? current.tags.map((t) => t.name),
          visibility: nextVisibility,
          status: current.status,
        }),
        reason: 'auto',
        now,
      });
    }

    if (goingPublic) {
      sqlite
        .prepare(
          `INSERT INTO security_events (type, authenticator_id, detail, created_at)
           VALUES ('article_public', ?, ?, ?)`
        )
        .run(
          ctx.authenticatorId ?? null,
          JSON.stringify({ articleId, slug: nextSlug }),
          now
        );
    }

    syncArticleFts(sqlite, current.seq);
  });
  tx();

  return hydrateArticleRecord(sqlite, articleId)!;
}

/**
 * 3. Working Copy Autosave for Already-Published Articles
 * Never modifies the live `articles` row or `articles_fts` until `publishArticle()` is called.
 */
export interface SaveWorkingCopyInput {
  title: string;
  excerpt?: string;
  contentMd: string;
  baseVersion?: number;
}

export function saveWorkingCopy(
  ctx: ViewerContext,
  articleId: string,
  input: SaveWorkingCopyInput
): ArticleRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current || current.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  if (current.status !== 'published') {
    throw new ValidationError(
      'Working copies are only used for already-published articles. Save drafts directly via PATCH /api/admin/articles/:id.'
    );
  }

  const title = input.title.trim();
  if (title.length < 1 || title.length > 300) {
    throw new ValidationError('Working copy title must be between 1 and 300 characters.');
  }
  const excerpt = (input.excerpt ?? current.excerpt).trim();
  if (excerpt.length > 600) {
    throw new ValidationError('Working copy excerpt cannot exceed 600 characters.');
  }
  const contentMd = input.contentMd;
  if (contentMd.length > 2_000_000) {
    throw new ValidationError('Working copy content cannot exceed 2,000,000 characters.');
  }

  const baseVersion =
    input.baseVersion ??
    current.working_copy?.base_version ??
    current.version;

  const metrics = computeContentMetrics(title, excerpt, contentMd);

  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        `INSERT INTO article_working_copies (
          article_id, title, excerpt, content_md, base_version, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(article_id) DO UPDATE SET
          title = excluded.title,
          excerpt = excluded.excerpt,
          content_md = excluded.content_md,
          base_version = excluded.base_version,
          updated_at = excluded.updated_at`
      )
      .run(articleId, title, excerpt, contentMd, baseVersion, now);

    writeRevisionSnapshot(sqlite, {
      articleId,
      version: current.version,
      title,
      excerpt,
      contentMd,
      contentHash: metrics.contentHash,
      metaJson: JSON.stringify({
        slug: current.slug,
        workingCopy: true,
        baseVersion,
      }),
      reason: 'auto',
      now,
    });
  });
  tx();

  return hydrateArticleRecord(sqlite, articleId)!;
}

export function discardWorkingCopy(
  ctx: ViewerContext,
  articleId: string
): ArticleRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current || current.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  sqlite
    .prepare('DELETE FROM article_working_copies WHERE article_id = ?')
    .run(articleId);

  return hydrateArticleRecord(sqlite, articleId)!;
}

/**
 * 4. Publish / Publish Changes (Phase 4 §5 Transaction Specification)
 */
export interface PublishArticleInput {
  expectedVersion?: number;
  forceOverwriteConflict?: boolean;
}

export function publishArticle(
  ctx: ViewerContext,
  articleId: string,
  input: PublishArticleInput = {}
): ArticleRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current || current.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  // Step-up required when publishing to `public`
  if (current.visibility === 'public') {
    requireCap(ctx, 'write', { requireStepUp: true });
  }

  if (
    input.expectedVersion !== undefined &&
    current.version !== input.expectedVersion &&
    !input.forceOverwriteConflict
  ) {
    throw new VersionConflictError(input.expectedVersion, {
      version: current.version,
      title: current.title,
      excerpt: current.excerpt,
      contentMd: current.content_md,
    });
  }

  const wc = current.working_copy;
  if (
    wc &&
    wc.base_version !== current.version &&
    !input.forceOverwriteConflict
  ) {
    throw new VersionConflictError(wc.base_version, {
      version: current.version,
      title: current.title,
      excerpt: current.excerpt,
      contentMd: current.content_md,
    });
  }

  const finalTitle = wc ? wc.title : current.title;
  const finalExcerpt = wc ? wc.excerpt : current.excerpt;
  const finalContentMd = wc ? wc.content_md : current.content_md;
  const metrics = computeContentMetrics(
    finalTitle,
    finalExcerpt,
    finalContentMd
  );

  const firstPublishedAt = current.first_published_at ?? now;
  const publishedAt = current.published_at ?? now;
  const nextVersion = current.version + 1;

  const tx = sqlite.transaction(() => {
    if (wc && input.forceOverwriteConflict && wc.base_version !== current.version) {
      // Take a pre_restore snapshot of the live version before overwriting
      const liveMetrics = computeContentMetrics(
        current.title,
        current.excerpt,
        current.content_md
      );
      writeRevisionSnapshot(sqlite, {
        articleId,
        version: current.version,
        title: current.title,
        excerpt: current.excerpt,
        contentMd: current.content_md,
        contentHash: liveMetrics.contentHash,
        metaJson: JSON.stringify({ slug: current.slug, conflictBackup: true }),
        reason: 'pre_restore',
        now,
      });
    }

    const upd = sqlite
      .prepare(
        `UPDATE articles
         SET title = ?,
             excerpt = ?,
             content_md = ?,
             status = 'published',
             reading_time_min = ?,
             word_count = ?,
             version = ?,
             first_published_at = ?,
             published_at = ?,
             content_updated_at = ?,
             updated_at = ?
         WHERE id = ? AND version = ?`
      )
      .run(
        finalTitle,
        finalExcerpt,
        finalContentMd,
        metrics.readingTimeMin,
        metrics.wordCount,
        nextVersion,
        firstPublishedAt,
        publishedAt,
        now,
        now,
        articleId,
        current.version
      );

    if (upd.changes === 0) {
      const latest = hydrateArticleRecord(sqlite, articleId)!;
      throw new VersionConflictError(current.version, {
        version: latest.version,
        title: latest.title,
        excerpt: latest.excerpt,
        contentMd: latest.content_md,
      });
    }

    sqlite
      .prepare('DELETE FROM article_working_copies WHERE article_id = ?')
      .run(articleId);

    syncInlineArticleMedia(sqlite, articleId, finalContentMd);

    writeRevisionSnapshot(sqlite, {
      articleId,
      version: nextVersion,
      title: finalTitle,
      excerpt: finalExcerpt,
      contentMd: finalContentMd,
      contentHash: metrics.contentHash,
      metaJson: JSON.stringify({
        slug: current.slug,
        categoryId: current.category_id,
        tags: current.tags.map((t) => t.name),
        visibility: current.visibility,
        status: 'published',
      }),
      reason: 'publish',
      now,
    });

    if (current.visibility === 'public' && current.status !== 'published') {
      sqlite
        .prepare(
          `INSERT INTO security_events (type, authenticator_id, detail, created_at)
           VALUES ('article_public', ?, ?, ?)`
        )
        .run(
          ctx.authenticatorId ?? null,
          JSON.stringify({ articleId, slug: current.slug }),
          now
        );
    }

    syncArticleFts(sqlite, current.seq);
  });
  tx();

  return hydrateArticleRecord(sqlite, articleId)!;
}

/**
 * 5. Unpublish Article (Applies any pending working copy so edits are never stranded)
 */
export function unpublishArticle(
  ctx: ViewerContext,
  articleId: string
): ArticleRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current || current.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  const wc = current.working_copy;
  const finalTitle = wc ? wc.title : current.title;
  const finalExcerpt = wc ? wc.excerpt : current.excerpt;
  const finalContentMd = wc ? wc.content_md : current.content_md;
  const metrics = computeContentMetrics(
    finalTitle,
    finalExcerpt,
    finalContentMd
  );
  const nextVersion = current.version + 1;

  const tx = sqlite.transaction(() => {
    const liveMetrics = computeContentMetrics(
      current.title,
      current.excerpt,
      current.content_md
    );
    writeRevisionSnapshot(sqlite, {
      articleId,
      version: current.version,
      title: current.title,
      excerpt: current.excerpt,
      contentMd: current.content_md,
      contentHash: liveMetrics.contentHash,
      metaJson: JSON.stringify({
        slug: current.slug,
        visibility: current.visibility,
        status: current.status,
      }),
      reason: 'unpublish',
      now,
    });

    sqlite
      .prepare(
        `UPDATE articles
         SET title = ?,
             excerpt = ?,
             content_md = ?,
             status = 'draft',
             reading_time_min = ?,
             word_count = ?,
             version = ?,
             content_updated_at = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        finalTitle,
        finalExcerpt,
        finalContentMd,
        metrics.readingTimeMin,
        metrics.wordCount,
        nextVersion,
        wc ? now : current.content_updated_at,
        now,
        articleId
      );

    sqlite
      .prepare('DELETE FROM article_working_copies WHERE article_id = ?')
      .run(articleId);

    syncInlineArticleMedia(sqlite, articleId, finalContentMd);
    syncArticleFts(sqlite, current.seq);
  });
  tx();

  return hydrateArticleRecord(sqlite, articleId)!;
}

/**
 * 6. Rotate Unlisted Token (Immediately invalidates previous /u/[token] URL)
 */
export function rotateUnlistedToken(
  ctx: ViewerContext,
  articleId: string
): { unlistedToken: string; version: number } {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current || current.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }
  if (current.visibility !== 'unlisted') {
    throw new ValidationError(
      'Can only rotate the unlisted token for an article with visibility="unlisted".'
    );
  }

  const newToken = generateRandomToken(16);
  const nextVersion = current.version + 1;

  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        'UPDATE articles SET unlisted_token = ?, version = ?, updated_at = ? WHERE id = ?'
      )
      .run(newToken, nextVersion, now, articleId);

    sqlite
      .prepare(
        `INSERT INTO security_events (type, authenticator_id, detail, created_at)
         VALUES ('token_rotated', ?, ?, ?)`
      )
      .run(
        ctx.authenticatorId ?? null,
        JSON.stringify({ articleId, slug: current.slug }),
        now
      );
  });
  tx();

  return { unlistedToken: newToken, version: nextVersion };
}

/**
 * 7. Soft Delete (Move to Trash), Restore, and Permanent Delete
 */
export function trashArticle(
  ctx: ViewerContext,
  articleId: string
): ArticleRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  const nextVersion = current.version + 1;
  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        'UPDATE articles SET deleted_at = ?, version = ?, updated_at = ? WHERE id = ?'
      )
      .run(now, nextVersion, now, articleId);

    // Removes trashed article from FTS5 index
    syncArticleFts(sqlite, current.seq);
  });
  tx();

  return hydrateArticleRecord(sqlite, articleId)!;
}

export function restoreArticleFromTrash(
  ctx: ViewerContext,
  articleId: string
): ArticleRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  const restoresLivePublicArticle =
    current.status === 'published' && current.visibility === 'public';
  if (restoresLivePublicArticle) {
    requireCap(ctx, 'write', { requireStepUp: true });
  }

  const nextVersion = current.version + 1;
  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        'UPDATE articles SET deleted_at = NULL, version = ?, updated_at = ? WHERE id = ?'
      )
      .run(nextVersion, now, articleId);

    if (restoresLivePublicArticle) {
      sqlite
        .prepare(
          `INSERT INTO security_events (type, authenticator_id, detail, created_at)
           VALUES ('article_public', ?, ?, ?)`
        )
        .run(
          ctx.authenticatorId ?? null,
          JSON.stringify({
            articleId,
            slug: current.slug,
            via: 'restore_from_trash',
          }),
          now
        );
    }

    // Re-indexes restored article into FTS5
    syncArticleFts(sqlite, current.seq);
  });
  tx();

  return hydrateArticleRecord(sqlite, articleId)!;
}

export function permanentlyDeleteArticle(
  ctx: ViewerContext,
  articleId: string
): void {
  requireCap(ctx, 'write', { requireStepUp: true });
  const { sqlite } = getWriteDb();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  const tx = sqlite.transaction(() => {
    sqlite
      .prepare('DELETE FROM articles_fts WHERE rowid = ?')
      .run(current.seq);
    sqlite.prepare('DELETE FROM articles WHERE id = ?').run(articleId);
  });
  tx();
}

/**
 * Bulk Empty Trash (`DELETE /api/admin/trash`):
 * Permanently deletes all soft-deleted articles (`deleted_at IS NOT NULL`) in a single transaction.
 * Requires `write` + fresh 5-minute Windows Hello step-up verification.
 */
export function emptyTrashArticles(ctx: ViewerContext): {
  deletedCount: number;
  deletedIds: string[];
} {
  requireCap(ctx, 'write', { requireStepUp: true });
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const trashedRows = sqlite
    .prepare('SELECT id, seq FROM articles WHERE deleted_at IS NOT NULL')
    .all() as { id: string; seq: number }[];
  const deletedIds = trashedRows.map((r) => r.id);

  const tx = sqlite.transaction(() => {
    const delFts = sqlite.prepare('DELETE FROM articles_fts WHERE rowid = ?');
    const delArt = sqlite.prepare('DELETE FROM articles WHERE id = ?');
    for (const row of trashedRows) {
      delFts.run(row.seq);
      delArt.run(row.id);
    }
    sqlite
      .prepare(
        `INSERT INTO security_events (type, authenticator_id, detail, created_at)
         VALUES ('empty_trash', ?, ?, ?)`
      )
      .run(
        ctx.authenticatorId ?? null,
        JSON.stringify({ deletedCount: trashedRows.length, deletedIds }),
        now
      );
  });
  tx();

  return { deletedCount: trashedRows.length, deletedIds };
}

/**
 * 8. Revisions: List, Manual Snapshot, and Restore (with automatic pre_restore snapshot)
 */
export interface ArticleRevisionRecord {
  id: string;
  article_id: string;
  version: number;
  title: string;
  excerpt: string;
  content_md: string;
  meta_json: string | null;
  content_hash: string;
  reason: 'auto' | 'manual' | 'publish' | 'unpublish' | 'pre_restore';
  created_at: number;
}

export function listArticleRevisions(
  ctx: ViewerContext,
  articleId: string
): ArticleRevisionRecord[] {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');

  const exists = sqlite
    .prepare('SELECT id FROM articles WHERE id = ?')
    .get(articleId);
  if (!exists) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  return sqlite
    .prepare(
      `SELECT id, article_id, version, title, excerpt, content_md,
              meta_json, content_hash, reason, created_at
       FROM article_revisions
       WHERE article_id = ?
       ORDER BY created_at DESC, rowid DESC`
    )
    .all(articleId) as ArticleRevisionRecord[];
}

export function createManualRevision(
  ctx: ViewerContext,
  articleId: string
): ArticleRevisionRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current || current.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  const sourceTitle = current.working_copy?.title ?? current.title;
  const sourceExcerpt = current.working_copy?.excerpt ?? current.excerpt;
  const sourceContentMd =
    current.working_copy?.content_md ?? current.content_md;
  const metrics = computeContentMetrics(
    sourceTitle,
    sourceExcerpt,
    sourceContentMd
  );

  const revId = writeRevisionSnapshot(sqlite, {
    articleId,
    version: current.version,
    title: sourceTitle,
    excerpt: sourceExcerpt,
    contentMd: sourceContentMd,
    contentHash: metrics.contentHash,
    metaJson: JSON.stringify({
      slug: current.slug,
      fromWorkingCopy: Boolean(current.working_copy),
    }),
    reason: 'manual',
    now,
  })!;

  return sqlite
    .prepare('SELECT * FROM article_revisions WHERE id = ?')
    .get(revId) as ArticleRevisionRecord;
}

export function restoreArticleRevision(
  ctx: ViewerContext,
  articleId: string,
  revisionId: string
): ArticleRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const current = hydrateArticleRecord(sqlite, articleId);
  if (!current || current.deleted_at !== null) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  const targetRev = sqlite
    .prepare(
      'SELECT * FROM article_revisions WHERE id = ? AND article_id = ?'
    )
    .get(revisionId, articleId) as ArticleRevisionRecord | undefined;

  if (!targetRev) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Revision not found.');
  }

  const activeTitle = current.working_copy?.title ?? current.title;
  const activeExcerpt = current.working_copy?.excerpt ?? current.excerpt;
  const activeContentMd =
    current.working_copy?.content_md ?? current.content_md;
  const activeMetrics = computeContentMetrics(
    activeTitle,
    activeExcerpt,
    activeContentMd
  );

  const restoredMetrics = computeContentMetrics(
    targetRev.title,
    targetRev.excerpt,
    targetRev.content_md
  );

  const tx = sqlite.transaction(() => {
    // 1. Always take a `pre_restore` snapshot of the current text first
    writeRevisionSnapshot(sqlite, {
      articleId,
      version: current.version,
      title: activeTitle,
      excerpt: activeExcerpt,
      contentMd: activeContentMd,
      contentHash: activeMetrics.contentHash,
      metaJson: JSON.stringify({
        slug: current.slug,
        beforeRestoringRevisionId: revisionId,
      }),
      reason: 'pre_restore',
      now,
    });

    if (current.status === 'published') {
      // For a published article, restore into the working copy so live site isn't mutated until Publish Changes
      sqlite
        .prepare(
          `INSERT INTO article_working_copies (
            article_id, title, excerpt, content_md, base_version, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?)
          ON CONFLICT(article_id) DO UPDATE SET
            title = excluded.title,
            excerpt = excluded.excerpt,
            content_md = excluded.content_md,
            base_version = excluded.base_version,
            updated_at = excluded.updated_at`
        )
        .run(
          articleId,
          targetRev.title,
          targetRev.excerpt,
          targetRev.content_md,
          current.version,
          now
        );
    } else {
      // For a draft, restore directly into articles
      const nextVersion = current.version + 1;
      sqlite
        .prepare(
          `UPDATE articles
           SET title = ?,
               excerpt = ?,
               content_md = ?,
               reading_time_min = ?,
               word_count = ?,
               version = ?,
               content_updated_at = ?,
               updated_at = ?
           WHERE id = ?`
        )
        .run(
          targetRev.title,
          targetRev.excerpt,
          targetRev.content_md,
          restoredMetrics.readingTimeMin,
          restoredMetrics.wordCount,
          nextVersion,
          now,
          now,
          articleId
        );
      syncInlineArticleMedia(sqlite, articleId, targetRev.content_md);
      syncArticleFts(sqlite, current.seq);
    }
  });
  tx();

  return hydrateArticleRecord(sqlite, articleId)!;
}

/**
 * 9. Queries: Admin Workspace, Trash, Desk Summary, and Public/Reader Slug & Token Resolution
 */
export function getAdminArticleById(
  ctx: ViewerContext,
  articleId: string
): ArticleRecord {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');
  const record = hydrateArticleRecord(sqlite, articleId);
  if (!record) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }
  return record;
}

export interface WorkspaceListFilters {
  status?: 'draft' | 'published';
  visibility?: 'public' | 'unlisted' | 'private';
  categoryId?: string;
  isFeatured?: boolean;
  hasWorkingCopy?: boolean;
  query?: string;
}

export function listWorkspaceArticles(
  ctx: ViewerContext,
  filters: WorkspaceListFilters = {}
): ArticleRecord[] {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');

  const clauses: string[] = [workspaceSqlPredicate('a')];
  const params: unknown[] = [];

  if (filters.status) {
    clauses.push('a.status = ?');
    params.push(filters.status);
  }
  if (filters.visibility) {
    clauses.push('a.visibility = ?');
    params.push(filters.visibility);
  }
  if (filters.categoryId) {
    clauses.push('a.category_id = ?');
    params.push(filters.categoryId);
  }
  if (filters.isFeatured !== undefined) {
    clauses.push('a.is_featured = ?');
    params.push(filters.isFeatured ? 1 : 0);
  }
  if (filters.hasWorkingCopy) {
    clauses.push(
      'EXISTS (SELECT 1 FROM article_working_copies wc WHERE wc.article_id = a.id)'
    );
  }
  if (filters.query && filters.query.trim().length > 0) {
    clauses.push('(a.title LIKE ? OR a.excerpt LIKE ?)');
    const q = `%${filters.query.trim()}%`;
    params.push(q, q);
  }

  const idRows = sqlite
    .prepare(
      `SELECT a.id FROM articles a
       WHERE ${clauses.join(' AND ')}
       ORDER BY a.updated_at DESC, a.seq DESC`
    )
    .all(...params) as { id: string }[];

  return idRows
    .map((r) => hydrateArticleRecord(sqlite, r.id))
    .filter((r): r is ArticleRecord => r !== null);
}

export function listTrashArticles(ctx: ViewerContext): ArticleRecord[] {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');

  const idRows = sqlite
    .prepare(
      `SELECT a.id FROM articles a
       WHERE ${trashSqlPredicate('a')}
       ORDER BY a.deleted_at DESC, a.seq DESC`
    )
    .all() as { id: string }[];

  return idRows
    .map((r) => hydrateArticleRecord(sqlite, r.id))
    .filter((r): r is ArticleRecord => r !== null);
}

export function getDeskSummary(ctx: ViewerContext) {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');

  const counts = sqlite
    .prepare(
      `SELECT
         SUM(CASE WHEN deleted_at IS NULL AND status = 'published' THEN 1 ELSE 0 END) AS published,
         SUM(CASE WHEN deleted_at IS NULL AND status = 'draft' THEN 1 ELSE 0 END) AS drafts,
         SUM(CASE WHEN deleted_at IS NULL AND visibility = 'private' THEN 1 ELSE 0 END) AS private_count,
         SUM(CASE WHEN deleted_at IS NULL AND visibility = 'unlisted' THEN 1 ELSE 0 END) AS unlisted_count,
         SUM(CASE WHEN deleted_at IS NOT NULL THEN 1 ELSE 0 END) AS trash_count,
         (SELECT COUNT(*) FROM article_working_copies wc JOIN articles a ON a.id = wc.article_id WHERE a.deleted_at IS NULL) AS working_copies_count
       FROM articles`
    )
    .get() as {
    published: number | null;
    drafts: number | null;
    private_count: number | null;
    unlisted_count: number | null;
    trash_count: number | null;
    working_copies_count: number | null;
  };

  return {
    published: counts.published ?? 0,
    drafts: counts.drafts ?? 0,
    privateCount: counts.private_count ?? 0,
    unlistedCount: counts.unlisted_count ?? 0,
    trashCount: counts.trash_count ?? 0,
    workingCopiesCount: counts.working_copies_count ?? 0,
  };
}

/**
 * Resolves `/articles/[slug]` respecting the viewer's `readableBySlug` policy and 301 redirect history.
 * - If the target article does not pass `isArticleReadableBySlug(ctx, article)`, returns `{ kind: 'not_found' }`
 *   even if the slug exists in `article_slugs` (prevents existence leaks via historical redirects!).
 * - If the slug is historical (`is_current = 0`) and the target article IS readable by `ctx`,
 *   returns `{ kind: 'redirect', destinationSlug: article.slug }`.
 */
export function resolveArticleBySlug(
  ctx: ViewerContext,
  slug: string
):
  | { kind: 'match'; article: ArticleRecord }
  | { kind: 'redirect'; destinationSlug: string }
  | { kind: 'admin_preview_redirect'; articleId: string }
  | { kind: 'not_found' } {
  const { sqlite } = getDbForContext(ctx, 'read');

  const slugRow = sqlite
    .prepare(
      'SELECT article_id, is_current FROM article_slugs WHERE slug = ?'
    )
    .get(slug.toLowerCase()) as
    | { article_id: string; is_current: number }
    | undefined;

  if (!slugRow) {
    return { kind: 'not_found' };
  }

  const article = hydrateArticleRecord(sqlite, slugRow.article_id);
  if (!article || article.deleted_at !== null) {
    return { kind: 'not_found' };
  }

  if (!isArticleReadableBySlug(ctx, article)) {
    // Phase 2 v2 §1.1: `/articles/[slug]` never serves drafts or unlisted, even to admin;
    // admin is redirected to the admin preview/editor instead.
    if (ctx.role === 'admin') {
      return { kind: 'admin_preview_redirect', articleId: article.id };
    }
    return { kind: 'not_found' };
  }

  if (slugRow.is_current === 0) {
    return {
      kind: 'redirect',
      destinationSlug: article.slug,
    };
  }

  return {
    kind: 'match',
    article,
  };
}

/**
 * Resolves `/u/[token]` for unlisted published articles.
 */
export function resolveArticleByUnlistedToken(
  ctx: ViewerContext,
  token: string
): ArticleRecord | null {
  if (!token || ctx.role === 'recovery') return null;
  const { sqlite } = getDbForContext(ctx, 'read');

  const row = sqlite
    .prepare(
      `SELECT id FROM articles
       WHERE unlisted_token = ?
         AND status = 'published'
         AND visibility = 'unlisted'
         AND deleted_at IS NULL`
    )
    .get(token) as { id: string } | undefined;

  if (!row) return null;

  const article = hydrateArticleRecord(sqlite, row.id);
  if (!article || !isArticleReadableByToken(ctx, article, token)) {
    return null;
  }

  return article;
}

/**
 * Lists public/reader-listable articles using the literal partial index predicate (`idx_list_public` / `idx_list_reader`).
 */
export function listReadableArticles(
  ctx: ViewerContext,
  limit = 20,
  offset = 0
): ArticleRecord[] {
  const { sqlite } = getDbForContext(ctx, 'read');
  const whereClause = listableSqlPredicate(ctx, 'a');

  const rows = sqlite
    .prepare(
      `SELECT a.id FROM articles a
       WHERE ${whereClause}
       ORDER BY a.published_at DESC, a.seq DESC
       LIMIT ? OFFSET ?`
    )
    .all(limit, offset) as { id: string }[];

  return rows
    .map((r) => hydrateArticleRecord(sqlite, r.id))
    .filter((r): r is ArticleRecord => r !== null);
}

/**
 * Taxonomy helpers for Categories & Tags
 */
export interface CategoryRecord {
  id: string;
  slug: string;
  name_ar: string;
  name_en: string;
  description_ar: string;
  description_en: string;
  sort_order: number;
}

export function listAllCategories(ctx: ViewerContext): CategoryRecord[] {
  const { sqlite } = getDbForContext(ctx, 'read');
  return sqlite
    .prepare(
      'SELECT id, slug, name_ar, name_en, description_ar, description_en, sort_order FROM categories ORDER BY sort_order ASC, name_ar ASC'
    )
    .all() as CategoryRecord[];
}

export function createCategory(
  ctx: ViewerContext,
  input: {
    nameAr: string;
    nameEn: string;
    slug?: string;
    descriptionAr?: string;
    descriptionEn?: string;
    sortOrder?: number;
  }
): CategoryRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const nameAr = input.nameAr.trim();
  const nameEn = input.nameEn.trim();
  if (!nameAr || !nameEn) {
    throw new ValidationError('Both Arabic and English category names are required.');
  }

  const id = createUlid(now);
  const rawSlug =
    input.slug?.trim().toLowerCase() ||
    generateAsciiSlugCandidate(nameEn, {
      fallbackId: id.slice(-6).toLowerCase(),
    }).slug;

  if (!isValidAsciiSlug(rawSlug) || rawSlug.length > 60) {
    throw new ValidationError('Category slug must be valid lowercase ASCII (max 60 chars).');
  }

  sqlite
    .prepare(
      `INSERT INTO categories (
        id, slug, name_ar, name_en, description_ar, description_en, sort_order, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      rawSlug,
      nameAr,
      nameEn,
      (input.descriptionAr ?? '').trim(),
      (input.descriptionEn ?? '').trim(),
      input.sortOrder ?? 0,
      now,
      now
    );

  return sqlite
    .prepare('SELECT * FROM categories WHERE id = ?')
    .get(id) as CategoryRecord;
}
