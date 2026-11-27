import { NextResponse, type NextRequest } from 'next/server';
import { verifyCsrf } from '@/lib/auth/csrf';
import {
  handleRouteError,
  jsonErrorResponse,
  requireCap,
} from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { renderMarkdown } from '@/lib/markdown/render';
import { computeContentMetrics } from '@/lib/markdown/metrics';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const ctx = await getViewerContext();
    requireCap(ctx, 'workspace');

    const body = (await request.json()) as {
      title?: string;
      excerpt?: string;
      contentMd?: string;
      unlistedToken?: string | null;
      copyLabel?: string;
    };

    const contentMd = typeof body.contentMd === 'string' ? body.contentMd : '';
    const rendered = await renderMarkdown(contentMd, {
      unlistedToken: body.unlistedToken ?? null,
      copyLabel: body.copyLabel ?? 'Copy',
    });

    const metrics = computeContentMetrics(
      body.title ?? '',
      body.excerpt ?? '',
      contentMd
    );

    return NextResponse.json(
      {
        ok: true,
        html: rendered.html,
        toc: rendered.toc,
        wordCount: metrics.wordCount,
        readingTimeMin: metrics.readingTimeMin,
        detectedLang: metrics.detectedLang,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
