import assert from 'node:assert/strict';
import {
  getWriteDb,
  runMigrations,
  closeDatabases,
} from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import { createSession } from '../src/lib/auth/session';

process.env.DATABASE_PATH =
  process.env.VERIFY_DB_PATH ?? './data/db/test-archive.db';
const BASE_URL = process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3007';

async function main() {
  console.log(`=== M4 End-to-End HTTP Verification (${BASE_URL}) ===`);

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
    DELETE FROM sessions;
    DELETE FROM authenticators;
  `);

  const now = Date.now();
  sqlite
    .prepare(
      'INSERT OR REPLACE INTO users (id, webauthn_user_id, created_at) VALUES (1, ?, ?)'
    )
    .run(Buffer.alloc(32, 4), now);

  const adminAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm4-http-admin', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
    )
    .run(adminAuthId, Buffer.from([1, 2, 3]), now);

  const adminSession = createSession({
    role: 'admin',
    authenticatorId: adminAuthId,
    origin: BASE_URL,
    withInitialStepUp: true,
    now,
  });
  const adminCookie = `archive_session=${adminSession.rawToken}`;

  // 1. Test /api/admin/markdown/preview with mixed Arabic/English, Shiki code block, XSS attempt, and canonical media
  const previewRes = await fetch(`${BASE_URL}/api/admin/markdown/preview`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      title: 'معمارية البحث العربي و SQLite FTS5',
      excerpt: 'ملخص تقني',
      contentMd: `
## مقدمة النظام

فقرة عربية تحتوي على \`normalizeSearchText\` وملف محلي ![صورة](./media/01J87TMQX7WWNCSS7SXWP4G095.webp).

<script>alert("xss")</script>

### Implementation in TypeScript

\`\`\`ts
export function normalize(input: string): string {
  return input.normalize('NFKC');
}
\`\`\`

### الخلاصة
خاتمة المقال.
`,
      copyLabel: 'نسخ',
    }),
  });
  assert.equal(previewRes.status, 200);
  const previewJson = (await previewRes.json()) as {
    ok: boolean;
    html: string;
    toc: { id: string; text: string; level: number; dir: string }[];
    wordCount: number;
    readingTimeMin: number;
  };
  assert.equal(previewJson.ok, true);
  assert.equal(previewJson.toc.length, 3, 'Must extract 3 headings into TOC');
  assert.ok(!previewJson.html.includes('<script'), 'Must strip <script> tags');
  assert.ok(
    previewJson.html.includes('--shiki-light:'),
    'Must highlight TypeScript code block with Shiki dual themes'
  );
  assert.ok(
    previewJson.html.includes('src="/media/01J87TMQX7WWNCSS7SXWP4G095"'),
    'Must rewrite canonical ./media/<id>.webp path'
  );
  console.log('1. ✓ POST /api/admin/markdown/preview verified (Shiki, TOC, Bidi, Sanitization, Media rewrite)');

  // 2. Create an article and verify /admin/articles/[id]/preview SSR page
  const createRes = await fetch(`${BASE_URL}/api/admin/articles`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Cookie: adminCookie,
    },
    body: JSON.stringify({
      title: 'معمارية البحث العربي و SQLite FTS5',
      excerpt: 'ملخص تقني للمعاينة الكاملة',
      contentMd: `## القسم الأول\nفقرة عربية.\n\n### Section Two\nEnglish paragraph.\n\n### القسم الثالث\n\`\`\`sql\nSELECT * FROM articles_fts;\n\`\`\``,
    }),
  });
  assert.equal(createRes.status, 201);
  const createJson = (await createRes.json()) as {
    article: { id: string };
  };
  const articleId = createJson.article.id;

  const pagePreviewRes = await fetch(
    `${BASE_URL}/admin/articles/${articleId}/preview`,
    {
      headers: { Cookie: adminCookie },
    }
  );
  assert.equal(pagePreviewRes.status, 200);
  const pageHtml = await pagePreviewRes.text();
  assert.match(pageHtml, /معمارية البحث العربي/);
  assert.match(pageHtml, /articles_fts/);
  console.log('2. ✓ GET /admin/articles/[id]/preview SSR page verified');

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
    DELETE FROM sessions;
    DELETE FROM authenticators;
  `);
  closeDatabases();

  console.log('=== All M4 End-to-End HTTP Checks Passed ===');
}

main().catch((err) => {
  console.error('M4 HTTP Verification Failed:', err);
  process.exit(1);
});
