-- ============================================================================
-- Migration 0001: Initial Schema (Phase 4 Specification)
-- ============================================================================

-- 1.1 Identity, devices, sessions
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  webauthn_user_id BLOB NOT NULL,
  recovery_passphrase_hash TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS authenticators (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL DEFAULT 1 REFERENCES users(id) ON DELETE CASCADE,
  credential_id TEXT NOT NULL UNIQUE,
  public_key BLOB NOT NULL,
  counter INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  aaguid TEXT,
  backup_eligible INTEGER NOT NULL CHECK (backup_eligible IN (0, 1)),
  backup_state INTEGER NOT NULL CHECK (backup_state IN (0, 1)),
  attestation_fmt TEXT NOT NULL DEFAULT 'none',
  role TEXT NOT NULL CHECK (role IN ('admin_device', 'reader_device', 'recovery_key')),
  label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER,
  revoked_reason TEXT,
  CHECK (role <> 'admin_device' OR backup_eligible = 0)
);

CREATE UNIQUE INDEX IF NOT EXISTS one_active_admin
  ON authenticators(user_id)
  WHERE role = 'admin_device' AND revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  authenticator_id TEXT REFERENCES authenticators(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('admin', 'reader', 'recovery')),
  origin TEXT NOT NULL,
  recovery_method TEXT CHECK (recovery_method IN ('code', 'key')),
  created_at INTEGER NOT NULL,
  last_active_at INTEGER NOT NULL,
  idle_expires_at INTEGER NOT NULL,
  absolute_expires_at INTEGER NOT NULL,
  step_up_at INTEGER,
  ua_summary TEXT,
  CHECK (role = 'recovery' OR authenticator_id IS NOT NULL),
  CHECK ((role = 'recovery') = (recovery_method IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS idx_sessions_auth ON sessions(authenticator_id);
CREATE INDEX IF NOT EXISTS idx_sessions_exp  ON sessions(absolute_expires_at);

CREATE TRIGGER IF NOT EXISTS sessions_role_matches
BEFORE INSERT ON sessions
WHEN NEW.authenticator_id IS NOT NULL
BEGIN
  SELECT CASE
    WHEN (
      SELECT role FROM authenticators
      WHERE id = NEW.authenticator_id AND revoked_at IS NULL
    ) IS NULL THEN
      RAISE(ABORT, 'Authenticator not found or revoked')
    WHEN (
      SELECT role FROM authenticators WHERE id = NEW.authenticator_id
    ) = 'admin_device' AND NEW.role <> 'admin' THEN
      RAISE(ABORT, 'Session role mismatch for admin_device')
    WHEN (
      SELECT role FROM authenticators WHERE id = NEW.authenticator_id
    ) = 'reader_device' AND NEW.role <> 'reader' THEN
      RAISE(ABORT, 'Session role mismatch for reader_device')
    WHEN (
      SELECT role FROM authenticators WHERE id = NEW.authenticator_id
    ) = 'recovery_key' AND NEW.role <> 'recovery' THEN
      RAISE(ABORT, 'Session role mismatch for recovery_key')
  END;
END;

CREATE TABLE IF NOT EXISTS enrollment_tokens (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  purpose TEXT NOT NULL CHECK (purpose IN ('add_reader', 'replace_admin', 'add_recovery_key')),
  label TEXT NOT NULL,
  created_via TEXT NOT NULL CHECK (created_via IN ('admin_session', 'recovery_session', 'cli', 'bootstrap')),
  expires_at INTEGER NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS recovery_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  used_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS webauthn_challenges (
  challenge TEXT PRIMARY KEY,
  purpose TEXT NOT NULL CHECK (purpose IN ('register', 'login', 'step_up', 'recover')),
  context TEXT,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS security_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  type TEXT NOT NULL,
  authenticator_id TEXT,
  ip TEXT,
  ua_summary TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_secevents_time ON security_events(created_at DESC);

-- 1.2 Taxonomy and content
CREATE TABLE IF NOT EXISTS categories (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) BETWEEN 1 AND 60),
  name_ar TEXT NOT NULL,
  name_en TEXT NOT NULL,
  description_ar TEXT NOT NULL DEFAULT '',
  description_en TEXT NOT NULL DEFAULT '',
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS tags (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL UNIQUE CHECK (slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) BETWEEN 1 AND 60),
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS articles (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 300),
  excerpt TEXT NOT NULL DEFAULT '' CHECK (length(excerpt) <= 600),
  content_md TEXT NOT NULL DEFAULT '' CHECK (length(content_md) <= 2000000),
  lang TEXT NOT NULL DEFAULT 'ar' CHECK (lang IN ('ar', 'en')),
  dir TEXT NOT NULL DEFAULT 'auto' CHECK (dir IN ('auto', 'rtl', 'ltr')),
  category_id TEXT REFERENCES categories(id) ON DELETE RESTRICT,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published')),
  visibility TEXT NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'unlisted', 'private')),
  unlisted_token TEXT UNIQUE,
  is_featured INTEGER NOT NULL DEFAULT 0 CHECK (is_featured IN (0, 1)),
  reading_time_min INTEGER NOT NULL DEFAULT 1,
  word_count INTEGER NOT NULL DEFAULT 0,
  version INTEGER NOT NULL DEFAULT 1,
  slug_is_custom INTEGER NOT NULL DEFAULT 0 CHECK (slug_is_custom IN (0, 1)),
  first_published_at INTEGER,
  published_at INTEGER,
  content_updated_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  deleted_at INTEGER,
  CHECK ((visibility = 'unlisted') = (unlisted_token IS NOT NULL)),
  CHECK (status = 'draft' OR published_at IS NOT NULL),
  CHECK (is_featured = 0 OR visibility = 'public')
);

