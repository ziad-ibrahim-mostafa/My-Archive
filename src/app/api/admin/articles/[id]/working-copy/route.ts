import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import {
  discardWorkingCopy,
  saveWorkingCopy,
  type SaveWorkingCopyInput,
} from '@/lib/services/articles';

export const dynamic = 'force-dynamic';

export async function PUT(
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
    const body = (await request.json()) as Partial<SaveWorkingCopyInput>;

    if (typeof body.title !== 'string' || typeof body.contentMd !== 'string') {
      return jsonErrorResponse(
        'VALIDATION',
        'title and contentMd are required for saving a working copy.',
        422
      );
    }

    const updated = saveWorkingCopy(ctx, id, {
      title: body.title,
      excerpt: body.excerpt,
      contentMd: body.contentMd,
      baseVersion: body.baseVersion,
    });

    return NextResponse.json(
      { ok: true, article: updated },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function DELETE(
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
    const updated = discardWorkingCopy(ctx, id);

    return NextResponse.json(
      { ok: true, article: updated },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
