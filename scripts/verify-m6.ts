import assert from 'node:assert/strict';
import {
  getWriteDb,
  runMigrations,
  closeDatabases,
} from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import {
  createSession,
  resolveSessionToken,
} from '../src/lib/auth/session';
import {
  createArticle,
  createCategory,
  publishArticle,
  trashArticle,
} from '../src/lib/services/articles';

process.env.DATABASE_PATH =
  process.env.VERIFY_DB_PATH ?? './data/db/test-archive.db';
const BASE_URL = process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3009';

async function main() {
  console.log(`=== M6 End-to-End HTTP Verification (${BASE_URL}) ===`);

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
    .run(Buffer.alloc(32, 9), now);

  const adminAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm6-http-admin', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
    )
    .run(adminAuthId, Buffer.from([1, 2, 3]), now);

  const readerAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm6-http-reader', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
    )
    .run(readerAuthId, Buffer.from([4, 5, 6]), now);

  const adminSession = createSession({
    role: 'admin',
    authenticatorId: adminAuthId,
    origin: BASE_URL,
    withInitialStepUp: true,
    now,
  });
  const adminCtx = resolveSessionToken(adminSession.rawToken, BASE_URL, now);

  const readerSession = createSession({
    role: 'reader',
    authenticatorId: readerAuthId,
    origin: BASE_URL,
    now,
  });

  const adminCookie = `archive_session=${adminSession.rawToken}`;
  const readerCookie = `archive_session=${readerSession.rawToken}`;

  const publicCat = createCategory(adminCtx, {
    nameAr: 'تقنية',
    nameEn: 'Technology',
    slug: 'tech',
  });
  const privateCat = createCategory(adminCtx, {
    nameAr: 'ملاحظات سرية',
    nameEn: 'Secret Notes',
    slug: 'secret-notes',
  });
  const legacyCat = createCategory(adminCtx, {
    nameAr: 'قديم',
    nameEn: 'Legacy',
    slug: 'legacy',
  });

  const pubAr = publishArticle(
    adminCtx,
    createArticle(adminCtx, {
      title: 'إدارة المعرفة عبر Next.js لعام ٢٠٢٦',
      excerpt: 'دليل بَرْمَجَة والكتاب الرقمي',
      contentMd: 'نستخدم useEffect و C++ في مدرسة الهندسة.',
      categoryId: publicCat.id,
      visibility: 'public',
      tags: ['sqlite', 'merge-src'],
    }).id
  );

  publishArticle(
    adminCtx,
    createArticle(adminCtx, {
      title: 'Secondary Legacy Study',
      contentMd: 'Testing category reassignment.',
      categoryId: legacyCat.id,
      visibility: 'public',
      tags: ['merge-target'],
    }).id
  );

  publishArticle(
    adminCtx,
    createArticle(adminCtx, {
      title: 'Confidential Private Entry',
      contentMd: 'Private searchable keyword confidential.',
      categoryId: privateCat.id,
      visibility: 'private',
      tags: ['private-only-tag'],
    }).id
  );

  publishArticle(
    adminCtx,
    createArticle(adminCtx, {
      title: 'Unlisted Hidden Alpha',
      contentMd: 'Confidential unlisted token content.',
      categoryId: publicCat.id,
      visibility: 'unlisted',
      tags: ['unlisted-only-tag'],
    }).id
  );

  createArticle(adminCtx, {
    title: 'Draft Unpublished Alpha',
    contentMd: 'Confidential draft content.',
    categoryId: publicCat.id,
    visibility: 'public',
    tags: ['draft-only-tag'],
  });

  const trashed = publishArticle(
    adminCtx,
    createArticle(adminCtx, {
      title: 'Trashed Soft Alpha',
      contentMd: 'Confidential trashed content.',
      categoryId: publicCat.id,
      visibility: 'public',
      tags: ['trashed-only-tag'],
    }).id
  );
  trashArticle(adminCtx, trashed.id);

  // 1. Arabic FTS5 normalization + highlight via /api/search
  const arRes = await fetch(
    `${BASE_URL}/api/search?q=${encodeURIComponent('ادارة')}`
  );
  assert.equal(arRes.status, 200);
  assert.equal(arRes.headers.get('cache-control'), 'private, no-store');
  const arJson = (await arRes.json()) as {
    total: number;
    items: { id: string; titleHtml: string }[];
  };
  assert.equal(arJson.total, 1);
  assert.equal(arJson.items[0]?.id, pubAr.id);
  assert.match(arJson.items[0]!.titleHtml, /<mark>إدارة<\/mark>/);

  // Digits & injection safety over HTTP
  const digitRes = await fetch(`${BASE_URL}/api/search?q=2026`);
  assert.equal(digitRes.status, 200);
  assert.equal(((await digitRes.json()) as { total: number }).total, 1);

  const injRes = await fetch(
    `${BASE_URL}/api/search?q=${encodeURIComponent('"NEAR * - () OR NOT : ^')}`
  );
  assert.equal(injRes.status, 200);
  assert.equal(((await injRes.json()) as { total: number }).total, 0);
  console.log('1. ✓ /api/search bilingual Arabic normalization, highlighting & FTS injection resilience verified');

  // 2. Visibility boundary on /api/search
  const anonPrivSearch = await fetch(`${BASE_URL}/api/search?q=Confidential`);
  assert.equal(((await anonPrivSearch.json()) as { total: number }).total, 0);

  const readerPrivSearch = await fetch(
    `${BASE_URL}/api/search?q=Confidential`,
    { headers: { Cookie: readerCookie } }
  );
  const readerPrivJson = (await readerPrivSearch.json()) as {
    total: number;
    items: { title: string }[];
  };
  assert.equal(readerPrivJson.total, 1);
  assert.equal(readerPrivJson.items[0]?.title, 'Confidential Private Entry');
  console.log('2. ✓ /api/search strictly scopes private/unlisted/draft/trashed visibility by viewer');

  // 3. SSR Search page (/search) with RTL & Arabic default
  const ssrSearchRes = await fetch(
    `${BASE_URL}/search?q=${encodeURIComponent('ادارة')}`
  );
  assert.equal(ssrSearchRes.status, 200);
  const ssrSearchHtml = await ssrSearchRes.text();
  assert.match(ssrSearchHtml, /dir="rtl"/);
  assert.match(ssrSearchHtml, /Next\.js/);
  console.log('3. ✓ /search SSR page renders RTL results and highlights cleanly');

  // 4. Categories & Tags public visibility gating
  const anonCatsHtml = await (await fetch(`${BASE_URL}/categories`)).text();
  assert.match(anonCatsHtml, /\/categories\/tech/);
  assert.doesNotMatch(anonCatsHtml, /secret-notes/);

  assert.equal((await fetch(`${BASE_URL}/categories/tech`)).status, 200);
  assert.equal((await fetch(`${BASE_URL}/categories/secret-notes`)).status, 404);
  assert.equal(
    (
      await fetch(`${BASE_URL}/categories/secret-notes`, {
        headers: { Cookie: readerCookie },
      })
    ).status,
    200
  );

  const anonTagsHtml = await (await fetch(`${BASE_URL}/tags`)).text();
  assert.match(anonTagsHtml, /sqlite/);
  assert.doesNotMatch(anonTagsHtml, /private-only-tag/);
  assert.doesNotMatch(anonTagsHtml, /unlisted-only-tag/);
  assert.doesNotMatch(anonTagsHtml, /draft-only-tag/);
  assert.doesNotMatch(anonTagsHtml, /trashed-only-tag/);

  assert.equal((await fetch(`${BASE_URL}/tags/private-only-tag`)).status, 404);
  assert.equal(
    (
      await fetch(`${BASE_URL}/tags/private-only-tag`, {
        headers: { Cookie: readerCookie },
      })
    ).status,
    200
  );
  console.log('4. ✓ /categories and /tags pages strictly return 404 for private-only/hidden taxonomy');

  // 5. Admin Taxonomy HTTP APIs & RBAC
  assert.equal((await fetch(`${BASE_URL}/api/admin/tags`)).status, 404);
  assert.equal(
    (
      await fetch(`${BASE_URL}/api/admin/tags`, {
        headers: { Cookie: readerCookie },
      })
    ).status,
    403
  );
  assert.equal(
    (
      await fetch(`${BASE_URL}/admin/taxonomy`, {
        headers: { Cookie: adminCookie },
      })
    ).status,
    200
  );

  // Category PATCH
  const patchCatRes = await fetch(
    `${BASE_URL}/api/admin/categories/${legacyCat.id}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ nameAr: 'قديم محدّث', sortOrder: 2 }),
    }
  );
  assert.equal(patchCatRes.status, 200);

  // Category DELETE without moveTo fails 422, then succeeds with moveToCategoryId
  const delFailRes = await fetch(
    `${BASE_URL}/api/admin/categories/${legacyCat.id}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(delFailRes.status, 422);

  const delOkRes = await fetch(
    `${BASE_URL}/api/admin/categories/${legacyCat.id}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ moveToCategoryId: publicCat.id }),
    }
  );
  assert.equal(delOkRes.status, 200);

  // Tag Create + Rename + Merge + Delete
  const newTagRes = await fetch(`${BASE_URL}/api/admin/tags`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
    },
    body: JSON.stringify({ name: 'http-temp-tag' }),
  });
  assert.equal(newTagRes.status, 201);
  const newTagId = ((await newTagRes.json()) as { tag: { id: string } }).tag.id;

  const renameTagRes = await fetch(`${BASE_URL}/api/admin/tags/${newTagId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
    },
    body: JSON.stringify({ name: 'http-renamed-tag' }),
  });
  assert.equal(renameTagRes.status, 200);

  const tagsList = (
    (await (
      await fetch(`${BASE_URL}/api/admin/tags`, {
        headers: { Cookie: adminCookie },
      })
    ).json()) as { tags: { id: string; slug: string }[] }
  ).tags;
  const mergeSrc = tagsList.find((t) => t.slug === 'merge-src')!;
  const mergeTarget = tagsList.find((t) => t.slug === 'merge-target')!;

  const mergeRes = await fetch(
    `${BASE_URL}/api/admin/tags/${mergeSrc.id}/merge`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({ targetTagId: mergeTarget.id }),
    }
  );
  assert.equal(mergeRes.status, 200);

  const delTagRes = await fetch(`${BASE_URL}/api/admin/tags/${newTagId}`, {
    method: 'DELETE',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
    },
    body: JSON.stringify({}),
  });
  assert.equal(delTagRes.status, 200);
  console.log('5. ✓ Admin /admin/taxonomy and category/tag CRUD + merge APIs verified');

  // Cleanup test database cleanly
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
  console.log('=== All M6 End-to-End HTTP Checks Passed ===');
}

main().catch((err) => {
  console.error('M6 HTTP Verification Failed:', err);
  process.exit(1);
});
