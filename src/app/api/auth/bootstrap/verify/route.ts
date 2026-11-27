import { NextResponse, type NextRequest } from 'next/server';
import type { RegistrationResponseJSON } from '@simplewebauthn/server';
import {
  getClientIp,
  getUserAgentSummary,
  getWebAuthnRpAndOrigin,
  isAdminOriginAllowed,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { clearRateLimit, consumeRateLimit } from '@/lib/auth/rate-limit';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { attachSessionCookie } from '@/lib/auth/session';
import { completeBootstrapRegistration } from '@/lib/services/devices';

export const dynamic = 'force-dynamic';

export async function POST(request: NextRequest) {
  const csrf = verifyCsrf(request);
  if (!csrf.ok) {
    return jsonErrorResponse('FORBIDDEN', csrf.reason, 403);
  }

  const { origin, expectedOrigin, rpID } = getWebAuthnRpAndOrigin(request);
  if (!isAdminOriginAllowed(origin)) {
    return jsonErrorResponse('NOT_FOUND', 'Not found.', 404);
  }

  const ip = getClientIp(request);
  const rl = consumeRateLimit(`bootstrap:${ip}`, 5, 15 * 60 * 1000);
  if (!rl.allowed) {
    return jsonErrorResponse(
      'RATE_LIMITED',
      'Too many bootstrap attempts. Try again later.',
      429,
      { 'Retry-After': String(rl.retryAfterSeconds) }
    );
  }

  try {
    const body = (await request.json()) as {
      bootstrapSecret?: string;
      recoveryPassphrase?: string;
      response?: RegistrationResponseJSON;
    };

    if (!body.response) {
      return jsonErrorResponse(
        'VALIDATION',
        'Missing WebAuthn registration response.',
        422
      );
    }

    const result = await completeBootstrapRegistration({
      bootstrapSecret: body.bootstrapSecret ?? '',
      recoveryPassphrase: body.recoveryPassphrase ?? '',
      response: body.response,
      expectedOrigin,
      expectedRPID: rpID,
      ip,
      uaSummary: getUserAgentSummary(request),
    });

    clearRateLimit(`bootstrap:${ip}`);

    const response = NextResponse.json(
      {
        ok: true,
        authenticatorId: result.authenticatorId,
        recoveryCodes: result.recoveryCodes,
        diagnostics: result.diagnostics,
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );

    attachSessionCookie(response, result.session, origin);
    return response;
  } catch (err) {
    return handleRouteError(err);
  }
}
