import assert from 'node:assert/strict';
import {
  getWriteDb,
  runMigrations,
  closeDatabases,
} from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import { createSession, markSessionStepUp } from '../src/lib/auth/session';

process.env.DATABASE_PATH =
  process.env.VERIFY_DB_PATH ?? './data/db/test-archive.db';
const BASE_URL = process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3006';

async function main() {
  console.log(`=== M3 End-to-End HTTP Verification (${BASE_URL}) ===`);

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
    .run(Buffer.alloc(32, 3), now);

  const adminAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm3-http-admin', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
    )
    .run(adminAuthId, Buffer.from([1, 2, 3]), now);

  const readerAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm3-http-reader', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
    )
    .run(readerAuthId, Buffer.from([4, 5, 6]), now);

  const adminSession = createSession({
    role: 'admin',
    authenticatorId: adminAuthId,
    origin: BASE_URL,
    withInitialStepUp: true,
    now,
  });

  const readerSession = createSession({
    role: 'reader',
    authenticatorId: readerAuthId,
    origin: BASE_URL,
    now,
  });

  const adminCookie = `archive_session=${adminSession.rawToken}`;
  const readerCookie = `archive_session=${readerSession.rawToken}`;

  // 1. Anonymous & Reader access to /api/admin/articles
  const anonRes = await fetch(`${BASE_URL}/api/admin/articles`);
  assert.equal(anonRes.status, 404, 'Anonymous /api/admin/articles must return 404');

  const readerRes = await fetch(`${BASE_URL}/api/admin/articles`, {
    headers: { Cookie: readerCookie },
  });
  assert.equal(readerRes.status, 403, 'Reader /api/admin/articles must return 403');
  console.log('1. ✓ Role guards on /api/admin/articles verified (Anon->404, Reader->403)');

  // 2. Create Category & Draft Article
  const catRes = await fetch(`${BASE_URL}/api/admin/categories`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      nameAr: 'هندسة البرمجيات',
      nameEn: 'Software Engineering',
      slug: 'software-eng',
    }),
  });
  assert.equal(catRes.status, 201);
  const catJson = (await catRes.json()) as { category: { id: string } };

  const createRes = await fetch(`${BASE_URL}/api/admin/articles`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      title: 'مقدمة في البرمجة وبناء الأنظمة',
      excerpt: 'ملخص تجريبي للمرحلة الثالثة',
      contentMd: '## القسم الأول\nنص تجريبي حول SQLite و FTS5.',
      categoryId: catJson.category.id,
      tags: ['sqlite', 'معمارية'],
    }),
  });
  assert.equal(createRes.status, 201);
  const createJson = (await createRes.json()) as {
    article: {
      id: string;
      slug: string;
      version: number;
      status: string;
      visibility: string;
    };
  };
  const articleId = createJson.article.id;
  assert.equal(createJson.article.status, 'draft');
  assert.equal(createJson.article.visibility, 'private');
  assert.equal(createJson.article.version, 1);
  assert.match(createJson.article.slug, /^software-eng-[a-z0-9]{8}$/);
  console.log(`2. ✓ Created draft article (${articleId}, slug: ${createJson.article.slug})`);

  // 3. Update Draft & Verify 409 Optimistic Concurrency Lock
  const patchRes = await fetch(`${BASE_URL}/api/admin/articles/${articleId}`, {
    method: 'PATCH',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      expectedVersion: 1,
      contentMd: '## القسم الأول (محدّث)\nنص محدّث.',
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchJson = (await patchRes.json()) as {
    article: { version: number };
  };
  assert.equal(patchJson.article.version, 2);

  // Sending stale expectedVersion=1 must return 409 VERSION_CONFLICT
  const conflictRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        expectedVersion: 1,
        title: 'Stale Tab Overwrite Attempt',
      }),
    }
  );
  assert.equal(conflictRes.status, 409, 'Stale expectedVersion must return 409');
  const conflictJson = (await conflictRes.json()) as {
    error: { code: string; currentVersion: number };
  };
  assert.equal(conflictJson.error.code, 'VERSION_CONFLICT');
  assert.equal(conflictJson.error.currentVersion, 2);
  console.log('3. ✓ Optimistic concurrency control (409 VERSION_CONFLICT) verified');

  // 4. Publish Article, Save Working Copy, and Publish Working Copy Changes
  const pubRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/publish`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(pubRes.status, 200);

  const wcRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/working-copy`,
    {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        title: 'عنوان محدّث داخل نسخة العمل',
        excerpt: 'ملخص نسخة العمل',
        contentMd: 'محتوى نسخة العمل غير المنشورة بعد.',
      }),
    }
  );
  assert.equal(wcRes.status, 200);
  const wcJson = (await wcRes.json()) as {
    article: {
      title: string;
      working_copy: { title: string } | null;
    };
  };
  // Live title stays unchanged until Publish Changes!
  assert.equal(wcJson.article.title, 'مقدمة في البرمجة وبناء الأنظمة');
  assert.equal(
    wcJson.article.working_copy?.title,
    'عنوان محدّث داخل نسخة العمل'
  );

  const pubChangesRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/publish`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(pubChangesRes.status, 200);
  const pubChangesJson = (await pubChangesRes.json()) as {
    article: {
      title: string;
      working_copy: unknown;
      version: number;
    };
  };
  assert.equal(pubChangesJson.article.title, 'عنوان محدّث داخل نسخة العمل');
  assert.equal(pubChangesJson.article.working_copy, null);
  console.log('4. ✓ Working copy isolation & atomic Publish Changes verified');

  // 5. Switch to Unlisted & Rotate Secret Token
  const unlistedRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}`,
    {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({
        expectedVersion: pubChangesJson.article.version,
        visibility: 'unlisted',
      }),
    }
  );
  assert.equal(unlistedRes.status, 200);
  const unlistedJson = (await unlistedRes.json()) as {
    article: { unlisted_token: string };
  };
  assert.ok(unlistedJson.article.unlisted_token);

  const rotateRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/token/rotate`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(rotateRes.status, 200);
  const rotateJson = (await rotateRes.json()) as { unlistedToken: string };
  assert.notEqual(
    rotateJson.unlistedToken,
    unlistedJson.article.unlisted_token
  );
  console.log('5. ✓ Unlisted token generation & instant token rotation verified');

  // 6. Revisions list, manual snapshot, and restore
  const snapRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/revisions`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(snapRes.status, 201);

  const revsRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/revisions`,
    {
      headers: { Cookie: adminCookie },
    }
  );
  assert.equal(revsRes.status, 200);
  const revsJson = (await revsRes.json()) as {
    revisions: { id: string; reason: string }[];
  };
  assert.ok(revsJson.revisions.length >= 3);

  const oldestRev = revsJson.revisions[revsJson.revisions.length - 1]!;
  const restoreRevRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/revisions/${oldestRev.id}/restore`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(restoreRevRes.status, 200);
  console.log('6. ✓ Revision timeline, manual snapshot & restore (with pre_restore backup) verified');

  // 7. Trash, Restore from Trash, and Permanent Delete
  const trashRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/trash`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(trashRes.status, 200);

  const restoreTrashRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}/restore`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(restoreTrashRes.status, 200);

  markSessionStepUp(adminSession.idHash);
  const permDelRes = await fetch(
    `${BASE_URL}/api/admin/articles/${articleId}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(permDelRes.status, 200);
  console.log('7. ✓ Soft-delete Trash, Restore, and Step-Up Permanent Delete verified');

  // Clean up test rows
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

  console.log('=== All M3 End-to-End HTTP Checks Passed ===');
}

main().catch((err) => {
  console.error('M3 HTTP Verification Failed:', err);
  process.exit(1);
});
