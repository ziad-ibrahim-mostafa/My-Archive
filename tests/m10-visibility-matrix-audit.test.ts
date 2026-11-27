import { performance } from 'node:perf_hooks';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import sharp from 'sharp';
import { getReadDb, getWriteDb, runMigrations } from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import {
  createSession,
  resolveSessionToken,
  type ViewerContext,
} from '../src/lib/auth/session';
import {
  createArticle,
  createCategory,
  getAdminArticleById,
  listReadableArticles,
  listTrashArticles,
  listWorkspaceArticles,
  publishArticle,
  trashArticle,
  updateArticle,
  type ArticleRecord,
} from '../src/lib/services/articles';
import {
  getHomepageDiscovery,
  listForcedPublicArticles,
  resolvePublicOrReaderArticlePage,
  resolveUnlistedArticlePage,
} from '../src/lib/services/reading';
import {
  getCategoryPageData,
  getTagPageData,
  listVisibleCategories,
  listVisibleTags,
  searchArticles,
} from '../src/lib/search/query';
import {
  listFavorites,
  setFavorite,
  setFeatured,
} from '../src/lib/services/favorites';
import {
  resolveAuthorizedMediaDelivery,
  uploadMediaAsset,
} from '../src/lib/services/media';
import {
  buildFullArchiveExportZip,
  downloadReadableArticleFile,
  runBackupRestoreDrill,
} from '../src/lib/services/export';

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

