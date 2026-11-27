import { describe, it, expect, afterAll } from 'vitest';
import {
  generateRegistrationOptions,
  generateAuthenticationOptions,
} from '@simplewebauthn/server';
import {
  getWriteDb,
  runMigrations,
  closeDatabases,
} from '../src/lib/db';
import { createUlid } from '../src/lib/ulid';

describe('Windows Hello & WebAuthn Feasibility Spike Verification', () => {
  afterAll(() => {
    closeDatabases();
  });

  it('generates platform-bound registration options with direct attestation and required userVerification', async () => {
    const options = await generateRegistrationOptions({
      rpName: 'My Archive (M1 Spike)',
      rpID: 'localhost',
      userName: 'archive-owner',
      userID: new Uint8Array(32),
      attestationType: 'direct',
      authenticatorSelection: {
        authenticatorAttachment: 'platform',
        residentKey: 'required',
        userVerification: 'required',
      },
    });

    expect(options.rp.id).toBe('localhost');
    expect(options.attestation).toBe('direct');
    expect(options.authenticatorSelection?.authenticatorAttachment).toBe(
      'platform'
    );
    expect(options.authenticatorSelection?.residentKey).toBe('required');
    expect(options.authenticatorSelection?.userVerification).toBe('required');
    expect(typeof options.challenge).toBe('string');
  });

  it('enforces BE=0 for admin_device, allows BE=1 for reader_device, and enforces atomic single-admin replacement in SQLite', () => {
    runMigrations();
    const { sqlite } = getWriteDb();

    sqlite.exec('SAVEPOINT webauthn_spike_test');
    try {
      sqlite.exec('DELETE FROM sessions; DELETE FROM authenticators;');
      sqlite
        .prepare(
          'INSERT OR IGNORE INTO users (id, webauthn_user_id, created_at) VALUES (1, ?, ?)'
        )
        .run(Buffer.alloc(32, 1), Date.now());

      // 1. BE=1 (synced passkey) rejected for admin_device
      expect(() => {
        sqlite
          .prepare(
            `INSERT INTO authenticators (
              id, user_id, credential_id, public_key, counter,
              backup_eligible, backup_state, attestation_fmt, role, label, created_at
            ) VALUES (?, 1, 'synced-admin-cred', ?, 0, 1, 1, 'none', 'admin_device', 'Synced Passkey', ?)`
          )
          .run(createUlid(), Buffer.from([1, 2, 3]), Date.now());
      }).toThrow(/CHECK constraint failed/i);

      // 2. BE=0 (Windows Hello TPM singleDevice) accepted for admin_device
      const adminId1 = createUlid();
      sqlite
        .prepare(
          `INSERT INTO authenticators (
            id, user_id, credential_id, public_key, counter,
            backup_eligible, backup_state, attestation_fmt, role, label, created_at
          ) VALUES (?, 1, 'winhello-admin-1', ?, 0, 0, 0, 'tpm', 'admin_device', 'Windows PC Chrome', ?)`
        )
        .run(adminId1, Buffer.from([4, 5, 6]), Date.now());

      // 3. BE=1 accepted for reader_device
      const readerId = createUlid();
      sqlite
        .prepare(
          `INSERT INTO authenticators (
            id, user_id, credential_id, public_key, counter,
            backup_eligible, backup_state, attestation_fmt, role, label, created_at
          ) VALUES (?, 1, 'phone-reader-1', ?, 0, 1, 1, 'none', 'reader_device', 'Secondary Phone', ?)`
        )
        .run(readerId, Buffer.from([7, 8, 9]), Date.now());

      // 4. Atomic admin replacement revokes old admin_device and enrolls new BE=0 admin_device
      const adminId2 = createUlid();
      const replaceTx = sqlite.transaction(() => {
        sqlite
          .prepare(
            `UPDATE authenticators
             SET revoked_at = ?, revoked_reason = 'replaced'
             WHERE role = 'admin_device' AND revoked_at IS NULL`
          )
          .run(Date.now());

        sqlite
          .prepare(
            `INSERT INTO authenticators (
              id, user_id, credential_id, public_key, counter,
              backup_eligible, backup_state, attestation_fmt, role, label, created_at
            ) VALUES (?, 1, 'winhello-admin-2', ?, 0, 0, 0, 'tpm', 'admin_device', 'Windows PC Edge', ?)`
          )
          .run(adminId2, Buffer.from([10, 11, 12]), Date.now());
      });
      replaceTx();

      const activeAdmins = sqlite
        .prepare(
          "SELECT id, label FROM authenticators WHERE role = 'admin_device' AND revoked_at IS NULL"
        )
        .all() as { id: string; label: string }[];

      expect(activeAdmins).toHaveLength(1);
      expect(activeAdmins[0]?.id).toBe(adminId2);
    } finally {
      sqlite.exec('ROLLBACK TO SAVEPOINT webauthn_spike_test');
      sqlite.exec('RELEASE SAVEPOINT webauthn_spike_test');
    }
  });

  it('generates authentication options scoped to enrolled active credentials', async () => {
    const options = await generateAuthenticationOptions({
      rpID: 'localhost',
      userVerification: 'required',
      allowCredentials: [{ id: 'dGVzdC1jcmVkLWlk' }],
    });

    expect(options.rpId).toBe('localhost');
    expect(options.userVerification).toBe('required');
    expect(options.allowCredentials).toHaveLength(1);
  });
});