CREATE INDEX IF NOT EXISTS idx_list_public
  ON articles(published_at DESC, seq DESC)
  WHERE status = 'published' AND deleted_at IS NULL AND visibility = 'public';

CREATE INDEX IF NOT EXISTS idx_list_reader
  ON articles(published_at DESC, seq DESC)
  WHERE status = 'published' AND deleted_at IS NULL AND visibility IN ('public', 'private');

CREATE INDEX IF NOT EXISTS idx_upd_reader
  ON articles(content_updated_at DESC, seq DESC)
  WHERE status = 'published' AND deleted_at IS NULL AND visibility IN ('public', 'private');

CREATE INDEX IF NOT EXISTS idx_featured
  ON articles(published_at DESC)
  WHERE is_featured = 1 AND status = 'published' AND deleted_at IS NULL AND visibility = 'public';

CREATE INDEX IF NOT EXISTS idx_cat
  ON articles(category_id, published_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_workspace
  ON articles(updated_at DESC)
  WHERE deleted_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_trash
  ON articles(deleted_at)
  WHERE deleted_at IS NOT NULL;

CREATE TABLE IF NOT EXISTS article_slugs (
  slug TEXT PRIMARY KEY CHECK (slug NOT GLOB '*[^a-z0-9-]*' AND length(slug) BETWEEN 1 AND 80),
  article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  is_current INTEGER NOT NULL CHECK (is_current IN (0, 1)),
  created_at INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS one_current_slug
  ON article_slugs(article_id)
  WHERE is_current = 1;

CREATE TABLE IF NOT EXISTS article_tags (
  article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  tag_id TEXT NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (article_id, tag_id)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_article_tags_tag ON article_tags(tag_id, article_id);

CREATE TABLE IF NOT EXISTS article_revisions (
  id TEXT PRIMARY KEY,
  article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  title TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  content_md TEXT NOT NULL,
  meta_json TEXT,
  content_hash TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('auto', 'manual', 'publish', 'unpublish', 'pre_restore')),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_rev_article ON article_revisions(article_id, created_at DESC);

CREATE TABLE IF NOT EXISTS article_working_copies (
  article_id TEXT PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  excerpt TEXT NOT NULL,
  content_md TEXT NOT NULL,
  base_version INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS favorites (
  article_id TEXT PRIMARY KEY REFERENCES articles(id) ON DELETE CASCADE,
  note TEXT NOT NULL DEFAULT '' CHECK (length(note) <= 1000),
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fav_time ON favorites(created_at DESC);

-- 1.3 Media
CREATE TABLE IF NOT EXISTS media_assets (
  id TEXT PRIMARY KEY,
  storage_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL CHECK (kind IN ('image', 'file')),
  mime_type TEXT NOT NULL,
  original_filename TEXT NOT NULL,
  size_bytes INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  variants TEXT,
  sha256 TEXT NOT NULL,
  alt_text TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_media_sha ON media_assets(sha256);

CREATE TABLE IF NOT EXISTS article_media (
  article_id TEXT NOT NULL REFERENCES articles(id) ON DELETE CASCADE,
  media_id TEXT NOT NULL REFERENCES media_assets(id) ON DELETE RESTRICT,
  usage TEXT NOT NULL CHECK (usage IN ('inline', 'attachment')),
  sort_order INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (article_id, media_id, usage)
) WITHOUT ROWID;

CREATE INDEX IF NOT EXISTS idx_am_media ON article_media(media_id);

-- 1.4 Settings and search index
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE VIRTUAL TABLE IF NOT EXISTS articles_fts USING fts5(
  title,
  excerpt,
  tags,
  category,
  body,
  content = '',
  contentless_delete = 1,
  tokenize = 'unicode61 remove_diacritics 2',
  prefix = '2 3'
);
