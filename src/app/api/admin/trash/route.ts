import { NextRequest, NextResponse } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { emptyTrashArticles } from '@/lib/services/articles';

export const dynamic = 'force-dynamic';

/**
 * DELETE /api/admin/trash
 * Admin + fresh 5-minute Windows Hello step-up required.
 * Permanently deletes all soft-deleted (trashed) articles and logs an `empty_trash` security event.
 */
export async function DELETE(req: NextRequest) {
  const csrf = verifyCsrf(req);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const ctx = await getViewerContext();
    const result = emptyTrashArticles(ctx);
    return NextResponse.json(
      {
        ok: true,
        deletedCount: result.deletedCount,
        deletedIds: result.deletedIds,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
