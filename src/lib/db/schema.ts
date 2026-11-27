import {
  sqliteTable,
  text,
  integer,
  blob,
  primaryKey,
  index,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';
import { sql } from 'drizzle-orm';

/**
 * 1.1 Identity, devices, sessions
 */
export const users = sqliteTable('users', {
  id: integer('id').primaryKey(),
  webauthnUserId: blob('webauthn_user_id', { mode: 'buffer' }).notNull(),
  recoveryPassphraseHash: text('recovery_passphrase_hash'),
  createdAt: integer('created_at').notNull(),
});

export const authenticators = sqliteTable(
  'authenticators',
  {
    id: text('id').primaryKey(),
    userId: integer('user_id')
      .notNull()
      .default(1)
      .references(() => users.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id').notNull().unique(),
    publicKey: blob('public_key', { mode: 'buffer' }).notNull(),
    counter: integer('counter').notNull().default(0),
    transports: text('transports'), // JSON array
    aaguid: text('aaguid'),
    backupEligible: integer('backup_eligible').notNull(), // 0 or 1 (BE flag)
    backupState: integer('backup_state').notNull(), // 0 or 1 (BS flag)
    attestationFmt: text('attestation_fmt').notNull().default('none'),
    role: text('role', {
      enum: ['admin_device', 'reader_device', 'recovery_key'],
    }).notNull(),
    label: text('label').notNull(),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
    revokedReason: text('revoked_reason'),
  },
  (table) => [
    uniqueIndex('one_active_admin')
      .on(table.userId)
      .where(sql`${table.role} = 'admin_device' AND ${table.revokedAt} IS NULL`),
  ]
);

export const sessions = sqliteTable(
  'sessions',
  {
    idHash: text('id_hash').primaryKey(),
    authenticatorId: text('authenticator_id').references(
      () => authenticators.id,
      { onDelete: 'cascade' }
    ),
    role: text('role', {
      enum: ['admin', 'reader', 'recovery'],
    }).notNull(),
    origin: text('origin').notNull(),
    recoveryMethod: text('recovery_method', {
      enum: ['code', 'key'],
    }),
    createdAt: integer('created_at').notNull(),
    lastActiveAt: integer('last_active_at').notNull(),
    idleExpiresAt: integer('idle_expires_at').notNull(),
    absoluteExpiresAt: integer('absolute_expires_at').notNull(),
    stepUpAt: integer('step_up_at'),
    uaSummary: text('ua_summary'),
  },
  (table) => [
    index('idx_sessions_auth').on(table.authenticatorId),
    index('idx_sessions_exp').on(table.absoluteExpiresAt),
  ]
);

export const enrollmentTokens = sqliteTable('enrollment_tokens', {
  id: text('id').primaryKey(),
  tokenHash: text('token_hash').notNull().unique(),
  purpose: text('purpose', {
    enum: ['add_reader', 'replace_admin', 'add_recovery_key'],
  }).notNull(),
  label: text('label').notNull(),
  createdVia: text('created_via', {
    enum: ['admin_session', 'recovery_session', 'cli', 'bootstrap'],
  }).notNull(),
  expiresAt: integer('expires_at').notNull(),
  usedAt: integer('used_at'),
  createdAt: integer('created_at').notNull(),
});

export const recoveryCodes = sqliteTable('recovery_codes', {
  id: text('id').primaryKey(),
  codeHash: text('code_hash').notNull(),
  usedAt: integer('used_at'),
  createdAt: integer('created_at').notNull(),
});

export const webauthnChallenges = sqliteTable('webauthn_challenges', {
  challenge: text('challenge').primaryKey(),
  purpose: text('purpose', {
    enum: ['register', 'login', 'step_up', 'recover'],
  }).notNull(),
  context: text('context'),
  expiresAt: integer('expires_at').notNull(),
});

export const rateLimits = sqliteTable('rate_limits', {
  key: text('key').primaryKey(),
  count: integer('count').notNull(),
  resetAt: integer('reset_at').notNull(),
});

export const securityEvents = sqliteTable(
  'security_events',
  {
    id: integer('id').primaryKey({ autoIncrement: true }),
    type: text('type').notNull(),
    authenticatorId: text('authenticator_id'),
    ip: text('ip'),
    uaSummary: text('ua_summary'),
    detail: text('detail'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_secevents_time').on(table.createdAt)]
);

/**
 * 1.2 Taxonomy and content
 */
export const categories = sqliteTable('categories', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  nameAr: text('name_ar').notNull(),
  nameEn: text('name_en').notNull(),
  descriptionAr: text('description_ar').notNull().default(''),
  descriptionEn: text('description_en').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const tags = sqliteTable('tags', {
  id: text('id').primaryKey(),
  slug: text('slug').notNull().unique(),
  name: text('name').notNull().unique(),
  createdAt: integer('created_at').notNull(),
});

export const articles = sqliteTable('articles', {
  seq: integer('seq').primaryKey({ autoIncrement: true }),
  id: text('id').notNull().unique(),
  title: text('title').notNull(),
  excerpt: text('excerpt').notNull().default(''),
  contentMd: text('content_md').notNull().default(''),
  lang: text('lang', { enum: ['ar', 'en'] }).notNull().default('ar'),
  dir: text('dir', { enum: ['auto', 'rtl', 'ltr'] }).notNull().default('auto'),
  categoryId: text('category_id').references(() => categories.id, {
    onDelete: 'restrict',
  }),
  status: text('status', { enum: ['draft', 'published'] })
    .notNull()
    .default('draft'),
  visibility: text('visibility', {
    enum: ['public', 'unlisted', 'private'],
  })
    .notNull()
    .default('private'),
  unlistedToken: text('unlisted_token').unique(),
  isFeatured: integer('is_featured').notNull().default(0),
  readingTimeMin: integer('reading_time_min').notNull().default(1),
  wordCount: integer('word_count').notNull().default(0),
  version: integer('version').notNull().default(1),
  slugIsCustom: integer('slug_is_custom').notNull().default(0),
  firstPublishedAt: integer('first_published_at'),
  publishedAt: integer('published_at'),
  contentUpdatedAt: integer('content_updated_at').notNull(),
  createdAt: integer('created_at').notNull(),
  updatedAt: integer('updated_at').notNull(),
  deletedAt: integer('deleted_at'),
});

export const articleSlugs = sqliteTable(
  'article_slugs',
  {
    slug: text('slug').primaryKey(),
    articleId: text('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    isCurrent: integer('is_current').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('one_current_slug')
      .on(table.articleId)
      .where(sql`${table.isCurrent} = 1`),
  ]
);

export const articleTags = sqliteTable(
  'article_tags',
  {
    articleId: text('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    tagId: text('tag_id')
      .notNull()
      .references(() => tags.id, { onDelete: 'cascade' }),
  },
  (table) => [
    primaryKey({ columns: [table.articleId, table.tagId] }),
    index('idx_article_tags_tag').on(table.tagId, table.articleId),
  ]
);

export const articleRevisions = sqliteTable(
  'article_revisions',
  {
    id: text('id').primaryKey(),
    articleId: text('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    title: text('title').notNull(),
    excerpt: text('excerpt').notNull(),
    contentMd: text('content_md').notNull(),
    metaJson: text('meta_json'),
    contentHash: text('content_hash').notNull(),
    reason: text('reason', {
      enum: ['auto', 'manual', 'publish', 'unpublish', 'pre_restore'],
    }).notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_rev_article').on(table.articleId, table.createdAt)]
);

export const articleWorkingCopies = sqliteTable('article_working_copies', {
  articleId: text('article_id')
    .primaryKey()
    .references(() => articles.id, { onDelete: 'cascade' }),
  title: text('title').notNull(),
  excerpt: text('excerpt').notNull(),
  contentMd: text('content_md').notNull(),
  baseVersion: integer('base_version').notNull(),
  updatedAt: integer('updated_at').notNull(),
});

export const favorites = sqliteTable(
  'favorites',
  {
    articleId: text('article_id')
      .primaryKey()
      .references(() => articles.id, { onDelete: 'cascade' }),
    note: text('note').notNull().default(''),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_fav_time').on(table.createdAt)]
);

/**
 * 1.3 Media
 */
export const mediaAssets = sqliteTable(
  'media_assets',
  {
    id: text('id').primaryKey(),
    storageKey: text('storage_key').notNull().unique(),
    kind: text('kind', { enum: ['image', 'file'] }).notNull(),
    mimeType: text('mime_type').notNull(),
    originalFilename: text('original_filename').notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    width: integer('width'),
    height: integer('height'),
    variants: text('variants'), // JSON array e.g. [640, 1280, 2000]
    sha256: text('sha256').notNull(),
    altText: text('alt_text').notNull().default(''),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [index('idx_media_sha').on(table.sha256)]
);

export const articleMedia = sqliteTable(
  'article_media',
  {
    articleId: text('article_id')
      .notNull()
      .references(() => articles.id, { onDelete: 'cascade' }),
    mediaId: text('media_id')
      .notNull()
      .references(() => mediaAssets.id, { onDelete: 'restrict' }),
    usage: text('usage', { enum: ['inline', 'attachment'] }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
  },
  (table) => [
    primaryKey({ columns: [table.articleId, table.mediaId, table.usage] }),
    index('idx_am_media').on(table.mediaId),
  ]
);

/**
 * 1.4 Settings
 */
export const settings = sqliteTable('settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
});
