import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import {
  getWriteDb,
  runMigrations,
  closeDatabases,
} from '../src/lib/db';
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
} from '../src/lib/services/articles';
import {
  getChronologicalArchive,
  getHomepageDiscovery,
  listForcedPublicArticles,
  resolvePublicOrReaderArticlePage,
  resolveUnlistedArticlePage,
} from '../src/lib/services/reading';

describe('M5: Public Reading Experience, Homepage Discovery, Archive, Unlisted & Forced-Anonymous Feeds', () => {
  let adminCtx: ViewerContext;
  let readerCtx: ViewerContext;
  let anonCtx: ViewerContext;

  beforeEach(() => {
    runMigrations();
    const { sqlite } = getWriteDb();
    sqlite.exec(`
      DELETE FROM article_media;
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
    `);

    const now = Date.now();
    sqlite
      .prepare(
        'INSERT OR REPLACE INTO users (id, webauthn_user_id, created_at) VALUES (1, ?, ?)'
      )
      .run(Buffer.alloc(32, 5), now);

    const adminAuthId = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'm5-admin-cred', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(adminAuthId, Buffer.from([1, 2, 3]), now);

    const readerAuthId = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'm5-reader-cred', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
      )
      .run(readerAuthId, Buffer.from([4, 5, 6]), now);

    const adminSess = createSession({
      role: 'admin',
      authenticatorId: adminAuthId,
      origin: 'http://localhost:8080',
      withInitialStepUp: true,
      now,
    });
    adminCtx = resolveSessionToken(
      adminSess.rawToken,
      'http://localhost:8080',
      now
    );

    const readerSess = createSession({
      role: 'reader',
      authenticatorId: readerAuthId,
      origin: 'http://localhost:8080',
      now,
    });
    readerCtx = resolveSessionToken(
      readerSess.rawToken,
      'http://localhost:8080',
      now
    );

    anonCtx = resolveSessionToken(null, 'http://localhost:8080', now);
  });

  afterAll(() => {
    const { sqlite } = getWriteDb();
    sqlite.exec(`
      DELETE FROM article_media;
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
    `);
    closeDatabases();
  });

  it('aggregates Homepage Discovery, hides private category counts from visitors, and groups Chronological Archive by Year & Month', () => {
    const publicCat = createCategory(adminCtx, {
      nameAr: 'تقنية',
      nameEn: 'Tech',
      slug: 'tech',
    });
    const privateOnlyCat = createCategory(adminCtx, {
      nameAr: 'يوميات خاصة',
      nameEn: 'Private Journal',
      slug: 'journal',
    });

    // 1. Public Featured Article (2025)
    let pubFeat = createArticle(adminCtx, {
      title: 'Featured Public Article',
      excerpt: 'Featured excerpt',
      contentMd: 'Body 1',
      categoryId: publicCat.id,
      visibility: 'public',
      isFeatured: true,
      publishedAt: Date.UTC(2025, 4, 10),
      tags: ['sqlite', 'fts5'],
    });
    pubFeat = publishArticle(adminCtx, pubFeat.id);

    // 2. Private Published Article in privateOnlyCat (2026)
    let privArt = createArticle(adminCtx, {
      title: 'Secret Personal Reflection',
      excerpt: 'Private reflection',
      contentMd: 'Body 2',
      categoryId: privateOnlyCat.id,
      visibility: 'private',
      publishedAt: Date.UTC(2026, 10, 20),
      tags: ['sqlite', 'private-tag'],
    });
    privArt = publishArticle(adminCtx, privArt.id);

    // 3. Unlisted Published Article (2026)
    let unlistedArt = createArticle(adminCtx, {
      title: 'Unlisted Shared Note',
      contentMd: 'Body 3',
      categoryId: publicCat.id,
      visibility: 'unlisted',
      publishedAt: Date.UTC(2026, 10, 22),
      tags: ['sqlite'],
    });
    unlistedArt = publishArticle(adminCtx, unlistedArt.id);

    // Anonymous discovery:
    // - Featured: 1
    // - Latest: 1 (only public; never private or unlisted)
    // - Categories: ONLY 'tech' with count=1 ('journal' is completely hidden from anonymous!)
    const anonDisc = getHomepageDiscovery(anonCtx);
    expect(anonDisc.featured).toHaveLength(1);
    expect(anonDisc.latest).toHaveLength(1);
    expect(anonDisc.latest[0]?.id).toBe(pubFeat.id);
    expect(anonDisc.categories).toHaveLength(1);
    expect(anonDisc.categories[0]?.slug).toBe('tech');
    expect(anonDisc.categories[0]?.article_count).toBe(1);

    // Reader discovery:
    // - Latest: 2 (public + private; never unlisted!)
    // - Categories: both 'tech' (count=1, excluding unlisted!) and 'journal' (count=1)
    const readerDisc = getHomepageDiscovery(readerCtx);
    expect(readerDisc.latest).toHaveLength(2);
    expect(readerDisc.categories).toHaveLength(2);

    // Chronological Archive:
    // - Anonymous sees 1 year (2025)
    // - Reader sees 2 years (2026, 2025)
    const anonArchive = getChronologicalArchive(anonCtx);
    expect(anonArchive.totalCount).toBe(1);
    expect(anonArchive.years.map((y) => y.year)).toEqual([2025]);

    const readerArchive = getChronologicalArchive(readerCtx);
    expect(readerArchive.totalCount).toBe(2);
    expect(readerArchive.years.map((y) => y.year)).toEqual([2026, 2025]);

    // Forced-anonymous public list (used by /feed.xml and /sitemap.xml):
    // Returns ONLY the 1 public article
    const feedArticles = listForcedPublicArticles();
    expect(feedArticles).toHaveLength(1);
    expect(feedArticles[0]?.id).toBe(pubFeat.id);
  });

  it('scopes Prev/Next and Related Articles by viewer and hides Favorites star from readers on Unlisted pages', () => {
    const { sqlite } = getWriteDb();

    let pub1 = createArticle(adminCtx, {
      title: 'Public Article 1',
      contentMd: 'Body 1',
      visibility: 'public',
      publishedAt: Date.UTC(2026, 0, 10),
      tags: ['shared-topic'],
    });
    pub1 = publishArticle(adminCtx, pub1.id);

    let priv2 = createArticle(adminCtx, {
      title: 'Private Article 2',
      contentMd: 'Body 2',
      visibility: 'private',
      publishedAt: Date.UTC(2026, 0, 15),
      tags: ['shared-topic'],
    });
    priv2 = publishArticle(adminCtx, priv2.id);

    let pub3 = createArticle(adminCtx, {
      title: 'Public Article 3',
      contentMd: 'Body 3',
      visibility: 'public',
      publishedAt: Date.UTC(2026, 0, 20),
      tags: ['shared-topic'],
    });
    pub3 = publishArticle(adminCtx, pub3.id);

    let unlisted4 = createArticle(adminCtx, {
      title: 'Unlisted Article 4',
      contentMd: 'Body 4',
      visibility: 'unlisted',
      publishedAt: Date.UTC(2026, 0, 25),
      tags: ['shared-topic'],
    });
    unlisted4 = publishArticle(adminCtx, unlisted4.id);

    // Bookmark unlisted4 in favorites
    sqlite
      .prepare('INSERT INTO favorites (article_id, note, created_at) VALUES (?, ?, ?)')
      .run(unlisted4.id, 'Unlisted bookmark note', Date.now());

    // 1. Viewing pub1 as anonymous:
    // - Next is pub3 (skips priv2!)
    // - Related includes only pub3 (never priv2 or unlisted4!)
    const anonPub1 = resolvePublicOrReaderArticlePage(anonCtx, pub1.slug);
    expect(anonPub1.kind).toBe('match');
    if (anonPub1.kind === 'match') {
      expect(anonPub1.next?.slug).toBe(pub3.slug);
      expect(anonPub1.related.map((r) => r.slug)).toEqual([pub3.slug]);
    }

    // 2. Viewing pub1 as reader:
    // - Next is priv2 (reader is authorized for private articles)
    // - Related includes priv2 and pub3 (never unlisted4!)
    const readerPub1 = resolvePublicOrReaderArticlePage(readerCtx, pub1.slug);
    expect(readerPub1.kind).toBe('match');
    if (readerPub1.kind === 'match') {
      expect(readerPub1.next?.slug).toBe(priv2.slug);
      expect(readerPub1.related.map((r) => r.slug).sort()).toEqual(
        [priv2.slug, pub3.slug].sort()
      );
    }

    // 3. Viewing unlisted4 via secret token:
    // - Related articles are strictly PUBLIC only (pub1, pub3; never priv2!)
    // - isFavorited is FALSE for reader (Phase 3 Final §5 rule 3) and TRUE for admin
    const readerUnlisted = resolveUnlistedArticlePage(
      readerCtx,
      unlisted4.unlisted_token!
    );
    expect(readerUnlisted).not.toBeNull();
    expect(readerUnlisted!.isFavorited).toBe(false);
    expect(
      readerUnlisted!.related.every((r) => r.visibility === 'public')
    ).toBe(true);

    const adminUnlisted = resolveUnlistedArticlePage(
      adminCtx,
      unlisted4.unlisted_token!
    );
    expect(adminUnlisted).not.toBeNull();
    expect(adminUnlisted!.isFavorited).toBe(true);
  });
});
