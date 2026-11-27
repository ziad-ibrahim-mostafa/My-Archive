import { getWriteDb } from '@/lib/db';
import { createUlid } from '@/lib/ulid';
import type { ViewerContext } from '@/lib/auth/session';
import {
  AuthorizationError,
  getDbForContext,
  requireCap,
} from '@/lib/auth/guards';
import { generateAsciiSlugCandidate, isValidAsciiSlug } from '@/lib/slug';
import {
  syncArticleFts,
  ValidationError,
  type CategoryRecord,
} from '@/lib/services/articles';

export interface AdminCategoryRecord extends CategoryRecord {
  created_at: number;
  updated_at: number;
  article_count: number;
  total_article_count: number;
}

export interface AdminTagRecord {
  id: string;
  slug: string;
  name: string;
  created_at: number;
  article_count: number;
}

export function listAdminCategoriesWithCounts(
  ctx: ViewerContext
): AdminCategoryRecord[] {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');

  return sqlite
    .prepare(
      `SELECT
         c.id,
         c.slug,
         c.name_ar,
         c.name_en,
         c.description_ar,
         c.description_en,
         c.sort_order,
         c.created_at,
         c.updated_at,
         COALESCE(SUM(CASE WHEN a.id IS NOT NULL AND a.deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS article_count,
         COUNT(a.id) AS total_article_count
       FROM categories c
       LEFT JOIN articles a ON a.category_id = c.id
       GROUP BY c.id
       ORDER BY c.sort_order ASC, c.name_ar ASC`
    )
    .all() as AdminCategoryRecord[];
}

export function updateCategory(
  ctx: ViewerContext,
  categoryId: string,
  input: {
    nameAr?: string;
    nameEn?: string;
    slug?: string;
    descriptionAr?: string;
    descriptionEn?: string;
    sortOrder?: number;
  }
): AdminCategoryRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const existing = sqlite
    .prepare('SELECT * FROM categories WHERE id = ?')
    .get(categoryId) as
    | (CategoryRecord & { created_at: number; updated_at: number })
    | undefined;

  if (!existing) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Category not found.');
  }

  const nameAr =
    input.nameAr !== undefined ? input.nameAr.trim() : existing.name_ar;
  const nameEn =
    input.nameEn !== undefined ? input.nameEn.trim() : existing.name_en;
  if (!nameAr || !nameEn) {
    throw new ValidationError(
      'Both Arabic and English category names are required.'
    );
  }

  const nextSlug =
    input.slug !== undefined ? input.slug.trim().toLowerCase() : existing.slug;
  if (!isValidAsciiSlug(nextSlug) || nextSlug.length > 60) {
    throw new ValidationError(
      'Category slug must be valid lowercase ASCII (max 60 chars).'
    );
  }

  const slugCollision = sqlite
    .prepare('SELECT id FROM categories WHERE slug = ? AND id <> ?')
    .get(nextSlug, categoryId);
  if (slugCollision) {
    throw new ValidationError(`Category slug "${nextSlug}" is already in use.`);
  }

  const descriptionAr =
    input.descriptionAr !== undefined
      ? input.descriptionAr.trim()
      : existing.description_ar;
  const descriptionEn =
    input.descriptionEn !== undefined
      ? input.descriptionEn.trim()
      : existing.description_en;
  const sortOrder =
    input.sortOrder !== undefined
      ? Math.trunc(input.sortOrder)
      : existing.sort_order;

  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        `UPDATE categories
         SET slug = ?,
             name_ar = ?,
             name_en = ?,
             description_ar = ?,
             description_en = ?,
             sort_order = ?,
             updated_at = ?
         WHERE id = ?`
      )
      .run(
        nextSlug,
        nameAr,
        nameEn,
        descriptionAr,
        descriptionEn,
        sortOrder,
        now,
        categoryId
      );

    const affected = sqlite
      .prepare(
        'SELECT seq FROM articles WHERE category_id = ? AND deleted_at IS NULL'
      )
      .all(categoryId) as { seq: number }[];

    for (const row of affected) {
      syncArticleFts(sqlite, row.seq);
    }
  });
  tx();

  return sqlite
    .prepare(
      `SELECT
         c.*,
         COALESCE(SUM(CASE WHEN a.id IS NOT NULL AND a.deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS article_count,
         COUNT(a.id) AS total_article_count
       FROM categories c
       LEFT JOIN articles a ON a.category_id = c.id
       WHERE c.id = ?
       GROUP BY c.id`
    )
    .get(categoryId) as AdminCategoryRecord;
}

