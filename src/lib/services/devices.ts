import crypto from 'node:crypto';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
  type AuthenticatorTransportFuture,
  type RegistrationResponseJSON,
  type AuthenticationResponseJSON,
} from '@simplewebauthn/server';
import { getWriteDb, runMigrations } from '@/lib/db';
import { createUlid } from '@/lib/ulid';
import {
  generateRandomToken,
  generateRecoveryCodes,
  hashSecret,
  normalizeRecoveryCode,
  sha256Hex,
  verifySecret,
} from '@/lib/auth/crypto';
import {
  createSession,
  markSessionStepUp,
  type CreatedSession,
  type ViewerContext,
} from '@/lib/auth/session';
import { AuthorizationError, requireCap } from '@/lib/auth/guards';

const CHALLENGE_TTL_MS = 5 * 60 * 1000; // 5 minutes
const ENROLLMENT_TOKEN_TTL_MS = 10 * 60 * 1000; // 10 minutes
const RP_NAME = 'أرشيفي | My Archive';

/**
 * Extracts the exact base64url challenge signed inside a WebAuthn `clientDataJSON` payload
 * and atomically consumes (SELECT + DELETE in one transaction) that exact row from `webauthn_challenges`.
 * This prevents concurrent login/step-up requests from overwriting or invalidating an in-flight prompt
 * and guarantees single-use replay protection.
 */
export function extractChallengeFromClientData(
  response: RegistrationResponseJSON | AuthenticationResponseJSON
): string | null {
  try {
    const rawB64 = response?.response?.clientDataJSON;
    if (!rawB64 || typeof rawB64 !== 'string') return null;
    const decoded = Buffer.from(rawB64, 'base64url').toString('utf8');
    const parsed = JSON.parse(decoded) as { challenge?: unknown };
    return typeof parsed.challenge === 'string' && parsed.challenge.length > 0
      ? parsed.challenge
      : null;
  } catch {
    return null;
  }
}

export function consumeWebAuthnChallenge(
  purpose: 'register' | 'login' | 'step_up' | 'recover',
  response: RegistrationResponseJSON | AuthenticationResponseJSON,
  now = Date.now()
): { challenge: string; context: string | null } | undefined {
  const { sqlite } = getWriteDb();
  const extracted = extractChallengeFromClientData(response);

  const tx = sqlite.transaction(() => {
    let row: { challenge: string; context: string | null } | undefined;

    if (extracted) {
      row = sqlite
        .prepare(
          `SELECT challenge, context FROM webauthn_challenges
           WHERE challenge = ? AND purpose = ? AND expires_at > ?`
        )
        .get(extracted, purpose, now) as
        | { challenge: string; context: string | null }
        | undefined;
    } else {
      row = sqlite
        .prepare(
          `SELECT challenge, context FROM webauthn_challenges
           WHERE purpose = ? AND expires_at > ?
           ORDER BY expires_at DESC LIMIT 1`
        )
        .get(purpose, now) as
        | { challenge: string; context: string | null }
        | undefined;
    }

    if (row) {
      sqlite
        .prepare('DELETE FROM webauthn_challenges WHERE challenge = ?')
        .run(row.challenge);
    }
    return row;
  });

  return tx();
}

function ensureOwnerUser(): Buffer {
  runMigrations();
  const { sqlite } = getWriteDb();
  const existing = sqlite
    .prepare('SELECT id, webauthn_user_id FROM users WHERE id = 1')
    .get() as { id: number; webauthn_user_id: Buffer } | undefined;

  if (existing) {
    return existing.webauthn_user_id;
  }

  const webauthnUserId = crypto.randomBytes(32);
  sqlite
    .prepare(
      'INSERT INTO users (id, webauthn_user_id, created_at) VALUES (1, ?, ?)'
    )
    .run(webauthnUserId, Date.now());
  return webauthnUserId;
}

export function isBootstrapNeeded(): boolean {
  runMigrations();
  const { sqlite } = getWriteDb();
  const row = sqlite
    .prepare(
      "SELECT COUNT(*) AS count FROM authenticators WHERE role = 'admin_device' AND revoked_at IS NULL"
    )
    .get() as { count: number };
  return row.count === 0;
}

const DEV_BOOTSTRAP_PLACEHOLDER = 'dev-bootstrap-secret-change-me';

