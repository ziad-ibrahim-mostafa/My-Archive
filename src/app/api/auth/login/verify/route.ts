import { NextResponse, type NextRequest } from 'next/server';
import type { AuthenticationResponseJSON } from '@simplewebauthn/server';
import {
  getClientIp,
  getUserAgentSummary,
  getWebAuthnRpAndOrigin,
  isAdminOriginAllowed,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { clearRateLimit, consumeRateLimit } from '@/lib/auth/rate-limit';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { attachSessionCookie, destroySessionByHash } from '@/lib/auth/session';
import { completeLogin } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  const ip = getClientIp(request);
  const rl = consumeRateLimit(`login:${ip}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    return jsonErrorResponse(
      'RATE_LIMITED',
      'Too many login attempts. Try again later.',
      429,
      { 'Retry-After': String(rl.retryAfterSeconds) }
    );
  }

  try {
    const body = (await request.json()) as {
      response?: AuthenticationResponseJSON;
    };
    if (!body.response) {
      return jsonErrorResponse(
        'VALIDATION',
        'Missing WebAuthn authentication response.',
        422
      );
    }

    const { origin, expectedOrigin, rpID } = getWebAuthnRpAndOrigin(request);

    const result = await completeLogin({
      response: body.response,
      purpose: 'login',
      expectedOrigin,
      expectedRPID: rpID,
      ip,
      uaSummary: getUserAgentSummary(request),
    });

    // Enforce ADMIN_ORIGIN policy: public host may only issue 'reader' sessions
    if (
      (result.role === 'admin' || result.role === 'recovery') &&
      !isAdminOriginAllowed(origin)
    ) {
      destroySessionByHash(result.session.idHash);
      return jsonErrorResponse(
        'FORBIDDEN',
        'Admin sessions can only be issued on the configured ADMIN_ORIGIN.',
        403
      );
    }

    clearRateLimit(`login:${ip}`);

    const response = NextResponse.json(
      {
        ok: true,
        role: result.role,
        deviceLabel: result.deviceLabel,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );

    attachSessionCookie(response, result.session, origin);
    return response;
  } catch (err) {
    return handleRouteError(err);
  }
}
