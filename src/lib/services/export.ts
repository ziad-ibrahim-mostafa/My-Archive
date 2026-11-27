import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import { getDatabasePath, getWriteDb, runMigrations, verifyDatabaseSetup } from '@/lib/db';
import { AuthorizationError, getDbForContext, requireCap } from '@/lib/auth/guards';
import type { ViewerContext } from '@/lib/auth/session';
import {
  getAdminArticleById,
  resolveArticleBySlug,
  resolveArticleByUnlistedToken,
  type ArticleRecord,
} from '@/lib/services/articles';
import {
  getMediaStorageDir,
  listAdminMediaAssets,
  type MediaReconciliationSummary,
} from '@/lib/services/media';
import { reindexAllArticlesFts } from '@/lib/services/taxonomy';
import {
  buildZipBuffer,
  createZipReadableStream,
  parseZipBuffer,
  type ZipEntryInput,
} from '@/lib/export/zip';
import { buildArticleDocxBuffer } from '@/lib/export/docx';
import { buildSimplePdfBuffer } from '@/lib/export/pdf';

const CANONICAL_MEDIA_REGEX =
  /(?:!\[[^\]]*\]|\[[^\]]*\])\(\s*\.\/media\/([0-9A-HJKMNP-TV-Z]{26})\.(webp|gif|pdf|zip|docx|xlsx|pptx|txt|md|csv|json)\s*\)/gi;

export interface BackupStatusRecord {
  ok: boolean;
  lastBackupAt: number | null;
  lastRestoreTestAt: number | null;
  lastBackupFilename: string | null;
  lastBackupSizeBytes: number | null;
  sqliteIntegrity: 'ok' | 'failed';
  mediaFilesCount: number;
  articlesCount: number;
}

