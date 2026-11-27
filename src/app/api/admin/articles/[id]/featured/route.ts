import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { setFeatured } from '@/lib/services/favorites';

export const dynamic = 'force-dynamic';

/** PUT /api/admin/articles/:id/featured  body: { featured: boolean } */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);

  try {
    const { id } = await params;
    const ctx = await getViewerContext();
    const body = (await request.json()) as { featured?: unknown };
    const result = setFeatured(ctx, id, body.featured as boolean);
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
