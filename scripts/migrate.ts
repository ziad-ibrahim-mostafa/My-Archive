import fs from 'node:fs';
import path from 'node:path';
import {
  getDatabasePath,
  getWriteDb,
  runMigrations,
  verifyDatabaseSetup,
  closeDatabases,
} from '../src/lib/db';

async function main() {
  const dbPath = getDatabasePath();
  console.log(`[migrate] Target database: ${dbPath}`);

  // If the database file already exists and is non-empty, take a pre-migration hot backup
  if (fs.existsSync(dbPath) && fs.statSync(dbPath).size > 0) {
    const tmpDir = path.resolve(
      process.cwd(),
      process.env.TMP_DIR ?? './data/tmp'
    );
    fs.mkdirSync(tmpDir, { recursive: true });
    const backupFile = path.join(
      tmpDir,
      `pre-migrate-${new Date().toISOString().replace(/[:.]/g, '-')}.db`
    );
    const { sqlite } = getWriteDb();
    await sqlite.backup(backupFile);
    console.log(`[migrate] Created pre-migration backup: ${backupFile}`);
  }

  const newlyApplied = runMigrations();
  if (newlyApplied.length === 0) {
    console.log('[migrate] No new migrations to apply (already up to date).');
  } else {
    console.log(`[migrate] Applied migrations: ${newlyApplied.join(', ')}`);
  }

  const report = verifyDatabaseSetup();
  console.log('[migrate] Verification summary:', JSON.stringify(report, null, 2));

  closeDatabases();

  if (!report.ok) {
    console.error('[migrate] Database verification failed!');
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('[migrate] Fatal error:', err);
  process.exit(1);
});