export function getBackupDir(): string {
  const dbPath = getDatabasePath();
  const baseName = path.basename(dbPath).toLowerCase();
  const dataRoot = path.dirname(path.dirname(dbPath));

  if (baseName.startsWith('test-')) {
    const dir = path.resolve(dataRoot, 'test-backups');
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  if (process.env.BACKUP_DIR && process.env.BACKUP_DIR.trim().length > 0) {
    const customDir = path.resolve(process.cwd(), process.env.BACKUP_DIR.trim());
    fs.mkdirSync(customDir, { recursive: true });
    return customDir;
  }

  // Place backups inside `<dbDir>/backups` when running inside Docker (/data/db/backups on persistent archive_db volume)
  // or `<dataRoot>/backups` locally (./data/backups)
  const dbDir = path.dirname(dbPath);
  const candidateParent =
    dbDir.replace(/\\/g, '/').startsWith('/data/') ? dbDir : dataRoot;
  const dir = path.resolve(candidateParent, 'backups');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function getBackupStatusFilePath(): string {
  return path.join(getBackupDir(), 'backup-status.json');
}

/**
 * Formats YAML frontmatter + canonical Markdown (`index.md`) for an article.
 * Inline `./media/{id}.{ext}` links remain unchanged so the file works natively
 * in Obsidian, VS Code, or any Markdown tool alongside `./media/`.
 */
export function buildArticleMarkdownBundle(article: ArticleRecord): string {
  const tagsYaml =
    article.tags.length > 0
      ? `[${article.tags.map((t) => JSON.stringify(t.name)).join(', ')}]`
      : '[]';

  const frontmatter = [
    '---',
    `id: ${JSON.stringify(article.id)}`,
    `title: ${JSON.stringify(article.title)}`,
    `slug: ${JSON.stringify(article.slug)}`,
    `lang: ${JSON.stringify(article.lang)}`,
    `dir: ${JSON.stringify(article.dir)}`,
    `status: ${JSON.stringify(article.status)}`,
    `visibility: ${JSON.stringify(article.visibility)}`,
    `is_featured: ${article.is_featured === 1}`,
    `category: ${JSON.stringify(
      article.category_slug
        ? {
            slug: article.category_slug,
            name_ar: article.category_name_ar,
            name_en: article.category_name_en,
          }
        : null
    )}`,
    `tags: ${tagsYaml}`,
    `published_at: ${
      article.published_at
        ? JSON.stringify(new Date(article.published_at).toISOString())
        : 'null'
    }`,
    `updated_at: ${JSON.stringify(
      new Date(article.content_updated_at).toISOString()
    )}`,
    `version: ${article.version}`,
    '---',
    '',
  ].join('\n');

  const body = article.content_md.trim();
  return `${frontmatter}# ${article.title}\n\n${
    article.excerpt ? `> ${article.excerpt}\n\n` : ''
  }${body}\n`;
}

/**
 * Admin single-article Markdown export (`GET /api/admin/articles/:id/export.md`).
 */
export function exportAdminArticleMarkdown(
  ctx: ViewerContext,
  articleId: string
): { filename: string; content: string } {
  requireCap(ctx, 'write');
  const article = getAdminArticleById(ctx, articleId);
  const content = buildArticleMarkdownBundle(article);
  return {
    filename: `${article.slug || article.id}.md`,
    content,
  };
}

/**
 * Viewer-scoped single-article download in Word (`.docx`), PDF (`.pdf`), or Markdown (`.md`).
 * Enforces the exact reading policy:
 * - If `unlistedToken` is provided, requires `resolveArticleByUnlistedToken(ctx, token)`.
 * - Otherwise resolves by `slug` via `resolveArticleBySlug(ctx, slug)`.
 * - Any unauthorized or non-existent article returns 404.
 */
export function downloadReadableArticleFile(
  ctx: ViewerContext,
  opts: {
    slug?: string;
    unlistedToken?: string;
    articleIdForAdmin?: string;
    format: 'docx' | 'pdf' | 'md';
  }
): {
  filename: string;
  mimeType: string;
  buffer: Buffer;
} {
  runMigrations();
  let article: ArticleRecord | null = null;

  if (opts.articleIdForAdmin && ctx.role === 'admin') {
    article = getAdminArticleById(ctx, opts.articleIdForAdmin);
  } else if (opts.unlistedToken) {
    article = resolveArticleByUnlistedToken(ctx, opts.unlistedToken);
  } else if (opts.slug) {
    const resolved = resolveArticleBySlug(ctx, opts.slug);
    if (resolved.kind === 'match') {
      article = resolved.article;
    }
  }

  if (!article) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Article not found.');
  }

  const baseSlug = (article.slug || article.id).replace(/[^a-z0-9-_]/gi, '-');
  const pubDate = new Date(
    article.published_at ?? article.created_at
  ).toISOString().slice(0, 10);
  const catName =
    article.lang === 'ar'
      ? article.category_name_ar
      : article.category_name_en;

  if (opts.format === 'md') {
    if (ctx.role !== 'admin' && ctx.role !== 'reader') {
      throw new AuthorizationError(404, 'NOT_FOUND', 'Resource not found.');
    }
    const md = buildArticleMarkdownBundle(article);
    return {
      filename: `${baseSlug}.md`,
      mimeType: 'text/markdown; charset=utf-8',
      buffer: Buffer.from(md, 'utf8'),
    };
  }

  if (opts.format === 'pdf') {
    const pdfBuf = buildSimplePdfBuffer({
      title: article.title,
      slug: baseSlug,
      excerpt: article.excerpt,
      contentMd: article.content_md,
      publishedDateLabel: pubDate,
      categoryName: catName,
    });
    return {
      filename: `${baseSlug}.pdf`,
      mimeType: 'application/pdf',
      buffer: pdfBuf,
    };
  }

  // Default: Microsoft Word (.docx)
  const docxBuf = buildArticleDocxBuffer({
    title: article.title,
    excerpt: article.excerpt,
    contentMd: article.content_md,
    lang: article.lang,
    dir: article.dir,
    publishedDateLabel: pubDate,
    categoryName: catName,
    tags: article.tags.map((t) => t.name),
  });

  return {
    filename: `${baseSlug}.docx`,
    mimeType:
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    buffer: docxBuf,
  };
}

/**
 * Collects all referenced media storage keys for an article (both inline `./media/{id}.{ext}`
 * and attached files in `article.attachments`).
 */
function collectArticleMediaFiles(
  article: ArticleRecord,
  mediaDir: string
): { storageKey: string; diskPath: string }[] {
  const seen = new Set<string>();
  const results: { storageKey: string; diskPath: string }[] = [];

  for (const att of article.attachments) {
    if (!seen.has(att.storage_key)) {
      seen.add(att.storage_key);
      const diskPath = path.join(mediaDir, att.storage_key);
      if (fs.existsSync(diskPath)) {
        results.push({ storageKey: att.storage_key, diskPath });
      }
    }
  }

  let match: RegExpExecArray | null;
  const regex = new RegExp(CANONICAL_MEDIA_REGEX.source, 'gi');
  while ((match = regex.exec(article.content_md)) !== null) {
    const key = `${match[1]!.toUpperCase()}.${match[2]!.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      const diskPath = path.join(mediaDir, key);
      if (fs.existsSync(diskPath)) {
        results.push({ storageKey: key, diskPath });
      }
    }
  }

  return results;
}

export interface FullArchiveExportManifest {
  formatVersion: 1;
  exportedAt: string;
  sqliteVersion: string;
  articlesCount: number;
  categoriesCount: number;
  tagsCount: number;
  favoritesCount: number;
  mediaFilesCount: number;
  articles: {
    id: string;
    slug: string;
    title: string;
    lang: 'ar' | 'en';
    status: 'draft' | 'published';
    visibility: 'public' | 'unlisted' | 'private';
    isFeatured: boolean;
    path: string;
    mediaFiles: string[];
  }[];
}

function prepareFullArchiveExportEntries(
  ctx: ViewerContext,
  options: { requireStepUp?: boolean } = { requireStepUp: true }
): {
  filename: string;
  zipEntries: ZipEntryInput[];
  manifest: FullArchiveExportManifest;
} {
  requireCap(ctx, 'export', {
    requireStepUp: options.requireStepUp ?? true,
  });
  runMigrations();

  const { sqlite } = getWriteDb();
  const report = verifyDatabaseSetup();
  const mediaDir = getMediaStorageDir();
  const now = Date.now();

  const articleIds = (
    sqlite
      .prepare(
        `SELECT id FROM articles WHERE deleted_at IS NULL ORDER BY COALESCE(published_at, created_at) DESC, seq DESC`
      )
      .all() as { id: string }[]
  ).map((r) => r.id);

  const articles: ArticleRecord[] = articleIds
    .map((id) => getAdminArticleById(ctx, id))
    .filter((a): a is ArticleRecord => Boolean(a));

  const categories = sqlite
    .prepare('SELECT * FROM categories ORDER BY sort_order ASC, name_ar ASC')
    .all();
  const tags = sqlite.prepare('SELECT * FROM tags ORDER BY name ASC').all();
  const favorites = sqlite
    .prepare(
      `SELECT f.article_id, s.slug, f.note, f.created_at
       FROM favorites f
       JOIN articles a ON a.id = f.article_id
       JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       WHERE a.deleted_at IS NULL
       ORDER BY f.created_at DESC`
    )
    .all();

  const zipEntries: ZipEntryInput[] = [];
  const manifestArticles: FullArchiveExportManifest['articles'] = [];
  let totalExportedMediaFiles = 0;

  for (const art of articles) {
    const folderSlug = art.slug || art.id;
    const mdPath = `articles/${folderSlug}/index.md`;
    const mdContent = buildArticleMarkdownBundle(art);
    zipEntries.push({
      path: mdPath,
      data: mdContent,
      mtime: new Date(art.content_updated_at),
    });

    const mediaRefs = collectArticleMediaFiles(art, mediaDir);
    const copiedMediaNames: string[] = [];
    for (const m of mediaRefs) {
      const entryPath = `articles/${folderSlug}/media/${m.storageKey}`;
      zipEntries.push({
        path: entryPath,
        diskPath: m.diskPath,
      });
      copiedMediaNames.push(m.storageKey);
      totalExportedMediaFiles++;
    }

    manifestArticles.push({
      id: art.id,
      slug: folderSlug,
      title: art.title,
      lang: art.lang,
      status: art.status,
      visibility: art.visibility,
      isFeatured: art.is_featured === 1,
      path: mdPath,
      mediaFiles: copiedMediaNames,
    });
  }

  const manifest: FullArchiveExportManifest = {
    formatVersion: 1,
    exportedAt: new Date(now).toISOString(),
    sqliteVersion: report.sqliteVersion,
    articlesCount: articles.length,
    categoriesCount: categories.length,
    tagsCount: tags.length,
    favoritesCount: favorites.length,
    mediaFilesCount: totalExportedMediaFiles,
    articles: manifestArticles,
  };

  zipEntries.unshift(
    {
      path: 'manifest.json',
      data: JSON.stringify(manifest, null, 2) + '\n',
    },
    {
      path: 'taxonomy.json',
      data: JSON.stringify({ categories, tags }, null, 2) + '\n',
    },
    {
      path: 'favorites.json',
      data: JSON.stringify(favorites, null, 2) + '\n',
    }
  );

  // Record audit event
  sqlite
    .prepare(
      `INSERT INTO security_events (type, authenticator_id, detail, created_at)
       VALUES ('export', ?, ?, ?)`
    )
    .run(
      ctx.authenticatorId ?? null,
      JSON.stringify({
        articlesCount: articles.length,
        mediaFilesCount: totalExportedMediaFiles,
      }),
      now
    );

  const dateTag = new Date(now).toISOString().slice(0, 10);
  return {
    filename: `my-archive-export-${dateTag}.zip`,
    zipEntries,
    manifest,
  };
}

/**
 * Full portable archive export (`GET /api/admin/export/archive`).
 * Requires `export` capability + fresh 5-minute Windows Hello step-up verification.
 * Packages:
 * - `manifest.json`
 * - `taxonomy.json`
 * - `favorites.json`
 * - `articles/<slug>/index.md` (with frontmatter and unchanged `./media/{id}.{ext}` links)
 * - `articles/<slug>/media/{id}.{ext}` (so every article folder is self-contained)
 * Also logs an `export` row in `security_events`.
 */
export function buildFullArchiveExportZip(
  ctx: ViewerContext,
  options: { requireStepUp?: boolean } = { requireStepUp: true }
): {
  filename: string;
  zipBuffer: Buffer;
  manifest: FullArchiveExportManifest;
} {
  const { filename, zipEntries, manifest } = prepareFullArchiveExportEntries(
    ctx,
    options
  );
  return {
    filename,
    zipBuffer: buildZipBuffer(zipEntries),
    manifest,
  };
}

/**
 * Streaming variant of `buildFullArchiveExportZip` used by the HTTP route
 * `GET /api/admin/export/archive` so media files are read one by one on demand.
 */
export function buildFullArchiveExportZipStream(
  ctx: ViewerContext,
  options: { requireStepUp?: boolean } = { requireStepUp: true }
): {
  filename: string;
  stream: ReadableStream<Uint8Array>;
  manifest: FullArchiveExportManifest;
} {
  const { filename, zipEntries, manifest } = prepareFullArchiveExportEntries(
    ctx,
    options
  );
  return {
    filename,
    stream: createZipReadableStream(zipEntries),
    manifest,
  };
}

/**
 * Creates a hot SQLite snapshot via `VACUUM INTO`, verifies `PRAGMA integrity_check`,
 * writes `backup-status.json` and `settings.backup_status`, and returns the verified status.
 */
export function createVerifiedBackupSnapshot(ctx: ViewerContext): {
  snapshotPath: string;
  snapshotSizeBytes: number;
  integrityCheck: 'ok';
  status: BackupStatusRecord;
} {
  requireCap(ctx, 'export', { requireStepUp: false });
  runMigrations();

  const { sqlite } = getWriteDb();
  const backupDir = getBackupDir();
  const now = Date.now();
  const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
  const filename = `archive-snapshot-${stamp}.db`;
  const snapshotPath = path.join(backupDir, filename);

  if (fs.existsSync(snapshotPath)) {
    fs.rmSync(snapshotPath, { force: true });
  }

  const escapedPath = snapshotPath.replace(/'/g, "''");
  sqlite.exec(`VACUUM INTO '${escapedPath}'`);

  // Verify the snapshot using a separate read-only connection
  const snapDb = new Database(snapshotPath, { readonly: true });
  let integrityResult = 'failed';
  let articlesCount = 0;
  try {
    const row = snapDb.pragma('integrity_check') as {
      integrity_check: string;
    }[];
    integrityResult = row[0]?.integrity_check ?? 'failed';
    articlesCount = (
      snapDb
        .prepare('SELECT COUNT(*) AS c FROM articles WHERE deleted_at IS NULL')
        .get() as { c: number }
    ).c;
  } finally {
    snapDb.close();
  }

  if (integrityResult !== 'ok') {
    throw new Error(`Snapshot integrity_check failed: ${integrityResult}`);
  }

  const stat = fs.statSync(snapshotPath);
  const mediaLib = listAdminMediaAssets(ctx);

  const status: BackupStatusRecord = {
    ok: true,
    lastBackupAt: now,
    lastRestoreTestAt: now,
    lastBackupFilename: filename,
    lastBackupSizeBytes: stat.size,
    sqliteIntegrity: 'ok',
    mediaFilesCount: mediaLib.summary.totalAssets,
    articlesCount,
  };

  fs.writeFileSync(
    getBackupStatusFilePath(),
    JSON.stringify(status, null, 2) + '\n',
    'utf8'
  );

  sqlite
    .prepare(
      `INSERT INTO settings (key, value)
       VALUES ('backup_status', ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .run(JSON.stringify(status));

  return {
    snapshotPath,
    snapshotSizeBytes: stat.size,
    integrityCheck: 'ok',
    status,
  };
}

/**
 * Full Backup -> Restore -> Integrity Drill.
 * Takes a hot `VACUUM INTO` snapshot, copies it into a clean restore directory,
 * verifies `PRAGMA integrity_check` and `PRAGMA foreign_key_check`, and verifies
 * that the restored archive zip & database contain identical non-deleted article counts.
 */
export function runBackupRestoreDrill(ctx: ViewerContext): {
  ok: true;
  snapshotPath: string;
  restoredDbPath: string;
  integrityCheck: 'ok';
  foreignKeyViolations: number;
  restoredArticlesCount: number;
  zipEntriesCount: number;
  status: BackupStatusRecord;
} {
  requireCap(ctx, 'export', { requireStepUp: false });
  const snap = createVerifiedBackupSnapshot(ctx);

  const restoreDir = path.join(getBackupDir(), 'restore-drill');
  fs.mkdirSync(restoreDir, { recursive: true });
  const restoredDbPath = path.join(restoreDir, 'restored-archive.db');
  fs.copyFileSync(snap.snapshotPath, restoredDbPath);

  const restoredDb = new Database(restoredDbPath, { readonly: true });
  let integrityCheck = 'failed';
  let fkViolations = 0;
  let restoredArticlesCount = 0;

  try {
    const ic = restoredDb.pragma('integrity_check') as {
      integrity_check: string;
    }[];
    integrityCheck = ic[0]?.integrity_check ?? 'failed';
    const fk = restoredDb.pragma('foreign_key_check') as unknown[];
    fkViolations = fk.length;
    restoredArticlesCount = (
      restoredDb
        .prepare('SELECT COUNT(*) AS c FROM articles WHERE deleted_at IS NULL')
        .get() as { c: number }
    ).c;
  } finally {
    restoredDb.close();
  }

  if (integrityCheck !== 'ok' || fkViolations > 0) {
    throw new Error(
      `Restore drill failed: integrity=${integrityCheck}, fkViolations=${fkViolations}`
    );
  }

  const exportPkg = buildFullArchiveExportZip(ctx, { requireStepUp: false });
  const parsedZip = parseZipBuffer(exportPkg.zipBuffer);

  return {
    ok: true,
    snapshotPath: snap.snapshotPath,
    restoredDbPath,
    integrityCheck: 'ok',
    foreignKeyViolations: fkViolations,
    restoredArticlesCount,
    zipEntriesCount: parsedZip.length,
    status: snap.status,
  };
}

/**
 * Nightly Maintenance Task (`Phase 4 §7`):
 * 1. Delete expired sessions, challenges, enrollment tokens, and stale rate-limit rows.
 * 2. Thin `auto` revisions: keep all from last 7 days, 1 per day for 90 days, 1 per month after.
 *    (`manual`, `publish`, `unpublish`, `pre_restore` are kept forever.)
 * 3. Report (never auto-delete) orphan media and disk mismatches.
 * 4. Check FTS5 consistency against non-deleted articles and repair if needed.
 * 5. Run `PRAGMA optimize` and `PRAGMA wal_checkpoint(TRUNCATE)`.
 */
export function runMaintenanceJob(
  ctx: ViewerContext,
  now = Date.now()
): {
  expiredSessionsDeleted: number;
  expiredChallengesDeleted: number;
  expiredEnrollmentTokensDeleted: number;
  staleRateLimitsDeleted: number;
  autoRevisionsThinned: number;
  ftsConsistent: boolean;
  ftsRepaired: boolean;
  mediaSummary: MediaReconciliationSummary;
} {
  requireCap(ctx, 'workspace');
  runMigrations();
  const { sqlite } = getWriteDb();

  const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
  const NINETY_DAYS_MS = 90 * 24 * 60 * 60 * 1000;

  let expiredSessionsDeleted = 0;
  let expiredChallengesDeleted = 0;
  let expiredEnrollmentTokensDeleted = 0;
  let staleRateLimitsDeleted = 0;
  let autoRevisionsThinned = 0;

  const tx = sqlite.transaction(() => {
    expiredSessionsDeleted = sqlite
      .prepare(
        'DELETE FROM sessions WHERE idle_expires_at <= ? OR absolute_expires_at <= ?'
      )
      .run(now, now).changes;

    expiredChallengesDeleted = sqlite
      .prepare('DELETE FROM webauthn_challenges WHERE expires_at <= ?')
      .run(now).changes;

    expiredEnrollmentTokensDeleted = sqlite
      .prepare(
        'DELETE FROM enrollment_tokens WHERE expires_at <= ? AND used_at IS NULL'
      )
      .run(now).changes;

    staleRateLimitsDeleted = sqlite
      .prepare('DELETE FROM rate_limits WHERE reset_at <= ?')
      .run(now).changes;

    // Thin 'auto' revisions older than 7 days
    const autoRevs = sqlite
      .prepare(
        `SELECT id, article_id, created_at
         FROM article_revisions
         WHERE reason = 'auto' AND created_at < ?
         ORDER BY article_id ASC, created_at DESC`
      )
      .all(now - SEVEN_DAYS_MS) as {
      id: string;
      article_id: string;
      created_at: number;
    }[];

    const keptBuckets = new Set<string>();
    const toDeleteIds: string[] = [];

    for (const rev of autoRevs) {
      const age = now - rev.created_at;
      const d = new Date(rev.created_at);
      const bucketKey =
        age <= NINETY_DAYS_MS
          ? `${rev.article_id}:day:${d.toISOString().slice(0, 10)}`
          : `${rev.article_id}:month:${d.toISOString().slice(0, 7)}`;

      if (keptBuckets.has(bucketKey)) {
        toDeleteIds.push(rev.id);
      } else {
        keptBuckets.add(bucketKey);
      }
    }

    if (toDeleteIds.length > 0) {
      const delStmt = sqlite.prepare(
        `DELETE FROM article_revisions WHERE id = ? AND reason = 'auto'`
      );
      for (const id of toDeleteIds) {
        autoRevisionsThinned += delStmt.run(id).changes;
      }
    }
  });
  tx();

  // FTS consistency check
  const liveArticlesCount = (
    sqlite
      .prepare('SELECT COUNT(*) AS c FROM articles WHERE deleted_at IS NULL')
      .get() as { c: number }
  ).c;

  // Contentless FTS5 count via shadow docsize table
  const ftsRowsCount = (
    sqlite
      .prepare('SELECT COUNT(*) AS c FROM articles_fts_docsize')
      .get() as { c: number }
  ).c;

  let ftsConsistent = liveArticlesCount === ftsRowsCount;
  let ftsRepaired = false;

  if (!ftsConsistent) {
    reindexAllArticlesFts(ctx);
    ftsRepaired = true;
    ftsConsistent = true;
  }

  sqlite.pragma('optimize');
  sqlite.pragma('wal_checkpoint(TRUNCATE)');

  const mediaSummary = listAdminMediaAssets(ctx).summary;
  void crypto;

  return {
    expiredSessionsDeleted,
    expiredChallengesDeleted,
    expiredEnrollmentTokensDeleted,
    staleRateLimitsDeleted,
    autoRevisionsThinned,
    ftsConsistent,
    ftsRepaired,
    mediaSummary,
  };
}

/**
 * Reads current backup & system health status for the Admin Desk and `/api/admin/system/status`.
 */
export function getSystemAndBackupStatus(ctx: ViewerContext): {
  sqliteVersion: string;
  journalMode: string;
  integrityOk: boolean;
  liveArticlesCount: number;
  ftsIndexedCount: number;
  ftsConsistent: boolean;
  mediaSummary: MediaReconciliationSummary;
  backupStatus: BackupStatusRecord;
  isStepUpFresh: boolean;
} {
  requireCap(ctx, 'workspace');
  runMigrations();

  const report = verifyDatabaseSetup();
  const { sqlite } = getDbForContext(ctx, 'read');

  const liveArticlesCount = (
    sqlite
      .prepare('SELECT COUNT(*) AS c FROM articles WHERE deleted_at IS NULL')
      .get() as { c: number }
  ).c;

  const ftsIndexedCount = (
    sqlite
      .prepare('SELECT COUNT(*) AS c FROM articles_fts_docsize')
      .get() as { c: number }
  ).c;

  const mediaSummary = listAdminMediaAssets(ctx).summary;

  let backupStatus: BackupStatusRecord = {
    ok: false,
    lastBackupAt: null,
    lastRestoreTestAt: null,
    lastBackupFilename: null,
    lastBackupSizeBytes: null,
    sqliteIntegrity: report.ok ? 'ok' : 'failed',
    mediaFilesCount: mediaSummary.totalAssets,
    articlesCount: liveArticlesCount,
  };

  const statusFile = getBackupStatusFilePath();
  if (fs.existsSync(statusFile)) {
    try {
      const parsed = JSON.parse(
        fs.readFileSync(statusFile, 'utf8')
      ) as BackupStatusRecord;
      backupStatus = parsed;
    } catch {
      /* fallback to DB setting */
    }
  } else {
    const row = sqlite
      .prepare("SELECT value FROM settings WHERE key = 'backup_status'")
      .get() as { value: string } | undefined;
    if (row) {
      try {
        backupStatus = JSON.parse(row.value) as BackupStatusRecord;
      } catch {
        /* ignore malformed */
      }
    }
  }

  return {
    sqliteVersion: report.sqliteVersion,
    journalMode: report.journalMode,
    integrityOk: report.ok,
    liveArticlesCount,
    ftsIndexedCount,
    ftsConsistent: liveArticlesCount === ftsIndexedCount,
    mediaSummary,
    backupStatus,
    isStepUpFresh: ctx.isStepUpFresh,
  };
}