export function deleteCategory(
  ctx: ViewerContext,
  categoryId: string,
  options?: { moveToCategoryId?: string | null }
): { deletedId: string; movedArticlesCount: number } {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const existing = sqlite
    .prepare('SELECT id FROM categories WHERE id = ?')
    .get(categoryId);
  if (!existing) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Category not found.');
  }

  const refCountRow = sqlite
    .prepare('SELECT COUNT(*) AS count FROM articles WHERE category_id = ?')
    .get(categoryId) as { count: number };

  let targetCategoryId: string | null | undefined = options?.moveToCategoryId;
  if (typeof targetCategoryId === 'string' && targetCategoryId.trim() === '') {
    targetCategoryId = null;
  }

  if (refCountRow.count > 0 && targetCategoryId === undefined) {
    throw new ValidationError(
      'Category still has assigned articles. Provide moveToCategoryId (target category ID or null) to reassign them before deletion.'
    );
  }

  if (targetCategoryId === categoryId) {
    throw new ValidationError(
      'Destination category cannot be the category being deleted.'
    );
  }

  if (typeof targetCategoryId === 'string') {
    const targetExists = sqlite
      .prepare('SELECT id FROM categories WHERE id = ?')
      .get(targetCategoryId);
    if (!targetExists) {
      throw new ValidationError('Destination category does not exist.');
    }
  }

  const tx = sqlite.transaction(() => {
    const nonDeletedAffected = sqlite
      .prepare(
        'SELECT seq FROM articles WHERE category_id = ? AND deleted_at IS NULL'
      )
      .all(categoryId) as { seq: number }[];

    if (refCountRow.count > 0) {
      sqlite
        .prepare(
          'UPDATE articles SET category_id = ?, updated_at = ? WHERE category_id = ?'
        )
        .run(targetCategoryId ?? null, now, categoryId);
    }

    sqlite.prepare('DELETE FROM categories WHERE id = ?').run(categoryId);

    for (const row of nonDeletedAffected) {
      syncArticleFts(sqlite, row.seq);
    }
  });
  tx();

  return {
    deletedId: categoryId,
    movedArticlesCount: refCountRow.count,
  };
}

export function listAdminTagsWithCounts(ctx: ViewerContext): AdminTagRecord[] {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');

  return sqlite
    .prepare(
      `SELECT
         t.id,
         t.slug,
         t.name,
         t.created_at,
         COALESCE(SUM(CASE WHEN a.id IS NOT NULL AND a.deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS article_count
       FROM tags t
       LEFT JOIN article_tags at ON at.tag_id = t.id
       LEFT JOIN articles a ON a.id = at.article_id
       GROUP BY t.id
       ORDER BY article_count DESC, t.name ASC`
    )
    .all() as AdminTagRecord[];
}

export function createTag(
  ctx: ViewerContext,
  input: { name: string; slug?: string }
): AdminTagRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const cleanName = input.name.trim().replace(/^#+/, '').trim();
  if (cleanName.length < 1 || cleanName.length > 50) {
    throw new ValidationError('Tag name must be between 1 and 50 characters.');
  }

  const existingByName = sqlite
    .prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE')
    .get(cleanName);
  if (existingByName) {
    throw new ValidationError(`Tag "${cleanName}" already exists.`);
  }

  const tagId = createUlid(now);
  let finalSlug: string;

  if (input.slug && input.slug.trim().length > 0) {
    const requestedSlug = input.slug.trim().toLowerCase();
    if (!isValidAsciiSlug(requestedSlug) || requestedSlug.length > 60) {
      throw new ValidationError(
        'Tag slug must be valid lowercase ASCII (max 60 chars).'
      );
    }
    const existingSlug = sqlite
      .prepare('SELECT id FROM tags WHERE slug = ?')
      .get(requestedSlug);
    if (existingSlug) {
      throw new ValidationError(`Tag slug "${requestedSlug}" is already in use.`);
    }
    finalSlug = requestedSlug;
  } else {
    const candidate = generateAsciiSlugCandidate(cleanName, {
      fallbackId: tagId.slice(-8).toLowerCase(),
    }).slug.slice(0, 50);
    finalSlug = candidate;
    let suffix = 2;
    const findTagSlug = sqlite.prepare('SELECT id FROM tags WHERE slug = ?');
    while (findTagSlug.get(finalSlug)) {
      finalSlug = `${candidate.slice(0, 45)}-${suffix++}`;
    }
  }

  sqlite
    .prepare('INSERT INTO tags (id, slug, name, created_at) VALUES (?, ?, ?, ?)')
    .run(tagId, finalSlug, cleanName, now);

  return {
    id: tagId,
    slug: finalSlug,
    name: cleanName,
    created_at: now,
    article_count: 0,
  };
}

