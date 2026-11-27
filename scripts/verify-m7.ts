import assert from 'node:assert/strict';
import fs from 'node:fs';
import sharp from 'sharp';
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
  permanentlyDeleteArticle,
  publishArticle,
  rotateUnlistedToken,
  trashArticle,
} from '../src/lib/services/articles';
import { getMediaStorageDir } from '../src/lib/services/media';

process.env.DATABASE_PATH =
  process.env.VERIFY_DB_PATH ?? './data/db/test-archive.db';
const BASE_URL = process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3010';

function cleanTestMediaDir() {
  const dir = getMediaStorageDir();
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      try {
        fs.unlinkSync(`${dir}/${f}`);
      } catch {
        // ignore
      }
    }
  }
}

async function main() {
  console.log(`=== M7 End-to-End HTTP Verification (${BASE_URL}) ===`);

  runMigrations();
  cleanTestMediaDir();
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
    DELETE FROM media_assets;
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
    .run(Buffer.alloc(32, 7), now);

  const adminAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm7-http-admin', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
    )
    .run(adminAuthId, Buffer.from([1, 2, 3]), now);

  const readerAuthId = createUlid(now);
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'm7-http-reader', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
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

  // 1. RBAC & SVG Rejection on POST /api/admin/media
  const svgForm = new FormData();
  svgForm.append(
    'file',
    new Blob(['<svg xmlns="http://www.w3.org/2000/svg"></svg>'], {
      type: 'image/svg+xml',
    }),
    'evil.svg'
  );

  const anonUploadRes = await fetch(`${BASE_URL}/api/admin/media`, {
    method: 'POST',
    body: svgForm,
  });
  assert.equal(anonUploadRes.status, 404, 'Anonymous upload must return 404');

  const readerUploadRes = await fetch(`${BASE_URL}/api/admin/media`, {
    method: 'POST',
    headers: { Cookie: readerCookie },
    body: svgForm,
  });
  assert.equal(readerUploadRes.status, 403, 'Reader upload must return 403');

  const svgRejectRes = await fetch(`${BASE_URL}/api/admin/media`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: svgForm,
  });
  assert.equal(
    svgRejectRes.status,
    415,
    'SVG upload must be rejected with 415 UNSUPPORTED_MEDIA'
  );
  console.log('1. ✓ POST /api/admin/media enforces RBAC (404/403) and rejects SVG with 415');

  // 2. Upload 1350x850 PNG Image & PDF Attachment via multipart POST /api/admin/media
  const pngBuffer = await sharp({
    create: {
      width: 1350,
      height: 850,
      channels: 3,
      background: { r: 156, g: 61, b: 28 },
    },
  })
    .png()
    .toBuffer();

  const imgForm = new FormData();
  imgForm.append(
    'file',
    new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' }),
    'diagram.png'
  );
  imgForm.append('altText', 'مخطط معماري');

  const imgUploadRes = await fetch(`${BASE_URL}/api/admin/media`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: imgForm,
  });
  assert.equal(imgUploadRes.status, 201);
  const imgData = (await imgUploadRes.json()) as {
    asset: {
      id: string;
      storage_key: string;
      mime_type: string;
      width: number;
      height: number;
      variants: number[];
    };
    canonicalMarkdown: string;
  };
  assert.equal(imgData.asset.mime_type, 'image/webp');
  assert.equal(imgData.asset.width, 1350);
  assert.deepEqual(imgData.asset.variants, [640, 1280]);

  const pdfBytes = Buffer.from(
    '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
    'utf8'
  );
  const pdfForm = new FormData();
  pdfForm.append(
    'file',
    new Blob([new Uint8Array(pdfBytes)], { type: 'application/pdf' }),
    'benchmark-report.pdf'
  );
  const pdfUploadRes = await fetch(`${BASE_URL}/api/admin/media`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: pdfForm,
  });
  assert.equal(pdfUploadRes.status, 201);
  const pdfData = (await pdfUploadRes.json()) as {
    asset: { id: string; storage_key: string };
  };

  const unlImgForm = new FormData();
  unlImgForm.append(
    'file',
    new Blob([new Uint8Array(pngBuffer)], { type: 'image/png' }),
    'secret-chart.png'
  );
  const unlImgRes = await fetch(`${BASE_URL}/api/admin/media`, {
    method: 'POST',
    headers: { Cookie: adminCookie },
    body: unlImgForm,
  });
  assert.equal(unlImgRes.status, 201);
  const unlImgData = (await unlImgRes.json()) as {
    asset: { id: string; storage_key: string };
  };
  console.log('2. ✓ Multipart upload of PNG (WebP + 640/1280 variants) and PDF attachment verified');

  // 3. Before linking to any published article (orphaned): /media/[id] returns 404 to anonymous & reader, 200 to admin
  assert.equal(
    (await fetch(`${BASE_URL}/media/${imgData.asset.id}`)).status,
    404
  );
  assert.equal(
    (
      await fetch(`${BASE_URL}/media/${imgData.asset.id}`, {
        headers: { Cookie: readerCookie },
      })
    ).status,
    404
  );
  assert.equal(
    (
      await fetch(`${BASE_URL}/media/${imgData.asset.id}`, {
        headers: { Cookie: adminCookie },
      })
    ).status,
    200
  );

  // 4. Link image to Public article, PDF attachment to Private article, unlImg to Unlisted article
  const pubArt = publishArticle(
    adminCtx,
    createArticle(adminCtx, {
      title: 'Public Visual Guide',
      slug: 'public-visual-guide',
      contentMd: `![مخطط معماري](./media/${imgData.asset.storage_key})`,
      visibility: 'public',
    }).id
  );

  const privArt = publishArticle(
    adminCtx,
    createArticle(adminCtx, {
      title: 'Private Benchmark Note',
      slug: 'private-benchmark-note',
      contentMd: 'Contains attached PDF.',
      attachmentMediaIds: [pdfData.asset.id],
      visibility: 'private',
    }).id
  );

  const unlArt = publishArticle(
    adminCtx,
    createArticle(adminCtx, {
      title: 'Unlisted Visual Memo',
      slug: 'unlisted-visual-memo',
      contentMd: `![Secret](./media/${unlImgData.asset.storage_key})`,
      visibility: 'unlisted',
    }).id
  );

  // Public image + ?w=640 variant + ETag 304 + article page srcset
  const pubMediaRes = await fetch(
    `${BASE_URL}/media/${imgData.asset.id}?w=640`
  );
  assert.equal(pubMediaRes.status, 200);
  assert.match(pubMediaRes.headers.get('cache-control') ?? '', /public/);
  assert.equal(pubMediaRes.headers.get('x-content-type-options'), 'nosniff');
  const etag = pubMediaRes.headers.get('etag');
  assert.ok(etag, 'Public media response must include ETag');

  const notModRes = await fetch(
    `${BASE_URL}/media/${imgData.asset.id}?w=640`,
    {
      headers: { 'If-None-Match': etag! },
    }
  );
  assert.equal(notModRes.status, 304);

  const pubPageHtml = await (
    await fetch(`${BASE_URL}/articles/public-visual-guide`)
  ).text();
  assert.match(pubPageHtml, /srcSet=|srcset=/i);
  assert.match(pubPageHtml, /\?w=640 640w/);

  // Private attachment: 404 for anonymous, 200 with Content-Disposition: attachment for reader
  assert.equal(
    (await fetch(`${BASE_URL}/media/${pdfData.asset.id}?download=1`)).status,
    404
  );
  const readerPdfRes = await fetch(
    `${BASE_URL}/media/${pdfData.asset.id}?download=1`,
    {
      headers: { Cookie: readerCookie },
    }
  );
  assert.equal(readerPdfRes.status, 200);
  assert.match(
    readerPdfRes.headers.get('content-disposition') ?? '',
    /attachment/
  );
  assert.match(
    readerPdfRes.headers.get('cache-control') ?? '',
    /private, no-cache/
  );

  // Unlisted image: 404 at /media/[id] even for reader; 200 at /u/[token]/media/[id]; 404 after token rotation
  assert.equal(
    (
      await fetch(`${BASE_URL}/media/${unlImgData.asset.id}`, {
        headers: { Cookie: readerCookie },
      })
    ).status,
    404
  );
  const oldToken = unlArt.unlisted_token!;
  const unlTokenMediaRes = await fetch(
    `${BASE_URL}/u/${oldToken}/media/${unlImgData.asset.id}`
  );
  assert.equal(unlTokenMediaRes.status, 200);
  assert.equal(
    unlTokenMediaRes.headers.get('referrer-policy'),
    'no-referrer'
  );
  assert.match(
    unlTokenMediaRes.headers.get('x-robots-tag') ?? '',
    /noindex/
  );

  const rotated = rotateUnlistedToken(adminCtx, unlArt.id);
  assert.equal(
    (await fetch(`${BASE_URL}/u/${oldToken}/media/${unlImgData.asset.id}`))
      .status,
    404,
    'Old rotated token media URL must return 404'
  );
  assert.equal(
    (
      await fetch(
        `${BASE_URL}/u/${rotated.unlistedToken}/media/${unlImgData.asset.id}`
      )
    ).status,
    200
  );
  console.log('3. ✓ Leak-proof /media/[id] and /u/[token]/media/[id] authorization, ETag 304, variants & token rotation verified');

  // 5. Admin Media Library (/admin/media & /api/admin/media/[id]) + Delete Protection
  const adminPageRes = await fetch(`${BASE_URL}/admin/media`, {
    headers: { Cookie: adminCookie },
  });
  assert.equal(adminPageRes.status, 200);

  // Attempt to delete in-use image -> 422 VALIDATION
  const delInUseRes = await fetch(
    `${BASE_URL}/api/admin/media/${imgData.asset.id}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(delInUseRes.status, 422);

  // Trash & permanently delete referencing article, then delete media -> 200
  trashArticle(adminCtx, pubArt.id);
  permanentlyDeleteArticle(adminCtx, pubArt.id);

  const delOrphanRes = await fetch(
    `${BASE_URL}/api/admin/media/${imgData.asset.id}`,
    {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Cookie: adminCookie,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(delOrphanRes.status, 200);
  console.log('4. ✓ /admin/media page, ON DELETE RESTRICT guard (422 while in use), and clean orphan deletion verified');

  // Cleanup test DB and test media files
  cleanTestMediaDir();
  sqlite.exec(`
    DELETE FROM article_media;
    DELETE FROM favorites;
    DELETE FROM article_working_copies;
    DELETE FROM article_revisions;
    DELETE FROM article_tags;
    DELETE FROM article_slugs;
    DELETE FROM articles_fts;
    DELETE FROM articles;
    DELETE FROM media_assets;
    DELETE FROM tags;
    DELETE FROM categories;
    DELETE FROM sessions;
    DELETE FROM authenticators;
  `);
  closeDatabases();
  console.log('=== All M7 End-to-End HTTP Checks Passed ===');
}

main().catch((err) => {
  console.error('M7 HTTP Verification Failed:', err);
  process.exit(1);
});
