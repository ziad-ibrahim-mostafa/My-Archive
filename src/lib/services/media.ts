import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { getDatabasePath, getWriteDb } from '@/lib/db';
import { createUlid } from '@/lib/ulid';
import type { ViewerContext } from '@/lib/auth/session';
import {
  AuthorizationError,
  getDbForContext,
  requireCap,
} from '@/lib/auth/guards';
import {
  isArticleReadableBySlug,
  isArticleReadableByToken,
} from '@/lib/auth/policy';
import {
  detectMediaType,
  MAX_MEDIA_UPLOAD_BYTES,
  sanitizeOriginalFilename,
} from '@/lib/media/detect';
import { ValidationError } from '@/lib/services/articles';

export class PayloadTooLargeError extends Error {
  constructor(message = 'Uploaded file exceeds the 25 MB maximum size limit.') {
    super(message);
    this.name = 'PayloadTooLargeError';
  }
}

export class UnsupportedMediaError extends Error {
  constructor(
    message = 'Unsupported or unsafe media type. Allowed images: JPEG, PNG, WebP, GIF, AVIF (SVG is not allowed). Allowed files: PDF, ZIP, DOCX, XLSX, PPTX, TXT, MD, CSV, JSON.'
  ) {
    super(message);
    this.name = 'UnsupportedMediaError';
  }
}

export const IMAGE_VARIANT_WIDTHS = [640, 1280, 2000] as const;

export interface MediaAssetRecord {
  id: string;
  storage_key: string;
  kind: 'image' | 'file';
  mime_type: string;
  original_filename: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  variants: number[];
  sha256: string;
  alt_text: string;
  created_at: number;
}

export interface LinkedArticleSummary {
  id: string;
  title: string;
  slug: string;
  status: 'draft' | 'published';
  visibility: 'public' | 'unlisted' | 'private';
  deleted_at: number | null;
  usage: 'inline' | 'attachment';
}

export interface AdminMediaAssetItem extends MediaAssetRecord {
  canonical_path: string;
  canonical_markdown: string;
  usage_count: number;
  is_orphan: boolean;
  used_in_public: boolean;
  used_in_non_public: boolean;
  shared_public_private_warning: boolean;
  has_trashed_references: boolean;
  file_exists_on_disk: boolean;
  linked_articles: LinkedArticleSummary[];
}

export interface MediaReconciliationSummary {
  totalAssets: number;
  imagesCount: number;
  filesCount: number;
  orphanedCount: number;
  sharedWarningCount: number;
  missingDiskFilesCount: number;
  untrackedDiskFilesCount: number;
}

/**
 * Resolves the media storage directory on disk.
 * Automatically isolates test runs (`test-archive.db` -> `data/test-media`)
 * so automated tests never touch or delete the user's real `./data/media` files.
 */
export function getMediaStorageDir(): string {
  const dbPath = getDatabasePath();
  const dbFilename = path.basename(dbPath).toLowerCase();

  // Always isolate test runs (`test-archive.db` -> `<dataRoot>/test-media`)
  if (dbFilename.startsWith('test-')) {
    const dataRoot = path.dirname(path.dirname(dbPath));
    const testDir = path.resolve(dataRoot, 'test-media');
    fs.mkdirSync(testDir, { recursive: true });
    return testDir;
  }

  const configuredMediaDir =
    process.env.MEDIA_STORAGE_PATH ?? process.env.MEDIA_DIR;
  if (configuredMediaDir && configuredMediaDir.trim().length > 0) {
    const customDir = path.resolve(process.cwd(), configuredMediaDir.trim());
    fs.mkdirSync(customDir, { recursive: true });
    return customDir;
  }

  const dataRoot = path.dirname(path.dirname(dbPath));
  const dir = path.resolve(dataRoot, 'media');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function parseVariantsJson(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((n): n is number => typeof n === 'number');
    }
  } catch {
    // ignore malformed json
  }
  return [];
}

