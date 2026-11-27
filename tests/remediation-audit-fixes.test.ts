import fs from 'node:fs';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it } from 'vitest';
import { closeDatabases, getWriteDb, runMigrations } from '@/lib/db';
import { getClientIp, getRequestOrigin, getWebAuthnRpAndOrigin, verifyCsrf } from '@/lib/auth/csrf';
import { AuthorizationError } from '@/lib/auth/guards';
import type { ViewerContext } from '@/lib/auth/session';
import {
  consumeWebAuthnChallenge,
  extractChallengeFromClientData,
  verifyBootstrapSecret,
} from '@/lib/services/devices';
import {
  createArticle,
  emptyTrashArticles,
  publishArticle,
  restoreArticleFromTrash,
  trashArticle,
  updateArticle,
  ValidationError,
} from '@/lib/services/articles';
import { buildSimplePdfBuffer } from '@/lib/export/pdf';
import { createZipReadableStream, parseZipBuffer } from '@/lib/export/zip';

const TEST_DB_PATH = path.resolve(process.cwd(), 'data/db/test-archive.db');

const freshAdminCtx: ViewerContext = {
  role: 'admin',
  sessionIdHash: 'test-admin-session-hash-1',
  authenticatorId: null,
  isStepUpFresh: true,
  origin: 'http://localhost:3000',
};

const staleAdminCtx: ViewerContext = {
  ...freshAdminCtx,
  isStepUpFresh: false,
};

function resetTestDatabase() {
  closeDatabases();
  process.env.DATABASE_PATH = TEST_DB_PATH;
  for (const ext of ['', '-wal', '-shm']) {
    const f = `${TEST_DB_PATH}${ext}`;
    if (fs.existsSync(f)) {
      fs.rmSync(f, { force: true });
    }
  }
  runMigrations();
}

