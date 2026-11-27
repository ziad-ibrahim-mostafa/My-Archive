import assert from 'node:assert/strict';
import {
  getWriteDb,
  getReadDb,
  runMigrations,
  closeDatabases,
} from '../src/lib/db';

const mode = process.argv[2] ?? 'write';
const markerKey = 'm1_persistence_marker';
const expectedValue = process.argv[3] ?? 'persisted-across-restart-2026';

function main() {
  runMigrations();

  if (mode === 'write') {
    const { sqlite } = getWriteDb();
    sqlite
      .prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)')
      .run(markerKey, expectedValue);
    closeDatabases();
    console.log(`[persistence:write] Wrote ${markerKey}=${expectedValue}`);
    return;
  }

  if (mode === 'verify') {
    const { sqlite } = getReadDb();
    const row = sqlite
      .prepare('SELECT value FROM settings WHERE key = ?')
      .get(markerKey) as { value: string } | undefined;

    assert.equal(
      row?.value,
      expectedValue,
      `Expected ${markerKey}="${expectedValue}", got "${row?.value}"`
    );
    closeDatabases();

    // Clean up marker after verification
    const { sqlite: writeSqlite } = getWriteDb();
    writeSqlite
      .prepare('DELETE FROM settings WHERE key = ?')
      .run(markerKey);
    closeDatabases();

    console.log(
      `[persistence:verify] ✓ Verified ${markerKey}="${expectedValue}" persisted across process/container restart and cleaned up.`
    );
    return;
  }
}

main();