export function verifyBootstrapSecret(providedSecret: string): boolean {
  const envSecret = process.env.BOOTSTRAP_SECRET?.trim();
  const isProd = process.env.NODE_ENV === 'production';

  if (isProd && (!envSecret || envSecret === DEV_BOOTSTRAP_PLACEHOLDER)) {
    return false;
  }

  const configured = envSecret || DEV_BOOTSTRAP_PLACEHOLDER;
  if (!providedSecret || !configured) return false;
  const a = Buffer.from(providedSecret, 'utf8');
  const b = Buffer.from(configured, 'utf8');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * 1. Bootstrap First Admin Device
 */
export async function startBootstrapRegistration(input: {
  bootstrapSecret: string;
  label: string;
  rpID: string;
}) {
  if (!isBootstrapNeeded()) {
    throw new Error('Bootstrap is disabled because an admin device is already enrolled.');
  }
  if (!verifyBootstrapSecret(input.bootstrapSecret)) {
    throw new AuthorizationError(403, 'FORBIDDEN', 'Invalid BOOTSTRAP_SECRET.');
  }

  const userIdBuf = ensureOwnerUser();
  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID: input.rpID,
    userName: 'archive-owner',
    userDisplayName: 'Archive Owner',
    userID: new Uint8Array(userIdBuf),
    attestationType: 'direct',
    authenticatorSelection: {
      authenticatorAttachment: 'platform',
      residentKey: 'required',
      userVerification: 'required',
    },
  });

  const { sqlite } = getWriteDb();
  sqlite
    .prepare(
      `INSERT INTO webauthn_challenges (challenge, purpose, context, expires_at)
       VALUES (?, 'register', ?, ?)`
    )
    .run(
      options.challenge,
      JSON.stringify({
        flow: 'bootstrap',
        label: input.label.trim() || 'Primary Windows PC',
      }),
      Date.now() + CHALLENGE_TTL_MS
    );

  return options;
}

