import { NextResponse, type NextRequest } from 'next/server';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import {
  getClientIp,
  getUserAgentSummary,
  getWebAuthnRpAndOrigin,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { getViewerContext } from '@/lib/auth/session';
import { completeStepUp } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const ctx = await getViewerContext();
    const body = (await request.json()) as {
      response?: AuthenticationResponseJSON;
    };

    if (!body.response) {
      return jsonErrorResponse(
        'VALIDATION',
        'Missing WebAuthn step-up response.',
        422
      );
    }

    const { expectedOrigin, rpID } = getWebAuthnRpAndOrigin(request);
    const result = await completeStepUp({
      ctx,
      response: body.response,
      expectedOrigin,
      expectedRPID: rpID,
      ip: getClientIp(request),
      uaSummary: getUserAgentSummary(request),
    });

    return NextResponse.json(
      { ok: true, stepUpAt: result.stepUpAt },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
