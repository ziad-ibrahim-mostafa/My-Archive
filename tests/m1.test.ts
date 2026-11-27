import { describe, it, expect, afterAll } from 'vitest';
import {
  getWriteDb,
  getReadDb,
  runMigrations,
  verifyDatabaseSetup,
  closeDatabases,
} from '../src/lib/db';
import { formatAppDate, formatAppNumber } from '../src/lib/i18n/config';

describe('M1 Core Infrastructure & Database Verification', () => {
  afterAll(() => {
    closeDatabases();
  });

  it('verifies SQLite version >= 3.43, WAL mode, Foreign Keys, and FTS5 contentless_delete', () => {
    runMigrations();
    const report = verifyDatabaseSetup();
    expect(report.ok).toBe(true);
    expect(report.meetsMinimumVersion).toBe(true);
    expect(report.journalMode.toLowerCase()).toBe('wal');
    expect(report.foreignKeys).toBe(true);
    expect(report.fts5ContentlessDeleteSupported).toBe(true);
    expect(report.appliedMigrations).toContain('0001_initial.sql');
  });

  it('enforces read-only SQLite handle at engine level', () => {
    const { sqlite: readDb } = getReadDb();
    expect(() => {
      readDb
        .prepare("INSERT INTO settings (key, value) VALUES ('x', 'y')")
        .run();
    }).toThrow(/readonly/i);
  });

  it('uses partial indexes for public and reader listing queries (EXPLAIN QUERY PLAN)', () => {
    const { sqlite } = getReadDb();

    const publicPlan = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id, title FROM articles
         WHERE status = 'published' AND deleted_at IS NULL AND visibility = 'public'
         ORDER BY published_at DESC, seq DESC LIMIT 10`
      )
      .all() as { detail: string }[];

    const publicDetail = publicPlan.map((p) => p.detail).join(' ');
    expect(publicDetail).toContain('idx_list_public');

    const readerPlan = sqlite
      .prepare(
        `EXPLAIN QUERY PLAN
         SELECT id, title FROM articles
         WHERE status = 'published' AND deleted_at IS NULL AND visibility IN ('public', 'private')
         ORDER BY published_at DESC, seq DESC LIMIT 10`
      )
      .all() as { detail: string }[];

    const readerDetail = readerPlan.map((p) => p.detail).join(' ');
    expect(readerDetail).toContain('idx_list_reader');
  });

  it('formats dates and numbers using Western numerals (0-9) and "24 Nov 2026" in English', () => {
    const ts = Date.UTC(2026, 10, 24);
    expect(formatAppDate(ts, 'en')).toBe('24 Nov 2026');
    const arDate = formatAppDate(ts, 'ar');
    expect(arDate).toContain('24');
    expect(arDate).toContain('2026');
    expect(arDate).not.toMatch(/[٠-٩]/);
    expect(formatAppNumber(12345, 'ar')).toBe('12,345');
  });
});
