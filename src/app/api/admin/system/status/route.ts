import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import {
  createVerifiedBackupSnapshot,
  getSystemAndBackupStatus,
  runBackupRestoreDrill,
  runMaintenanceJob,
} from '@/lib/services/export';

export const dynamic = 'force-dynamic';

/**
 * GET /api/admin/system/status
 * Returns SQLite health, FTS consistency, media reconciliation, and backup status.
 */
export async function GET() {
  try {
    const ctx = await getViewerContext();
    const status = getSystemAndBackupStatus(ctx);
    return NextResponse.json(
      { ok: true, ...status },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

/**
 * POST /api/admin/system/status
 * Body: { action: 'backup' | 'restore_drill' | 'maintenance' }
 */
export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);

  try {
    const ctx = await getViewerContext();
    const body = (await request.json().catch(() => ({}))) as {
      action?: 'backup' | 'restore_drill' | 'maintenance';
    };
    const action = body.action ?? 'backup';

    if (action === 'maintenance') {
      const report = runMaintenanceJob(ctx);
      const status = getSystemAndBackupStatus(ctx);
      return NextResponse.json(
        { ok: true, action, report, ...status },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    if (action === 'restore_drill') {
      const drill = runBackupRestoreDrill(ctx);
      const status = getSystemAndBackupStatus(ctx);
      return NextResponse.json(
        { ok: true, action, drill, ...status },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const snap = createVerifiedBackupSnapshot(ctx);
    const status = getSystemAndBackupStatus(ctx);
    return NextResponse.json(
      { ok: true, action: 'backup', snapshot: snap, ...status },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