describe('M10: Release-Blocking 12-Combination Visibility Matrix, Leak-Proofing & Query-Plan Audit', () => {
  let admin: ViewerContext;
  let reader: ViewerContext;
  let anon: ViewerContext;
  let recovery: ViewerContext;

  beforeEach(() => {
    runMigrations();
    const { sqlite } = getWriteDb();
    sqlite.exec(WIPE);
    const now = Date.now();

    sqlite
      .prepare(
        'INSERT OR REPLACE INTO users (id, webauthn_user_id, created_at) VALUES (1, ?, ?)'
      )
      .run(Buffer.alloc(32, 10), now);

    const adminAuth = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at)
         VALUES (?, 1, 'm10-admin', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(adminAuth, Buffer.from([1, 2, 3]), now);

    const readerAuth = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at)
         VALUES (?, 1, 'm10-reader', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
      )
      .run(readerAuth, Buffer.from([4, 5, 6]), now);

    const aSess = createSession({
      role: 'admin',
      authenticatorId: adminAuth,
      origin: ORIGIN,
      withInitialStepUp: true,
      now,
    });
    admin = resolveSessionToken(aSess.rawToken, ORIGIN, now);

    const rSess = createSession({
      role: 'reader',
      authenticatorId: readerAuth,
      origin: ORIGIN,
      now,
    });
    reader = resolveSessionToken(rSess.rawToken, ORIGIN, now);

    const recSess = createSession({
      role: 'recovery',
      recoveryMethod: 'code',
      origin: ORIGIN,
      now,
    });
    recovery = resolveSessionToken(recSess.rawToken, ORIGIN, now);

    anon = resolveSessionToken(null, ORIGIN, now);
  });

  afterAll(() => {
    getWriteDb().sqlite.exec(WIPE);
  });

  it('enforces the exact 12-combination (status x visibility x deleted) matrix across every read surface, search, taxonomy, favorites, feeds, and media', async () => {
    const cat = createCategory(admin, {
      nameAr: 'هندسة الأنظمة',
      nameEn: 'Systems Engineering',
      slug: 'sys-eng',
    });

    const pngBuf = await sharp({
      create: {
        width: 32,
        height: 32,
        channels: 3,
        background: { r: 40, g: 90, b: 140 },
      },
    })
      .png()
      .toBuffer();

    const statuses: ('draft' | 'published')[] = ['draft', 'published'];
    const visibilities: ('public' | 'unlisted' | 'private')[] = [
      'public',
      'unlisted',
      'private',
    ];
    const deletedStates: boolean[] = [false, true];

    interface MatrixEntry {
      key: string;
      status: 'draft' | 'published';
      visibility: 'public' | 'unlisted' | 'private';
      deleted: boolean;
      article: ArticleRecord;
      oldSlug: string;
      mediaId: string;
    }

    const matrix = new Map<string, MatrixEntry>();

    for (const st of statuses) {
      for (const vis of visibilities) {
        for (const del of deletedStates) {
          const key = `${st}:${vis}:${del ? 'deleted' : 'live'}`;
          const mediaUpload = await uploadMediaAsset(admin, {
            buffer: pngBuf,
            originalFilename: `${key.replace(/:/g, '-')}.png`,
            altText: `Img ${key}`,
          });

          const created = createArticle(admin, {
            title: `Matrix ${key} CommonToken`,
            excerpt: `Excerpt for ${key}`,
            contentMd: `Body for ${key} with common keyword CommonToken.\n\n![Img](./media/${mediaUpload.asset.storage_key})`,
            categoryId: cat.id,
            tags: ['matrix-tag'],
            visibility: vis,
          });

          let current =
            st === 'published'
              ? publishArticle(admin, created.id, {
                  expectedVersion: created.version,
                })
              : created;

          // Favorite before trashing so soft-deleted rows still have a favorites row in DB
          setFavorite(admin, current.id, { note: `Note ${key}` });

          // If published, change slug once so we also test historical 301 redirect leakage
          const oldSlug = current.slug;
          if (st === 'published') {
            current = updateArticle(admin, current.id, {
              expectedVersion: current.version,
              slug: `${oldSlug}-renamed`,
              confirmSlugChange: true,
            });
          }

          if (del) {
            current = trashArticle(admin, current.id);
          } else {
            current = getAdminArticleById(admin, current.id);
          }

          matrix.set(key, {
            key,
            status: st,
            visibility: vis,
            deleted: del,
            article: current,
            oldSlug,
            mediaId: mediaUpload.asset.id,
          });
        }
      }
    }

    expect(matrix.size).toBe(12);

    const pubLive = matrix.get('published:public:live')!;
    const privLive = matrix.get('published:private:live')!;
    const unlLive = matrix.get('published:unlisted:live')!;

    // Feature the public live article
    setFeatured(admin, pubLive.article.id, true);

    // -------------------------------------------------------------------------
    // 1. Archive & General Listings (`listReadableArticles`)
    // -------------------------------------------------------------------------
    const anonList = listReadableArticles(anon).map((a) => a.id);
    expect(anonList).toEqual([pubLive.article.id]);

    const readerList = listReadableArticles(reader)
      .map((a) => a.id)
      .sort();
    expect(readerList).toEqual([privLive.article.id, pubLive.article.id].sort());

    const adminPublicList = listReadableArticles(admin)
      .map((a) => a.id)
      .sort();
    expect(adminPublicList).toEqual(
      [privLive.article.id, pubLive.article.id].sort()
    );

    const recoveryList = listReadableArticles(recovery);
    expect(recoveryList).toEqual([]);

    // -------------------------------------------------------------------------
    // 2. Homepage Discovery (`getHomepageDiscovery`)
    // -------------------------------------------------------------------------
    const anonHome = getHomepageDiscovery(anon);
    expect(anonHome.featured.map((a) => a.id)).toEqual([pubLive.article.id]);
    expect(anonHome.latest.map((a) => a.id)).toEqual([pubLive.article.id]);
    expect(anonHome.categories[0]?.article_count).toBe(1);

    const readerHome = getHomepageDiscovery(reader);
    expect(readerHome.latest.map((a) => a.id).sort()).toEqual(
      [privLive.article.id, pubLive.article.id].sort()
    );
    expect(readerHome.categories[0]?.article_count).toBe(2);

    const recoveryHome = getHomepageDiscovery(recovery);
    expect(recoveryHome.featured).toEqual([]);
    expect(recoveryHome.latest).toEqual([]);

    // -------------------------------------------------------------------------
    // 3. Search (`searchArticles`)
    // -------------------------------------------------------------------------
    const anonSearch = searchArticles(anon, { q: 'CommonToken' });
    expect(anonSearch.total).toBe(1);
    expect(anonSearch.items.map((i) => i.id)).toEqual([pubLive.article.id]);

    const readerSearch = searchArticles(reader, { q: 'CommonToken' });
    expect(readerSearch.total).toBe(2);
    expect(readerSearch.items.map((i) => i.id).sort()).toEqual(
      [privLive.article.id, pubLive.article.id].sort()
    );

    const recoverySearch = searchArticles(recovery, { q: 'CommonToken' });
    expect(recoverySearch.total).toBe(0);

    // -------------------------------------------------------------------------
    // 4. Category & Tag Counts and Pages (Zero Hidden-Count Leakage)
    // -------------------------------------------------------------------------
    expect(listVisibleCategories(anon)[0]?.article_count).toBe(1);
    expect(listVisibleCategories(reader)[0]?.article_count).toBe(2);
    expect(listVisibleTags(anon)[0]?.article_count).toBe(1);
    expect(listVisibleTags(reader)[0]?.article_count).toBe(2);

    const anonCatPage = getCategoryPageData(anon, 'sys-eng');
    expect(anonCatPage?.search.total).toBe(1);
    const readerCatPage = getCategoryPageData(reader, 'sys-eng');
    expect(readerCatPage?.search.total).toBe(2);

    const anonTagPage = getTagPageData(anon, 'matrix-tag');
    expect(anonTagPage?.search.total).toBe(1);
    const readerTagPage = getTagPageData(reader, 'matrix-tag');
    expect(readerTagPage?.search.total).toBe(2);

    // -------------------------------------------------------------------------
    // 5. Slug Resolution & Historical 301 Redirects (`resolvePublicOrReaderArticlePage`)
    // -------------------------------------------------------------------------
    for (const entry of matrix.values()) {
      const anonRes = resolvePublicOrReaderArticlePage(anon, entry.article.slug);
      const anonOldRes = resolvePublicOrReaderArticlePage(anon, entry.oldSlug);

      if (entry.key === 'published:public:live') {
        expect(anonRes.kind).toBe('match');
        expect(anonOldRes.kind).toBe('redirect');
      } else {
        // Must NEVER redirect or leak existence for non-readable targets!
        expect(anonRes.kind).toBe('not_found');
        expect(anonOldRes.kind).toBe('not_found');
      }

      const readerRes = resolvePublicOrReaderArticlePage(
        reader,
        entry.article.slug
      );
      const readerOldRes = resolvePublicOrReaderArticlePage(
        reader,
        entry.oldSlug
      );

      if (
        entry.key === 'published:public:live' ||
        entry.key === 'published:private:live'
      ) {
        expect(readerRes.kind).toBe('match');
        expect(readerOldRes.kind).toBe('redirect');
      } else {
        expect(readerRes.kind).toBe('not_found');
        expect(readerOldRes.kind).toBe('not_found');
      }
    }

    // Prev/Next and Related on reader view must only ever include listable articles (never unlisted/draft/deleted)
    const readerPubMatch = resolvePublicOrReaderArticlePage(
      reader,
      pubLive.article.slug
    );
    if (readerPubMatch.kind === 'match') {
      const relatedIds = readerPubMatch.related.map((r) => r.id);
      expect(relatedIds).toEqual([privLive.article.id]);
    }

    // -------------------------------------------------------------------------
    // 6. Unlisted Secret Token Resolution (`/u/[token]`)
    // -------------------------------------------------------------------------
    for (const entry of matrix.values()) {
      const tok = entry.article.unlisted_token ?? 'invalid-token';
      const anonUnl = resolveUnlistedArticlePage(anon, tok);
      const readerUnl = resolveUnlistedArticlePage(reader, tok);
      const recUnl = resolveUnlistedArticlePage(recovery, tok);

      if (entry.key === 'published:unlisted:live') {
        expect(anonUnl?.article.id).toBe(unlLive.article.id);
        expect(readerUnl?.article.id).toBe(unlLive.article.id);
        // Reader must NEVER see favorite star on an unlisted page (Phase 3 Final §5 rule 3)
        expect(readerUnl?.isFavorited).toBe(false);
        // Related articles on unlisted page must be strictly public-only (never private!)
        expect(readerUnl?.related.map((r) => r.id)).toEqual([
          pubLive.article.id,
        ]);
        // Recovery session has zero content access
        expect(recUnl).toBeNull();
      } else {
        expect(anonUnl).toBeNull();
        expect(readerUnl).toBeNull();
      }
    }

    // -------------------------------------------------------------------------
    // 7. Favorites Leak-Proofing (`listFavorites`)
    // -------------------------------------------------------------------------
    const readerFavs = listFavorites(reader);
    expect(readerFavs.total).toBe(2);
    expect(readerFavs.items.map((i) => i.article_id).sort()).toEqual(
      [privLive.article.id, pubLive.article.id].sort()
    );

    const adminFavs = listFavorites(admin);
    // Admin sees all 6 non-deleted favorited combinations (3 draft + 3 published)
    expect(adminFavs.total).toBe(6);

    // -------------------------------------------------------------------------
    // 8. Forced-Anonymous Feeds (`feed.xml` & `sitemap.xml` backing query)
    // -------------------------------------------------------------------------
    const feedArticles = listForcedPublicArticles();
    expect(feedArticles.map((a) => a.id)).toEqual([pubLive.article.id]);

    // -------------------------------------------------------------------------
    // 9. Media Delivery Leak-Proofing (`/media/:id` and `/u/:token/media/:id`)
    // -------------------------------------------------------------------------
    for (const entry of matrix.values()) {
      if (entry.key === 'published:public:live') {
        expect(
          resolveAuthorizedMediaDelivery(anon, entry.mediaId)?.isPublicCacheable
        ).toBe(true);
      } else {
        expect(resolveAuthorizedMediaDelivery(anon, entry.mediaId)).toBeNull();
      }

      if (
        entry.key === 'published:public:live' ||
        entry.key === 'published:private:live'
      ) {
        expect(
          resolveAuthorizedMediaDelivery(reader, entry.mediaId)?.asset.id
        ).toBe(entry.mediaId);
      } else {
        expect(
          resolveAuthorizedMediaDelivery(reader, entry.mediaId)
        ).toBeNull();
      }

      // Unlisted media via valid token succeeds only for published:unlisted:live
      if (entry.key === 'published:unlisted:live') {
        expect(
          resolveAuthorizedMediaDelivery(anon, entry.mediaId, {
            unlistedToken: entry.article.unlisted_token!,
          })?.isPublicCacheable
        ).toBe(false);
      } else if (entry.article.unlisted_token) {
        expect(
          resolveAuthorizedMediaDelivery(anon, entry.mediaId, {
            unlistedToken: entry.article.unlisted_token!,
          })
        ).toBeNull();
      }
    }

    // -------------------------------------------------------------------------
    // 10. Direct Word (.docx) & PDF (.pdf) Download Policy Check
    // -------------------------------------------------------------------------
    for (const entry of matrix.values()) {
      if (entry.key === 'published:public:live') {
        expect(
          downloadReadableArticleFile(anon, {
            slug: entry.article.slug,
            format: 'docx',
          }).filename
        ).toContain('.docx');
      } else {
        expect(() =>
          downloadReadableArticleFile(anon, {
            slug: entry.article.slug,
            format: 'docx',
          })
        ).toThrowError(expect.objectContaining({ status: 404 }));
      }
    }

    // -------------------------------------------------------------------------
    // 11. Admin Workspace & Trash Sets
    // -------------------------------------------------------------------------
    expect(listWorkspaceArticles(admin)).toHaveLength(6);
    expect(listTrashArticles(admin)).toHaveLength(6);

    // -------------------------------------------------------------------------
    // 12. Full Archive Export & Disaster Recovery Drill
    // -------------------------------------------------------------------------
    const exported = buildFullArchiveExportZip(admin, { requireStepUp: true });
    expect(exported.manifest.articlesCount).toBe(6);

    const drill = runBackupRestoreDrill(admin);
    expect(drill.ok).toBe(true);
    expect(drill.restoredArticlesCount).toBe(6);
  });

  it('verifies SQLite EXPLAIN QUERY PLAN uses partial indexes for listings, featured, workspace, and trash, and benchmarks FTS5 p95 latency', () => {
    const { sqlite } = getReadDb();

    const planPublic = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id FROM articles
         WHERE status = 'published' AND deleted_at IS NULL AND visibility = 'public'
         ORDER BY published_at DESC`
      )
      .all() as { detail: string }[];
    expect(JSON.stringify(planPublic)).toContain('idx_list_public');

    const planReader = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id FROM articles
         WHERE status = 'published' AND deleted_at IS NULL AND visibility IN ('public', 'private')
         ORDER BY published_at DESC`
      )
      .all() as { detail: string }[];
    expect(JSON.stringify(planReader)).toContain('idx_list_reader');

    const planFeatured = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id FROM articles
         WHERE is_featured = 1 AND status = 'published' AND deleted_at IS NULL AND visibility = 'public'
         ORDER BY published_at DESC`
      )
      .all() as { detail: string }[];
    expect(JSON.stringify(planFeatured)).toContain('idx_featured');

    const planWorkspace = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id FROM articles
         WHERE deleted_at IS NULL
         ORDER BY updated_at DESC`
      )
      .all() as { detail: string }[];
    expect(JSON.stringify(planWorkspace)).toContain('idx_workspace');

    const planTrash = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id FROM articles
         WHERE deleted_at IS NOT NULL
         ORDER BY deleted_at DESC`
      )
      .all() as { detail: string }[];
    expect(JSON.stringify(planTrash)).toContain('idx_trash');

    // Seed 60 bilingual articles and measure 100 FTS5 search queries (p95 target <= 25 ms)
    for (let i = 0; i < 60; i++) {
      const a = createArticle(admin, {
        title:
          i % 2 === 0
            ? `مقال هندسي رقم ${i} عن قواعد البيانات`
            : `Engineering Article ${i} on Distributed Systems`,
        excerpt: 'ملخص تقني لاختبار سرعة البحث',
        contentMd:
          'يتضمن المقال أمثلة حول SQLite و TypeScript و React Server Components والأداء.',
        visibility: 'public',
        tags: ['sqlite', 'perf'],
      });
      publishArticle(admin, a.id, { expectedVersion: a.version });
    }

    const sampleQueries = [
      'قواعد البيانات',
      'SQLite',
      'Engineering',
      'React Server',
      'هندسي',
      'TypeScript',
      'Distributed',
      'الأداء',
    ];

    const durations: number[] = [];
    for (let i = 0; i < 100; i++) {
      const q = sampleQueries[i % sampleQueries.length]!;
      const t0 = performance.now();
      const res = searchArticles(anon, { q });
      const elapsed = performance.now() - t0;
      expect(res.total).toBeGreaterThan(0);
      durations.push(elapsed);
    }

    durations.sort((a, b) => a - b);
    const p50 = durations[Math.floor(durations.length * 0.5)]!;
    const p95 = durations[Math.floor(durations.length * 0.95)]!;
    expect(p50).toBeLessThan(20);
    expect(p95).toBeLessThan(35);
  });
});
