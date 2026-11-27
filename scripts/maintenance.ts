/**
 * Nightly Maintenance & Backup CLI (`scripts/maintenance.ts`)
 *
 *   npx.cmd tsx scripts/maintenance.ts
 *   npx.cmd tsx scripts/maintenance.ts --backup-only
 *   npx.cmd tsx scripts/maintenance.ts --restore-drill
 *
 * Designed to run via host systemd timer or Docker Compose exec:
 * 1. Runs `runMaintenanceJob` (purges expired sessions/challenges/tokens, thins auto revisions,
 *    verifies FTS5 consistency, runs PRAGMA optimize + wal_checkpoint).
 * 2. Runs `createVerifiedBackupSnapshot` (`VACUUM INTO` + `PRAGMA integrity_check` + `backup-status.json`).
 * 3. If `--restore-drill` is passed, runs `runBackupRestoreDrill` (restores snapshot to clean directory
 *    and verifies integrity + foreign keys + full archive ZIP export).
 */
import { closeDatabases, runMigrations } from '../src/lib/db';
import type { ViewerContext } from '../src/lib/auth/session';
import {
  createVerifiedBackupSnapshot,
  runBackupRestoreDrill,
  runMaintenanceJob,
} from '../src/lib/services/export';

const cliAdminCtx: ViewerContext = {
  role: 'admin',
  isStepUpFresh: true,
  origin: 'http://localhost:8080',
};

function main() {
  runMigrations();
  const args = process.argv.slice(2);

  if (!args.includes('--backup-only')) {
    const maint = runMaintenanceJob(cliAdminCtx);
    console.log('[Maintenance]', JSON.stringify(maint));
  }

  if (args.includes('--restore-drill')) {
    const drill = runBackupRestoreDrill(cliAdminCtx);
    console.log('[Backup + Restore Drill]', JSON.stringify(drill));
  } else {
    const snap = createVerifiedBackupSnapshot(cliAdminCtx);
    console.log('[Backup Snapshot]', JSON.stringify(snap));
  }
}

try {
  main();
} finally {
  closeDatabases();
}
