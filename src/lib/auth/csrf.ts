import { type NextRequest } from 'next/server';

export function isProxyTrusted(): boolean {
  return (
    process.env.TRUST_PROXY === 'true' ||
    process.env.TRUST_PROXY === '1' ||
    Boolean(process.env.CADDY_PROXY)
  );
}

export function getRequestOrigin(request: NextRequest): string {
  const trustProxy = isProxyTrusted();
  const rawHost =
    (trustProxy ? request.headers.get('x-forwarded-host') : null) ??
    request.headers.get('host') ??
    request.nextUrl.host ??
    'localhost:8080';
  const rawProto =
    (trustProxy ? request.headers.get('x-forwarded-proto') : null) ??
    request.nextUrl.protocol.replace(':', '') ??
    'http';

  const safeHost = rawHost.split(',')[0]?.trim().replace(/[\r\n\s]/g, '') || 'localhost:8080';
  const safeProto = rawProto.split(',')[0]?.trim().toLowerCase() === 'https' ? 'https' : 'http';
  try {
    return new URL(`${safeProto}://${safeHost}`).origin;
  } catch {
    return 'http://localhost:8080';
  }
}

export function getWebAuthnRpAndOrigin(request: NextRequest): {
  origin: string;
  expectedOrigin: string;
  rpID: string;
} {
  const origin = getRequestOrigin(request);
  const configuredOrigin = process.env.RP_ORIGIN?.trim();
  let expectedOrigin = origin;
  if (configuredOrigin) {
    try {
      expectedOrigin = new URL(configuredOrigin).origin;
    } catch {
      // ignore invalid RP_ORIGIN
    }
  }
  const rpID = process.env.RP_ID?.trim() || new URL(expectedOrigin).hostname;
  return { origin, expectedOrigin, rpID };
}

export function getAllowedOrigins(request: NextRequest): Set<string> {
  const allowed = new Set<string>();
  const currentOrigin = getRequestOrigin(request);
  allowed.add(currentOrigin);

  if (process.env.SITE_URL) {
    try {
      allowed.add(new URL(process.env.SITE_URL).origin);
    } catch {
      // ignore invalid URL
    }
  }

  if (process.env.ADMIN_ORIGIN) {
    try {
      allowed.add(new URL(process.env.ADMIN_ORIGIN).origin);
    } catch {
      // ignore invalid URL
    }
  }

  // Allow localhost / 127.0.0.1 equivalence in local development
  for (const orig of Array.from(allowed)) {
    if (orig.includes('://localhost:')) {
      allowed.add(orig.replace('://localhost:', '://127.0.0.1:'));
    } else if (orig.includes('://127.0.0.1:')) {
      allowed.add(orig.replace('://127.0.0.1:', '://localhost:'));
    }
  }

  return allowed;
}

/**
 * Checks whether the current request is on the allowed admin origin.
 * When ADMIN_ORIGIN is unset (default single-origin mode), returns true.
 * When ADMIN_ORIGIN is set (optional mTLS admin subdomain mode), only requests matching ADMIN_ORIGIN return true.
 */
export function isAdminOriginAllowed(requestOrigin: string): boolean {
  const configuredAdminOrigin = process.env.ADMIN_ORIGIN?.trim();
  if (!configuredAdminOrigin) {
    return true;
  }
  try {
    return new URL(configuredAdminOrigin).origin === new URL(requestOrigin).origin;
  } catch {
    return false;
  }
}

/**
 * Enforces CSRF protection on state-changing requests:
 * 1. Verifies the `Origin` header matches the active/configured site origins.
 * 2. Requires `Content-Type: application/json` (when requireJson is true).
 */
export function verifyCsrf(
  request: NextRequest,
  options: { requireJson?: boolean } = { requireJson: true }
): { ok: true } | { ok: false; reason: string } {
  const method = request.method.toUpperCase();
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') {
    return { ok: true };
  }

  if (options.requireJson !== false) {
    const contentType = request.headers.get('content-type') ?? '';
    if (!contentType.toLowerCase().includes('application/json')) {
      return {
        ok: false,
        reason: 'Mutations require Content-Type: application/json.',
      };
    }
  }

  const originHeader = request.headers.get('origin');
  const allowed = getAllowedOrigins(request);

  if (originHeader) {
    if (!allowed.has(originHeader)) {
      return {
        ok: false,
        reason: `Origin "${originHeader}" is not allowed.`,
      };
    }
    return { ok: true };
  }

  // Fallback for same-origin non-browser test clients: check Sec-Fetch-Site or Referer
  const secFetchSite = request.headers.get('sec-fetch-site');
  if (secFetchSite && secFetchSite !== 'same-origin' && secFetchSite !== 'none') {
    return {
      ok: false,
      reason: `Cross-site request blocked (Sec-Fetch-Site: ${secFetchSite}).`,
    };
  }

  // For multipart/form-data mutations (requireJson === false), browsers do not send a CORS preflight,
  // so require at least one positive same-origin proof header (Origin, Sec-Fetch-Site, or Referer).
  if (options.requireJson === false) {
    if (secFetchSite === 'same-origin' || secFetchSite === 'none') {
      return { ok: true };
    }
    const referer = request.headers.get('referer');
    if (referer) {
      try {
        const refOrigin = new URL(referer).origin;
        if (allowed.has(refOrigin)) {
          return { ok: true };
        }
      } catch {
        // invalid referer
      }
    }
    return {
      ok: false,
      reason:
        'Multipart mutations require a valid same-origin Origin, Sec-Fetch-Site, or Referer header.',
    };
  }

  return { ok: true };
}

export function getClientIp(request: NextRequest): string {
  if (isProxyTrusted()) {
    const xff = request.headers.get('x-forwarded-for');
    if (xff) {
      const first = xff.split(',')[0]?.trim();
      if (first) return first;
    }
    const realIp = request.headers.get('x-real-ip');
    if (realIp) return realIp.trim();
  }
  return '127.0.0.1';
}

export function getUserAgentSummary(request: NextRequest): string {
  const ua = request.headers.get('user-agent') ?? 'unknown';
  return ua.slice(0, 180);
}