function hydrateMediaAssetRow(row: {
  id: string;
  storage_key: string;
  kind: 'image' | 'file';
  mime_type: string;
  original_filename: string;
  size_bytes: number;
  width: number | null;
  height: number | null;
  variants: string | null;
  sha256: string;
  alt_text: string;
  created_at: number;
}): MediaAssetRecord {
  return {
    ...row,
    variants: parseVariantsJson(row.variants),
  };
}

export function buildCanonicalMarkdownForAsset(
  asset: Pick<
    MediaAssetRecord,
    'kind' | 'storage_key' | 'original_filename' | 'alt_text'
  >
): string {
  const canonicalPath = `./media/${asset.storage_key}`;
  if (asset.kind === 'image') {
    const alt =
      asset.alt_text.trim() ||
      asset.original_filename.replace(/\.[a-z0-9]+$/i, '');
    return `![${alt}](${canonicalPath})`;
  }
  return `[${asset.original_filename}](${canonicalPath})`;
}

/**
 * 1. Upload Media Asset (Admin-only)
 * - Verifies magic bytes (rejects SVG, HTML, executables)
 * - Enforces 25 MB limit
 * - Re-encodes images with `sharp` into WebP (strips EXIF) + generates [640, 1280, 2000] responsive variants
 * - Performs all async image & file I/O BEFORE opening the synchronous SQLite transaction (Phase 4 §5)
 */
