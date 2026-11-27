import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { removeFavorite, setFavorite } from '@/lib/services/favorites';

export const dynamic = 'force-dynamic';

const HEADERS = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

/** PUT /api/favorites/:articleId  body: { note?: string } — admin only (reader 403, anonymous 404). */
export async function PUT(
  request: NextRequest,
  { params }: { params: Promise<{ articleId: string }> }
) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);

  try {
    const { articleId } = await params;
    const ctx = await getViewerContext();
    let body: { note?: string } = {};
    try {
      body = (await request.json()) as { note?: string };
    } catch {
      body = {};
    }
    const result = setFavorite(ctx, articleId, { note: body.note });
    return NextResponse.json({ ok: true, ...result }, { headers: HEADERS });
  } catch (err) {
    return handleRouteError(err);
  }
}

/** DELETE /api/favorites/:articleId — admin only. */
export async function DELETE(
  request: NextRequest,
  { params }: { params: Promise<{ articleId: string }> }
) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);

  try {
    const { articleId } = await params;
    const ctx = await getViewerContext();
    const result = removeFavorite(ctx, articleId);
    return NextResponse.json({ ok: true, ...result }, { headers: HEADERS });
  } catch (err) {
    return handleRouteError(err);
  }
}