describe('Autonomous Remediation Audit Fixes (F-01 through F-17)', () => {
  beforeEach(() => {
    resetTestDatabase();
  });

  it('F-01 & F-02: unauthenticated WebAuthn spike routes are removed and sharp is declared in package.json', () => {
    const spikeApiPath = path.resolve(
      process.cwd(),
      'src/app/api/spike/webauthn/route.ts'
    );
    const spikePagePath = path.resolve(
      process.cwd(),
      'src/app/spike/webauthn/page.tsx'
    );
    expect(fs.existsSync(spikeApiPath)).toBe(false);
    expect(fs.existsSync(spikePagePath)).toBe(false);

    const pkgJson = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'package.json'), 'utf8')
    ) as { dependencies?: Record<string, string> };
    expect(pkgJson.dependencies?.sharp).toBeDefined();
  });

  it('F-03: restoreArticleFromTrash requires step-up and logs article_public when restoring a public published article', () => {
    const created = createArticle(freshAdminCtx, {
      title: 'Public Article For Trash Audit',
      contentMd: 'Body content for F-03 test.',
      visibility: 'public',
    });
    publishArticle(freshAdminCtx, created.id);

    trashArticle(freshAdminCtx, created.id);

    // Stale step-up must be rejected with 403 STEP_UP_REQUIRED when restoring a public published article
    expect(() => restoreArticleFromTrash(staleAdminCtx, created.id)).toThrow(
      AuthorizationError
    );

    // Fresh step-up succeeds and logs article_public in security_events
    const restored = restoreArticleFromTrash(freshAdminCtx, created.id);
    expect(restored.deleted_at).toBeNull();
    expect(restored.visibility).toBe('public');

    const { sqlite } = getWriteDb();
    const events = sqlite
      .prepare(
        `SELECT type, detail FROM security_events WHERE type = 'article_public' ORDER BY id DESC`
      )
      .all() as { type: string; detail: string }[];

    const restoreEvents = events.filter((e) => {
      const parsed = JSON.parse(e.detail) as { via?: string; articleId?: string };
      return parsed.via === 'restore_from_trash' && parsed.articleId === created.id;
    });
    expect(restoreEvents.length).toBe(1);
  });

  it('F-04: consumeWebAuthnChallenge extracts exact challenge from clientDataJSON (concurrency-safe) and prevents replay', () => {
    const { sqlite } = getWriteDb();
    const now = Date.now();

    // Insert two concurrent active login challenges
    const challengeA = 'challenge-alpha-111';
    const challengeB = 'challenge-beta-222';
    sqlite
      .prepare(
        `INSERT INTO webauthn_challenges (challenge, purpose, context, expires_at)
         VALUES (?, 'login', NULL, ?), (?, 'login', NULL, ?)`
      )
      .run(challengeA, now + 60_000, challengeB, now + 120_000);

    const clientDataJSON = Buffer.from(
      JSON.stringify({
        type: 'webauthn.get',
        challenge: challengeA,
        origin: 'http://localhost:3000',
      }),
      'utf8'
    ).toString('base64url');

    const fakeAuthResponse = {
      id: 'cred-1',
      rawId: 'cred-1',
      type: 'public-key' as const,
      clientExtensionResults: {},
      response: {
        clientDataJSON,
        authenticatorData: 'AAAA',
        signature: 'BBBB',
      },
    };

    expect(extractChallengeFromClientData(fakeAuthResponse)).toBe(challengeA);

    // Even though challengeB has a later expires_at, consumeWebAuthnChallenge must consume challengeA
    const consumed = consumeWebAuthnChallenge('login', fakeAuthResponse, now);
    expect(consumed?.challenge).toBe(challengeA);

    // Replay with the same response must return undefined because challengeA was deleted atomically
    const replayed = consumeWebAuthnChallenge('login', fakeAuthResponse, now);
    expect(replayed).toBeUndefined();

    // challengeB remains untouched for the other concurrent request
    const remaining = sqlite
      .prepare('SELECT challenge FROM webauthn_challenges WHERE challenge = ?')
      .get(challengeB) as { challenge: string } | undefined;
    expect(remaining?.challenge).toBe(challengeB);
  });

  it('F-05: buildSimplePdfBuffer encodes Arabic text as UTF-16BE hex strings (<FEFF...>) without question-mark corruption', () => {
    const pdfBuf = buildSimplePdfBuffer({
      title: 'مقال تجريبي بالعربية',
      slug: 'arabic-pdf-test',
      excerpt: 'ملخص عربي',
      contentMd: 'هذا نص عربي لاختبار ترميز UTF-16BE داخل ملف PDF.',
      publishedDateLabel: '2026-11-25',
      categoryName: 'هندسة البرمجيات',
    });

    const rawPdf = pdfBuf.toString('latin1');
    expect(rawPdf.startsWith('%PDF-1.4')).toBe(true);
    // Must contain UTF-16BE BOM hex strings (<FEFF...>) for Arabic lines
    expect(rawPdf).toContain('<FEFF');
    expect(rawPdf).toContain('0645064206270644');
    expect(rawPdf).not.toContain('(????');
  });

  it('F-08 & F-13: verifyCsrf requires same-origin headers on multipart mutations and getClientIp respects TRUST_PROXY', () => {
    // Multipart request without Origin, Sec-Fetch-Site, or Referer must be rejected
    const bareMultipartReq = new NextRequest(
      'http://localhost:3000/api/admin/media/upload',
      {
        method: 'POST',
        headers: {
          'content-type': 'multipart/form-data; boundary=----TestBoundary',
        },
      }
    );
    const bareResult = verifyCsrf(bareMultipartReq, { requireJson: false });
    expect(bareResult.ok).toBe(false);

    // Multipart request with matching Origin succeeds
    const validMultipartReq = new NextRequest(
      'http://localhost:3000/api/admin/media/upload',
      {
        method: 'POST',
        headers: {
          'content-type': 'multipart/form-data; boundary=----TestBoundary',
          origin: 'http://localhost:3000',
        },
      }
    );
    expect(verifyCsrf(validMultipartReq, { requireJson: false }).ok).toBe(true);

    // F-13: Spoofed X-Forwarded-For is ignored when TRUST_PROXY is false
    const prevTrust = process.env.TRUST_PROXY;
    const prevCaddy = process.env.CADDY_PROXY;
    try {
      process.env.TRUST_PROXY = 'false';
      delete process.env.CADDY_PROXY;

      const spoofedReq = new NextRequest('http://localhost:3000/api/auth/login/options', {
        method: 'POST',
        headers: { 'x-forwarded-for': '203.0.113.99' },
      });
      expect(getClientIp(spoofedReq)).toBe('127.0.0.1');

      process.env.TRUST_PROXY = 'true';
      expect(getClientIp(spoofedReq)).toBe('203.0.113.99');
    } finally {
      if (prevTrust === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrust;
      if (prevCaddy === undefined) delete process.env.CADDY_PROXY;
      else process.env.CADDY_PROXY = prevCaddy;
    }
  });

  it('F-09: createArticle and updateArticle enforce the maximum of 3 featured public articles', () => {
    for (let i = 1; i <= 3; i++) {
      createArticle(freshAdminCtx, {
        title: `Featured Article ${i}`,
        contentMd: `Featured body ${i}`,
        visibility: 'public',
        isFeatured: true,
      });
    }

    // 4th featured article via createArticle must throw ValidationError
    expect(() =>
      createArticle(freshAdminCtx, {
        title: 'Featured Article 4',
        contentMd: 'Should be rejected',
        visibility: 'public',
        isFeatured: true,
      })
    ).toThrow(ValidationError);

    // Creating a non-featured article and then updating it to isFeatured: true must also throw ValidationError
    const unfeatured = createArticle(freshAdminCtx, {
      title: 'Unfeatured Public Article',
      contentMd: 'Body',
      visibility: 'public',
      isFeatured: false,
    });

    expect(() =>
      updateArticle(freshAdminCtx, unfeatured.id, {
        expectedVersion: unfeatured.version,
        isFeatured: true,
      })
    ).toThrow(ValidationError);
  });

  it('F-10: createZipReadableStream streams a valid PKZIP archive with lazy disk entries', async () => {
    const stream = createZipReadableStream([
      { path: 'manifest.json', data: '{"ok":true}\n' },
      { path: 'articles/hello/index.md', data: '# Hello Stream\n' },
    ]);

    const reader = stream.getReader();
    const chunks: Buffer[] = [];
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(Buffer.from(value));
    }

    const zipBuf = Buffer.concat(chunks);
    const parsed = parseZipBuffer(zipBuf);
    expect(parsed.length).toBe(2);
    expect(parsed[0]?.path).toBe('manifest.json');
    expect(parsed[0]?.data.toString('utf8')).toBe('{"ok":true}\n');
    expect(parsed[1]?.path).toBe('articles/hello/index.md');
    expect(parsed[1]?.data.toString('utf8')).toBe('# Hello Stream\n');
  });

  it('F-12: emptyTrashArticles requires step-up, permanently deletes only trashed articles, and logs empty_trash', () => {
    const keepArt = createArticle(freshAdminCtx, {
      title: 'Keep Live Article',
      contentMd: 'Not trashed',
      visibility: 'public',
    });
    const trash1 = createArticle(freshAdminCtx, {
      title: 'Trash Item 1',
      contentMd: 'Trashed 1',
      visibility: 'private',
    });
    const trash2 = createArticle(freshAdminCtx, {
      title: 'Trash Item 2',
      contentMd: 'Trashed 2',
      visibility: 'private',
    });

    trashArticle(freshAdminCtx, trash1.id);
    trashArticle(freshAdminCtx, trash2.id);

    // Stale step-up must be rejected
    expect(() => emptyTrashArticles(staleAdminCtx)).toThrow(AuthorizationError);

    // Fresh step-up permanently deletes both trashed articles
    const res = emptyTrashArticles(freshAdminCtx);
    expect(res.deletedCount).toBe(2);
    expect(res.deletedIds.sort()).toEqual([trash1.id, trash2.id].sort());

    const { sqlite } = getWriteDb();
    const remainingIds = (
      sqlite.prepare('SELECT id FROM articles').all() as { id: string }[]
    ).map((r) => r.id);
    expect(remainingIds).toEqual([keepArt.id]);

    const auditRow = sqlite
      .prepare(
        `SELECT detail FROM security_events WHERE type = 'empty_trash' ORDER BY id DESC LIMIT 1`
      )
      .get() as { detail: string } | undefined;
    expect(auditRow).toBeDefined();
    expect(JSON.parse(auditRow!.detail).deletedCount).toBe(2);
  });

  it('Pre-GitHub Hardening: rejects dev bootstrap secret in production and gates forwarded origin headers behind TRUST_PROXY', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevBoot = process.env.BOOTSTRAP_SECRET;
    const prevTrust = process.env.TRUST_PROXY;
    const prevCaddy = process.env.CADDY_PROXY;
    const prevRpId = process.env.RP_ID;
    const prevRpOrigin = process.env.RP_ORIGIN;

    try {
      (process.env as Record<string, string | undefined>).NODE_ENV = 'production';
      delete process.env.BOOTSTRAP_SECRET;
      expect(verifyBootstrapSecret('dev-bootstrap-secret-change-me')).toBe(false);

      process.env.BOOTSTRAP_SECRET = 'dev-bootstrap-secret-change-me';
      expect(verifyBootstrapSecret('dev-bootstrap-secret-change-me')).toBe(false);

      process.env.BOOTSTRAP_SECRET = 'super-strong-prod-bootstrap-token-123';
      expect(verifyBootstrapSecret('super-strong-prod-bootstrap-token-123')).toBe(true);

      process.env.TRUST_PROXY = 'false';
      delete process.env.CADDY_PROXY;
      const req = new NextRequest('http://localhost:8080/api/auth/login/options', {
        headers: {
          host: 'localhost:8080',
          'x-forwarded-host': 'evil.example.com',
          'x-forwarded-proto': 'https',
        },
      });
      expect(getRequestOrigin(req)).toBe('http://localhost:8080');

      process.env.TRUST_PROXY = 'true';
      expect(getRequestOrigin(req)).toBe('https://evil.example.com');

      process.env.RP_ID = 'archive.example.com';
      process.env.RP_ORIGIN = 'https://archive.example.com';
      const rpCfg = getWebAuthnRpAndOrigin(req);
      expect(rpCfg.expectedOrigin).toBe('https://archive.example.com');
      expect(rpCfg.rpID).toBe('archive.example.com');
    } finally {
      (process.env as Record<string, string | undefined>).NODE_ENV = prevNodeEnv;
      if (prevBoot === undefined) delete process.env.BOOTSTRAP_SECRET;
      else process.env.BOOTSTRAP_SECRET = prevBoot;
      if (prevTrust === undefined) delete process.env.TRUST_PROXY;
      else process.env.TRUST_PROXY = prevTrust;
      if (prevCaddy === undefined) delete process.env.CADDY_PROXY;
      else process.env.CADDY_PROXY = prevCaddy;
      if (prevRpId === undefined) delete process.env.RP_ID;
      else process.env.RP_ID = prevRpId;
      if (prevRpOrigin === undefined) delete process.env.RP_ORIGIN;
      else process.env.RP_ORIGIN = prevRpOrigin;
    }
  });
});