export async function uploadMediaAsset(
  ctx: ViewerContext,
  input: {
    buffer: Buffer;
    originalFilename: string;
    altText?: string;
  }
): Promise<{
  asset: MediaAssetRecord;
  canonicalPath: string;
  canonicalMarkdown: string;
}> {
  requireCap(ctx, 'write');

  const { buffer } = input;
  if (!buffer || buffer.length === 0) {
    throw new ValidationError('Uploaded file cannot be empty.');
  }
  if (buffer.length > MAX_MEDIA_UPLOAD_BYTES) {
    throw new PayloadTooLargeError();
  }

  const detected = detectMediaType(buffer, input.originalFilename);
  if (!detected) {
    throw new UnsupportedMediaError();
  }

  const now = Date.now();
  const id = createUlid(now);
  const storageDir = getMediaStorageDir();
  const cleanOriginalName = sanitizeOriginalFilename(
    input.originalFilename,
    detected.ext
  );
  const cleanAltText = (input.altText ?? '').trim().slice(0, 500);

  let storageKey: string;
  let storedMimeType: string;
  let storedSizeBytes: number;
  let width: number | null = null;
  let height: number | null = null;
  const generatedVariants: number[] = [];
  let sha256: string;
  const writtenFiles: string[] = [];

  try {
    if (detected.kind === 'image') {
      storageKey = `${id}.webp`;
      storedMimeType = 'image/webp';

      // Auto-orient from EXIF orientation, strip all EXIF/metadata, and re-encode to WebP
      let primaryWebpBuffer: Buffer;
      let primaryMeta: { width: number; height: number };

      try {
        const pipeline = sharp(buffer, {
          failOn: 'error',
          animated: false,
        }).rotate();
        const { data, info } = await pipeline
          .webp({ quality: 82 })
          .toBuffer({ resolveWithObject: true });

        primaryWebpBuffer = data;
        primaryMeta = { width: info.width, height: info.height };
      } catch {
        throw new UnsupportedMediaError('Corrupt or invalid image file.');
      }

      width = primaryMeta.width;
      height = primaryMeta.height;
      storedSizeBytes = primaryWebpBuffer.length;
      sha256 = crypto
        .createHash('sha256')
        .update(primaryWebpBuffer)
        .digest('hex');

      const primaryPath = path.join(storageDir, storageKey);
      fs.writeFileSync(primaryPath, primaryWebpBuffer);
      writtenFiles.push(primaryPath);

      // Generate responsive WebP variants for widths <= original width
      for (const targetW of IMAGE_VARIANT_WIDTHS) {
        if (width >= targetW) {
          const variantBuffer = await sharp(primaryWebpBuffer)
            .resize({ width: targetW, withoutEnlargement: true })
            .webp({ quality: 80 })
            .toBuffer();

          const variantKey = `${id}.${targetW}.webp`;
          const variantPath = path.join(storageDir, variantKey);
          fs.writeFileSync(variantPath, variantBuffer);
          writtenFiles.push(variantPath);
          generatedVariants.push(targetW);
        }
      }
    } else {
      storageKey = `${id}.${detected.ext}`;
      storedMimeType = detected.mimeType;
      storedSizeBytes = buffer.length;
      sha256 = crypto.createHash('sha256').update(buffer).digest('hex');

      const filePath = path.join(storageDir, storageKey);
      fs.writeFileSync(filePath, buffer);
      writtenFiles.push(filePath);
    }

    const { sqlite } = getWriteDb();
    const variantsJson =
      detected.kind === 'image' ? JSON.stringify(generatedVariants) : null;

    const tx = sqlite.transaction(() => {
      sqlite
        .prepare(
          `INSERT INTO media_assets (
            id, storage_key, kind, mime_type, original_filename,
            size_bytes, width, height, variants, sha256, alt_text, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          id,
          storageKey,
          detected.kind,
          storedMimeType,
          cleanOriginalName,
          storedSizeBytes,
          width,
          height,
          variantsJson,
          sha256,
          cleanAltText,
          now
        );
    });
    tx();
  } catch (err) {
    // Clean up any written files if DB insert or image processing fails
    for (const fp of writtenFiles) {
      try {
        if (fs.existsSync(fp)) fs.unlinkSync(fp);
      } catch {
        // ignore cleanup errors
      }
    }
    throw err;
  }

  const asset: MediaAssetRecord = {
    id,
    storage_key: storageKey,
    kind: detected.kind,
    mime_type: storedMimeType,
    original_filename: cleanOriginalName,
    size_bytes: storedSizeBytes,
    width,
    height,
    variants: generatedVariants,
    sha256,
    alt_text: cleanAltText,
    created_at: now,
  };

  return {
    asset,
    canonicalPath: `./media/${storageKey}`,
    canonicalMarkdown: buildCanonicalMarkdownForAsset(asset),
  };
}

/**
 * 2. Update Media Asset Metadata (`alt_text`)
 */
export function updateMediaAsset(
  ctx: ViewerContext,
  mediaId: string,
  input: { altText?: string }
): MediaAssetRecord {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();

  const existing = sqlite
    .prepare('SELECT * FROM media_assets WHERE id = ?')
    .get(mediaId) as
    | {
        id: string;
        storage_key: string;
        kind: 'image' | 'file';
        mime_type: string;
        original_filename: string;
        size_bytes: number;
        width: number | null;
        height: number | null;
        variants: string | null;
        sha256: string;
        alt_text: string;
        created_at: number;
      }
    | undefined;

  if (!existing) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Media asset not found.');
  }

  const nextAlt =
    input.altText !== undefined
      ? input.altText.trim().slice(0, 500)
      : existing.alt_text;

  sqlite
    .prepare('UPDATE media_assets SET alt_text = ? WHERE id = ?')
    .run(nextAlt, mediaId);

  return hydrateMediaAssetRow({
    ...existing,
    alt_text: nextAlt,
  });
}

/**
 * 3. Delete Media Asset (Hard delete, Phase 4 §1.3)
 * - Blocked if the file is referenced by ANY article (including drafts and soft-deleted/trashed articles!).
 * - Deletes the DB row first inside a transaction, then removes the primary file and variants from disk.
 */
export function deleteMediaAsset(
  ctx: ViewerContext,
  mediaId: string
): { deletedId: string; removedFiles: string[] } {
  requireCap(ctx, 'write');
  const { sqlite } = getWriteDb();

  const existing = sqlite
    .prepare('SELECT * FROM media_assets WHERE id = ?')
    .get(mediaId) as
    | {
        id: string;
        storage_key: string;
        kind: 'image' | 'file';
        mime_type: string;
        original_filename: string;
        size_bytes: number;
        width: number | null;
        height: number | null;
        variants: string | null;
        sha256: string;
        alt_text: string;
        created_at: number;
      }
    | undefined;

  if (!existing) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Media asset not found.');
  }

  const refs = sqlite
    .prepare(
      `SELECT a.id, a.title, a.deleted_at, am.usage
       FROM article_media am
       JOIN articles a ON a.id = am.article_id
       WHERE am.media_id = ?`
    )
    .all(mediaId) as {
    id: string;
    title: string;
    deleted_at: number | null;
    usage: string;
  }[];

  if (refs.length > 0) {
    const hasTrashed = refs.some((r) => r.deleted_at !== null);
    const titles = Array.from(new Set(refs.map((r) => `"${r.title}"`))).join(
      ', '
    );
    throw new ValidationError(
      hasTrashed
        ? `Cannot delete media asset because it is still linked to article(s) (${titles}, including items in Trash). Remove the reference or permanently delete the trashed article first.`
        : `Cannot delete media asset because it is currently used in article(s): ${titles}.`
    );
  }

  const asset = hydrateMediaAssetRow(existing);

  // 1. Delete DB row first inside transaction
  const tx = sqlite.transaction(() => {
    sqlite.prepare('DELETE FROM media_assets WHERE id = ?').run(mediaId);
  });
  tx();

  // 2. Delete primary file and variant files from disk
  const storageDir = getMediaStorageDir();
  const candidates = [
    asset.storage_key,
    ...asset.variants.map((w) => `${asset.id}.${w}.webp`),
  ];
  const removedFiles: string[] = [];

  for (const filename of candidates) {
    const fp = path.join(storageDir, filename);
    try {
      if (fs.existsSync(fp)) {
        fs.unlinkSync(fp);
        removedFiles.push(filename);
      }
    } catch {
      // ignore fs errors after DB row deletion
    }
  }

  return {
    deletedId: mediaId,
    removedFiles,
  };
}

/**
 * 4. List Admin Media Library with Usage Counts, Shared Public/Private Warnings & Disk Reconciliation
 */
export function listAdminMediaAssets(
  ctx: ViewerContext,
  options: {
    kind?: 'image' | 'file';
    filter?: 'all' | 'orphaned' | 'public' | 'shared_warning';
  } = {}
): {
  items: AdminMediaAssetItem[];
  summary: MediaReconciliationSummary;
} {
  requireCap(ctx, 'workspace');
  const { sqlite } = getDbForContext(ctx, 'read');
  const storageDir = getMediaStorageDir();

  const rawAssets = sqlite
    .prepare('SELECT * FROM media_assets ORDER BY created_at DESC')
    .all() as {
    id: string;
    storage_key: string;
    kind: 'image' | 'file';
    mime_type: string;
    original_filename: string;
    size_bytes: number;
    width: number | null;
    height: number | null;
    variants: string | null;
    sha256: string;
    alt_text: string;
    created_at: number;
  }[];

  const linkRows = sqlite
    .prepare(
      `SELECT
         am.media_id,
         am.usage,
         a.id AS article_id,
         a.title,
         COALESCE(s.slug, a.id) AS slug,
         a.status,
         a.visibility,
         a.deleted_at
       FROM article_media am
       JOIN articles a ON a.id = am.article_id
       LEFT JOIN article_slugs s ON s.article_id = a.id AND s.is_current = 1
       ORDER BY a.updated_at DESC`
    )
    .all() as {
    media_id: string;
    usage: 'inline' | 'attachment';
    article_id: string;
    title: string;
    slug: string;
    status: 'draft' | 'published';
    visibility: 'public' | 'unlisted' | 'private';
    deleted_at: number | null;
  }[];

  const linksByMedia = new Map<string, LinkedArticleSummary[]>();
  for (const row of linkRows) {
    const list = linksByMedia.get(row.media_id) ?? [];
    list.push({
      id: row.article_id,
      title: row.title,
      slug: row.slug,
      status: row.status,
      visibility: row.visibility,
      deleted_at: row.deleted_at,
      usage: row.usage,
    });
    linksByMedia.set(row.media_id, list);
  }

  const expectedDiskFiles = new Set<string>();
  let imagesCount = 0;
  let filesCount = 0;
  let orphanedCount = 0;
  let sharedWarningCount = 0;
  let missingDiskFilesCount = 0;

  const allItems: AdminMediaAssetItem[] = rawAssets.map((raw) => {
    const asset = hydrateMediaAssetRow(raw);
    if (asset.kind === 'image') imagesCount++;
    else filesCount++;

    expectedDiskFiles.add(asset.storage_key);
    for (const w of asset.variants) {
      expectedDiskFiles.add(`${asset.id}.${w}.webp`);
    }

    const linked = linksByMedia.get(asset.id) ?? [];
    const distinctArticleIds = new Set(linked.map((l) => l.id));
    const usageCount = distinctArticleIds.size;
    const isOrphan = usageCount === 0;
    if (isOrphan) orphanedCount++;

    const activeLinks = linked.filter((l) => l.deleted_at === null);
    const usedInPublic = activeLinks.some(
      (l) => l.status === 'published' && l.visibility === 'public'
    );
    const usedInNonPublic = activeLinks.some(
      (l) => l.visibility !== 'public' || l.status === 'draft'
    );
    const sharedPublicPrivateWarning = usedInPublic && usedInNonPublic;
    if (sharedPublicPrivateWarning) sharedWarningCount++;

    const hasTrashedReferences = linked.some((l) => l.deleted_at !== null);
    const fileExistsOnDisk = fs.existsSync(
      path.join(storageDir, asset.storage_key)
    );
    if (!fileExistsOnDisk) missingDiskFilesCount++;

    return {
      ...asset,
      canonical_path: `./media/${asset.storage_key}`,
      canonical_markdown: buildCanonicalMarkdownForAsset(asset),
      usage_count: usageCount,
      is_orphan: isOrphan,
      used_in_public: usedInPublic,
      used_in_non_public: usedInNonPublic,
      shared_public_private_warning: sharedPublicPrivateWarning,
      has_trashed_references: hasTrashedReferences,
      file_exists_on_disk: fileExistsOnDisk,
      linked_articles: linked,
    };
  });

  let diskFiles: string[] = [];
  try {
    diskFiles = fs.readdirSync(storageDir);
  } catch {
    diskFiles = [];
  }
  const untrackedDiskFilesCount = diskFiles.filter(
    (f) => !f.startsWith('.') && !expectedDiskFiles.has(f)
  ).length;

  const filtered = allItems.filter((item) => {
    if (options.kind && item.kind !== options.kind) return false;
    if (options.filter === 'orphaned' && !item.is_orphan) return false;
    if (options.filter === 'public' && !item.used_in_public) return false;
    if (
      options.filter === 'shared_warning' &&
      !item.shared_public_private_warning
    ) {
      return false;
    }
    return true;
  });

  return {
    items: filtered,
    summary: {
      totalAssets: allItems.length,
      imagesCount,
      filesCount,
      orphanedCount,
      sharedWarningCount,
      missingDiskFilesCount,
      untrackedDiskFilesCount,
    },
  };
}

/**
 * 5. Leak-Proof Media Delivery Authorization Resolver (`mediaReadable` & `mediaReadableByToken`, Architecture v2 §2.1 & §2.2)
 * - Uses the engine-enforced read-only SQLite connection (`getDbForContext(ctx, 'read')`).
 * - `/media/[id]`:
 *   - Admin can read any existing asset (including draft/orphan/trashed media).
 *   - Anonymous & Reader can read an asset ONLY if at least one referencing article in `article_media`
 *     passes `isArticleReadableBySlug(ctx, article)` (i.e. `published + non-deleted + public` for anonymous;
 *     `published + non-deleted + (public|private)` for reader).
 *   - Media linked ONLY to an unlisted article is NEVER served via `/media/[id]` to anonymous or reader!
 * - `/u/[token]/media/[id]`:
 *   - Requires `unlistedToken` to match a referencing article in `article_media` that passes
 *     `isArticleReadableByToken(ctx, article, unlistedToken)` (or for admin, a non-deleted unlisted draft with that token).
 */
export interface ResolvedMediaDelivery {
  asset: MediaAssetRecord;
  filePath: string;
  isPublicCacheable: boolean;
  etag: string;
}

export function resolveAuthorizedMediaDelivery(
  ctx: ViewerContext,
  mediaId: string,
  options: {
    width?: number | null;
    unlistedToken?: string | null;
  } = {}
): ResolvedMediaDelivery | null {
  if (ctx.role === 'recovery') return null;

  const cleanId = mediaId.trim().toUpperCase();
  if (!cleanId) return null;

  const { sqlite } = getDbForContext(ctx, 'read');
  const rawAsset = sqlite
    .prepare('SELECT * FROM media_assets WHERE id = ?')
    .get(cleanId) as
    | {
        id: string;
        storage_key: string;
        kind: 'image' | 'file';
        mime_type: string;
        original_filename: string;
        size_bytes: number;
        width: number | null;
        height: number | null;
        variants: string | null;
        sha256: string;
        alt_text: string;
        created_at: number;
      }
    | undefined;

  if (!rawAsset) return null;

  const asset = hydrateMediaAssetRow(rawAsset);

  const referencingArticles = sqlite
    .prepare(
      `SELECT
         a.id,
         a.status,
         a.visibility,
         a.unlisted_token,
         a.deleted_at
       FROM article_media am
       JOIN articles a ON a.id = am.article_id
       WHERE am.media_id = ?`
    )
    .all(cleanId) as {
    id: string;
    status: 'draft' | 'published';
    visibility: 'public' | 'unlisted' | 'private';
    unlisted_token: string | null;
    deleted_at: number | null;
  }[];

  let authorized = false;
  let isPublicCacheable = false;

  if (options.unlistedToken !== undefined && options.unlistedToken !== null) {
    const token = options.unlistedToken.trim();
    if (!token) return null;

    // Token-scoped route `/u/[token]/media/[id]`
    const matchesLiveUnlisted = referencingArticles.some((art) =>
      isArticleReadableByToken(ctx, art, token)
    );

    if (matchesLiveUnlisted) {
      authorized = true;
    } else if (ctx.role === 'admin') {
      // Allow admin to preview unlisted draft images when token matches an active non-deleted unlisted article
      const tokenBelongsToActiveUnlistedArticle = sqlite
        .prepare(
          `SELECT id FROM articles
           WHERE unlisted_token = ?
             AND visibility = 'unlisted'
             AND deleted_at IS NULL`
        )
        .get(token);
      if (tokenBelongsToActiveUnlistedArticle) {
        authorized = true;
      }
    }
    isPublicCacheable = false;
  } else {
    // Standard route `/media/[id]`
    const anonCtx: ViewerContext = {
      role: 'anonymous',
      isStepUpFresh: false,
      origin: ctx.origin,
    };

    const readableByPublic = referencingArticles.some((art) =>
      isArticleReadableBySlug(anonCtx, art)
    );
    const readableByViewer = referencingArticles.some((art) =>
      isArticleReadableBySlug(ctx, art)
    );

    if (readableByPublic) {
      authorized = true;
      isPublicCacheable = true;
    } else if (readableByViewer) {
      authorized = true;
      isPublicCacheable = false;
    } else if (ctx.role === 'admin') {
      authorized = true;
      isPublicCacheable = false;
    }
  }

  if (!authorized) {
    return null;
  }

  const storageDir = getMediaStorageDir();
  let chosenFilename = asset.storage_key;
  let variantSuffix = 'orig';

  if (
    asset.kind === 'image' &&
    options.width &&
    (IMAGE_VARIANT_WIDTHS as readonly number[]).includes(options.width)
  ) {
    const candidateVariant = `${asset.id}.${options.width}.webp`;
    if (fs.existsSync(path.join(storageDir, candidateVariant))) {
      chosenFilename = candidateVariant;
      variantSuffix = `w${options.width}`;
    }
  }

  const filePath = path.join(storageDir, chosenFilename);
  if (!fs.existsSync(filePath)) {
    return null;
  }

  return {
    asset,
    filePath,
    isPublicCacheable,
    etag: `"${asset.sha256.slice(0, 24)}-${variantSuffix}"`,
  };
}
