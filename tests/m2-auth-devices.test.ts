import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import {
  getWriteDb,
  runMigrations,
  closeDatabases,
} from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';
import {
  generateRecoveryCodes,
  hashSecret,
  normalizeRecoveryCode,
  sha256Hex,
  verifySecret,
} from '../src/lib/auth/crypto';
import {
  checkRateLimit,
  clearRateLimit,
  consumeRateLimit,
} from '../src/lib/auth/rate-limit';
import {
  createSession,
  markSessionStepUp,
  resolveSessionToken,
  STEP_UP_WINDOW_MS,
} from '../src/lib/auth/session';
import {
  AuthorizationError,
  getDbForContext,
  hasCap,
  requireCap,
} from '../src/lib/auth/guards';
import {
  createEnrollmentToken,
  getDevicesOverview,
  recoverWithCode,
  regenerateRecoveryCodes,
  revokeDevice,
  validateEnrollmentToken,
} from '../src/lib/services/devices';

describe('M2: Authentication, Sessions, RBAC, Recovery & Device Management', () => {
  beforeEach(() => {
    runMigrations();
    const { sqlite } = getWriteDb();
    sqlite.exec(`
      DELETE FROM sessions;
      DELETE FROM authenticators;
      DELETE FROM enrollment_tokens;
      DELETE FROM recovery_codes;
      DELETE FROM webauthn_challenges;
      DELETE FROM rate_limits;
      DELETE FROM security_events WHERE type NOT LIKE 'spike_%';
    `);
    sqlite
      .prepare(
        'INSERT OR REPLACE INTO users (id, webauthn_user_id, recovery_passphrase_hash, created_at) VALUES (1, ?, ?, ?)'
      )
      .run(
        Buffer.alloc(32, 7),
        hashSecret('correct-horse-battery-staple'),
        Date.now()
      );
  });

  afterAll(() => {
    const { sqlite } = getWriteDb();
    sqlite.exec(`
      DELETE FROM sessions;
      DELETE FROM authenticators;
      DELETE FROM enrollment_tokens;
      DELETE FROM recovery_codes;
      DELETE FROM webauthn_challenges;
      DELETE FROM rate_limits;
    `);
    closeDatabases();
  });

  it('hashes and verifies secrets and normalizes Crockford Base32 recovery codes', () => {
    const codes = generateRecoveryCodes(10);
    expect(codes).toHaveLength(10);
    const first = codes[0]!;
    expect(first).toMatch(/^[0-9A-Z]{4}-[0-9A-Z]{4}-[0-9A-Z]{4}$/);

    const hash = hashSecret(normalizeRecoveryCode(first));
    expect(verifySecret(normalizeRecoveryCode(first.toLowerCase()), hash)).toBe(
      true
    );
    expect(verifySecret('WRONG-CODE-0000', hash)).toBe(false);
  });

  it('enforces persistent SQLite rate limits with lockout after maxAttempts', () => {
    const key = 'test:recover:127.0.0.1';
    clearRateLimit(key);
    const windowMs = 15 * 60 * 1000;

    for (let i = 1; i <= 5; i++) {
      const res = consumeRateLimit(key, 5, windowMs);
      expect(res.allowed).toBe(true);
    }

    const blocked = consumeRateLimit(key, 5, windowMs);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSeconds).toBeGreaterThan(0);

    const check = checkRateLimit(key, 5, windowMs);
    expect(check.allowed).toBe(false);
    clearRateLimit(key);
  });

  it('enforces capability matrix, 404 vs 403 semantics, step-up 5-minute window, and read-only DB handle for reader', () => {
    const { sqlite } = getWriteDb();
    const now = Date.now();

    const adminAuthId = createUlid();
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'admin-cred', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(adminAuthId, Buffer.from([1, 2, 3]), now);

    const readerAuthId = createUlid();
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'reader-cred', ?, 0, 1, 1, 'none', 'reader_device', 'Phone Reader', ?)`
      )
      .run(readerAuthId, Buffer.from([4, 5, 6]), now);

    // 1. Anonymous context: 404 on admin/private capabilities
    const anonCtx = resolveSessionToken(null, 'http://localhost:8080', now);
    expect(anonCtx.role).toBe('anonymous');
    expect(hasCap(anonCtx, 'read:public')).toBe(true);
    expect(hasCap(anonCtx, 'read:private')).toBe(false);

    try {
      requireCap(anonCtx, 'workspace');
      expect.fail('Should have thrown 404 for anonymous');
    } catch (err) {
      expect(err).toBeInstanceOf(AuthorizationError);
      expect((err as AuthorizationError).status).toBe(404);
      expect((err as AuthorizationError).code).toBe('NOT_FOUND');
    }

    // 2. Reader session: can read private & favorites, gets 403 FORBIDDEN on favorites:write and workspace
    const readerSession = createSession({
      role: 'reader',
      authenticatorId: readerAuthId,
      origin: 'http://localhost:8080',
      now,
    });
    const readerCtx = resolveSessionToken(
      readerSession.rawToken,
      'http://localhost:8080',
      now
    );
    expect(readerCtx.role).toBe('reader');
    expect(hasCap(readerCtx, 'read:private')).toBe(true);
    expect(hasCap(readerCtx, 'favorites:read')).toBe(true);
    expect(hasCap(readerCtx, 'favorites:write')).toBe(false);

    try {
      requireCap(readerCtx, 'favorites:write');
      expect.fail('Should have thrown 403 for reader writing favorites');
    } catch (err) {
      expect((err as AuthorizationError).status).toBe(403);
      expect((err as AuthorizationError).code).toBe('FORBIDDEN');
    }

    // Reader gets engine-enforced read-only SQLite connection
    const { sqlite: readerDb } = getDbForContext(readerCtx, 'read');
    expect(() => {
      readerDb
        .prepare("INSERT INTO settings (key, value) VALUES ('x', 'y')")
        .run();
    }).toThrow(/readonly/i);

    // 3. Admin session: step-up required for devices:manage
    const adminSession = createSession({
      role: 'admin',
      authenticatorId: adminAuthId,
      origin: 'http://localhost:8080',
      withInitialStepUp: false,
      now,
    });
    const adminCtxNoStepUp = resolveSessionToken(
      adminSession.rawToken,
      'http://localhost:8080',
      now
    );
    expect(adminCtxNoStepUp.role).toBe('admin');
    expect(adminCtxNoStepUp.isStepUpFresh).toBe(false);

    try {
      requireCap(adminCtxNoStepUp, 'devices:manage', { requireStepUp: true });
      expect.fail('Should have required step-up');
    } catch (err) {
      expect((err as AuthorizationError).status).toBe(403);
      expect((err as AuthorizationError).code).toBe('STEP_UP_REQUIRED');
    }

    // Perform step-up and verify window
    markSessionStepUp(adminSession.idHash, now);
    const adminCtxSteppedUp = resolveSessionToken(
      adminSession.rawToken,
      'http://localhost:8080',
      now + 1000
    );
    expect(adminCtxSteppedUp.isStepUpFresh).toBe(true);
    expect(() =>
      requireCap(adminCtxSteppedUp, 'devices:manage', { requireStepUp: true })
    ).not.toThrow();

    // After 5 minutes + 1s, step-up expires
    const adminCtxExpiredStepUp = resolveSessionToken(
      adminSession.rawToken,
      'http://localhost:8080',
      now + STEP_UP_WINDOW_MS + 1000
    );
    expect(adminCtxExpiredStepUp.isStepUpFresh).toBe(false);
  });

  it('handles emergency recovery code flow, issues restricted 15-min recovery session, and revokes reader devices atomically', () => {
    const { sqlite } = getWriteDb();
    const now = Date.now();

    const adminAuthId = createUlid();
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'admin-1', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary PC', ?)`
      )
      .run(adminAuthId, Buffer.from([1, 2, 3]), now);

    const readerAuthId = createUlid();
    sqlite
      .prepare(
        `INSERT INTO authenticators (
          id, user_id, credential_id, public_key, counter,
          backup_eligible, backup_state, attestation_fmt, role, label, created_at
        ) VALUES (?, 1, 'reader-1', ?, 0, 1, 1, 'none', 'reader_device', 'Tablet', ?)`
      )
      .run(readerAuthId, Buffer.from([4, 5, 6]), now);

    const adminSession = createSession({
      role: 'admin',
      authenticatorId: adminAuthId,
      origin: 'http://localhost:8080',
      withInitialStepUp: true,
      now,
    });
    const adminCtx = resolveSessionToken(
      adminSession.rawToken,
      'http://localhost:8080',
      now
    );

    // 1. Generate 10 recovery codes
    const { recoveryCodes } = regenerateRecoveryCodes({
      ctx: adminCtx,
      ip: '127.0.0.1',
      uaSummary: 'Vitest',
    });
    expect(recoveryCodes).toHaveLength(10);

    // 2. Use recovery code #1 + passphrase to start a recovery session
    const firstCode = recoveryCodes[0]!;
    const recovered = recoverWithCode({
      code: firstCode,
      passphrase: 'correct-horse-battery-staple',
      origin: 'http://localhost:8080',
      ip: '127.0.0.1',
      uaSummary: 'Vitest Recovery',
    });
    expect(recovered.remainingCodes).toBe(9);

    // Reusing the same recovery code must fail
    expect(() =>
      recoverWithCode({
        code: firstCode,
        passphrase: 'correct-horse-battery-staple',
        origin: 'http://localhost:8080',
        ip: '127.0.0.1',
        uaSummary: 'Vitest Recovery Reuse',
      })
    ).toThrow(/Invalid recovery code/i);

    // 3. Recovery session has role='recovery' and NO content access
    const recoveryCtx = resolveSessionToken(
      recovered.session.rawToken,
      'http://localhost:8080',
      now
    );
    expect(recoveryCtx.role).toBe('recovery');
    expect(hasCap(recoveryCtx, 'recovery:replace_admin')).toBe(true);
    expect(hasCap(recoveryCtx, 'read:private')).toBe(false);
    expect(hasCap(recoveryCtx, 'favorites:read')).toBe(false);
    expect(hasCap(recoveryCtx, 'write')).toBe(false);

    // Recovery session can create a replace_admin enrollment token, but NOT add_reader
    expect(() =>
      createEnrollmentToken({
        ctx: recoveryCtx,
        purpose: 'add_reader',
        label: 'Illegal Reader',
        createdVia: 'recovery_session',
      })
    ).toThrow(/only enroll a replacement admin_device/i);

    const replaceToken = createEnrollmentToken({
      ctx: recoveryCtx,
      purpose: 'replace_admin',
      label: 'New Primary PC',
      createdVia: 'recovery_session',
    });
    const validated = validateEnrollmentToken(replaceToken.rawToken);
    expect(validated.purpose).toBe('replace_admin');

    // 4. Revoking the reader device from admin session immediately kills reader's active sessions
    const readerSession = createSession({
      role: 'reader',
      authenticatorId: readerAuthId,
      origin: 'http://localhost:8080',
      now,
    });
    expect(
      resolveSessionToken(readerSession.rawToken, 'http://localhost:8080', now)
        .role
    ).toBe('reader');

    revokeDevice({
      ctx: adminCtx,
      deviceId: readerAuthId,
      ip: '127.0.0.1',
      uaSummary: 'Vitest',
    });

    // Reader's next request resolves as anonymous!
    expect(
      resolveSessionToken(readerSession.rawToken, 'http://localhost:8080', now)
        .role
    ).toBe('anonymous');

    // Verify overview includes security events
    const overview = getDevicesOverview(adminCtx);
    expect(overview.recoveryCodes.remaining).toBe(9);
    expect(overview.recentRecoveryEvent).not.toBeNull();
  });
});