export function renameTag(
  ctx: ViewerContext,
  tagId: string,
  input: { name: string }
): AdminTagRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();

  const existing = sqlite
    .prepare('SELECT * FROM tags WHERE id = ?')
    .get(tagId) as { id: string; slug: string; name: string; created_at: number } | undefined;

  if (!existing) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Tag not found.');
  }

  const cleanName = input.name.trim().replace(/^#+/, '').trim();
  if (cleanName.length < 1 || cleanName.length > 50) {
    throw new ValidationError('Tag name must be between 1 and 50 characters.');
  }

  const conflict = sqlite
    .prepare('SELECT id FROM tags WHERE name = ? COLLATE NOCASE AND id <> ?')
    .get(cleanName, tagId);
  if (conflict) {
    throw new ValidationError(`Another tag named "${cleanName}" already exists.`);
  }

  const tx = sqlite.transaction(() => {
    // Phase 4 §1.2: tag slug stays stable across renames
    sqlite.prepare('UPDATE tags SET name = ? WHERE id = ?').run(cleanName, tagId);

    const affected = sqlite
      .prepare(
        `SELECT a.seq
         FROM article_tags at
         JOIN articles a ON a.id = at.article_id
         WHERE at.tag_id = ? AND a.deleted_at IS NULL`
      )
      .all(tagId) as { seq: number }[];

    for (const row of affected) {
      syncArticleFts(sqlite, row.seq);
    }
  });
  tx();

  return sqlite
    .prepare(
      `SELECT
         t.id,
         t.slug,
         t.name,
         t.created_at,
         COALESCE(SUM(CASE WHEN a.id IS NOT NULL AND a.deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS article_count
       FROM tags t
       LEFT JOIN article_tags at ON at.tag_id = t.id
       LEFT JOIN articles a ON a.id = at.article_id
       WHERE t.id = ?
       GROUP BY t.id`
    )
    .get(tagId) as AdminTagRecord;
}

export function deleteTag(
  ctx: ViewerContext,
  tagId: string
): { deletedId: string; affectedArticlesCount: number } {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();

  const existing = sqlite
    .prepare('SELECT id FROM tags WHERE id = ?')
    .get(tagId);
  if (!existing) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Tag not found.');
  }

  let affectedCount = 0;
  const tx = sqlite.transaction(() => {
    const affected = sqlite
      .prepare(
        `SELECT a.seq
         FROM article_tags at
         JOIN articles a ON a.id = at.article_id
         WHERE at.tag_id = ? AND a.deleted_at IS NULL`
      )
      .all(tagId) as { seq: number }[];

    affectedCount = affected.length;
    sqlite.prepare('DELETE FROM tags WHERE id = ?').run(tagId);

    for (const row of affected) {
      syncArticleFts(sqlite, row.seq);
    }
  });
  tx();

  return {
    deletedId: tagId,
    affectedArticlesCount: affectedCount,
  };
}

export function mergeTag(
  ctx: ViewerContext,
  sourceTagId: string,
  targetTagId: string
): { mergedArticleCount: number; targetTag: AdminTagRecord } {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();

  if (sourceTagId === targetTagId) {
    throw new ValidationError('Cannot merge a tag into itself.');
  }

  const sourceTag = sqlite
    .prepare('SELECT id FROM tags WHERE id = ?')
    .get(sourceTagId);
  if (!sourceTag) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Source tag not found.');
  }

  const targetTag = sqlite
    .prepare('SELECT id FROM tags WHERE id = ?')
    .get(targetTagId);
  if (!targetTag) {
    throw new ValidationError('Target tag does not exist.');
  }

  let affectedCount = 0;
  const tx = sqlite.transaction(() => {
    const affected = sqlite
      .prepare(
        `SELECT a.seq
         FROM article_tags at
         JOIN articles a ON a.id = at.article_id
         WHERE at.tag_id = ? AND a.deleted_at IS NULL`
      )
      .all(sourceTagId) as { seq: number }[];

    affectedCount = affected.length;

    sqlite
      .prepare(
        `INSERT OR IGNORE INTO article_tags (article_id, tag_id)
         SELECT article_id, ? FROM article_tags WHERE tag_id = ?`
      )
      .run(targetTagId, sourceTagId);

    sqlite.prepare('DELETE FROM tags WHERE id = ?').run(sourceTagId);

    for (const row of affected) {
      syncArticleFts(sqlite, row.seq);
    }
  });
  tx();

  const updatedTarget = sqlite
    .prepare(
      `SELECT
         t.id,
         t.slug,
         t.name,
         t.created_at,
         COALESCE(SUM(CASE WHEN a.id IS NOT NULL AND a.deleted_at IS NULL THEN 1 ELSE 0 END), 0) AS article_count
       FROM tags t
       LEFT JOIN article_tags at ON at.tag_id = t.id
       LEFT JOIN articles a ON a.id = at.article_id
       WHERE t.id = ?
       GROUP BY t.id`
    )
    .get(targetTagId) as AdminTagRecord;

  return {
    mergedArticleCount: affectedCount,
    targetTag: updatedTarget,
  };
}

export function reindexAllArticlesFts(ctx: ViewerContext): {
  reindexedCount: number;
} {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();

  let count = 0;
  const tx = sqlite.transaction(() => {
    sqlite.exec('DELETE FROM articles_fts;');
    const rows = sqlite
      .prepare('SELECT seq FROM articles WHERE deleted_at IS NULL')
      .all() as { seq: number }[];
    for (const row of rows) {
      syncArticleFts(sqlite, row.seq);
      count++;
    }
  });
  tx();

  return { reindexedCount: count };
}
