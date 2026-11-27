import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { getWriteDb, runMigrations } from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import {
  createSession,
  resolveSessionToken,
  type ViewerContext,
} from '../src/lib/auth/session';
import { AuthorizationError } from '../src/lib/auth/guards';
import {
  createArticle,
  publishArticle,
  trashArticle,
  restoreArticleFromTrash,
  permanentlyDeleteArticle,
  ValidationError,
} from '../src/lib/services/articles';
import {
  MAX_FEATURED,
  listFavorites,
  listFavoriteArticleIds,
  removeFavorite,
  setFavorite,
  setFeatured,
} from '../src/lib/services/favorites';
import { getHomepageDiscovery } from '../src/lib/services/reading';

const ORIGIN = 'http://localhost:8080';

const WIPE = `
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
`;

describe('M8: Favorites & Featured Curation', () => {
  let admin: ViewerContext;
  let reader: ViewerContext;
  let anon: ViewerContext;
  let recovery: ViewerContext;

  function mk(
    title: string,
    visibility: 'public' | 'unlisted' | 'private',
    publish = true
  ) {
    const a = createArticle(admin, { title, visibility, contentMd: `body ${title}` });
    return publish ? publishArticle(admin, a.id, { expectedVersion: a.version }) : a;
  }

  beforeEach(() => {
    runMigrations();
    const { sqlite } = getWriteDb();
    sqlite.exec(WIPE);
    const now = Date.now();
    sqlite
      .prepare(
        'INSERT OR REPLACE INTO users (id, webauthn_user_id, created_at) VALUES (1, ?, ?)'
      )
      .run(Buffer.alloc(32, 7), now);

    const adminAuth = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at)
         VALUES (?, 1, 'm8-admin', ?, 0, 0, 0, 'tpm', 'admin_device', 'PC', ?)`
      )
      .run(adminAuth, Buffer.from([1, 2, 3]), now);
    const readerAuth = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at)
         VALUES (?, 1, 'm8-reader', ?, 0, 1, 1, 'none', 'reader_device', 'Phone', ?)`
      )
      .run(readerAuth, Buffer.from([4, 5, 6]), now);

    const a = createSession({
      role: 'admin',
      authenticatorId: adminAuth,
      origin: ORIGIN,
      withInitialStepUp: true,
      now,
    });
    admin = resolveSessionToken(a.rawToken, ORIGIN, now);
    const r = createSession({
      role: 'reader',
      authenticatorId: readerAuth,
      origin: ORIGIN,
      now,
    });
    reader = resolveSessionToken(r.rawToken, ORIGIN, now);
    const rec = createSession({
      role: 'recovery',
      recoveryMethod: 'code',
      origin: ORIGIN,
      now,
    });
    recovery = resolveSessionToken(rec.rawToken, ORIGIN, now);
    anon = resolveSessionToken(null, ORIGIN, now);
  });

  afterAll(() => {
    getWriteDb().sqlite.exec(WIPE);
  });

  describe('favorites permissions', () => {
    it('admin can add (idempotent), edit note and remove', () => {
      const art = mk('Fav One', 'public');
      expect(setFavorite(admin, art.id, { note: ' hello ' }).note).toBe('hello');
      // idempotent add without a note keeps the existing note
      expect(setFavorite(admin, art.id).note).toBe('hello');
      expect(setFavorite(admin, art.id, { note: 'changed' }).note).toBe('changed');
      expect(listFavorites(admin).total).toBe(1);
      removeFavorite(admin, art.id);
      removeFavorite(admin, art.id); // idempotent
      expect(listFavorites(admin).total).toBe(0);
    });

    it('reader writes are 403, anonymous writes are 404, recovery is 403', () => {
      const art = mk('Fav Perm', 'public');
      for (const [ctx, status] of [
        [reader, 403],
        [anon, 404],
        [recovery, 403],
      ] as const) {
        expect(() => setFavorite(ctx, art.id)).toThrowError(
          expect.objectContaining({ status })
        );
        expect(() => removeFavorite(ctx, art.id)).toThrowError(
          expect.objectContaining({ status })
        );
      }
    });

    it('reading: anonymous 404, recovery 403, reader and admin allowed', () => {
      expect(() => listFavorites(anon)).toThrowError(
        expect.objectContaining({ status: 404 })
      );
      expect(() => listFavorites(recovery)).toThrowError(
        expect.objectContaining({ status: 403 })
      );
      expect(listFavorites(reader).total).toBe(0);
      expect(listFavorites(admin).total).toBe(0);
    });

    it('rejects unknown/trashed articles and over-long notes', () => {
      expect(() => setFavorite(admin, 'nope')).toThrow(AuthorizationError);
      const art = mk('Trashed', 'public');
      trashArticle(admin, art.id);
      expect(() => setFavorite(admin, art.id)).toThrow(AuthorizationError);
      const ok = mk('Long note', 'public');
      expect(() =>
        setFavorite(admin, ok.id, { note: 'x'.repeat(501) })
      ).toThrow(ValidationError);
    });
  });

  describe('favorites leak-proofing', () => {
    it('reader sees only listable items; counts and pages are post-filter', () => {
      const pub = mk('Public Fav', 'public');
      const priv = mk('Private Fav', 'private');
      const unl = mk('Unlisted Fav', 'unlisted');
      const draft = mk('Draft Fav', 'public', false);
      for (const a of [pub, priv, unl, draft]) setFavorite(admin, a.id);

      const adminView = listFavorites(admin);
      expect(adminView.total).toBe(4);

      const readerView = listFavorites(reader);
      expect(readerView.total).toBe(2);
      expect(readerView.items.map((i) => i.title).sort()).toEqual([
        'Private Fav',
        'Public Fav',
      ]);
      // unlisted token must never reach a reader payload
      expect(JSON.stringify(readerView)).not.toContain('Unlisted Fav');
      expect(readerView.items.every((i) => i.unlisted_token === null)).toBe(true);
      // admin does get the token for the unlisted favorite
      expect(
        adminView.items.find((i) => i.title === 'Unlisted Fav')?.unlisted_token
      ).toBeTruthy();
    });

    it('pagination boundaries are computed over the filtered set', () => {
      for (let i = 0; i < 5; i++) setFavorite(admin, mk(`Pub ${i}`, 'public').id);
      for (let i = 0; i < 5; i++) setFavorite(admin, mk(`Unl ${i}`, 'unlisted').id);
      const p1 = listFavorites(reader, { page: 1, pageSize: 3 });
      const p2 = listFavorites(reader, { page: 2, pageSize: 3 });
      expect(p1.total).toBe(5);
      expect(p1.totalPages).toBe(2);
      expect(p1.items).toHaveLength(3);
      expect(p2.items).toHaveLength(2);
      // out of range page clamps
      expect(listFavorites(reader, { page: 99, pageSize: 3 }).page).toBe(2);
    });

    it('trashing hides a favorite and restoring brings it back; permanent delete removes the row', () => {
      const art = mk('Round Trip', 'public');
      setFavorite(admin, art.id, { note: 'keep' });
      trashArticle(admin, art.id);
      expect(listFavorites(admin).total).toBe(0);
      expect(listFavorites(reader).total).toBe(0);
      expect(listFavoriteArticleIds(admin)).toEqual([]);
      restoreArticleFromTrash(admin, art.id);
      const back = listFavorites(admin);
      expect(back.total).toBe(1);
      expect(back.items[0]!.note).toBe('keep');
      trashArticle(admin, art.id);
      permanentlyDeleteArticle(admin, art.id);
      const { sqlite } = getWriteDb();
      expect(
        (sqlite.prepare('SELECT COUNT(*) c FROM favorites').get() as { c: number }).c
      ).toBe(0);
    });

    it('a reader handle cannot write to the database at engine level', async () => {
      const { getReadDb } = await import('../src/lib/db');
      const { sqlite } = getReadDb();
      expect(() =>
        sqlite
          .prepare('INSERT INTO favorites (article_id, note, created_at) VALUES (?, ?, ?)')
          .run('x', '', Date.now())
      ).toThrow();
    });
  });

  describe('featured curation', () => {
    it('features only published public articles', () => {
      const pub = mk('Pub', 'public');
      const priv = mk('Priv', 'private');
      const unl = mk('Unl', 'unlisted');
      const draft = mk('Draft', 'public', false);
      expect(setFeatured(admin, pub.id, true).isFeatured).toBe(true);
      for (const a of [priv, unl, draft]) {
        expect(() => setFeatured(admin, a.id, true)).toThrow(ValidationError);
      }
    });

    it(`enforces the max of ${MAX_FEATURED} and allows unfeaturing`, () => {
      const items = Array.from({ length: MAX_FEATURED + 1 }, (_, i) =>
        mk(`F${i}`, 'public')
      );
      for (let i = 0; i < MAX_FEATURED; i++) setFeatured(admin, items[i]!.id, true);
      expect(() => setFeatured(admin, items[MAX_FEATURED]!.id, true)).toThrow(
        ValidationError
      );
      // re-featuring an already featured article is a no-op, not an error
      expect(setFeatured(admin, items[0]!.id, true).featuredCount).toBe(MAX_FEATURED);
      setFeatured(admin, items[0]!.id, false);
      expect(setFeatured(admin, items[MAX_FEATURED]!.id, true).featuredCount).toBe(
        MAX_FEATURED
      );
    });

    it('does not bump version or content_updated_at', () => {
      const art = mk('Meta only', 'public');
      const { sqlite } = getWriteDb();
      const before = sqlite
        .prepare('SELECT version, content_updated_at FROM articles WHERE id = ?')
        .get(art.id);
      setFeatured(admin, art.id, true);
      const after = sqlite
        .prepare('SELECT version, content_updated_at FROM articles WHERE id = ?')
        .get(art.id);
      expect(after).toEqual(before);
    });

    it('permissions: reader 403, anonymous 404', () => {
      const art = mk('Perm', 'public');
      expect(() => setFeatured(reader, art.id, true)).toThrowError(
        expect.objectContaining({ status: 403 })
      );
      expect(() => setFeatured(anon, art.id, true)).toThrowError(
        expect.objectContaining({ status: 404 })
      );
    });

    it('homepage featured block reflects curation', () => {
      const a = mk('Home A', 'public');
      const b = mk('Home B', 'public');
      setFeatured(admin, a.id, true);
      setFeatured(admin, b.id, true);
      expect(getHomepageDiscovery(anon).featured.map((f) => f.title).sort()).toEqual([
        'Home A',
        'Home B',
      ]);
      setFeatured(admin, a.id, false);
      expect(getHomepageDiscovery(anon).featured.map((f) => f.title)).toEqual([
        'Home B',
      ]);
    });
  });
});
