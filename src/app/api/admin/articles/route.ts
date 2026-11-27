import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import {
  createArticle,
  listTrashArticles,
  listWorkspaceArticles,
  type CreateArticleInput,
} from '@/lib/services/articles';

export const dynamic = 'force-dynamic';

export async function GET(request: NextRequest) {
  try {
    const ctx = await getViewerContext();
    const url = request.nextUrl;

    if (url.searchParams.get('trash') === '1') {
      const trash = listTrashArticles(ctx);
      return NextResponse.json(
        { ok: true, articles: trash },
        { headers: { 'Cache-Control': 'private, no-store' } }
      );
    }

    const statusParam = url.searchParams.get('status');
    const visParam = url.searchParams.get('visibility');
    const catParam = url.searchParams.get('categoryId');
    const featParam = url.searchParams.get('featured');
    const wcParam = url.searchParams.get('hasWorkingCopy');
    const qParam = url.searchParams.get('q');

    const articles = listWorkspaceArticles(ctx, {
      status:
        statusParam === 'draft' || statusParam === 'published'
          ? statusParam
          : undefined,
      visibility:
        visParam === 'public' ||
        visParam === 'unlisted' ||
        visParam === 'private'
          ? visParam
          : undefined,
      categoryId: catParam || undefined,
      isFeatured:
        featParam === '1' ? true : featParam === '0' ? false : undefined,
      hasWorkingCopy: wcParam === '1' ? true : undefined,
      query: qParam || undefined,
    });

    return NextResponse.json(
      { ok: true, articles },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const ctx = await getViewerContext();
    const body = (await request.json()) as Partial<CreateArticleInput>;
    if (!body.title || typeof body.title !== 'string') {
      return jsonErrorResponse('VALIDATION', 'Article title is required.', 422);
    }

    const created = createArticle(ctx, {
      title: body.title,
      excerpt: body.excerpt,
      contentMd: body.contentMd,
      slug: body.slug,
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
      { ok: true, article: created },
      { status: 201, headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
