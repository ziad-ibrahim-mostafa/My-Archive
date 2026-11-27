import { NextResponse, type NextRequest } from 'next/server';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  getClientIp,
  getUserAgentSummary,
  getWebAuthnRpAndOrigin,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { attachSessionCookie, getViewerContext } from '@/lib/auth/session';
import { completeTokenEnrollment } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  try {
    const body = (await request.json()) as {
      token?: string;
      response?: RegistrationResponseJSON;
      revokeAllReaders?: boolean;
    };

    if (!body.token || !body.response) {
      return jsonErrorResponse(
        'VALIDATION',
        'Missing enrollment token or WebAuthn response.',
        422
      );
    }

    const ctx = await getViewerContext();
    const { origin, expectedOrigin, rpID } = getWebAuthnRpAndOrigin(request);

    const result = await completeTokenEnrollment({
      rawToken: body.token,
      response: body.response,
      revokeAllReaders: body.revokeAllReaders,
      callerSessionIdHash: ctx.sessionIdHash,
      expectedOrigin,
      expectedRPID: rpID,
      ip: getClientIp(request),
      uaSummary: getUserAgentSummary(request),
    });

    const response = NextResponse.json(
      {
        ok: true,
        authenticatorId: result.authenticatorId,
        role: result.role,
        diagnostics: result.diagnostics,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );

    if (result.session) {
      attachSessionCookie(response, result.session, origin);
    }

    return response;
  } catch (err) {
    return handleRouteError(err);
  }
}
