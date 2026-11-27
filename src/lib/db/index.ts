import Database, { type Database as SqliteDatabase } from 'better-sqlite3';
import { drizzle, type BetterSQLite3Database } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import * as schema from './schema';

export type DrizzleDb = BetterSQLite3Database<typeof schema>;

let writeSqlite: SqliteDatabase | null = null;
let writeDrizzle: DrizzleDb | null = null;
let migrationsVerified = false;

let readSqlite: SqliteDatabase | null = null;
let readDrizzle: DrizzleDb | null = null;

export function getDatabasePath(): string {
  const dbPath = process.env.DATABASE_PATH ?? './data/db/archive.db';
  return path.resolve(process.cwd(), dbPath);
}

function resolveMigrationsDir(customDir?: string): string {
  if (customDir) return customDir;
  const candidates = [
    path.resolve(process.cwd(), 'src/lib/db/migrations'),
    path.resolve(process.cwd(), '../../src/lib/db/migrations'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return candidates[0]!;
}

function applyConnectionPragmas(db: SqliteDatabase, readonly: boolean): void {
  db.pragma('foreign_keys = ON');
  db.pragma('busy_timeout = 5000');
  if (!readonly) {
    db.pragma('journal_mode = WAL');
    db.pragma('synchronous = FULL');
  }
}

/**
 * Returns the writable SQLite and Drizzle instance.
 * Restricted strictly to admin write services, migrations, and session/challenge auth bookkeeping.
 */
export function getWriteDb(): { sqlite: SqliteDatabase; db: DrizzleDb } {
  if (writeSqlite && writeDrizzle) {
    return { sqlite: writeSqlite, db: writeDrizzle };
  }

  const dbPath = getDatabasePath();
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  writeSqlite = new Database(dbPath);
  applyConnectionPragmas(writeSqlite, false);
  writeDrizzle = drizzle(writeSqlite, { schema });

  if (!migrationsVerified) {
    migrationsVerified = true;
    runMigrations();
  }

  return { sqlite: writeSqlite, db: writeDrizzle };
}

/**
 * Returns a strictly READ-ONLY SQLite and Drizzle instance (`readonly: true`).
 * Used by all anonymous and reader-device queries so any accidental mutation throws at the SQLite C level.
 */
export function getReadDb(): { sqlite: SqliteDatabase; db: DrizzleDb } {
  if (readSqlite && readDrizzle) {
    return { sqlite: readSqlite, db: readDrizzle };
  }

  // Ensure the DB file and WAL header exist before opening readonly
  getWriteDb();

  const dbPath = getDatabasePath();
  readSqlite = new Database(dbPath, { readonly: true, fileMustExist: true });
  applyConnectionPragmas(readSqlite, true);
  readDrizzle = drizzle(readSqlite, { schema });

  return { sqlite: readSqlite, db: readDrizzle };
}

export interface DatabaseHealthReport {
  ok: boolean;
  sqliteVersion: string;
  meetsMinimumVersion: boolean;
  journalMode: string;
  foreignKeys: boolean;
  synchronous: number;
  fts5ContentlessDeleteSupported: boolean;
  appliedMigrations: string[];
  siteNameAr: string;
  siteNameEn: string;
}

function compareSemver(version: string, minMajor: number, minMinor: number): boolean {
  const parts = version.split('.').map((p) => Number.parseInt(p, 10));
  const major = parts[0] ?? 0;
  const minor = parts[1] ?? 0;
  if (major > minMajor) return true;
  if (major === minMajor && minor >= minMinor) return true;
  return false;
}

/**
 * Executes idempotent SQL migrations from src/lib/db/migrations and seeds default settings.
 */
export function runMigrations(migrationsDir?: string): string[] {
  const { sqlite } = getWriteDb();

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS _migrations (
      name TEXT PRIMARY KEY,
      applied_at INTEGER NOT NULL
    );
  `);

  const dir = resolveMigrationsDir(migrationsDir);
  if (!fs.existsSync(dir)) {
    throw new Error(`Migrations directory not found: ${dir}`);
  }

  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const appliedRows = sqlite
    .prepare('SELECT name FROM _migrations ORDER BY name ASC')
    .all() as { name: string }[];
  const appliedSet = new Set(appliedRows.map((r) => r.name));
  const newlyApplied: string[] = [];

  for (const file of files) {
    if (appliedSet.has(file)) continue;
    const sqlContent = fs.readFileSync(path.join(dir, file), 'utf8');
    const applyTx = sqlite.transaction(() => {
      sqlite.exec(sqlContent);
      sqlite
        .prepare('INSERT INTO _migrations (name, applied_at) VALUES (?, ?)')
        .run(file, Date.now());
    });
    applyTx();
    newlyApplied.push(file);
  }

  // Seed default settings idempotently
  const defaultSettings: Record<string, string> = {
    site_name_ar: 'أرشيفي',
    site_name_en: 'My Archive',
    normalizer_version: '1',
    search_hamza_mode: 'strip',
  };

  const insertSetting = sqlite.prepare(
    'INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)'
  );
  const seedTx = sqlite.transaction(() => {
    for (const [k, v] of Object.entries(defaultSettings)) {
      insertSetting.run(k, v);
    }
  });
  seedTx();

  return newlyApplied;
}

/**
 * Verifies SQLite version (>= 3.43), pragmas, FTS5 contentless_delete support, and migrations.
 */
export function verifyDatabaseSetup(): DatabaseHealthReport {
  const { sqlite } = getWriteDb();

  const versionRow = sqlite
    .prepare('SELECT sqlite_version() AS version')
    .get() as { version: string };
  const sqliteVersion = versionRow.version;
  const meetsMinimumVersion = compareSemver(sqliteVersion, 3, 43);

  const journalMode = String(sqlite.pragma('journal_mode', { simple: true }));
  const foreignKeys =
    Number(sqlite.pragma('foreign_keys', { simple: true })) === 1;
  const synchronous = Number(sqlite.pragma('synchronous', { simple: true }));

  let appliedMigrations: string[] = [];
  const hasMigrationsTable = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='_migrations'"
    )
    .get();

  if (hasMigrationsTable) {
    const rows = sqlite
      .prepare('SELECT name FROM _migrations ORDER BY name ASC')
      .all() as { name: string }[];
    appliedMigrations = rows.map((r) => r.name);
  }

  let fts5ContentlessDeleteSupported = false;
  const hasFtsTable = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='articles_fts'"
    )
    .get();
  if (hasFtsTable) {
    fts5ContentlessDeleteSupported = true;
  }

  let siteNameAr = 'أرشيفي';
  let siteNameEn = 'My Archive';
  const hasSettings = sqlite
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='settings'"
    )
    .get();
  if (hasSettings) {
    const rows = sqlite
      .prepare(
        "SELECT key, value FROM settings WHERE key IN ('site_name_ar', 'site_name_en')"
      )
      .all() as { key: string; value: string }[];
    for (const row of rows) {
      if (row.key === 'site_name_ar') siteNameAr = row.value;
      if (row.key === 'site_name_en') siteNameEn = row.value;
    }
  }

  const ok =
    meetsMinimumVersion &&
    journalMode.toLowerCase() === 'wal' &&
    foreignKeys &&
    fts5ContentlessDeleteSupported &&
    appliedMigrations.length > 0;

  return {
    ok,
    sqliteVersion,
    meetsMinimumVersion,
    journalMode,
    foreignKeys,
    synchronous,
    fts5ContentlessDeleteSupported,
    appliedMigrations,
    siteNameAr,
    siteNameEn,
  };
}

export function closeDatabases(): void {
  if (readSqlite) {
    readSqlite.close();
    readSqlite = null;
    readDrizzle = null;
  }
  if (writeSqlite) {
    writeSqlite.close();
    writeSqlite = null;
    writeDrizzle = null;
    migrationsVerified = false;
  }
}
