import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import {
  getWriteDb,
  getReadDb,
  runMigrations,
  verifyDatabaseSetup,
  closeDatabases,
} from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import { formatAppDate, formatAppNumber } from '../src/lib/i18n/config';

function assertThrows(fn: () => void, expectedPattern: RegExp, label: string) {
  let threw = false;
  try {
    fn();
  } catch (err) {
    threw = true;
    const msg = err instanceof Error ? err.message : String(err);
    assert.match(
      msg,
      expectedPattern,
      `[${label}] Expected error matching ${expectedPattern}, got: ${msg}`
    );
  }
  assert.equal(threw, true, `[${label}] Expected function to throw, but it succeeded.`);
}

function main() {
  console.log('=== M1 Verification Suite ===');

  // 1. Run migrations & check baseline report
  runMigrations();
  const report = verifyDatabaseSetup();
  console.log('1. Database Setup Report:', JSON.stringify(report, null, 2));
  assert.equal(report.ok, true, 'Database setup report must be ok=true');
  assert.equal(report.meetsMinimumVersion, true, 'SQLite must be >= 3.43');
  assert.equal(report.journalMode.toLowerCase(), 'wal', 'Journal mode must be WAL');
  assert.equal(report.foreignKeys, true, 'Foreign keys must be ON');
  assert.equal(
    report.fts5ContentlessDeleteSupported,
    true,
    'FTS5 contentless_delete must be active'
  );

  const { sqlite: writeDb } = getWriteDb();
  const { sqlite: readDb } = getReadDb();

  // 2. Verify read-only SQLite connection physically blocks writes
  assertThrows(
    () => {
      readDb
        .prepare("INSERT INTO settings (key, value) VALUES ('illegal', '1')")
        .run();
    },
    /readonly/i,
    'Read-only DB connection blocks writes'
  );
  console.log('2. ✓ Read-only SQLite connection enforced at engine level');

  // 3. Verify Phase 4 constraints inside a rollback savepoint so database stays clean
  writeDb.exec('SAVEPOINT m1_verify_test');
  try {
    // Ensure user 1 exists
    writeDb
      .prepare(
        'INSERT OR IGNORE INTO users (id, webauthn_user_id, created_at) VALUES (1, ?, ?)'
      )
      .run(crypto.randomBytes(32), Date.now());

    // 3a. Reject BE=1 (synced) admin_device
    assertThrows(
      () => {
        writeDb
          .prepare(
            `INSERT INTO authenticators (
              id, user_id, credential_id, public_key, counter,
              backup_eligible, backup_state, attestation_fmt, role, label, created_at
            ) VALUES (?, 1, ?, ?, 0, 1, 0, 'none', 'admin_device', 'Synced Key', ?)`
          )
          .run(createUlid(), 'cred-be1', Buffer.from([1]), Date.now());
      },
      /CHECK constraint failed/i,
      'Reject BE=1 admin_device'
    );
    console.log('3a. ✓ DB CHECK rejects synced (BE=1) admin_device');

    // 3b. Enforce one_active_admin partial unique index
    const admin1Id = createUlid();
    writeDb
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'cred-admin-1', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(admin1Id, Buffer.from([1]), Date.now());

    assertThrows(
      () => {
        writeDb
          .prepare(
            `INSERT INTO authenticators (
              id, user_id, credential_id, public_key, counter,
              backup_eligible, backup_state, attestation_fmt, role, label, created_at
            ) VALUES (?, 1, 'cred-admin-2', ?, 0, 0, 0, 'tpm', 'admin_device', 'Second Admin', ?)`
          )
          .run(createUlid(), Buffer.from([2]), Date.now());
      },
      /UNIQUE constraint failed/i,
      'Reject second active admin_device'
    );
    console.log('3b. ✓ Partial unique index enforces exactly one active admin_device');

    // 3c. Enforce sessions_role_matches trigger
    const readerAuthId = createUlid();
    writeDb
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'cred-reader-1', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
      )
      .run(readerAuthId, Buffer.from([3]), Date.now());

    assertThrows(
      () => {
        const now = Date.now();
        writeDb
          .prepare(
            `INSERT INTO sessions (
              id_hash, authenticator_id, role, origin, created_at,
              last_active_at, idle_expires_at, absolute_expires_at
            ) VALUES ('hash-illegal', ?, 'admin', 'http://localhost:3000', ?, ?, ?, ?)`
          )
          .run(readerAuthId, now, now, now + 10000, now + 20000);
      },
      /Session role mismatch/i,
      'Prevent reader_device from creating an admin session'
    );
    console.log('3c. ✓ Trigger prevents reader_device from creating an admin session');

    // 3d. Enforce article visibility / unlisted_token / featured constraints
    const now = Date.now();
    assertThrows(
      () => {
        writeDb
          .prepare(
            `INSERT INTO articles (
              id, title, status, visibility, unlisted_token, content_updated_at, created_at, updated_at
            ) VALUES (?, 'Unlisted Without Token', 'draft', 'unlisted', NULL, ?, ?, ?)`
          )
          .run(createUlid(), now, now, now);
      },
      /CHECK constraint failed/i,
      'Unlisted article must have unlisted_token'
    );

    assertThrows(
      () => {
        writeDb
          .prepare(
            `INSERT INTO articles (
              id, title, status, visibility, is_featured, content_updated_at, created_at, updated_at
            ) VALUES (?, 'Featured Private', 'draft', 'private', 1, ?, ?, ?)`
          )
          .run(createUlid(), now, now, now);
      },
      /CHECK constraint failed/i,
      'Private article cannot be featured'
    );
    console.log('3d. ✓ Article visibility, unlisted_token, and featured CHECK constraints verified');

    // 3e. Verify FTS5 contentless insert, MATCH query, and contentless_delete = 1
    writeDb
      .prepare(
        `INSERT INTO articles_fts (rowid, title, excerpt, tags, category, body)
         VALUES (999999, 'اختبار البحث العربي sqlite', 'ملخص', 'sqlite', 'تقنية', 'محتوى تجريبي')`
      )
      .run();

    const matchBefore = writeDb
      .prepare(
        "SELECT rowid FROM articles_fts WHERE articles_fts MATCH 'sqlite' AND rowid = 999999"
      )
      .get() as { rowid: number } | undefined;
    assert.equal(matchBefore?.rowid, 999999, 'FTS5 must match inserted row');

    writeDb.prepare('DELETE FROM articles_fts WHERE rowid = 999999').run();
    const matchAfter = writeDb
      .prepare(
        "SELECT rowid FROM articles_fts WHERE articles_fts MATCH 'sqlite' AND rowid = 999999"
      )
      .get();
    assert.equal(
      matchAfter,
      undefined,
      'FTS5 contentless_delete=1 must remove deleted row from index'
    );
    console.log('3e. ✓ FTS5 contentless_delete=1 insert, query, and delete verified');
  } finally {
    writeDb.exec('ROLLBACK TO SAVEPOINT m1_verify_test');
    writeDb.exec('RELEASE SAVEPOINT m1_verify_test');
  }

  // 4. Verify Date & Numeral Formatting (Western numerals 0-9 + "24 Nov 2026")
  const sampleDate = Date.UTC(2026, 10, 24);
  const enDate = formatAppDate(sampleDate, 'en');
  const arDate = formatAppDate(sampleDate, 'ar');
  const arNum = formatAppNumber(2026, 'ar');

  assert.equal(enDate, '24 Nov 2026', `Expected "24 Nov 2026", got "${enDate}"`);
  assert.match(arDate, /24/, `Arabic date must use Western digits: "${arDate}"`);
  assert.match(arDate, /2026/, `Arabic date must use Western year: "${arDate}"`);
  assert.doesNotMatch(
    arNum,
    /[٠-٩]/,
    `Arabic formatted numbers must use Western digits 0-9: "${arNum}"`
  );
  console.log(`4. ✓ Date & numeral formatting verified (EN: "${enDate}", AR: "${arDate}")`);

  closeDatabases();
  console.log('=== All M1 Verification Checks Passed ===');
}

main();
