import { NextResponse, type NextRequest } from 'next/server';
import {
  getClientIp,
  getWebAuthnRpAndOrigin,
  verifyCsrf,
} from '@/lib/auth/csrf';
import { consumeRateLimit } from '@/lib/auth/rate-limit';
import { handleRouteError, jsonErrorResponse } from '@/lib/auth/guards';
import { startLogin } from '@/lib/services/devices';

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
    const { rpID } = getWebAuthnRpAndOrigin(request);
    const options = await startLogin(rpID, 'login');

    return NextResponse.json(
      { ok: true, options },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err) {
    return handleRouteError(err);
  }
}
