import fs from 'node:fs';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { getWriteDb, runMigrations } from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import {
  createSession,
  resolveSessionToken,
  type ViewerContext,
} from '../src/lib/auth/session';
import {
  createArticle,
  createCategory,
  publishArticle,
  updateArticle,
} from '../src/lib/services/articles';
import { uploadMediaAsset } from '../src/lib/services/media';
import { setFavorite } from '../src/lib/services/favorites';
import {
  buildFullArchiveExportZip,
  createVerifiedBackupSnapshot,
  downloadReadableArticleFile,
  exportAdminArticleMarkdown,
  runBackupRestoreDrill,
  runMaintenanceJob,
} from '../src/lib/services/export';
import { parseZipBuffer, crc32 } from '../src/lib/export/zip';
import sharp from 'sharp';

const ORIGIN = 'http://localhost:8080';

const WIPE = `
  DELETE FROM article_media;
  DELETE FROM media_assets;
  DELETE FROM favorites;
  DELETE FROM article_working_copies;
  DELETE FROM article_revisions;
  DELETE FROM article_tags;
  DELETE FROM article_slugs;
  DELETE FROM articles_fts;
  DELETE FROM articles;
  DELETE FROM tags;
  DELETE FROM categories;
  DELETE FROM sessions;
  DELETE FROM authenticators;
`;

