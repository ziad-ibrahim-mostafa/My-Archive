import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { mergeTag } from '@/lib/services/taxonomy';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const { id } = await params;
    const ctx = await getViewerContext();
    const body = (await request.json()) as { targetTagId?: string };

    if (!body.targetTagId || !body.targetTagId.trim()) {
      return jsonErrorResponse('VALIDATION', 'targetTagId is required.', 422);
    }

    const result = mergeTag(ctx, id, body.targetTagId.trim());
    return NextResponse.json(
      { ok: true, ...result },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
