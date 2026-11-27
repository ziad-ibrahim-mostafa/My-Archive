# Disaster Recovery, Admin Device Replacement & Backup Runbook (`RECOVERY.md`)

This runbook documents the step-by-step operational procedures for **أرشيفي | My Archive**:
1. **Scenario A:** Primary Windows PC (`admin_device`) is lost, replaced, or its TPM is reset.
2. **Scenario B:** A secondary personal device (`reader_device`) is lost or stolen.
3. **Scenario C:** Full VPS disaster recovery from a hot SQLite snapshot (`VACUUM INTO`) or full archive `.zip` export (target RTO <= 30 minutes).
4. **Scenario D:** Automated nightly maintenance & 6-month restore drill verification.

---

## Scenario A — Lost or Replaced Primary Admin PC (`admin_device`)

Because the database enforces **at most one active `admin_device` (`backup_eligible = 0`)** via a partial unique index (`one_active_admin`), you never enroll a "second" admin device alongside the first. Instead, you **atomically replace** the old admin credential using one of three sanctioned paths:

### Path 1: One-Time Emergency Recovery Code (In-Browser)
1. On your new Windows PC, open `https://<your-domain>/auth/recover` (or `http://localhost:8080/auth/recover`).
2. Enter one of your 10 offline recovery codes (e.g., `ABCD-EFGH-JKLM-NPQR`).
3. You receive a **15-minute non-renewable `recovery` session**.
   - This session has **zero access** to articles, favorites, media, or exports.
   - Its sole capability is `recovery:replace_admin`.
4. Click **Replace Primary Admin Device** and complete the Windows Hello prompt (`This Windows device`, `BE=0`).
5. In a single `BEGIN IMMEDIATE` transaction, the system:
   - Revokes the previous `admin_device` (`revoked_reason = 'recovery'`),
   - Revokes all existing sessions across all devices,
   - Enrolls the new Windows Hello `admin_device`,
   - Marks the recovery code as used, and logs `recovery_used` + `admin_replaced` in `security_events`.
6. Once inside `/admin/devices`, immediately click **Regenerate 10 Recovery Codes** (requires fresh Windows Hello step-up) and store them offline.

### Path 2: Enrolled FIDO2 Hardware Recovery Key (`recovery_key`)
1. Open `/auth/recover` on your new Windows PC and select **Use Hardware Recovery Key**.
2. Touch your hardware FIDO2 key to receive the 15-minute `recovery` session, then enroll your new Windows PC's Windows Hello credential as above.

### Path 3: SSH Break-Glass CLI (If Both PC and Recovery Codes Are Lost)
If you still have SSH access to your VPS:
```bash
docker compose exec web npx tsx scripts/create-admin-enrollment.ts
```
Or locally on Windows PowerShell:
```powershell
npm.cmd run auth:replace-admin-link
```
This outputs a single-use, 15-minute `/auth/enroll/<token>` URL (`purpose = 'replace_admin'`). Open that link on your new Windows PC to atomically replace the active admin device.

---

## Scenario B — Lost or Stolen Reader Device (`reader_device`)

1. From your primary Windows PC, open `/admin/devices`.
2. Locate the secondary device (`reader_device`) and click **Revoke**.
3. Confirm with Windows Hello step-up verification.
4. The device's `revoked_at` timestamp is set and all of its active sessions are deleted in the same transaction. Any subsequent request from that device immediately drops to `anonymous`.

---

## Scenario C — Full VPS Disaster Recovery (Target RTO <= 30 Minutes)

### 1. Provision & Clone (Minutes 0–10)
1. Provision a 2 vCPU / 2 GB Ubuntu LTS VPS and install Docker + Docker Compose.
2. Clone the repository into `/opt/my-archive`.

### 2. Restore Database Snapshot & Media (Minutes 10–20)
1. Copy your latest verified SQLite snapshot (`archive-snapshot-*.db` from `data/backups/` or your Restic off-site repository) to `./data/db/archive.db`.
2. Copy your media directory (`./data/media/*`) into `./data/media/`.
3. Verify SQLite integrity before starting the server:
   ```bash
   sqlite3 ./data/db/archive.db "PRAGMA integrity_check;"
   # Expected output: ok
   ```

### 3. Start Stack & Verify Health (Minutes 20–30)
1. Start the containers:
   ```bash
   docker compose up -d --build
   ```
2. Verify health:
   ```bash
   curl -i http://localhost:8080/api/health
   # Expected: HTTP/1.1 200 OK  {"ok":true}
   ```

---

## Scenario D — Nightly Maintenance & Restore Drill CLI

Run nightly maintenance + hot SQLite backup snapshot:
```powershell
npx.cmd tsx scripts/maintenance.ts
```

Run a full clean-directory restore drill (`VACUUM INTO` -> copy to `restore-drill/restored-archive.db` -> `PRAGMA integrity_check` -> `PRAGMA foreign_key_check` -> full portable `.zip` verification):
```powershell
npx.cmd tsx scripts/maintenance.ts --restore-drill
```

### Automated Off-Site Encrypted Backup (`scripts/backup-offsite.sh`)

On your Linux VPS host (or inside a cron container with `restic` installed), schedule `scripts/backup-offsite.sh` daily (e.g. `15 03 * * *`):
```bash
export RESTIC_REPOSITORY="s3:https://s3.us-west-004.backblazeb2.com/my-archive-backups"
export RESTIC_PASSWORD="<your-restic-encryption-passphrase>"
export HEALTHCHECKS_PING_URL="https://hc-ping.com/<your-uuid>"
/opt/my-archive/scripts/backup-offsite.sh
```
The script runs `npx tsx scripts/maintenance.ts` (creating a fresh `VACUUM INTO` snapshot verified with `PRAGMA integrity_check`), backs up `data/backups` and `data/media` to Restic, prunes old snapshots (`--keep-daily 7 --keep-weekly 4 --keep-monthly 12`), and pings your Healthchecks.io monitor on success.
