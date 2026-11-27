import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import {
  getWriteDb,
  runMigrations,
  closeDatabases,
} from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import {
  createSession,
  markSessionStepUp,
  resolveSessionToken,
  type ViewerContext,
} from '../src/lib/auth/session';
import { AuthorizationError } from '../src/lib/auth/guards';
import { generateAsciiSlugCandidate } from '../src/lib/slug';
import {
  createArticle,
  createCategory,
  createManualRevision,
  discardWorkingCopy,
  getDeskSummary,
  listArticleRevisions,
  listReadableArticles,
  listTrashArticles,
  listWorkspaceArticles,
  permanentlyDeleteArticle,
  publishArticle,
  resolveArticleBySlug,
  resolveArticleByUnlistedToken,
  restoreArticleFromTrash,
  restoreArticleRevision,
  rotateUnlistedToken,
  saveWorkingCopy,
  trashArticle,
  unpublishArticle,
  updateArticle,
  ValidationError,
  VersionConflictError,
} from '../src/lib/services/articles';

describe('M3: Article Management, Access Policy, Slugs, Working Copies, Revisions & Trash', () => {
  let adminCtxSteppedUp: ViewerContext;
  let adminCtxNoStepUp: ViewerContext;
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
      .run(Buffer.alloc(32, 1), now);

    const adminAuthId = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'm3-admin-cred', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(adminAuthId, Buffer.from([1, 2, 3]), now);

    const readerAuthId = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'm3-reader-cred', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
      )
      .run(readerAuthId, Buffer.from([4, 5, 6]), now);

    const steppedUpSess = createSession({
      role: 'admin',
      authenticatorId: adminAuthId,
      origin: 'http://localhost:8080',
      withInitialStepUp: true,
      now,
    });
    adminCtxSteppedUp = resolveSessionToken(
      steppedUpSess.rawToken,
      'http://localhost:8080',
      now
    );

    const noStepUpSess = createSession({
      role: 'admin',
      authenticatorId: adminAuthId,
      origin: 'http://localhost:8080',
      withInitialStepUp: false,
      now,
    });
    adminCtxNoStepUp = resolveSessionToken(
      noStepUpSess.rawToken,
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

  it('generates ASCII slugs, falls back on consonant-heavy Arabic, locks slug on first publish, and preserves 301 redirect history without leaking private articles', () => {
    // 1. Arabic consonant-heavy title triggers vowel quality fallback
    const arCandidate = generateAsciiSlugCandidate('مقدمة في البرمجة', {
      categorySlug: 'notes',
      fallbackId: '7k3m9q2x',
    });
    expect(arCandidate.usedFallback).toBe(true);
    expect(arCandidate.slug).toBe('notes-7k3m9q2x');

    // 2. Draft slug follows title before first publish
    const cat = createCategory(adminCtxSteppedUp, {
      nameAr: 'ملاحظات',
      nameEn: 'Notes',
      slug: 'notes',
    });

    const draft = createArticle(adminCtxSteppedUp, {
      title: 'First Draft Title',
      categoryId: cat.id,
      contentMd: 'Initial content body.',
    });
    expect(draft.slug).toBe('first-draft-title');
    expect(draft.first_published_at).toBeNull();

    const renamedDraft = updateArticle(adminCtxSteppedUp, draft.id, {
      expectedVersion: draft.version,
      title: 'Second Draft Title',
    });
    expect(renamedDraft.slug).toBe('second-draft-title');
    expect(renamedDraft.slug_history).toHaveLength(0);

    // 3. Publish locks the slug
    const published = publishArticle(adminCtxSteppedUp, draft.id);
    expect(published.status).toBe('published');
    expect(published.first_published_at).not.toBeNull();
    expect(published.slug).toBe('second-draft-title');

    // Changing title via working copy + publish never changes the locked slug
    saveWorkingCopy(adminCtxSteppedUp, draft.id, {
      title: 'Completely New Published Title',
      contentMd: 'Updated body.',
    });
    const republished = publishArticle(adminCtxSteppedUp, draft.id);
    expect(republished.title).toBe('Completely New Published Title');
    expect(republished.slug).toBe('second-draft-title');

    // 4. Changing a published slug manually requires confirmSlugChange=true
    expect(() =>
      updateArticle(adminCtxSteppedUp, draft.id, {
        expectedVersion: republished.version,
        slug: 'custom-locked-slug',
      })
    ).toThrow(ValidationError);

    const slugChangedArt = updateArticle(adminCtxSteppedUp, draft.id, {
      expectedVersion: republished.version,
      slug: 'custom-locked-slug',
      confirmSlugChange: true,
    });
    expect(slugChangedArt.slug).toBe('custom-locked-slug');
    expect(slugChangedArt.slug_history).toContain('second-draft-title');

    // 5. While article is private:
    // - Anonymous resolving old slug gets not_found (no existence leak via 301!)
    // - Reader resolving old slug gets 301 redirect to new slug
    expect(resolveArticleBySlug(anonCtx, 'second-draft-title')).toEqual({
      kind: 'not_found',
    });
    expect(resolveArticleBySlug(readerCtx, 'second-draft-title')).toEqual({
      kind: 'redirect',
      destinationSlug: 'custom-locked-slug',
    });

    // 6. Another article cannot reuse 'second-draft-title'
    expect(() =>
      createArticle(adminCtxSteppedUp, {
        title: 'Another Article',
        slug: 'second-draft-title',
      })
    ).toThrow(ValidationError);
  });

  it('strictly enforces the 12-combination status × visibility × deleted matrix across anonymous, reader, token, and admin', () => {
    const statuses: ('draft' | 'published')[] = ['draft', 'published'];
    const visibilities: ('public' | 'unlisted' | 'private')[] = [
      'public',
      'unlisted',
      'private',
    ];
    const deletedStates = [false, true];

    const created: {
      id: string;
      status: string;
      visibility: string;
      deleted: boolean;
      token: string | null;
    }[] = [];

    for (const st of statuses) {
      for (const vis of visibilities) {
        for (const del of deletedStates) {
          let art = createArticle(adminCtxSteppedUp, {
            title: `Article ${st} ${vis} ${del ? 'trashed' : 'active'}`,
            contentMd: `Body for ${st} ${vis}`,
            visibility: vis,
          });
          if (st === 'published') {
            art = publishArticle(adminCtxSteppedUp, art.id);
          }
          if (del) {
            art = trashArticle(adminCtxSteppedUp, art.id);
          }
          created.push({
            id: art.id,
            status: st,
            visibility: vis,
            deleted: del,
            token: art.unlisted_token,
          });
        }
      }
    }

    // 1. Anonymous listable: ONLY published + public + active (1 article)
    const anonList = listReadableArticles(anonCtx);
    expect(anonList).toHaveLength(1);
    expect(anonList[0]?.visibility).toBe('public');
    expect(anonList[0]?.status).toBe('published');

    // 2. Reader listable: ONLY published + (public | private) + active (2 articles; NEVER unlisted!)
    const readerList = listReadableArticles(readerCtx);
    expect(readerList).toHaveLength(2);
    expect(
      readerList.every(
        (a) =>
          a.status === 'published' &&
          a.deleted_at === null &&
          (a.visibility === 'public' || a.visibility === 'private')
      )
    ).toBe(true);

    // 3. Admin reading surfaces also use listable(reader) (2 articles)
    const adminReadList = listReadableArticles(adminCtxSteppedUp);
    expect(adminReadList).toHaveLength(2);

    // 4. Admin workspace list includes all 6 non-deleted articles
    const workspaceList = listWorkspaceArticles(adminCtxSteppedUp);
    expect(workspaceList).toHaveLength(6);

    // 5. Admin Trash list includes all 6 deleted articles
    const trashList = listTrashArticles(adminCtxSteppedUp);
    expect(trashList).toHaveLength(6);

    // 6. Unlisted token resolution:
    // - Draft unlisted with token -> null
    // - Trashed published unlisted with token -> null
    // - Active published unlisted with valid token -> returns article for anonymous & reader
    const draftUnlisted = created.find(
      (c) => c.status === 'draft' && c.visibility === 'unlisted' && !c.deleted
    )!;
    const trashedUnlisted = created.find(
      (c) =>
        c.status === 'published' && c.visibility === 'unlisted' && c.deleted
    )!;
    const liveUnlisted = created.find(
      (c) =>
        c.status === 'published' && c.visibility === 'unlisted' && !c.deleted
    )!;

    expect(
      resolveArticleByUnlistedToken(anonCtx, draftUnlisted.token!)
    ).toBeNull();
    expect(
      resolveArticleByUnlistedToken(anonCtx, trashedUnlisted.token!)
    ).toBeNull();
    expect(
      resolveArticleByUnlistedToken(anonCtx, liveUnlisted.token!)?.id
    ).toBe(liveUnlisted.id);
    expect(
      resolveArticleByUnlistedToken(readerCtx, liveUnlisted.token!)?.id
    ).toBe(liveUnlisted.id);

    // Rotating the unlisted token immediately invalidates the old token
    const oldToken = liveUnlisted.token!;
    const rotated = rotateUnlistedToken(adminCtxSteppedUp, liveUnlisted.id);
    expect(rotated.unlistedToken).not.toBe(oldToken);
    expect(resolveArticleByUnlistedToken(anonCtx, oldToken)).toBeNull();
    expect(
      resolveArticleByUnlistedToken(anonCtx, rotated.unlistedToken)?.id
    ).toBe(liveUnlisted.id);
  });

  it('isolates working copies from live published articles, preserves content_updated_at on metadata edits, and detects 409 version conflicts', () => {
    let art = createArticle(adminCtxSteppedUp, {
      title: 'Live Article v1',
      excerpt: 'Original excerpt',
      contentMd: 'Original live body content.',
      visibility: 'public',
      isFeatured: true,
    });
    art = publishArticle(adminCtxSteppedUp, art.id);

    const originalContentUpdatedAt = art.content_updated_at;
    expect(art.is_featured).toBe(1);

    // 1. Metadata-only edit (changing visibility to private) clears is_featured=0 and does NOT alter content_updated_at
    const metaUpdated = updateArticle(adminCtxSteppedUp, art.id, {
      expectedVersion: art.version,
      visibility: 'private',
    });
    expect(metaUpdated.is_featured).toBe(0);
    expect(metaUpdated.content_updated_at).toBe(originalContentUpdatedAt);

    // 2. Saving a working copy does not mutate the live article seen by readers
    const withWc = saveWorkingCopy(adminCtxSteppedUp, art.id, {
      title: 'Draft Working Copy Title (Not Live Yet)',
      contentMd: 'Half-finished edit in working copy.',
      baseVersion: metaUpdated.version,
    });
    expect(withWc.title).toBe('Live Article v1');
    expect(withWc.working_copy?.title).toBe(
      'Draft Working Copy Title (Not Live Yet)'
    );

    const readerResolved = resolveArticleBySlug(readerCtx, art.slug);
    expect(readerResolved.kind).toBe('match');
    if (readerResolved.kind === 'match') {
      expect(readerResolved.article.title).toBe('Live Article v1');
    }

    // 3. If another edit bumps the article's version while working copy has old baseVersion, publishArticle throws 409 VersionConflictError
    const bumped = updateArticle(adminCtxSteppedUp, art.id, {
      expectedVersion: metaUpdated.version,
      tags: ['concurrency-test'],
    });
    expect(bumped.version).toBe(metaUpdated.version + 1);

    expect(() => publishArticle(adminCtxSteppedUp, art.id)).toThrow(
      VersionConflictError
    );

    // 4. Publishing with forceOverwriteConflict=true records a pre_restore backup and applies the working copy
    const forcePublished = publishArticle(adminCtxSteppedUp, art.id, {
      forceOverwriteConflict: true,
    });
    expect(forcePublished.title).toBe('Draft Working Copy Title (Not Live Yet)');
    expect(forcePublished.working_copy).toBeNull();

    const revs = listArticleRevisions(adminCtxSteppedUp, art.id);
    expect(revs.some((r) => r.reason === 'pre_restore')).toBe(true);
    expect(revs.some((r) => r.reason === 'publish')).toBe(true);
  });

  it('manages revisions, restores snapshots with pre_restore backup, syncs FTS5 on Trash/Restore, and requires step-up for permanent delete & public publish', () => {
    const { sqlite } = getWriteDb();

    // 1. Publishing a public article without step-up throws STEP_UP_REQUIRED
    const pubDraft = createArticle(adminCtxNoStepUp, {
      title: 'Public Step-Up Test',
      contentMd: 'Unique searchable token kunnash2026',
      visibility: 'public',
    });

    try {
      publishArticle(adminCtxNoStepUp, pubDraft.id);
      expect.fail('Expected STEP_UP_REQUIRED when publishing public article');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthorizationError);
      expect((err as AuthorizationError).code).toBe('STEP_UP_REQUIRED');
    }

    const published = publishArticle(adminCtxSteppedUp, pubDraft.id);
    expect(published.status).toBe('published');

    // 2. Verify FTS5 indexed the article (including Arabic clitic stripping!)
    saveWorkingCopy(adminCtxSteppedUp, published.id, {
      title: 'فلسفة الكتاب والكتابة',
      contentMd: 'بحث في المعرفة والكتاب',
      baseVersion: published.version,
    });
    const updatedAr = publishArticle(adminCtxSteppedUp, published.id);

    // Searching "كتاب" matches "الكتاب" and "والكتاب" because normalizeSearchText indexes stripped clitics
    const ftsHit = sqlite
      .prepare(
        "SELECT rowid FROM articles_fts WHERE articles_fts MATCH 'كتاب' AND rowid = ?"
      )
      .get(updatedAr.seq) as { rowid: number } | undefined;
    expect(ftsHit?.rowid).toBe(updatedAr.seq);

    // 3. Manual revision & restore
    const manualRev = createManualRevision(adminCtxSteppedUp, updatedAr.id);
    expect(manualRev.reason).toBe('manual');

    const revsBefore = listArticleRevisions(adminCtxSteppedUp, updatedAr.id);
    const firstRev = revsBefore[revsBefore.length - 1]!;
    const afterRestore = restoreArticleRevision(
      adminCtxSteppedUp,
      updatedAr.id,
      firstRev.id
    );
    // Since article is published, restoring a revision puts it into working_copy
    expect(afterRestore.working_copy?.title).toBe('Public Step-Up Test');

    discardWorkingCopy(adminCtxSteppedUp, updatedAr.id);

    // 4. Unpublish applies working copy / reverts to draft
    const unpublished = unpublishArticle(adminCtxSteppedUp, updatedAr.id);
    expect(unpublished.status).toBe('draft');

    // 5. Move to Trash removes row from FTS5
    trashArticle(adminCtxSteppedUp, updatedAr.id);
    const ftsAfterTrash = sqlite
      .prepare(
        "SELECT rowid FROM articles_fts WHERE articles_fts MATCH 'كتاب' AND rowid = ?"
      )
      .get(updatedAr.seq);
    expect(ftsAfterTrash).toBeUndefined();

    // 6. Restore from Trash re-indexes row into FTS5
    restoreArticleFromTrash(adminCtxSteppedUp, updatedAr.id);
    const ftsAfterRestore = sqlite
      .prepare(
        "SELECT rowid FROM articles_fts WHERE articles_fts MATCH 'كتاب' AND rowid = ?"
      )
      .get(updatedAr.seq) as { rowid: number } | undefined;
    expect(ftsAfterRestore?.rowid).toBe(updatedAr.seq);

    // 7. Permanent delete requires step-up
    expect(() =>
      permanentlyDeleteArticle(adminCtxNoStepUp, updatedAr.id)
    ).toThrow(AuthorizationError);

    permanentlyDeleteArticle(adminCtxSteppedUp, updatedAr.id);
    const summary = getDeskSummary(adminCtxSteppedUp);
    expect(summary.published + summary.drafts + summary.trashCount).toBe(0);
  });
});
