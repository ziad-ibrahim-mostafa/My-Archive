import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import {
  getAdminArticleById,
  permanentlyDeleteArticle,
  updateArticle,
  type UpdateArticleInput,
} from '@/lib/services/articles';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const ctx = await getViewerContext();
    const article = getAdminArticleById(ctx, id);
    return NextResponse.json(
      { ok: true, article },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function PATCH(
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
    const body = (await request.json()) as Partial<UpdateArticleInput>;

    if (typeof body.expectedVersion !== 'number') {
      return jsonErrorResponse(
        'VALIDATION',
        'expectedVersion (number) is required for concurrency protection.',
        422
      );
    }

    const updated = updateArticle(ctx, id, {
      expectedVersion: body.expectedVersion,
      title: body.title,
      excerpt: body.excerpt,
      contentMd: body.contentMd,
      slug: body.slug,
      confirmSlugChange: body.confirmSlugChange,
      lang: body.lang,
      dir: body.dir,
      categoryId: body.categoryId,
      tags: body.tags,
      attachmentMediaIds: body.attachmentMediaIds,
      visibility: body.visibility,
      isFeatured: body.isFeatured,
      publishedAt: body.publishedAt,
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
    permanentlyDeleteArticle(ctx, id);
    return NextResponse.json(
      { ok: true, deletedId: id },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
