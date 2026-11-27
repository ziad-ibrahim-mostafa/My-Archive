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
import { AuthorizationError } from '../src/lib/auth/guards';
import {
  createArticle,
  createCategory,
  getAdminArticleById,
  publishArticle,
  trashArticle,
  ValidationError,
} from '../src/lib/services/articles';
import {
  buildFtsMatchQuery,
  getCategoryPageData,
  getTagPageData,
  listVisibleCategories,
  listVisibleTags,
  searchArticles,
} from '../src/lib/search/query';
import {
  createTag,
  deleteCategory,
  deleteTag,
  listAdminCategoriesWithCounts,
  listAdminTagsWithCounts,
  mergeTag,
  renameTag,
  updateCategory,
} from '../src/lib/services/taxonomy';

describe('M6: Bilingual FTS5 Search, Normalization, Highlighting, Facets & Taxonomy Management', () => {
  let adminCtx: ViewerContext;
  let readerCtx: ViewerContext;
  let anonCtx: ViewerContext;
  let recoveryCtx: ViewerContext;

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
      .run(Buffer.alloc(32, 8), now);

    const adminAuthId = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'm6-admin-cred', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(adminAuthId, Buffer.from([1, 2, 3]), now);

    const readerAuthId = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'm6-reader-cred', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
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

    const recSess = createSession({
      role: 'recovery',
      recoveryMethod: 'code',
      origin: 'http://localhost:8080',
      now,
    });
    recoveryCtx = resolveSessionToken(
      recSess.rawToken,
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

  it('normalizes Arabic variants, clitics, diacritics/tatweel, hamza carriers, and Arabic-Indic/Persian digits identically at index & query time', () => {
    const a1 = createArticle(adminCtx, {
      title: 'إدارة المعرفة والكتاب الرقمي',
      excerpt: 'دليل بَرْمَجَة الحديثة في مدرسة الهندسة لعام ٢٠٢٦ و ۲۰۲۶.',
      contentMd: 'نستخدم بـــرمـــجـــة فعّالة، ويتحمل الكاتب مسؤولية المراجعة.',
      visibility: 'public',
    });
    publishArticle(adminCtx, a1.id);

    const a2 = createArticle(adminCtx, {
      title: 'مذكرة حول الإدارة والكتابات',
      contentMd: 'تتطلب المسألة مسئولا أمينا في مدرسه للتقنية بالكتاب وللإدارة.',
      visibility: 'public',
    });
    publishArticle(adminCtx, a2.id);

    // Alef + Clitic normalization: ادارة matches إدارة and الإدارة and للإدارة
    const resIdara = searchArticles(anonCtx, { q: 'ادارة' });
    expect(resIdara.total).toBe(2);

    // Clitic queries: والكتاب matches الكتاب; الكتاب matches كتاب
    expect(searchArticles(anonCtx, { q: 'والكتاب' }).total).toBeGreaterThanOrEqual(1);
    expect(searchArticles(anonCtx, { q: 'كتاب' }).total).toBe(2);

    // Diacritics & Tatweel: بَرْمَجَة & بـــرمـــجـــة match برمجة
    expect(searchArticles(anonCtx, { q: 'برمجة' }).total).toBe(1);
    expect(searchArticles(anonCtx, { q: 'بَرْمَجَة' }).total).toBe(1);

    // Teh Marbuta -> Heh: مدرسه matches مدرسة
    expect(searchArticles(anonCtx, { q: 'مدرسه' }).total).toBe(2);

    // Hamza strip mode: مسول matches مسؤولية/مسئولا (with prefix) and مسول
    expect(searchArticles(anonCtx, { q: 'مسول' }).total).toBe(2);
    expect(searchArticles(anonCtx, { q: 'مسئول' }).total).toBe(2);
    expect(searchArticles(anonCtx, { q: 'مسؤول' }).total).toBe(2);

    // Digits: 2026 matches ٢٠٢٦ and ۲۰۲۶
    const digitsRes = searchArticles(anonCtx, { q: '2026' });
    expect(digitsRes.total).toBe(1);
    expect(digitsRes.items[0]?.id).toBe(a1.id);
    expect(digitsRes.items[0]?.snippetHtml).toContain('<mark>٢٠٢٦</mark>');
  });

  it('supports camelCase splitting, tech aliases, quoted exact phrases, FTS5 injection resilience, and BM25 title ranking', () => {
    const bodyMatch = createArticle(adminCtx, {
      title: 'General Frontend Patterns',
      excerpt: 'Overview',
      contentMd:
        'Using `useEffect` in React, migrating from C++ and C# (.NET) to Node.js and Next.js with next-intl routing and قواعد للبيانات.',
      visibility: 'public',
      publishedAt: Date.UTC(2026, 2, 10),
    });
    publishArticle(adminCtx, bodyMatch.id);

    const titleMatch = createArticle(adminCtx, {
      title: 'Deep Dive into Next.js and useEffect',
      excerpt: 'Exact phrase benchmark for قواعد البيانات.',
      contentMd: 'Notes on caching.',
      visibility: 'public',
      publishedAt: Date.UTC(2026, 1, 10),
    });
    publishArticle(adminCtx, titleMatch.id);

    // camelCase splitting: useEffect matches both articles when searching effect or use
    expect(searchArticles(anonCtx, { q: 'effect' }).total).toBe(2);

    // Title BM25 weight (10.0) ranks titleMatch before bodyMatch (1.0) even when bodyMatch is newer!
    const effectRes = searchArticles(anonCtx, { q: 'effect' });
    expect(effectRes.items[0]?.id).toBe(titleMatch.id);

    // Tech aliases
    expect(searchArticles(anonCtx, { q: 'cpp' }).total).toBe(1);
    expect(searchArticles(anonCtx, { q: 'C++' }).total).toBe(1);
    expect(searchArticles(anonCtx, { q: 'csharp' }).total).toBe(1);
    expect(searchArticles(anonCtx, { q: '.net' }).total).toBe(1);
    expect(searchArticles(anonCtx, { q: 'nodejs' }).total).toBe(1);
    expect(searchArticles(anonCtx, { q: 'nextjs' }).total).toBe(2);

    // Quoted exact phrases
    const phraseEn = searchArticles(anonCtx, { q: '"next-intl"' });
    expect(phraseEn.total).toBe(1);
    expect(phraseEn.items[0]?.id).toBe(bodyMatch.id);

    const phraseAr = searchArticles(anonCtx, { q: '"قواعد البيانات"' });
    expect(phraseAr.total).toBe(1);
    expect(phraseAr.items[0]?.id).toBe(titleMatch.id);

    // Out-of-order phrase should NOT match exact phrase
    expect(searchArticles(anonCtx, { q: '"البيانات قواعد"' }).total).toBe(0);

    // Malicious / malformed FTS5 queries must never throw
    expect(buildFtsMatchQuery('***').ftsQuery).toBeNull();
    expect(searchArticles(anonCtx, { q: '***' }).total).toBe(0);
    expect(
      searchArticles(anonCtx, { q: '"NEAR * - () OR NOT : ^' }).total
    ).toBe(0);
    expect(searchArticles(anonCtx, { q: '"sqlite' }).total).toBe(0);
  });

  it('combines category, multi-tag AND filtering, date ranges, sorting, pagination, and escapes HTML in <mark> snippets', () => {
    const archCat = createCategory(adminCtx, {
      nameAr: 'عمارة الأنظمة',
      nameEn: 'Architecture',
      slug: 'architecture',
    });
    const notesCat = createCategory(adminCtx, {
      nameAr: 'ملاحظات',
      nameEn: 'Notes',
      slug: 'notes',
    });

    const a1 = createArticle(adminCtx, {
      title: 'SQLite Scaling Study',
      excerpt: 'Payload <script>alert("xss")</script> in SQLite indexing.',
      contentMd: 'Long content',
      categoryId: archCat.id,
      tags: ['sqlite', 'performance'],
      visibility: 'public',
      publishedAt: Date.UTC(2026, 0, 15),
    });
    publishArticle(adminCtx, a1.id);

    const a2 = createArticle(adminCtx, {
      title: 'SQLite Alone',
      excerpt: 'Has only sqlite tag',
      contentMd: 'Body two',
      categoryId: archCat.id,
      tags: ['sqlite'],
      visibility: 'public',
      publishedAt: Date.UTC(2026, 2, 15),
    });
    publishArticle(adminCtx, a2.id);

    const a3 = createArticle(adminCtx, {
      title: 'SQLite Notes Both Tags',
      excerpt: 'Wrong category for archCat filter',
      contentMd: 'Body three',
      categoryId: notesCat.id,
      tags: ['sqlite', 'performance'],
      visibility: 'public',
      publishedAt: Date.UTC(2026, 4, 15),
    });
    publishArticle(adminCtx, a3.id);

    // Combined Category + Multiple Tags (AND semantics)
    const combo = searchArticles(anonCtx, {
      q: 'sqlite',
      category: 'architecture',
      tags: ['sqlite', 'performance'],
    });
    expect(combo.total).toBe(1);
    expect(combo.items[0]?.id).toBe(a1.id);

    // XSS prevention in snippet HTML while highlighting matched token
    expect(combo.items[0]?.snippetHtml).toContain('&lt;script&gt;');
    expect(combo.items[0]?.snippetHtml).not.toContain('<script>');
    expect(combo.items[0]?.snippetHtml).toContain('<mark>SQLite</mark>');

    // Date filter + sort
    const janOnly = searchArticles(anonCtx, {
      from: '2026-01-01',
      to: '2026-01-31',
    });
    expect(janOnly.total).toBe(1);
    expect(janOnly.items[0]?.id).toBe(a1.id);

    const oldest = searchArticles(anonCtx, { sort: 'oldest' });
    expect(oldest.items.map((i) => i.id)).toEqual([a1.id, a2.id, a3.id]);

    // Pagination
    const p1 = searchArticles(anonCtx, { pageSize: 2, page: 1 });
    const p2 = searchArticles(anonCtx, { pageSize: 2, page: 2 });
    expect(p1.total).toBe(3);
    expect(p1.totalPages).toBe(2);
    expect(p1.items).toHaveLength(2);
    expect(p2.items).toHaveLength(1);
  });

  it('prevents private/unlisted/draft/trashed leakage in search results, facet counts, and category/tag pages', () => {
    const pubCat = createCategory(adminCtx, {
      nameAr: 'عام',
      nameEn: 'Public Cat',
      slug: 'pub-cat',
    });
    const privCat = createCategory(adminCtx, {
      nameAr: 'سري',
      nameEn: 'Secret Cat',
      slug: 'secret-cat',
    });

    const pub = publishArticle(
      adminCtx,
      createArticle(adminCtx, {
        title: 'KeywordAlpha Public',
        categoryId: pubCat.id,
        tags: ['public-tag'],
        visibility: 'public',
      }).id
    );

    const priv = publishArticle(
      adminCtx,
      createArticle(adminCtx, {
        title: 'KeywordAlpha Private',
        categoryId: privCat.id,
        tags: ['public-tag', 'private-only-tag'],
        visibility: 'private',
      }).id
    );

    publishArticle(
      adminCtx,
      createArticle(adminCtx, {
        title: 'KeywordAlpha Unlisted',
        categoryId: pubCat.id,
        tags: ['unlisted-only-tag'],
        visibility: 'unlisted',
      }).id
    );

    createArticle(adminCtx, {
      title: 'KeywordAlpha Draft',
      categoryId: pubCat.id,
      tags: ['draft-only-tag'],
      visibility: 'public',
    });

    const trashed = publishArticle(
      adminCtx,
      createArticle(adminCtx, {
        title: 'KeywordAlpha Trashed',
        categoryId: pubCat.id,
        tags: ['trashed-only-tag'],
        visibility: 'public',
      }).id
    );
    trashArticle(adminCtx, trashed.id);

    // Anonymous search: sees ONLY pub
    const anonSearch = searchArticles(anonCtx, { q: 'KeywordAlpha' });
    expect(anonSearch.items.map((i) => i.id)).toEqual([pub.id]);

    // Reader search: sees pub + priv (never unlisted/draft/trashed)
    const readerSearch = searchArticles(readerCtx, { q: 'KeywordAlpha' });
    expect(new Set(readerSearch.items.map((i) => i.id))).toEqual(
      new Set([pub.id, priv.id])
    );

    // Recovery session: 0 results and 0 facets
    expect(searchArticles(recoveryCtx, { q: 'KeywordAlpha' }).total).toBe(0);
    expect(listVisibleCategories(recoveryCtx)).toHaveLength(0);
    expect(listVisibleTags(recoveryCtx)).toHaveLength(0);

    // Visible category/tag facets strictly exclude private/unlisted/draft/trashed counts
    const anonCats = listVisibleCategories(anonCtx);
    expect(anonCats.map((c) => `${c.slug}:${c.article_count}`)).toEqual([
      'pub-cat:1',
    ]);
    const anonTags = listVisibleTags(anonCtx);
    expect(anonTags.map((t) => `${t.slug}:${t.article_count}`)).toEqual([
      'public-tag:1',
    ]);

    const readerCats = listVisibleCategories(readerCtx);
    expect(readerCats.map((c) => `${c.slug}:${c.article_count}`).sort()).toEqual([
      'pub-cat:1',
      'secret-cat:1',
    ]);
    const readerTags = listVisibleTags(readerCtx);
    expect(readerTags.map((t) => `${t.slug}:${t.article_count}`).sort()).toEqual([
      'private-only-tag:1',
      'public-tag:2',
    ]);

    // Private-only / unlisted-only / empty taxonomy pages return null (404) for anonymous
    expect(getCategoryPageData(anonCtx, 'secret-cat')).toBeNull();
    expect(getCategoryPageData(readerCtx, 'secret-cat')).not.toBeNull();
    expect(getTagPageData(anonCtx, 'private-only-tag')).toBeNull();
    expect(getTagPageData(readerCtx, 'private-only-tag')).not.toBeNull();
    expect(getTagPageData(readerCtx, 'unlisted-only-tag')).toBeNull();
    expect(getTagPageData(readerCtx, 'draft-only-tag')).toBeNull();
    expect(getTagPageData(readerCtx, 'trashed-only-tag')).toBeNull();
  });

  it('manages categories & tags in admin transactions with ON DELETE RESTRICT protection and automatic FTS5 re-indexing', () => {
    const catA = createCategory(adminCtx, {
      nameAr: 'الأولى',
      nameEn: 'First Cat',
      slug: 'first-cat',
    });
    const catB = createCategory(adminCtx, {
      nameAr: 'الثانية',
      nameEn: 'Second Cat',
      slug: 'second-cat',
    });

    const art = publishArticle(
      adminCtx,
      createArticle(adminCtx, {
        title: 'Taxonomy Lifecycle Test',
        contentMd: 'Testing category rename and tag merging.',
        categoryId: catA.id,
        tags: ['OldTag', 'KeepTag', 'ToDeleteTag'],
        visibility: 'public',
      }).id
    );

    // Verify FTS indexed initial category and tags
    expect(searchArticles(anonCtx, { q: 'الأولى' }).total).toBe(1);
    expect(searchArticles(anonCtx, { q: 'OldTag' }).total).toBe(1);

    // 1. Update Category -> re-indexes articles_fts
    updateCategory(adminCtx, catA.id, {
      nameAr: 'تصنيف محدّث',
      nameEn: 'Updated Cat',
      sortOrder: 5,
    });
    expect(searchArticles(anonCtx, { q: 'الأولى' }).total).toBe(0);
    expect(searchArticles(anonCtx, { q: 'محدث' }).total).toBe(1);

    // 2. Delete Category without moveToCategoryId fails (RESTRICT); succeeds with reassignment + FTS update
    expect(() => deleteCategory(adminCtx, catA.id)).toThrow(ValidationError);
    const delCatRes = deleteCategory(adminCtx, catA.id, {
      moveToCategoryId: catB.id,
    });
    expect(delCatRes.movedArticlesCount).toBe(1);
    expect(searchArticles(anonCtx, { q: 'محدث' }).total).toBe(0);
    expect(searchArticles(anonCtx, { q: 'الثانية' }).total).toBe(1);

    // 3. Rename Tag -> slug remains stable + articles_fts updated
    const tags = listAdminTagsWithCounts(adminCtx);
    const oldTag = tags.find((t) => t.name === 'OldTag')!;
    const keepTag = tags.find((t) => t.name === 'KeepTag')!;
    const delTag = tags.find((t) => t.name === 'ToDeleteTag')!;

    const renamed = renameTag(adminCtx, oldTag.id, { name: 'RenamedTag' });
    expect(renamed.slug).toBe(oldTag.slug);
    expect(searchArticles(anonCtx, { q: 'OldTag' }).total).toBe(0);
    expect(searchArticles(anonCtx, { q: 'RenamedTag' }).total).toBe(1);

    // 4. Merge RenamedTag -> KeepTag (deduplicates article_tags & re-indexes)
    const merged = mergeTag(adminCtx, renamed.id, keepTag.id);
    expect(merged.mergedArticleCount).toBe(1);
    expect(merged.targetTag.article_count).toBe(1);
    expect(searchArticles(anonCtx, { q: 'RenamedTag' }).total).toBe(0);
    expect(searchArticles(anonCtx, { q: 'KeepTag' }).total).toBe(1);

    // 5. Delete Tag -> removes from article & FTS
    deleteTag(adminCtx, delTag.id);
    expect(searchArticles(anonCtx, { q: 'ToDeleteTag' }).total).toBe(0);
    const reloaded = getAdminArticleById(adminCtx, art.id);
    expect(reloaded.tags.map((t) => t.name)).toEqual(['KeepTag']);

    // 6. RBAC checks: Reader gets 403 FORBIDDEN; Anonymous gets 404 NOT_FOUND
    expect(() => listAdminCategoriesWithCounts(readerCtx)).toThrow(
      AuthorizationError
    );
    expect(() => createTag(readerCtx, { name: 'forbidden-tag' })).toThrow(
      /does not have permission/i
    );
    try {
      createTag(anonCtx, { name: 'anon-tag' });
      expect.fail('Expected 404 for anonymous');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthorizationError);
      expect((err as AuthorizationError).status).toBe(404);
    }
  });
});
