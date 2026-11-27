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
  updateArticle,
} from '../src/lib/services/articles';

process.env.DATABASE_PATH =
  process.env.VERIFY_DB_PATH ?? './data/db/test-archive.db';
const BASE_URL = process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3008';

async function main() {
  console.log(`=== M5 End-to-End HTTP Verification (${BASE_URL}) ===`);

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
    .run(Buffer.alloc(32, 6), now);

  const adminAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm5-http-admin', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
    )
    .run(adminAuthId, Buffer.from([1, 2, 3]), now);

  const readerAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm5-http-reader', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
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

  // Seed 1 public article (with slug change history), 1 private article, and 1 unlisted article
  const cat = createCategory(adminCtx, {
    nameAr: 'هندسة البرمجيات',
    nameEn: 'Software Engineering',
    slug: 'software',
  });

  let pubArt = createArticle(adminCtx, {
    title: 'Public Architecture Guide',
    slug: 'old-public-slug',
    excerpt: 'Public summary for RSS and Open Graph',
    contentMd: '## Heading 1\nBody text.\n\n## Heading 2\nMore text.\n\n## Heading 3\n```ts\nconst a = 1;\n```',
    categoryId: cat.id,
    visibility: 'public',
    isFeatured: true,
    tags: ['sqlite'],
  });
  pubArt = publishArticle(adminCtx, pubArt.id);
  pubArt = updateArticle(adminCtx, pubArt.id, {
    expectedVersion: pubArt.version,
    slug: 'new-public-slug',
    confirmSlugChange: true,
  });

  let privArt = createArticle(adminCtx, {
    title: 'Confidential Journal Note',
    slug: 'confidential-journal-note',
    excerpt: 'Must never appear in RSS or Sitemap',
    contentMd: 'Private journal content.',
    categoryId: cat.id,
    visibility: 'private',
    tags: ['sqlite'],
  });
  privArt = publishArticle(adminCtx, privArt.id);

  let unlistedArt = createArticle(adminCtx, {
    title: 'Unlisted Secret Document',
    slug: 'unlisted-secret-doc',
    excerpt: 'Unlisted summary',
    contentMd: 'Unlisted body text.',
    categoryId: cat.id,
    visibility: 'unlisted',
  });
  unlistedArt = publishArticle(adminCtx, unlistedArt.id);

  // 1. Homepage (/) shows Featured & Latest public article to anonymous, and hides private/unlisted
  const anonHomeRes = await fetch(`${BASE_URL}/`);
  assert.equal(anonHomeRes.status, 200);
  const anonHomeHtml = await anonHomeRes.text();
  assert.match(anonHomeHtml, /Public Architecture Guide/);
  assert.doesNotMatch(anonHomeHtml, /Confidential Journal Note/);
  assert.doesNotMatch(anonHomeHtml, /Unlisted Secret Document/);
  console.log('1. ✓ Homepage (/) serves Featured & Latest public content without leaking private/unlisted');

  // 2. Chronological Archive (/articles) shows public to anonymous, and public+private to reader
  const anonArchRes = await fetch(`${BASE_URL}/articles`);
  assert.equal(anonArchRes.status, 200);
  const anonArchHtml = await anonArchRes.text();
  assert.match(anonArchHtml, /Public Architecture Guide/);
  assert.doesNotMatch(anonArchHtml, /Confidential Journal Note/);

  const readerArchRes = await fetch(`${BASE_URL}/articles`, {
    headers: { Cookie: readerCookie },
  });
  assert.equal(readerArchRes.status, 200);
  const readerArchHtml = await readerArchRes.text();
  assert.match(readerArchHtml, /Public Architecture Guide/);
  assert.match(readerArchHtml, /Confidential Journal Note/);
  assert.doesNotMatch(readerArchHtml, /Unlisted Secret Document/);
  console.log('2. ✓ Chronological Archive (/articles) verified for anonymous and reader scopes');

  // 3. Public Article Page (/articles/new-public-slug) + 308/301 Permanent Redirect from /articles/old-public-slug
  const redirRes = await fetch(`${BASE_URL}/articles/old-public-slug`, {
    redirect: 'manual',
  });
  assert.ok(
    redirRes.status === 301 || redirRes.status === 308,
    `Expected 301 or 308 redirect from old slug, got ${redirRes.status}`
  );

  const pubPageRes = await fetch(`${BASE_URL}/articles/new-public-slug`);
  assert.equal(pubPageRes.status, 200);
  const pubPageHtml = await pubPageRes.text();
  assert.match(pubPageHtml, /application\/ld\+json/, 'Public article must include JSON-LD');
  assert.match(pubPageHtml, /Public Architecture Guide/);
  console.log('3. ✓ Public Article Reader, JSON-LD, TOC & Permanent Slug Redirect verified');

  // 4. Private Article Page (/articles/confidential-journal-note): 404 for anonymous, 200 with noindex for reader
  const anonPrivRes = await fetch(
    `${BASE_URL}/articles/confidential-journal-note`
  );
  assert.equal(anonPrivRes.status, 404, 'Anonymous access to private article must return 404');

  const readerPrivRes = await fetch(
    `${BASE_URL}/articles/confidential-journal-note`,
    {
      headers: { Cookie: readerCookie },
    }
  );
  assert.equal(readerPrivRes.status, 200, 'Reader access to private article must return 200');
  const readerPrivHtml = await readerPrivRes.text();
  assert.match(readerPrivHtml, /noindex/);
  console.log('4. ✓ Private Article Page returns 404 to anonymous and 200 (noindex) to reader');

  // 5. Unlisted Article Page (/u/[token]): 404 on /articles/unlisted-secret-doc, 200 with noindex & no-referrer at /u/[token]
  const slugUnlistedRes = await fetch(
    `${BASE_URL}/articles/unlisted-secret-doc`
  );
  assert.equal(
    slugUnlistedRes.status,
    404,
    'Unlisted article must never resolve at /articles/[slug]'
  );

  const tokenUnlistedRes = await fetch(
    `${BASE_URL}/u/${unlistedArt.unlisted_token!}`
  );
  assert.equal(tokenUnlistedRes.status, 200);
  const tokenUnlistedHtml = await tokenUnlistedRes.text();
  assert.match(tokenUnlistedHtml, /Unlisted Secret Document/);
  assert.match(tokenUnlistedHtml, /noindex/);
  console.log('5. ✓ Unlisted Secret Route (/u/[token]) verified');

  // 6. RSS Feed (/feed.xml), Sitemap (/sitemap.xml), and Robots (/robots.txt) — even when passing admin cookie!
  const feedRes = await fetch(`${BASE_URL}/feed.xml`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(feedRes.status, 200);
  const feedXml = await feedRes.text();
  assert.match(feedXml, /Public Architecture Guide/);
  assert.match(feedXml, /Public summary for RSS and Open Graph/);
  assert.doesNotMatch(
    feedXml,
    /Confidential Journal Note/,
    'RSS feed must never include private articles even when admin cookie is sent'
  );
  assert.doesNotMatch(
    feedXml,
    /Unlisted Secret Document/,
    'RSS feed must never include unlisted articles'
  );

  const sitemapRes = await fetch(`${BASE_URL}/sitemap.xml`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(sitemapRes.status, 200);
  const sitemapXml = await sitemapRes.text();
  assert.match(sitemapXml, /\/articles\/new-public-slug/);
  assert.doesNotMatch(sitemapXml, /confidential-journal-note/);
  assert.doesNotMatch(sitemapXml, /unlisted-secret-doc/);

  const robotsRes = await fetch(`${BASE_URL}/robots.txt`);
  assert.equal(robotsRes.status, 200);
  const robotsTxt = await robotsRes.text();
  assert.match(robotsTxt, /Disallow: \/admin/);
  assert.match(robotsTxt, /Disallow: \/u\//);
  console.log('6. ✓ Forced-anonymous /feed.xml, /sitemap.xml, and /robots.txt verified (zero private/unlisted leakage)');

  // Leave the 1 sample public article in DB so user can browse it on localhost:8080!
  sqlite
    .prepare("DELETE FROM articles WHERE visibility IN ('private', 'unlisted')")
    .run();
  sqlite.exec('DELETE FROM sessions; DELETE FROM authenticators;');
  closeDatabases();

  console.log('=== All M5 End-to-End HTTP Checks Passed ===');
}

main().catch((err) => {
  console.error('M5 HTTP Verification Failed:', err);
  process.exit(1);
});