export async function completeBootstrapRegistration(input: {
  bootstrapSecret: string;
  recoveryPassphrase: string;
  response: RegistrationResponseJSON;
  expectedOrigin: string;
  expectedRPID: string;
  ip: string;
  uaSummary: string;
}): Promise<{
  session: CreatedSession;
  authenticatorId: string;
  recoveryCodes: string[];
  diagnostics: Record<string, unknown>;
}> {
  if (!isBootstrapNeeded()) {
    throw new Error('Bootstrap is already complete.');
  }
  if (!verifyBootstrapSecret(input.bootstrapSecret)) {
    throw new AuthorizationError(403, 'FORBIDDEN', 'Invalid BOOTSTRAP_SECRET.');
  }
  if (input.recoveryPassphrase.trim().length < 10) {
    throw new Error('Recovery passphrase must be at least 10 characters.');
  }

  const { sqlite } = getWriteDb();
  const now = Date.now();
  const challengeRow = consumeWebAuthnChallenge('register', input.response, now);

  if (!challengeRow || !challengeRow.context) {
    throw new Error('Registration challenge expired or not found.');
  }

  const ctx = JSON.parse(challengeRow.context) as {
    flow: string;
    label: string;
  };
  if (ctx.flow !== 'bootstrap') {
    throw new Error('Challenge purpose mismatch.');
  }

  const verification = await verifyRegistrationResponse({
    response: input.response,
    expectedChallenge: challengeRow.challenge,
    expectedOrigin: input.expectedOrigin,
    expectedRPID: input.expectedRPID,
    requireUserVerification: true,
  });

  if (!verification.verified || !verification.registrationInfo) {
    throw new Error('WebAuthn registration verification failed.');
  }

  const info = verification.registrationInfo;
  const backupEligible = info.credentialDeviceType === 'multiDevice' ? 1 : 0;
  const backupState = info.credentialBackedUp ? 1 : 0;
  const transports = input.response.response.transports ?? [];

  if (backupEligible === 1) {
    throw new Error(
      'Rejected: Credential reports BE=1 (synced / multiDevice passkey). Primary admin_device requires a device-bound (BE=0) credential such as Windows Hello.'
    );
  }

  const passphraseHash = hashSecret(input.recoveryPassphrase);
  const rawRecoveryCodes = generateRecoveryCodes(10);
  const hashedCodes = rawRecoveryCodes.map((c) => ({
    id: createUlid(),
    hash: hashSecret(normalizeRecoveryCode(c)),
  }));

  const authenticatorId = createUlid();

  const tx = sqlite.transaction(() => {
    sqlite
      .prepare('UPDATE users SET recovery_passphrase_hash = ? WHERE id = 1')
      .run(passphraseHash);

    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter, transports,
          aaguid, backup_eligible, backup_state, attestation_fmt,
          role, label, created_at, last_used_at
        ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, 'admin_device', ?, ?, ?)`
      )
      .run(
        authenticatorId,
        info.credential.id,
        Buffer.from(info.credential.publicKey),
        info.credential.counter,
        JSON.stringify(transports),
        info.aaguid,
        backupEligible,
        backupState,
        info.fmt,
        ctx.label,
        now,
        now
      );

    sqlite.prepare('DELETE FROM recovery_codes').run();
    const insertCode = sqlite.prepare(
      'INSERT INTO recovery_codes (id, code_hash, created_at) VALUES (?, ?, ?)'
    );
    for (const item of hashedCodes) {
      insertCode.run(item.id, item.hash, now);
    }

    sqlite
      .prepare(
        `INSERT INTO security_events (type, authenticator_id, ip, ua_summary, detail, created_at)
         VALUES ('enroll', ?, ?, ?, ?, ?)`
      )
      .run(
        authenticatorId,
        input.ip,
        input.uaSummary,
        JSON.stringify({
          flow: 'bootstrap',
          role: 'admin_device',
          label: ctx.label,
          backupEligible,
          backupState,
          attestationFmt: info.fmt,
          aaguid: info.aaguid,
        }),
        now
      );
  });
  tx();

  const session = createSession({
    role: 'admin',
    authenticatorId,
    origin: input.expectedOrigin,
    uaSummary: input.uaSummary,
    withInitialStepUp: true,
    now,
  });

  return {
    session,
    authenticatorId,
    recoveryCodes: rawRecoveryCodes,
    diagnostics: {
      backupEligible,
      backupState,
      attestationFmt: info.fmt,
      aaguid: info.aaguid,
    },
  };
}

/**
 * 2. WebAuthn Login (Admin, Reader, or Recovery Key)
 */
export async function startLogin(
  rpID: string,
  purpose: 'login' | 'recover' = 'login'
) {
  ensureOwnerUser();
  const { sqlite } = getWriteDb();

  const roleFilter =
    purpose === 'recover'
      ? "role = 'recovery_key'"
      : "role IN ('admin_device', 'reader_device')";

  const creds = sqlite
    .prepare(
      `SELECT credential_id, transports FROM authenticators
       WHERE revoked_at IS NULL AND ${roleFilter}`
    )
    .all() as { credential_id: string; transports: string | null }[];

  if (creds.length === 0) {
    throw new AuthorizationError(
      404,
      'NOT_FOUND',
      purpose === 'recover'
        ? 'No FIDO2 recovery security keys are enrolled.'
        : 'No enrolled devices found. Please run initial bootstrap at /auth/bootstrap first.'
    );
  }

  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'required',
    allowCredentials: creds.map((c) => ({
      id: c.credential_id,
      transports: c.transports
        ? (JSON.parse(c.transports) as AuthenticatorTransportFuture[])
        : undefined,
    })),
  });

  sqlite
    .prepare(
      `INSERT INTO webauthn_challenges (challenge, purpose, expires_at)
       VALUES (?, ?, ?)`
    )
    .run(options.challenge, purpose, Date.now() + CHALLENGE_TTL_MS);

  return options;
}

export async function completeLogin(input: {
  response: AuthenticationResponseJSON;
  purpose?: 'login' | 'recover';
  expectedOrigin: string;
  expectedRPID: string;
  ip: string;
  uaSummary: string;
}): Promise<{
  session: CreatedSession;
  role: 'admin' | 'reader' | 'recovery';
  deviceLabel: string;
}> {
  const { sqlite } = getWriteDb();
  const now = Date.now();
  const purpose = input.purpose ?? 'login';

  const challengeRow = consumeWebAuthnChallenge(purpose, input.response, now);

  if (!challengeRow) {
    throw new Error('Authentication challenge expired or not found.');
  }

  const credRow = sqlite
    .prepare(
      `SELECT id, credential_id, public_key, counter, role, label, backup_eligible
       FROM authenticators
       WHERE credential_id = ? AND revoked_at IS NULL`
    )
    .get(input.response.id) as
    | {
        id: string;
        credential_id: string;
        public_key: Buffer;
        counter: number;
        role: 'admin_device' | 'reader_device' | 'recovery_key';
        label: string;
        backup_eligible: number;
      }
    | undefined;

  if (!credRow) {
    sqlite
      .prepare(
        `INSERT INTO security_events (type, ip, ua_summary, detail, created_at)
         VALUES ('login_failed', ?, ?, ?, ?)`
      )
      .run(
        input.ip,
        input.uaSummary,
        JSON.stringify({ reason: 'credential_not_found_or_revoked' }),
        now
      );
    throw new AuthorizationError(
      403,
      'FORBIDDEN',
      'Credential not found or has been revoked.'
    );
  }

  const verification = await verifyAuthenticationResponse({
    response: input.response,
    expectedChallenge: challengeRow.challenge,
    expectedOrigin: input.expectedOrigin,
    expectedRPID: input.expectedRPID,
    requireUserVerification: true,
    credential: {
      id: credRow.credential_id,
      publicKey: new Uint8Array(credRow.public_key),
      counter: credRow.counter,
    },
  });

  if (!verification.verified) {
    sqlite
      .prepare(
        `INSERT INTO security_events (type, authenticator_id, ip, ua_summary, detail, created_at)
         VALUES ('login_failed', ?, ?, ?, ?, ?)`
      )
      .run(
        credRow.id,
        input.ip,
        input.uaSummary,
        JSON.stringify({ reason: 'invalid_signature' }),
        now
      );
    throw new AuthorizationError(403, 'FORBIDDEN', 'Invalid WebAuthn assertion.');
  }

  const info = verification.authenticationInfo;
  const runtimeBE = info.credentialDeviceType === 'multiDevice' ? 1 : 0;

  // Phase 2 v2 §3.2 point 4: Reject admin assertion if BE ever reads 1
  if (credRow.role === 'admin_device' && runtimeBE === 1) {
    sqlite
      .prepare(
        `INSERT INTO security_events (type, authenticator_id, ip, ua_summary, detail, created_at)
         VALUES ('login_failed', ?, ?, ?, ?, ?)`
      )
      .run(
        credRow.id,
        input.ip,
        input.uaSummary,
        JSON.stringify({ reason: 'tamper_be_flag_on_admin_device' }),
        now
      );
    throw new AuthorizationError(
      403,
      'FORBIDDEN',
      'Tamper detected: admin_device assertion reported BE=1.'
    );
  }

  sqlite
    .prepare(
      'UPDATE authenticators SET counter = ?, last_used_at = ? WHERE id = ?'
    )
    .run(info.newCounter, now, credRow.id);

  const sessionRole: 'admin' | 'reader' | 'recovery' =
    credRow.role === 'admin_device'
      ? 'admin'
      : credRow.role === 'reader_device'
        ? 'reader'
        : 'recovery';

  const eventType = sessionRole === 'recovery' ? 'recovery_used' : 'login';
  sqlite
    .prepare(
      `INSERT INTO security_events (type, authenticator_id, ip, ua_summary, detail, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`
    )
    .run(
      eventType,
      credRow.id,
      input.ip,
      input.uaSummary,
      JSON.stringify({
        role: sessionRole,
        label: credRow.label,
      }),
      now
    );

  const session = createSession({
    role: sessionRole,
    authenticatorId: credRow.id,
    origin: input.expectedOrigin,
    recoveryMethod: sessionRole === 'recovery' ? 'key' : null,
    uaSummary: input.uaSummary,
    withInitialStepUp: sessionRole === 'admin',
    now,
  });

  return {
    session,
    role: sessionRole,
    deviceLabel: credRow.label,
  };
}

/**
 * 3. Step-Up Authentication (5-minute window for sensitive admin actions)
 */
export async function startStepUp(ctx: ViewerContext, rpID: string) {
  requireCap(ctx, 'workspace');
  if (!ctx.authenticatorId || !ctx.sessionIdHash) {
    throw new AuthorizationError(403, 'FORBIDDEN', 'Active admin session required.');
  }

  const { sqlite } = getWriteDb();
  const cred = sqlite
    .prepare(
      `SELECT credential_id, transports FROM authenticators
       WHERE id = ? AND role = 'admin_device' AND revoked_at IS NULL`
    )
    .get(ctx.authenticatorId) as
    | { credential_id: string; transports: string | null }
    | undefined;

  if (!cred) {
    throw new AuthorizationError(403, 'FORBIDDEN', 'Admin authenticator not found.');
  }

  const options = await generateAuthenticationOptions({
    rpID,
    userVerification: 'required',
    allowCredentials: [
      {
        id: cred.credential_id,
        transports: cred.transports
          ? (JSON.parse(cred.transports) as AuthenticatorTransportFuture[])
          : undefined,
      },
    ],
  });

  sqlite
    .prepare(
      `INSERT INTO webauthn_challenges (challenge, purpose, context, expires_at)
       VALUES (?, 'step_up', ?, ?)`
    )
    .run(
      options.challenge,
      JSON.stringify({ sessionIdHash: ctx.sessionIdHash }),
      Date.now() + CHALLENGE_TTL_MS
    );

  return options;
}

export async function completeStepUp(input: {
  ctx: ViewerContext;
  response: AuthenticationResponseJSON;
  expectedOrigin: string;
  expectedRPID: string;
  ip: string;
  uaSummary: string;
}): Promise<{ stepUpAt: number }> {
  requireCap(input.ctx, 'workspace');
  if (!input.ctx.authenticatorId || !input.ctx.sessionIdHash) {
    throw new AuthorizationError(403, 'FORBIDDEN', 'Active admin session required.');
  }

  const { sqlite } = getWriteDb();
  const now = Date.now();

  const challengeRow = consumeWebAuthnChallenge('step_up', input.response, now);

  if (!challengeRow || !challengeRow.context) {
    throw new Error('Step-up challenge expired or not found.');
  }

  let parsedStepUpCtx: { sessionIdHash?: string } = {};
  try {
    parsedStepUpCtx = JSON.parse(challengeRow.context) as {
      sessionIdHash?: string;
    };
  } catch {
    throw new AuthorizationError(403, 'FORBIDDEN', 'Invalid step-up challenge context.');
  }

  if (parsedStepUpCtx.sessionIdHash !== input.ctx.sessionIdHash) {
    throw new AuthorizationError(
      403,
      'FORBIDDEN',
      'Step-up challenge does not belong to the active admin session.'
    );
  }

  const credRow = sqlite
    .prepare(
      `SELECT id, credential_id, public_key, counter, label
       FROM authenticators
       WHERE id = ? AND role = 'admin_device' AND revoked_at IS NULL`
    )
    .get(input.ctx.authenticatorId) as
    | {
        id: string;
        credential_id: string;
        public_key: Buffer;
        counter: number;
        label: string;
      }
    | undefined;

  if (!credRow || credRow.credential_id !== input.response.id) {
    throw new AuthorizationError(
      403,
      'FORBIDDEN',
      'Step-up must be signed by the active admin device.'
    );
  }

  const verification = await verifyAuthenticationResponse({
    response: input.response,
    expectedChallenge: challengeRow.challenge,
    expectedOrigin: input.expectedOrigin,
    expectedRPID: input.expectedRPID,
    requireUserVerification: true,
    credential: {
      id: credRow.credential_id,
      publicKey: new Uint8Array(credRow.public_key),
      counter: credRow.counter,
    },
  });

  if (!verification.verified) {
    throw new AuthorizationError(403, 'FORBIDDEN', 'Step-up verification failed.');
  }

  const info = verification.authenticationInfo;
  if (info.credentialDeviceType === 'multiDevice') {
    throw new AuthorizationError(
      403,
      'FORBIDDEN',
      'Rejected: admin step-up reported BE=1.'
    );
  }

  sqlite
    .prepare(
      'UPDATE authenticators SET counter = ?, last_used_at = ? WHERE id = ?'
    )
    .run(info.newCounter, now, credRow.id);

  markSessionStepUp(input.ctx.sessionIdHash, now);

  sqlite
    .prepare(
      `INSERT INTO security_events (type, authenticator_id, ip, ua_summary, detail, created_at)
       VALUES ('step_up', ?, ?, ?, ?, ?)`
    )
    .run(
      credRow.id,
      input.ip,
      input.uaSummary,
      JSON.stringify({ label: credRow.label }),
      now
    );

  return { stepUpAt: now };
}

/**
 * 4. Enrollment Tokens (Add Reader, Replace Admin, or Add Recovery Key)
 */
export type EnrollmentPurpose =
  | 'add_reader'
  | 'replace_admin'
  | 'add_recovery_key';

export function createEnrollmentToken(input: {
  ctx?: ViewerContext;
  purpose: EnrollmentPurpose;
  label: string;
  createdVia: 'admin_session' | 'recovery_session' | 'cli' | 'bootstrap';
}): {
  id: string;
  rawToken: string;
  purpose: EnrollmentPurpose;
  label: string;
  expiresAt: number;
} {
  ensureOwnerUser();

  if (input.createdVia === 'admin_session') {
    if (!input.ctx) {
      throw new AuthorizationError(403, 'FORBIDDEN', 'Admin context required.');
    }
    requireCap(input.ctx, 'devices:manage', { requireStepUp: true });
  } else if (input.createdVia === 'recovery_session') {
    if (!input.ctx) {
      throw new AuthorizationError(403, 'FORBIDDEN', 'Recovery context required.');
    }
    requireCap(input.ctx, 'recovery:replace_admin');
    if (input.purpose !== 'replace_admin') {
      throw new AuthorizationError(
        403,
        'FORBIDDEN',
        'Recovery sessions can only enroll a replacement admin_device.'
      );
    }
  }

  const { sqlite } = getWriteDb();
  const now = Date.now();
  const id = createUlid();
  const rawToken = generateRandomToken(32);
  const tokenHash = sha256Hex(rawToken);
  const expiresAt = now + ENROLLMENT_TOKEN_TTL_MS;
  const cleanLabel = input.label.trim() || 'Authorized Device';

  sqlite
    .prepare(
      `INSERT INTO enrollment_tokens (
        id, token_hash, purpose, label, created_via, expires_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      id,
      tokenHash,
      input.purpose,
      cleanLabel,
      input.createdVia,
      expiresAt,
      now
    );

  return {
    id,
    rawToken,
    purpose: input.purpose,
    label: cleanLabel,
    expiresAt,
  };
}

export interface ValidatedEnrollmentToken {
  id: string;
  purpose: EnrollmentPurpose;
  label: string;
  created_via: 'admin_session' | 'recovery_session' | 'cli' | 'bootstrap';
  expires_at: number;
}

export function validateEnrollmentToken(
  rawToken: string,
  now = Date.now()
): ValidatedEnrollmentToken {
  runMigrations();
  const { sqlite } = getWriteDb();
  const tokenHash = sha256Hex(rawToken);

  const row = sqlite
    .prepare(
      `SELECT id, purpose, label, created_via, expires_at, used_at
       FROM enrollment_tokens
       WHERE token_hash = ?`
    )
    .get(tokenHash) as
    | (ValidatedEnrollmentToken & { used_at: number | null })
    | undefined;

  if (!row || row.used_at !== null || row.expires_at <= now) {
    throw new AuthorizationError(
      404,
      'NOT_FOUND',
      'Enrollment link is invalid, already used, or expired.'
    );
  }

  return row;
}

export async function startTokenEnrollment(rawToken: string, rpID: string) {
  const tokenInfo = validateEnrollmentToken(rawToken);
  const userIdBuf = ensureOwnerUser();
  const { sqlite } = getWriteDb();

  const existingCreds = sqlite
    .prepare(
      'SELECT credential_id, transports FROM authenticators WHERE revoked_at IS NULL'
    )
    .all() as { credential_id: string; transports: string | null }[];

  const isHardwareRecoveryKey = tokenInfo.purpose === 'add_recovery_key';

  const options = await generateRegistrationOptions({
    rpName: RP_NAME,
    rpID,
    userName: 'archive-owner',
    userDisplayName: `Archive Owner (${tokenInfo.label})`,
    userID: new Uint8Array(userIdBuf),
    attestationType:
      tokenInfo.purpose === 'replace_admin' ? 'direct' : 'none',
    authenticatorSelection: {
      authenticatorAttachment: isHardwareRecoveryKey
        ? 'cross-platform'
        : tokenInfo.purpose === 'replace_admin'
          ? 'platform'
          : undefined,
      residentKey: 'required',
      userVerification: 'required',
    },
    excludeCredentials: existingCreds.map((c) => ({
      id: c.credential_id,
      transports: c.transports
        ? (JSON.parse(c.transports) as AuthenticatorTransportFuture[])
        : undefined,
    })),
  });

  sqlite
    .prepare(
      `INSERT INTO webauthn_challenges (challenge, purpose, context, expires_at)
       VALUES (?, 'register', ?, ?)`
    )
    .run(
      options.challenge,
      JSON.stringify({
        flow: 'enrollment_token',
        tokenId: tokenInfo.id,
        rawTokenHash: sha256Hex(rawToken),
      }),
      Date.now() + CHALLENGE_TTL_MS
    );

  return {
    options,
    tokenInfo,
  };
}

/**
 * Completes device enrollment via a single-use enrollment token.
 * When `purpose === 'replace_admin'`, executes `replaceAdminDevice()` atomically.
 */
export async function completeTokenEnrollment(input: {
  rawToken: string;
  response: RegistrationResponseJSON;
  revokeAllReaders?: boolean;
  callerSessionIdHash?: string;
  expectedOrigin: string;
  expectedRPID: string;
  ip: string;
  uaSummary: string;
}): Promise<{
  session: CreatedSession | null;
  authenticatorId: string;
  role: 'admin_device' | 'reader_device' | 'recovery_key';
  diagnostics: Record<string, unknown>;
}> {
  const tokenInfo = validateEnrollmentToken(input.rawToken);
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const challengeRow = consumeWebAuthnChallenge('register', input.response, now);

  if (!challengeRow || !challengeRow.context) {
    throw new Error('Registration challenge expired or not found.');
  }

  const ctx = JSON.parse(challengeRow.context) as {
    flow: string;
    tokenId: string;
  };
  if (ctx.flow !== 'enrollment_token' || ctx.tokenId !== tokenInfo.id) {
    throw new Error('Enrollment token mismatch.');
  }

  const verification = await verifyRegistrationResponse({
    response: input.response,
    expectedChallenge: challengeRow.challenge,
    expectedOrigin: input.expectedOrigin,
    expectedRPID: input.expectedRPID,
    requireUserVerification: true,
  });

  if (!verification.verified || !verification.registrationInfo) {
    throw new Error('WebAuthn registration verification failed.');
  }

  const info = verification.registrationInfo;
  const backupEligible = info.credentialDeviceType === 'multiDevice' ? 1 : 0;
  const backupState = info.credentialBackedUp ? 1 : 0;
  const transports = input.response.response.transports ?? [];

  if (tokenInfo.purpose === 'replace_admin' && backupEligible === 1) {
    throw new Error(
      'Rejected: Replacement admin_device reports BE=1 (synced passkey). Only device-bound (BE=0) credentials are allowed for the primary admin device.'
    );
  }

  if (
    tokenInfo.purpose === 'add_reader' &&
    process.env.READER_REQUIRE_DEVICE_BOUND === 'true' &&
    backupEligible === 1
  ) {
    throw new Error(
      'Rejected: READER_REQUIRE_DEVICE_BOUND=true requires BE=0 for reader devices.'
    );
  }

  const authenticatorId = createUlid();
  const targetRole: 'admin_device' | 'reader_device' | 'recovery_key' =
    tokenInfo.purpose === 'replace_admin'
      ? 'admin_device'
      : tokenInfo.purpose === 'add_reader'
        ? 'reader_device'
        : 'recovery_key';

  // Atomic transaction (including replaceAdminDevice when purpose === 'replace_admin')
  const tx = sqlite.transaction(() => {
    // Re-check token unused inside transaction
    const consumed = sqlite
      .prepare(
        'UPDATE enrollment_tokens SET used_at = ? WHERE id = ? AND used_at IS NULL AND expires_at > ?'
      )
      .run(now, tokenInfo.id, now);
    if (consumed.changes === 0) {
      throw new Error('Enrollment token was already used or expired.');
    }

    if (targetRole === 'admin_device') {
      const revokedReason =
        tokenInfo.created_via === 'recovery_session' ? 'recovery' : 'replaced';

      const oldAdmins = sqlite
        .prepare(
          "SELECT id FROM authenticators WHERE role = 'admin_device' AND revoked_at IS NULL"
        )
        .all() as { id: string }[];

      for (const old of oldAdmins) {
        sqlite
          .prepare('DELETE FROM sessions WHERE authenticator_id = ?')
          .run(old.id);
      }

      sqlite
        .prepare(
          `UPDATE authenticators
           SET revoked_at = ?, revoked_reason = ?
           WHERE role = 'admin_device' AND revoked_at IS NULL`
        )
        .run(now, revokedReason);

      if (input.revokeAllReaders) {
        sqlite
          .prepare("DELETE FROM sessions WHERE role = 'reader'")
          .run();
        sqlite
          .prepare(
            `UPDATE authenticators
             SET revoked_at = ?, revoked_reason = ?
             WHERE role = 'reader_device' AND revoked_at IS NULL`
          )
          .run(now, revokedReason);
      }

      // Consume any active recovery sessions
      sqlite.prepare("DELETE FROM sessions WHERE role = 'recovery'").run();
    }

    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter, transports,
          aaguid, backup_eligible, backup_state, attestation_fmt,
          role, label, created_at, last_used_at
        ) VALUES (?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        authenticatorId,
        info.credential.id,
        Buffer.from(info.credential.publicKey),
        info.credential.counter,
        JSON.stringify(transports),
        info.aaguid,
        backupEligible,
        backupState,
        info.fmt,
        targetRole,
        tokenInfo.label,
        now,
        now
      );

    const eventType =
      targetRole === 'admin_device' ? 'admin_replaced' : 'enroll';
    sqlite
      .prepare(
        `INSERT INTO security_events (type, authenticator_id, ip, ua_summary, detail, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run(
        eventType,
        authenticatorId,
        input.ip,
        input.uaSummary,
        JSON.stringify({
          role: targetRole,
          label: tokenInfo.label,
          createdVia: tokenInfo.created_via,
          revokeAllReaders: Boolean(input.revokeAllReaders),
          backupEligible,
          backupState,
          attestationFmt: info.fmt,
        }),
        now
      );
  });
  tx();

  let session: CreatedSession | null = null;
  if (targetRole === 'admin_device' || targetRole === 'reader_device') {
    session = createSession({
      role: targetRole === 'admin_device' ? 'admin' : 'reader',
      authenticatorId,
      origin: input.expectedOrigin,
      uaSummary: input.uaSummary,
      withInitialStepUp: targetRole === 'admin_device',
      now,
    });
  }

  return {
    session,
    authenticatorId,
    role: targetRole,
    diagnostics: {
      backupEligible,
      backupState,
      attestationFmt: info.fmt,
      aaguid: info.aaguid,
    },
  };
}

/**
 * 5. Emergency Recovery via Recovery Code + Passphrase
 * Issues a 15-minute non-renewable `recovery` session that can ONLY replace the lost admin device.
 */
export function recoverWithCode(input: {
  code: string;
  passphrase: string;
  origin: string;
  ip: string;
  uaSummary: string;
}): { session: CreatedSession; remainingCodes: number } {
  runMigrations();
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const userRow = sqlite
    .prepare('SELECT recovery_passphrase_hash FROM users WHERE id = 1')
    .get() as { recovery_passphrase_hash: string | null } | undefined;

  if (
    !userRow?.recovery_passphrase_hash ||
    !verifySecret(input.passphrase, userRow.recovery_passphrase_hash)
  ) {
    sqlite
      .prepare(
        `INSERT INTO security_events (type, ip, ua_summary, detail, created_at)
         VALUES ('login_failed', ?, ?, ?, ?)`
      )
      .run(
        input.ip,
        input.uaSummary,
        JSON.stringify({ flow: 'recovery_code', reason: 'invalid_passphrase' }),
        now
      );
    throw new AuthorizationError(
      403,
      'FORBIDDEN',
      'Invalid recovery code or recovery passphrase.'
    );
  }

  const normalizedCode = normalizeRecoveryCode(input.code);
  const unusedCodes = sqlite
    .prepare('SELECT id, code_hash FROM recovery_codes WHERE used_at IS NULL')
    .all() as { id: string; code_hash: string }[];

  let matchedCodeId: string | null = null;
  for (const row of unusedCodes) {
    if (verifySecret(normalizedCode, row.code_hash)) {
      matchedCodeId = row.id;
      break;
    }
  }

  if (!matchedCodeId) {
    sqlite
      .prepare(
        `INSERT INTO security_events (type, ip, ua_summary, detail, created_at)
         VALUES ('login_failed', ?, ?, ?, ?)`
      )
      .run(
        input.ip,
        input.uaSummary,
        JSON.stringify({ flow: 'recovery_code', reason: 'invalid_or_used_code' }),
        now
      );
    throw new AuthorizationError(
      403,
      'FORBIDDEN',
      'Invalid recovery code or recovery passphrase.'
    );
  }

  const tx = sqlite.transaction(() => {
    const upd = sqlite
      .prepare(
        'UPDATE recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL'
      )
      .run(now, matchedCodeId);
    if (upd.changes === 0) {
      throw new AuthorizationError(
        403,
        'FORBIDDEN',
        'Recovery code was already consumed.'
      );
    }

    sqlite
      .prepare(
        `INSERT INTO security_events (type, ip, ua_summary, detail, created_at)
         VALUES ('recovery_used', ?, ?, ?, ?)`
      )
      .run(
        input.ip,
        input.uaSummary,
        JSON.stringify({ method: 'recovery_code', codeId: matchedCodeId }),
        now
      );
  });
  tx();

  const session = createSession({
    role: 'recovery',
    authenticatorId: null,
    origin: input.origin,
    recoveryMethod: 'code',
    uaSummary: input.uaSummary,
    now,
  });

  const remainingRow = sqlite
    .prepare('SELECT COUNT(*) AS count FROM recovery_codes WHERE used_at IS NULL')
    .get() as { count: number };

  return {
    session,
    remainingCodes: remainingRow.count,
  };
}

/**
 * 6. Revoke Device & Delete Its Sessions Atomically
 */
export function revokeDevice(input: {
  ctx: ViewerContext;
  deviceId: string;
  ip: string;
  uaSummary: string;
}): void {
  requireCap(input.ctx, 'devices:manage', { requireStepUp: true });
  const { sqlite } = getWriteDb();
  const now = Date.now();

  const target = sqlite
    .prepare(
      'SELECT id, role, label, revoked_at FROM authenticators WHERE id = ?'
    )
    .get(input.deviceId) as
    | { id: string; role: string; label: string; revoked_at: number | null }
    | undefined;

  if (!target) {
    throw new AuthorizationError(404, 'NOT_FOUND', 'Device not found.');
  }

  if (target.role === 'admin_device' && target.revoked_at === null) {
    throw new Error(
      'Cannot directly revoke the active primary admin device. Use "Replace Admin Device" to atomically enroll its replacement.'
    );
  }

  const tx = sqlite.transaction(() => {
    sqlite
      .prepare(
        `UPDATE authenticators
         SET revoked_at = ?, revoked_reason = 'manual'
         WHERE id = ? AND revoked_at IS NULL`
      )
      .run(now, target.id);

    sqlite
      .prepare('DELETE FROM sessions WHERE authenticator_id = ?')
      .run(target.id);

    sqlite
      .prepare(
        `INSERT INTO security_events (type, authenticator_id, ip, ua_summary, detail, created_at)
         VALUES ('revoke', ?, ?, ?, ?, ?)`
      )
      .run(
        target.id,
        input.ip,
        input.uaSummary,
        JSON.stringify({ role: target.role, label: target.label }),
        now
      );
  });
  tx();
}

/**
 * 7. Regenerate Recovery Codes (Invalidates all previous codes)
 */
export function regenerateRecoveryCodes(input: {
  ctx: ViewerContext;
  newPassphrase?: string;
  ip: string;
  uaSummary: string;
}): { recoveryCodes: string[] } {
  requireCap(input.ctx, 'devices:manage', { requireStepUp: true });
  const { sqlite } = getWriteDb();
  const now = Date.now();

  if (input.newPassphrase !== undefined) {
    if (input.newPassphrase.trim().length < 10) {
      throw new Error('New recovery passphrase must be at least 10 characters.');
    }
  }

  const rawCodes = generateRecoveryCodes(10);
  const hashedCodes = rawCodes.map((c) => ({
    id: createUlid(),
    hash: hashSecret(normalizeRecoveryCode(c)),
  }));

  const tx = sqlite.transaction(() => {
    if (input.newPassphrase && input.newPassphrase.trim().length >= 10) {
      const passphraseHash = hashSecret(input.newPassphrase);
      sqlite
        .prepare('UPDATE users SET recovery_passphrase_hash = ? WHERE id = 1')
        .run(passphraseHash);
    }

    sqlite.prepare('DELETE FROM recovery_codes').run();
    const insertCode = sqlite.prepare(
      'INSERT INTO recovery_codes (id, code_hash, created_at) VALUES (?, ?, ?)'
    );
    for (const item of hashedCodes) {
      insertCode.run(item.id, item.hash, now);
    }

    sqlite
      .prepare(
        `INSERT INTO security_events (type, authenticator_id, ip, ua_summary, detail, created_at)
         VALUES ('recovery_codes_regenerated', ?, ?, ?, ?, ?)`
      )
      .run(
        input.ctx.authenticatorId ?? null,
        input.ip,
        input.uaSummary,
        JSON.stringify({ count: 10 }),
        now
      );
  });
  tx();

  return { recoveryCodes: rawCodes };
}

/**
 * 8. Devices & Security Audit Overview
 */
export function getDevicesOverview(ctx: ViewerContext) {
  if (ctx.role !== 'admin' && ctx.role !== 'recovery') {
    requireCap(ctx, 'devices:manage');
  }

  const { sqlite } = getWriteDb();
  const now = Date.now();

  const devices = sqlite
    .prepare(
      `SELECT
         a.id,
         a.role,
         a.label,
         a.aaguid,
         a.backup_eligible,
         a.backup_state,
         a.attestation_fmt,
         a.created_at,
         a.last_used_at,
         a.revoked_at,
         a.revoked_reason,
         (
           SELECT COUNT(*) FROM sessions s
           WHERE s.authenticator_id = a.id
             AND s.idle_expires_at > ?
             AND s.absolute_expires_at > ?
         ) AS active_sessions
       FROM authenticators a
       ORDER BY a.revoked_at IS NOT NULL ASC, a.created_at DESC`
    )
    .all(now, now);

  const recoveryCodesStats = sqlite
    .prepare(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN used_at IS NULL THEN 1 ELSE 0 END) AS remaining
       FROM recovery_codes`
    )
    .get() as { total: number; remaining: number | null };

  const events = sqlite
    .prepare(
      `SELECT id, type, authenticator_id, ip, ua_summary, detail, created_at
       FROM security_events
       WHERE type NOT LIKE 'spike_%'
       ORDER BY created_at DESC
       LIMIT 40`
    )
    .all();

  const recentRecoveryEvent = sqlite
    .prepare(
      `SELECT id, ip, ua_summary, detail, created_at
       FROM security_events
       WHERE type = 'recovery_used'
       ORDER BY created_at DESC
       LIMIT 1`
    )
    .get() as
    | {
        id: number;
        ip: string | null;
        ua_summary: string | null;
        detail: string | null;
        created_at: number;
      }
    | undefined;

  return {
    viewerRole: ctx.role,
    isStepUpFresh: ctx.isStepUpFresh,
    currentAuthenticatorId: ctx.authenticatorId ?? null,
    devices,
    recoveryCodes: {
      total: recoveryCodesStats.total,
      remaining: recoveryCodesStats.remaining ?? 0,
    },
    recentRecoveryEvent: recentRecoveryEvent ?? null,
    events,
  };
}
