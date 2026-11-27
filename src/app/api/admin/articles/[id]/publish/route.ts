import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { publishArticle } from '@/lib/services/articles';

export const dynamic = 'force-dynamic';

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const { id } = await context.params;
    const ctx = await getViewerContext();
    const body = (await request.json()) as {
      expectedVersion?: number;
      forceOverwriteConflict?: boolean;
    };

    const published = publishArticle(ctx, id, {
      expectedVersion: body.expectedVersion,
      forceOverwriteConflict: body.forceOverwriteConflict,
    });

    return NextResponse.json(
      { ok: true, article: published },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
