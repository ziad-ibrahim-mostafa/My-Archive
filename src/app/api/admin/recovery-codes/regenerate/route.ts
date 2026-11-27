import { NextResponse, type NextRequest } from 'next/server';
import {
  getClientIp,
  getUserAgentSummary,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { regenerateRecoveryCodes } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const ctx = await getViewerContext();
    const body = (await request.json()) as { newPassphrase?: string };
    const result = regenerateRecoveryCodes({
      ctx,
      newPassphrase: body.newPassphrase,
      ip: getClientIp(request),
      uaSummary: getUserAgentSummary(request),
    });

    return NextResponse.json(
      { ok: true, recoveryCodes: result.recoveryCodes },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
