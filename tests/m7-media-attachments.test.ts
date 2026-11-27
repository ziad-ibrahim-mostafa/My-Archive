import fs from 'node:fs';
import sharp from 'sharp';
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
  permanentlyDeleteArticle,
  publishArticle,
  rotateUnlistedToken,
  trashArticle,
  updateArticle,
  ValidationError,
} from '../src/lib/services/articles';
import { renderMarkdown } from '../src/lib/markdown/render';
import {
  deleteMediaAsset,
  getMediaStorageDir,
  listAdminMediaAssets,
  PayloadTooLargeError,
  resolveAuthorizedMediaDelivery,
  UnsupportedMediaError,
  updateMediaAsset,
  uploadMediaAsset,
} from '../src/lib/services/media';

describe('M7: Media Processing (sharp WebP/Variants), Magic-Byte Security, Attachments & Leak-Proof Delivery', () => {
  let adminCtx: ViewerContext;
  let readerCtx: ViewerContext;
  let anonCtx: ViewerContext;
  let recoveryCtx: ViewerContext;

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

  beforeEach(() => {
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
        ) VALUES (?, 1, 'm7-admin-cred', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(adminAuthId, Buffer.from([1, 2, 3]), now);

    const readerAuthId = createUlid(now);
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'm7-reader-cred', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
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
    closeDatabases();
  });

  it('verifies magic bytes, rejects SVG/HTML/oversized payloads, re-encodes images to WebP with responsive variants, and injects srcset/dimensions in Markdown', async () => {
    // 1. Reject SVG (even when renamed to .png)
    const svgPayload = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"></svg>',
      'utf8'
    );
    await expect(
      uploadMediaAsset(adminCtx, {
        buffer: svgPayload,
        originalFilename: 'xss.svg',
      })
    ).rejects.toThrow(UnsupportedMediaError);

    await expect(
      uploadMediaAsset(adminCtx, {
        buffer: svgPayload,
        originalFilename: 'disguised.png',
      })
    ).rejects.toThrow(UnsupportedMediaError);

    // 2. Reject HTML/script disguised as .txt
    const htmlPayload = Buffer.from('<script>alert("xss")</script>', 'utf8');
    await expect(
      uploadMediaAsset(adminCtx, {
        buffer: htmlPayload,
        originalFilename: 'notes.txt',
      })
    ).rejects.toThrow(UnsupportedMediaError);

    // 3. Reject >25 MB file
    const hugeBuffer = Buffer.alloc(25 * 1024 * 1024 + 10, 0x41);
    await expect(
      uploadMediaAsset(adminCtx, {
        buffer: hugeBuffer,
        originalFilename: 'huge.txt',
      })
    ).rejects.toThrow(PayloadTooLargeError);

    // 4. Upload a 1400x900 PNG image -> re-encoded to WebP + [640, 1280] variants
    const pngBuffer = await sharp({
      create: {
        width: 1400,
        height: 900,
        channels: 3,
        background: { r: 156, g: 61, b: 28 },
      },
    })
      .png()
      .toBuffer();

    const uploadedImg = await uploadMediaAsset(adminCtx, {
      buffer: pngBuffer,
      originalFilename: 'architecture-diagram.png',
      altText: 'مخطط البنية',
    });

    expect(uploadedImg.asset.kind).toBe('image');
    expect(uploadedImg.asset.mime_type).toBe('image/webp');
    expect(uploadedImg.asset.storage_key).toBe(`${uploadedImg.asset.id}.webp`);
    expect(uploadedImg.asset.width).toBe(1400);
    expect(uploadedImg.asset.height).toBe(900);
    expect(uploadedImg.asset.variants).toEqual([640, 1280]);

    // Verify primary and variant files exist on disk and variant has width 640
    const storageDir = getMediaStorageDir();
    const variant640Path = `${storageDir}/${uploadedImg.asset.id}.640.webp`;
    expect(fs.existsSync(variant640Path)).toBe(true);
    const meta640 = await sharp(variant640Path).metadata();
    expect(meta640.width).toBe(640);
    expect(meta640.format).toBe('webp');

    // 5. Render Markdown referencing this image -> includes width, height, srcset, sizes, and alt text
    const { html } = await renderMarkdown(uploadedImg.canonicalMarkdown);
    expect(html).toContain(`src="/media/${uploadedImg.asset.id}"`);
    expect(html).toContain('width="1400"');
    expect(html).toContain('height="900"');
    expect(html).toContain(
      `srcset="/media/${uploadedImg.asset.id}?w=640 640w, /media/${uploadedImg.asset.id}?w=1280 1280w, /media/${uploadedImg.asset.id} 1400w"`
    );
    expect(html).toContain('alt="مخطط البنية"');
  });

  it('enforces the leak-proof media access policy across anonymous, reader, unlisted token, rotation, trash, and admin', async () => {
    const smallPng = await sharp({
      create: {
        width: 800,
        height: 600,
        channels: 3,
        background: { r: 40, g: 80, b: 120 },
      },
    })
      .png()
      .toBuffer();

    const pdfBuf = Buffer.from(
      '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\n%%EOF',
      'utf8'
    );

    const orphanImg = (
      await uploadMediaAsset(adminCtx, {
        buffer: smallPng,
        originalFilename: 'orphan.png',
      })
    ).asset;

    const publicImg = (
      await uploadMediaAsset(adminCtx, {
        buffer: smallPng,
        originalFilename: 'public.png',
      })
    ).asset;

    const privatePdf = (
      await uploadMediaAsset(adminCtx, {
        buffer: pdfBuf,
        originalFilename: 'private-report.pdf',
      })
    ).asset;

    const unlistedImg = (
      await uploadMediaAsset(adminCtx, {
        buffer: smallPng,
        originalFilename: 'unlisted.png',
      })
    ).asset;

    // 1. Orphan media: only admin can read; anonymous, reader, recovery get null (404)
    expect(resolveAuthorizedMediaDelivery(anonCtx, orphanImg.id)).toBeNull();
    expect(resolveAuthorizedMediaDelivery(readerCtx, orphanImg.id)).toBeNull();
    expect(resolveAuthorizedMediaDelivery(recoveryCtx, orphanImg.id)).toBeNull();
    expect(resolveAuthorizedMediaDelivery(adminCtx, orphanImg.id)).not.toBeNull();

    // 2. Public article media (first as draft, then published)
    const pubArt = createArticle(adminCtx, {
      title: 'Public Article With Image',
      contentMd: `Here is ![Public](./media/${publicImg.storage_key})`,
      visibility: 'public',
    });

    // While still draft: anonymous & reader get null (404)!
    expect(resolveAuthorizedMediaDelivery(anonCtx, publicImg.id)).toBeNull();
    expect(resolveAuthorizedMediaDelivery(readerCtx, publicImg.id)).toBeNull();

    publishArticle(adminCtx, pubArt.id);

    // Now published & public: anonymous & reader get access with isPublicCacheable = true
    const anonPub = resolveAuthorizedMediaDelivery(anonCtx, publicImg.id, {
      width: 640,
    });
    expect(anonPub).not.toBeNull();
    expect(anonPub?.isPublicCacheable).toBe(true);
    expect(anonPub?.filePath).toContain(`${publicImg.id}.640.webp`);

    // 3. Private published article attachment: anonymous gets null (404), reader gets access with isPublicCacheable = false
    const privArt = createArticle(adminCtx, {
      title: 'Private Note With Attachment',
      contentMd: 'Private body',
      attachmentMediaIds: [privatePdf.id],
      visibility: 'private',
    });
    publishArticle(adminCtx, privArt.id);
    expect(privArt.attachments).toHaveLength(1);
    expect(privArt.attachments[0]?.id).toBe(privatePdf.id);

    expect(resolveAuthorizedMediaDelivery(anonCtx, privatePdf.id)).toBeNull();
    expect(resolveAuthorizedMediaDelivery(recoveryCtx, privatePdf.id)).toBeNull();

    const readerPriv = resolveAuthorizedMediaDelivery(readerCtx, privatePdf.id);
    expect(readerPriv).not.toBeNull();
    expect(readerPriv?.isPublicCacheable).toBe(false);

    // 4. Unlisted published article media:
    // - NEVER accessible at /media/[id] to anonymous or reader!
    // - Accessible ONLY via /u/[token]/media/[id] with matching token
    let unlArt = createArticle(adminCtx, {
      title: 'Unlisted Article With Image',
      contentMd: `Secret ![Unlisted](./media/${unlistedImg.storage_key})`,
      visibility: 'unlisted',
    });
    unlArt = publishArticle(adminCtx, unlArt.id);
    const oldToken = unlArt.unlisted_token!;

    expect(resolveAuthorizedMediaDelivery(anonCtx, unlistedImg.id)).toBeNull();
    expect(resolveAuthorizedMediaDelivery(readerCtx, unlistedImg.id)).toBeNull();
    expect(
      resolveAuthorizedMediaDelivery(anonCtx, unlistedImg.id, {
        unlistedToken: 'wrong-token',
      })
    ).toBeNull();

    const validUnlistedDelivery = resolveAuthorizedMediaDelivery(
      anonCtx,
      unlistedImg.id,
      { unlistedToken: oldToken }
    );
    expect(validUnlistedDelivery).not.toBeNull();
    expect(validUnlistedDelivery?.isPublicCacheable).toBe(false);

    // Rotating the unlisted token immediately cuts off old token media delivery
    const rotated = rotateUnlistedToken(adminCtx, unlArt.id);
    expect(
      resolveAuthorizedMediaDelivery(anonCtx, unlistedImg.id, {
        unlistedToken: oldToken,
      })
    ).toBeNull();
    expect(
      resolveAuthorizedMediaDelivery(anonCtx, unlistedImg.id, {
        unlistedToken: rotated.unlistedToken,
      })
    ).not.toBeNull();

    // 5. Moving public article to Trash immediately cuts off anonymous/reader media access
    trashArticle(adminCtx, pubArt.id);
    expect(resolveAuthorizedMediaDelivery(anonCtx, publicImg.id)).toBeNull();
    expect(resolveAuthorizedMediaDelivery(readerCtx, publicImg.id)).toBeNull();
    expect(resolveAuthorizedMediaDelivery(adminCtx, publicImg.id)).not.toBeNull();
  });

  it('flags shared public/private media warnings, blocks deleting media linked to active or trashed articles, and deletes cleanly once unlinked', async () => {
    const pngBuf = await sharp({
      create: {
        width: 700,
        height: 500,
        channels: 3,
        background: { r: 90, g: 90, b: 90 },
      },
    })
      .png()
      .toBuffer();

    const sharedImg = (
      await uploadMediaAsset(adminCtx, {
        buffer: pngBuf,
        originalFilename: 'shared.png',
        altText: 'Initial Alt',
      })
    ).asset;

    // Update alt text
    const updatedAlt = updateMediaAsset(adminCtx, sharedImg.id, {
      altText: 'Updated Alt Text',
    });
    expect(updatedAlt.alt_text).toBe('Updated Alt Text');

    // Link to both a public published article and a private published article
    const pubArt = publishArticle(
      adminCtx,
      createArticle(adminCtx, {
        title: 'Public Using Shared',
        contentMd: `![A](./media/${sharedImg.storage_key})`,
        visibility: 'public',
      }).id
    );

    const privArt = publishArticle(
      adminCtx,
      createArticle(adminCtx, {
        title: 'Private Using Shared',
        contentMd: `![B](./media/${sharedImg.storage_key})`,
        visibility: 'private',
      }).id
    );

    const lib1 = listAdminMediaAssets(adminCtx);
    const sharedItem = lib1.items.find((i) => i.id === sharedImg.id)!;
    expect(sharedItem.usage_count).toBe(2);
    expect(sharedItem.shared_public_private_warning).toBe(true);
    expect(lib1.summary.sharedWarningCount).toBe(1);

    // Attempt to delete while linked -> fails with ValidationError
    expect(() => deleteMediaAsset(adminCtx, sharedImg.id)).toThrow(
      ValidationError
    );

    // Move public article to Trash and remove image from private article
    trashArticle(adminCtx, pubArt.id);
    updateArticle(adminCtx, privArt.id, {
      expectedVersion: privArt.version,
      attachmentMediaIds: [],
    });
    permanentlyDeleteArticle(adminCtx, trashArticle(adminCtx, privArt.id).id);

    // Even when the ONLY remaining reference is in Trash (pubArt), deletion MUST still be blocked!
    expect(() => deleteMediaAsset(adminCtx, sharedImg.id)).toThrow(
      /Trash/i
    );

    // Permanently delete trashed article -> asset becomes orphan and can now be deleted
    permanentlyDeleteArticle(adminCtx, pubArt.id);
    const delResult = deleteMediaAsset(adminCtx, sharedImg.id);
    expect(delResult.deletedId).toBe(sharedImg.id);
    expect(delResult.removedFiles).toContain(`${sharedImg.id}.webp`);
    expect(delResult.removedFiles).toContain(`${sharedImg.id}.640.webp`);
  });
});
