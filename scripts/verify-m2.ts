import assert from 'node:assert/strict';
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
} from '../src/lib/auth/crypto';
import { createSession, markSessionStepUp } from '../src/lib/auth/session';
import { clearRateLimit } from '../src/lib/auth/rate-limit';

process.env.DATABASE_PATH =
  process.env.VERIFY_DB_PATH ?? './data/db/test-archive.db';
const BASE_URL = process.env.VERIFY_BASE_URL ?? 'http://127.0.0.1:3005';

async function main() {
  console.log(`=== M2 End-to-End HTTP Verification (${BASE_URL}) ===`);

  runMigrations();
  const { sqlite } = getWriteDb();

  // Prepare clean test state
  sqlite.exec(`
    DELETE FROM sessions;
    DELETE FROM authenticators;
    DELETE FROM enrollment_tokens;
    DELETE FROM recovery_codes;
    DELETE FROM webauthn_challenges;
    DELETE FROM rate_limits;
  `);

  const now = Date.now();
  sqlite
    .prepare(
      'INSERT OR REPLACE INTO users (id, webauthn_user_id, recovery_passphrase_hash, created_at) VALUES (1, ?, ?, ?)'
    )
    .run(
      Buffer.alloc(32, 9),
      hashSecret('my-recovery-passphrase-2026'),
      now
    );

  // 1. Verify CSRF protection blocks foreign Origin
  const csrfRes = await fetch(`${BASE_URL}/api/auth/login/options`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Origin: 'https://evil-attacker.example.com',
    },
    body: JSON.stringify({}),
  });
  assert.equal(csrfRes.status, 403, 'Foreign Origin must be rejected with 403');
  console.log('1. ✓ CSRF guard rejects foreign Origin header with 403');

  // 2. Verify Bootstrap options when 0 authenticators exist
  const badBootRes = await fetch(`${BASE_URL}/api/auth/bootstrap/options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bootstrapSecret: 'wrong-secret',
      label: 'Primary PC',
    }),
  });
  assert.equal(badBootRes.status, 403, 'Wrong BOOTSTRAP_SECRET must return 403');

  const okBootRes = await fetch(`${BASE_URL}/api/auth/bootstrap/options`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bootstrapSecret:
        process.env.BOOTSTRAP_SECRET ?? 'dev-bootstrap-secret-change-me',
      label: 'Primary Windows PC',
    }),
  });
  assert.equal(okBootRes.status, 200, 'Valid BOOTSTRAP_SECRET must return 200');
  clearRateLimit('bootstrap:127.0.0.1');
  console.log('2. ✓ Bootstrap options endpoint verified');

  // 3. Seed an active admin_device and reader_device + recovery codes
  const adminAuthId = createUlid();
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'admin-cred-http', ?, 0, 0, 0, 'tpm', 'admin_device', 'Primary Windows PC', ?)`
    )
    .run(adminAuthId, Buffer.from([1, 2, 3]), now);

  const readerAuthId = createUlid();
  sqlite
    .prepare(
      `INSERT INTO authenticators (
        id, user_id, credential_id, public_key, counter,
        backup_eligible, backup_state, attestation_fmt, role, label, created_at
      ) VALUES (?, 1, 'reader-cred-http', ?, 0, 1, 1, 'none', 'reader_device', 'Personal Phone', ?)`
    )
    .run(readerAuthId, Buffer.from([4, 5, 6]), now);

  const codes = generateRecoveryCodes(10);
  const insertCode = sqlite.prepare(
    'INSERT INTO recovery_codes (id, code_hash, created_at) VALUES (?, ?, ?)'
  );
  for (const c of codes) {
    insertCode.run(createUlid(), hashSecret(normalizeRecoveryCode(c)), now);
  }

  // 4. Anonymous request to /api/admin/devices must return 404 (hiding admin surface)
  const anonDevicesRes = await fetch(`${BASE_URL}/api/admin/devices`);
  assert.equal(
    anonDevicesRes.status,
    404,
    'Anonymous /api/admin/devices must return 404'
  );
  console.log('3. ✓ Anonymous access to /api/admin/devices returns 404 NOT_FOUND');

  // 5. Reader session to /api/admin/devices must return 403 FORBIDDEN
  const readerSession = createSession({
    role: 'reader',
    authenticatorId: readerAuthId,
    origin: BASE_URL,
    now,
  });
  const readerDevicesRes = await fetch(`${BASE_URL}/api/admin/devices`, {
    headers: { Cookie: `archive_session=${readerSession.rawToken}` },
  });
  assert.equal(
    readerDevicesRes.status,
    403,
    'Reader /api/admin/devices must return 403'
  );
  console.log('4. ✓ Reader access to /api/admin/devices returns 403 FORBIDDEN');

  // 6. Admin session without step-up gets 200 on GET /api/admin/devices, but 403 STEP_UP_REQUIRED on mutation
  const adminSession = createSession({
    role: 'admin',
    authenticatorId: adminAuthId,
    origin: BASE_URL,
    withInitialStepUp: false,
    now,
  });

  const adminGetRes = await fetch(`${BASE_URL}/api/admin/devices`, {
    headers: { Cookie: `archive_session=${adminSession.rawToken}` },
  });
  assert.equal(adminGetRes.status, 200);

  const noStepUpMutRes = await fetch(
    `${BASE_URL}/api/admin/devices/enrollment-tokens`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `archive_session=${adminSession.rawToken}`,
      },
      body: JSON.stringify({ purpose: 'add_reader', label: 'Tablet' }),
    }
  );
  assert.equal(noStepUpMutRes.status, 403);
  const noStepUpJson = (await noStepUpMutRes.json()) as {
    error: { code: string };
  };
  assert.equal(noStepUpJson.error.code, 'STEP_UP_REQUIRED');
  console.log('5. ✓ Admin mutation without fresh step-up returns 403 STEP_UP_REQUIRED');

  // 7. Mark step-up fresh, generate reader enrollment link, and revoke reader device
  markSessionStepUp(adminSession.idHash);

  const enrollTokRes = await fetch(
    `${BASE_URL}/api/admin/devices/enrollment-tokens`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `archive_session=${adminSession.rawToken}`,
      },
      body: JSON.stringify({ purpose: 'add_reader', label: 'iPad Reader' }),
    }
  );
  assert.equal(enrollTokRes.status, 200);
  const enrollTokJson = (await enrollTokRes.json()) as {
    ok: boolean;
    token: string;
  };
  assert.equal(enrollTokJson.ok, true);

  const enrollPageRes = await fetch(
    `${BASE_URL}/auth/enroll/${enrollTokJson.token}`
  );
  assert.equal(enrollPageRes.status, 200, 'GET /auth/enroll/[token] must return 200');

  const revokeRes = await fetch(
    `${BASE_URL}/api/admin/devices/${readerAuthId}/revoke`,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: `archive_session=${adminSession.rawToken}`,
      },
      body: JSON.stringify({}),
    }
  );
  assert.equal(revokeRes.status, 200);
  console.log('6. ✓ Stepped-up admin enrollment link creation & device revocation verified');

  // 8. Emergency recovery via recovery code + passphrase
  const recoverRes = await fetch(`${BASE_URL}/api/auth/recover/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: codes[0],
      passphrase: 'my-recovery-passphrase-2026',
    }),
  });
  assert.equal(recoverRes.status, 200);
  const recoverJson = (await recoverRes.json()) as {
    ok: boolean;
    role: string;
    remainingCodes: number;
  };
  assert.equal(recoverJson.role, 'recovery');
  assert.equal(recoverJson.remainingCodes, 9);
  console.log('7. ✓ Emergency recovery code endpoint issues 15-min recovery session');

  // 9. Verify rate limiting on /api/auth/recover/code after 5 failed attempts
  for (let i = 0; i < 5; i++) {
    await fetch(`${BASE_URL}/api/auth/recover/code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code: 'XXXX-XXXX-XXXX',
        passphrase: 'wrong-passphrase',
      }),
    });
  }
  const rateLimitedRes = await fetch(`${BASE_URL}/api/auth/recover/code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      code: 'XXXX-XXXX-XXXX',
      passphrase: 'wrong-passphrase',
    }),
  });
  assert.equal(
    rateLimitedRes.status,
    429,
    '6th failed recovery attempt must return 429 RATE_LIMITED'
  );
  assert.ok(
    rateLimitedRes.headers.get('retry-after'),
    '429 response must include Retry-After header'
  );
  console.log('8. ✓ Persistent rate limiter returns 429 with Retry-After after 5 failed attempts');

  // Clean up test rows so user's local DB starts clean for interactive bootstrap
  sqlite.exec(`
    DELETE FROM sessions;
    DELETE FROM authenticators;
    DELETE FROM enrollment_tokens;
    DELETE FROM recovery_codes;
    DELETE FROM webauthn_challenges;
    DELETE FROM rate_limits;
  `);
  closeDatabases();

  console.log('=== All M2 End-to-End HTTP Checks Passed ===');
}

main().catch((err) => {
  console.error('M2 HTTP Verification Failed:', err);
  process.exit(1);
});
