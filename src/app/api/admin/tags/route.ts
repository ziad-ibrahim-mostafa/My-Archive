import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import {
  handleRouteError,
  jsonErrorResponse,
  requireCap,
} from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { createTag, listAdminTagsWithCounts } from '@/lib/services/taxonomy';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const ctx = await getViewerContext();
    requireCap(ctx, 'workspace');
    const tags = listAdminTagsWithCounts(ctx);
    return NextResponse.json(
      { ok: true, tags },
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
    const body = (await request.json()) as {
      name?: string;
      slug?: string;
    };

    const tag = createTag(ctx, {
      name: body.name ?? '',
      slug: body.slug,
    });

    return NextResponse.json(
      { ok: true, tag },
      { status: 201, headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