describe('M9: Export (.docx, .pdf, .md, Full Archive .zip), Hot SQLite Backups, Restore Drill & Maintenance', () => {
  let adminFresh: ViewerContext;
  let adminStaleStepUp: ViewerContext;
  let reader: ViewerContext;
  let anon: ViewerContext;

  beforeEach(() => {
    runMigrations();
    const { sqlite } = getWriteDb();
    sqlite.exec(WIPE);
    const now = Date.now();

    sqlite
      .prepare(
        'INSERT OR REPLACE INTO users (id, webauthn_user_id, created_at) VALUES (1, ?, ?)'
      )
      .run(Buffer.alloc(32, 9), now);

    const adminAuth = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at)
         VALUES (?, 1, 'm9-admin', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(adminAuth, Buffer.from([1, 2, 3]), now);

    const readerAuth = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at)
         VALUES (?, 1, 'm9-reader', ?, 0, 1, 1, 'none', 'reader_device', 'Reader Phone', ?)`
      )
      .run(readerAuth, Buffer.from([4, 5, 6]), now);

    const aFresh = createSession({
      role: 'admin',
      authenticatorId: adminAuth,
      origin: ORIGIN,
      withInitialStepUp: true,
      now,
    });
    adminFresh = resolveSessionToken(aFresh.rawToken, ORIGIN, now);

    const aStale = createSession({
      role: 'admin',
      authenticatorId: adminAuth,
      origin: ORIGIN,
      withInitialStepUp: false,
      now,
    });
    adminStaleStepUp = resolveSessionToken(aStale.rawToken, ORIGIN, now);

    const r = createSession({
      role: 'reader',
      authenticatorId: readerAuth,
      origin: ORIGIN,
      now,
    });
    reader = resolveSessionToken(r.rawToken, ORIGIN, now);
    anon = resolveSessionToken(null, ORIGIN, now);
  });

  afterAll(() => {
    getWriteDb().sqlite.exec(WIPE);
  });

  it('downloads single articles directly as valid Word (.docx), PDF (.pdf), and Markdown (.md) while enforcing access policy', () => {
    const pub = publishArticle(
      adminFresh,
      createArticle(adminFresh, {
        title: 'مقال عربي للتنزيل المباشر',
        excerpt: 'ملخص المقال التجريبي',
        contentMd: '## القسم الأول\n\nفقرة عربية مع `const x = 1` وقائمة:\n\n- عنصر أول\n- [x] مهمة منجزة',
        visibility: 'public',
        tags: ['docx', 'pdf'],
      }).id
    );

    const priv = publishArticle(
      adminFresh,
      createArticle(adminFresh, {
        title: 'Private Note for Reader',
        contentMd: 'Secret body text.',
        visibility: 'private',
      }).id
    );

    const unl = publishArticle(
      adminFresh,
      createArticle(adminFresh, {
        title: 'Unlisted Document',
        contentMd: 'Token-gated content.',
        visibility: 'unlisted',
      }).id
    );

    // 1. Visitor can download public article as Word (.docx) and PDF (.pdf)
    const docxDownload = downloadReadableArticleFile(anon, {
      slug: pub.slug,
      format: 'docx',
    });
    expect(docxDownload.filename).toBe(`${pub.slug}.docx`);
    expect(docxDownload.mimeType).toContain('wordprocessingml.document');

    const docxEntries = parseZipBuffer(docxDownload.buffer);
    const entryNames = docxEntries.map((e) => e.path);
    expect(entryNames).toContain('[Content_Types].xml');
    expect(entryNames).toContain('_rels/.rels');
    expect(entryNames).toContain('word/document.xml');
    const docXml = docxEntries
      .find((e) => e.path === 'word/document.xml')!
      .data.toString('utf8');
    expect(docXml).toContain('مقال عربي للتنزيل المباشر');
    expect(docXml).toContain('<w:bidi/>');

    const pdfDownload = downloadReadableArticleFile(anon, {
      slug: pub.slug,
      format: 'pdf',
    });
    expect(pdfDownload.filename).toBe(`${pub.slug}.pdf`);
    expect(pdfDownload.mimeType).toBe('application/pdf');
    const pdfText = pdfDownload.buffer.toString('binary');
    expect(pdfText.startsWith('%PDF-1.4')).toBe(true);
    expect(pdfText.trimEnd().endsWith('%%EOF')).toBe(true);

    // 2. Visitor cannot download Markdown (.md) or private article
    expect(() =>
      downloadReadableArticleFile(anon, { slug: pub.slug, format: 'md' })
    ).toThrowError(expect.objectContaining({ status: 404 }));

    expect(() =>
      downloadReadableArticleFile(anon, { slug: priv.slug, format: 'docx' })
    ).toThrowError(expect.objectContaining({ status: 404 }));

    // 3. Reader can download private article as Word, PDF, and Markdown
    const readerDocx = downloadReadableArticleFile(reader, {
      slug: priv.slug,
      format: 'docx',
    });
    expect(readerDocx.filename).toBe(`${priv.slug}.docx`);

    const readerMd = downloadReadableArticleFile(reader, {
      slug: priv.slug,
      format: 'md',
    });
    expect(readerMd.buffer.toString('utf8')).toContain('Private Note for Reader');

    // 4. Unlisted article requires exact unlisted_token
    expect(() =>
      downloadReadableArticleFile(anon, { slug: unl.slug, format: 'pdf' })
    ).toThrowError(expect.objectContaining({ status: 404 }));

    const unlPdf = downloadReadableArticleFile(anon, {
      unlistedToken: unl.unlisted_token!,
      format: 'pdf',
    });
    expect(unlPdf.filename).toBe(`${unl.slug}.pdf`);

    // 5. Admin export.md endpoint helper
    const adminMd = exportAdminArticleMarkdown(adminFresh, pub.id);
    expect(adminMd.filename).toBe(`${pub.slug}.md`);
    expect(adminMd.content).toContain(`title: "مقال عربي للتنزيل المباشر"`);
  });

  it('builds a full portable archive ZIP (requiring step-up) with unchanged canonical ./media/{id}.{ext} links', async () => {
    const cat = createCategory(adminFresh, {
      nameAr: 'هندسة',
      nameEn: 'Engineering',
      slug: 'eng',
    });

    const pngBuf = await sharp({
      create: {
        width: 48,
        height: 48,
        channels: 3,
        background: { r: 156, g: 61, b: 28 },
      },
    })
      .png()
      .toBuffer();

    const uploaded = await uploadMediaAsset(adminFresh, {
      buffer: pngBuf,
      originalFilename: 'diagram.png',
      altText: 'Architecture Diagram',
    });

    const draft = createArticle(adminFresh, {
      title: 'Portable Archive Test',
      excerpt: 'Testing canonical media paths in ZIP export',
      contentMd: `Here is an inline image:\n\n![Architecture Diagram](./media/${uploaded.asset.storage_key})\n`,
      categoryId: cat.id,
      tags: ['portable', 'backup'],
      visibility: 'public',
    });
    const published = publishArticle(adminFresh, draft.id, {
      expectedVersion: draft.version,
    });
    setFavorite(adminFresh, published.id, { note: 'Core reference' });

    // Stale step-up admin is blocked with 403 STEP_UP_REQUIRED
    expect(() =>
      buildFullArchiveExportZip(adminStaleStepUp, { requireStepUp: true })
    ).toThrowError(
      expect.objectContaining({ status: 403, code: 'STEP_UP_REQUIRED' })
    );

    // Reader and anonymous are blocked
    expect(() =>
      buildFullArchiveExportZip(reader, { requireStepUp: true })
    ).toThrowError(expect.objectContaining({ status: 403 }));
    expect(() =>
      buildFullArchiveExportZip(anon, { requireStepUp: true })
    ).toThrowError(expect.objectContaining({ status: 404 }));

    // Fresh step-up admin succeeds
    const exported = buildFullArchiveExportZip(adminFresh, {
      requireStepUp: true,
    });
    expect(exported.manifest.articlesCount).toBe(1);
    expect(exported.manifest.mediaFilesCount).toBe(1);
    expect(exported.manifest.favoritesCount).toBe(1);

    const entries = parseZipBuffer(exported.zipBuffer);
    const paths = entries.map((e) => e.path);

    expect(paths).toContain('manifest.json');
    expect(paths).toContain('taxonomy.json');
    expect(paths).toContain('favorites.json');
    expect(paths).toContain(`articles/${published.slug}/index.md`);
    expect(paths).toContain(
      `articles/${published.slug}/media/${uploaded.asset.storage_key}`
    );

    // Verify CRC32 integrity of every entry and verify index.md keeps ./media/{id}.webp unchanged
    for (const entry of entries) {
      expect(crc32(entry.data)).toBe(entry.crc);
    }

    const indexMd = entries
      .find((e) => e.path === `articles/${published.slug}/index.md`)!
      .data.toString('utf8');
    expect(indexMd).toContain(`![Architecture Diagram](./media/${uploaded.asset.storage_key})`);
  });

  it('runs hot SQLite backup (VACUUM INTO), full restore drill, and nightly maintenance (session purge, revision thinning, FTS5 repair)', () => {
    const art = createArticle(adminFresh, {
      title: 'Maintenance & Backup Article',
      contentMd: 'Initial v1 content',
      visibility: 'public',
    });

    const updated = updateArticle(adminFresh, art.id, {
      expectedVersion: art.version,
      contentMd: 'Updated v2 content',
    });
    publishArticle(adminFresh, updated.id, {
      expectedVersion: updated.version,
    });

    const { sqlite } = getWriteDb();
    const now = Date.now();
    const TWENTY_DAYS_MS = 20 * 24 * 60 * 60 * 1000;
    const oldDayTimestamp = now - TWENTY_DAYS_MS;

    // Insert 3 'auto' revisions on the exact same day 20 days ago -> thinning should keep 1 and delete 2
    for (let i = 0; i < 3; i++) {
      sqlite
        .prepare(
          `INSERT INTO article_revisions (id, article_id, version, reason, title, excerpt, content_md, content_hash, created_at)
           VALUES (?, ?, 1, 'auto', 'Old Auto', '', 'body', ?, ?)`
        )
        .run(
          createUlid(oldDayTimestamp + i * 1000),
          art.id,
          `hash-${i}`,
          oldDayTimestamp + i * 1000
        );
    }

    // Corrupt FTS5 by deleting a row from articles_fts so maintenance detects & repairs it
    sqlite.exec('DELETE FROM articles_fts');

    const maint = runMaintenanceJob(adminFresh, now);
    expect(maint.autoRevisionsThinned).toBe(2);
    expect(maint.ftsRepaired).toBe(true);
    expect(maint.ftsConsistent).toBe(true);

    // Run full backup + restore drill
    const drill = runBackupRestoreDrill(adminFresh);
    expect(drill.ok).toBe(true);
    expect(drill.integrityCheck).toBe('ok');
    expect(drill.foreignKeyViolations).toBe(0);
    expect(drill.restoredArticlesCount).toBe(1);
    expect(fs.existsSync(drill.snapshotPath)).toBe(true);
    expect(fs.existsSync(drill.restoredDbPath)).toBe(true);

    const snap = createVerifiedBackupSnapshot(adminFresh);
    expect(snap.integrityCheck).toBe('ok');
    expect(snap.status.ok).toBe(true);
  });
});
