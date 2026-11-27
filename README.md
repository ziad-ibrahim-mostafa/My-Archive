# أرشيفي | My Archive — Personal Knowledge & Writing Platform

A self-hosted, bilingual (Arabic RTL / English LTR) personal writing, journaling, and knowledge archive built with **Next.js (App Router, TypeScript)**, **SQLite (WAL + FTS5)**, **Drizzle ORM**, and **WebAuthn / Windows Hello** authorization.

It combines:
- A personal writing and journaling platform with a mixed-direction Markdown editor (**CodeMirror 6** + Google Docs-style sticky formatting pill toolbar).
- A bilingual searchable knowledge archive powered by **SQLite FTS5** (`unicode61` + custom Arabic/English normalization, clitic indexing, and technical identifier splitting).
- An independent article publishing system supporting `public`, `unlisted` (secret token URL), and `private` visibility tiers.
- A private reading and reference library with **Favorites** (`★`), **Featured Articles** (max 3), **Revision History & Snapshots**, **Media Library**, and **Data Portability** (Word `.docx`, Print-to-PDF, Markdown `.md`, and streaming full-archive `.zip` export).

---

## 1. Architecture & Technical Stack

| Layer | Implementation |
| --- | --- |
| **Framework** | Next.js 15 App Router (`output: 'standalone'`), React 19, TypeScript 5 |
| **Styling & Typography** | Tailwind CSS 4, paper-and-ink Light (`#FBFAF7`) and Dark (`#141413`) palettes, **Noto Naskh Arabic** (Arabic long-form article prose), **IBM Plex Sans Arabic** & **IBM Plex Sans** (UI, headings, English prose), **IBM Plex Mono** (code blocks) |
| **Internationalization** | `next-intl` cookie-based locale (`locale=ar\|en`, default `ar` RTL), Western digits (`0-9`) enforced across dates (`24 Nov 2026` / `24 نوفمبر 2026`) and numbers |
| **Database** | `better-sqlite3` (`SQLite >= 3.43`, `journal_mode = WAL`, `foreign_keys = ON`, `synchronous = FULL`), Drizzle ORM, separate `getWriteDb()` and engine-level `getReadDb()` (`readonly: true`) connections |
| **Search Engine** | SQLite FTS5 (`contentless_delete = 1`) with Arabic diacritic/Alef/hamza normalization, Arabic definite-article clitic variants (`ال`, `وال`, `بال`, `كال`, `فال`, `لل`), Eastern-to-Western digit normalization, and CamelCase/technical token indexing |
| **Authentication** | WebAuthn (`@simplewebauthn/server` & `@simplewebauthn/browser`), opaque 256-bit sessions (`SHA-256` hashed in SQLite), 5-minute step-up verification for sensitive actions |
| **Markdown & Code** | Canonical GFM Markdown (`content_md`), `unified` / `remark-parse` / `remark-gfm` / `rehype-Sanitize` (strict allowlist) / **Shiki** dual-theme syntax highlighting, `bidi-Paragraph` mixed-direction plugin |
| **Media & Exports** | Local filesystem storage (`data/media`), `sharp` WebP image transcoding (`exif` stripped), attachment magic-byte verification, streaming PKZIP archive export, `.docx` OpenXML generator, browser Print-to-PDF (`src/styles/print.css`) |
| **Deployment & Backups** | Multi-stage `Dockerfile`, `docker-compose.yml` (`archive_db`, `archive_media`, `archive_tmp` volumes), Caddy reverse proxy (`docker/Caddyfile`), hot `VACUUM INTO` snapshots + Restic off-site script (`scripts/backup-offsite.sh`) |

---

## 2. Security & WebAuthn Device-Binding Model

### Roles & Capabilities
1. **Primary Admin Device (`admin_device`, role: `admin`):**
   - Exactly **one active `admin_device`** is permitted at any time, enforced at the SQLite engine level by a partial unique index (`CREATE UNIQUE INDEX one_active_admin ON authenticators ((1)) WHERE role = 'admin_device' AND revoked_at IS NULL`) and a `CHECK (role != 'admin_device' OR backup_eligible = 0)` constraint.
   - Uses the writable SQLite connection (`getWriteDb()`) and has full `workspace`, `write`, `delete`, `devices`, and `export` capabilities (with a fresh 5-minute Windows Hello step-up required for destructive or security-critical actions).
2. **Secondary Read-Only Devices (`reader_device`, role: `reader`):**
   - Enrolled via a single-use 10-minute enrollment link (`/auth/enroll/<token>`) generated from the primary admin device.
   - May use device-bound (`BE=0`) or synced (`BE=1`) passkeys (e.g., iCloud Keychain or Google Password Manager on a phone/tablet).
   - Uses the engine-level read-only SQLite connection (`getReadDb()`, `readonly: true`) and can read `published` (`public`, `unlisted`, and `private`) articles and view **Favorites**, with zero write or admin access.
3. **Emergency Recovery Session (`role: 'recovery'`):**
   - Issued for 15 minutes upon verifying one of the 10 single-use Argon2id/scrypt-hashed recovery codes + recovery passphrase (or an enrolled FIDO2 `recovery_key`).
   - Strictly scoped to `recovery:replace_admin` — cannot read private content or modify articles; can only atomically revoke the old `admin_device` and enroll its replacement.
4. **Anonymous Visitors (`role: 'anonymous'`):**
   - Can browse `published` + `public` articles, categories, tags, search, and RSS (`/feed.xml`), and view `published` + `unlisted` articles only when holding the exact 192-bit `unlisted_token` URL (`/u/<token>`).

### Important Note on WebAuthn `BE=0` & Windows Hello Device Binding
- During enrollment (`completeBootstrapRegistration` and `completeTokenEnrollment` for `replace_admin`), the server verifies that the authenticator's WebAuthn `credentialBackedUp` / `backupEligible` flag is `false` (`BE=0`), which rejects cloud-synced passkeys (such as iCloud Keychain, Google Password Manager, or 1Password passkeys that report `BE=1`).
- **Scope & Limitations of WebAuthn `BE=0`:** In the WebAuthn specification, `BE=0` is an authenticator-asserted flag in `authData`. While Windows Hello platform authenticators report `BE=0` and store keys in the platform TPM/NGC container, `@simplewebauthn/server` does not restrict enrollment to a hardware TPM manufacturer root certificate chain because modern Windows browsers often return `fmt: 'none'` when `attestationType: 'none'` is used for privacy.
- Therefore, **physical or network security of the initial `BOOTSTRAP_SECRET` and of any generated 10-minute `replace_admin` enrollment link (`/auth/enroll/<token>`) is essential**: anyone who intercepts an unused `replace_admin` token could present a software authenticator asserting `BE=0`. Always treat `BOOTSTRAP_SECRET` and `/auth/enroll/<token>` URLs as high-value secrets and open them only on your physical primary Windows PC.

---

## 3. Environment Variables (`.env.example`)

Copy `.env.example` to `.env`:

```bash
cp .env.example .env
```

| Variable | Description | Default |
| --- | --- | --- |
| `NODE_ENV` | `development`, `test`, or `production` | `development` |
| `PORT` | HTTP server port | `3000` (`8080` in Docker) |
| `SITE_URL` | Canonical origin URL (no trailing slash) | `http://localhost:8080` |
| `RP_ID` | Optional WebAuthn Relying Party ID override (defaults to active hostname) | *(request hostname)* |
| `RP_ORIGIN` | Optional WebAuthn expected origin override (defaults to active request origin) | *(request origin)* |
| `TRUST_PROXY` | Set to `true` only when running behind Caddy or a trusted reverse proxy so `X-Forwarded-*` headers are honored | `false` (`true` in `docker-compose.yml`) |
| `READER_REQUIRE_DEVICE_BOUND` | Optional: enforce `BE=0` device-bound passkeys for secondary readers as well | `false` |
| `DATABASE_PATH` | Path to the SQLite database file | `./data/db/archive.db` |
| `MEDIA_DIR` | Directory for uploaded media files (`MEDIA_STORAGE_PATH` is also accepted as an alias) | `./data/media` |
| `BACKUP_DIR` | Directory for hot SQLite `VACUUM INTO` snapshots and `backup-status.json` | `./data/backups` |
| `TMP_DIR` | Temporary directory for local migrations/scripts | `./data/tmp` |
| `BOOTSTRAP_SECRET` | High-entropy secret **required in production** at `/auth/bootstrap` when 0 authenticators exist | *(set before first bootstrap)* |

---

## 4. Local Development & Setup

> **Windows PowerShell Note:** If PowerShell execution policy blocks `npm.ps1` / `npx.ps1`, invoke `npm.cmd` and `npx.cmd` directly.

```powershell
# 1. Install dependencies
npm.cmd install

# 2. Apply SQLite migrations and verify WAL + FTS5 + triggers
npm.cmd run db:migrate

# 3. Start the development server
npm.cmd run dev
```

### Initial Admin Bootstrap (`/auth/bootstrap`)
1. Set a strong `BOOTSTRAP_SECRET` in `.env`.
2. Open `http://localhost:3000/auth/bootstrap` (or `http://localhost:8080/auth/bootstrap` when running the production standalone server).
3. Enter your `BOOTSTRAP_SECRET`, a label for your primary Windows PC, and an emergency recovery passphrase (min 10 characters), then complete the Windows Hello prompt (`This Windows device`).
4. **Save your 10 one-time emergency recovery codes offline immediately.** They are displayed only once.

### Optional Demo Data Seeder (`scripts/seed-mock.ts`)
To populate 48 bilingual Arabic/English articles across categories, tags, drafts, unlisted, private, featured, and trashed states for UI exploration:

```powershell
# Seed 48 demo articles (tagged with #mock-demo)
npx.cmd tsx scripts/seed-mock.ts

# Remove all demo articles cleanly without touching your own articles
npx.cmd tsx scripts/seed-mock.ts --remove
```

---

## 5. Production Build & Docker Deployment

### Local Standalone Production Server
```powershell
npm.cmd run build
Copy-Item -Recurse -Force ".next\static" ".next\standalone\.next\static"
$env:DATABASE_PATH="$PWD\data\db\archive.db"
$env:PORT="8080"
node .next\standalone\server.js
```

> **Hosting Note (Persistent Disk Required):** Because this platform uses local SQLite (`better-sqlite3` WAL + FTS5) and local disk media/backup directories (`data/db`, `data/media`, `data/backups`), deploy it on a persistent-volume container/VPS host (Docker Compose + Caddy below). Ephemeral serverless hosts without persistent writable storage (such as default Vercel Functions) require migrating the database and media storage externally first.

### Docker Compose + Caddy Reverse Proxy
```bash
# 1. Configure .env with your production SITE_URL, RP_ID, RP_ORIGIN, and BOOTSTRAP_SECRET
# 2. Build and start the stack
docker compose up -d --build

# 3. Verify health check
curl -i http://localhost:8080/api/health
```
Persistent Docker volumes:
- `archive_db` mounted at `/data/db` (stores `archive.db`, WAL files, and `/data/db/backups` snapshots)
- `archive_media` mounted at `/data/media` (stores transcoded `.webp` images and attachments)
- `archive_tmp` mounted at `/data/tmp`

---

## 6. Maintenance, Backups & Disaster Recovery

See [`docs/RECOVERY.md`](docs/RECOVERY.md) for the complete Disaster Recovery & Device Replacement Runbook.

```powershell
# Run nightly maintenance (session/challenge cleanup, auto-revision thinning, FTS5 check, WAL checkpoint, and hot VACUUM INTO backup)
npx.cmd tsx scripts/maintenance.ts

# Run a full clean-directory backup -> restore -> integrity & foreign-key drill
npx.cmd tsx scripts/maintenance.ts --restore-drill

# SSH break-glass CLI: generate a 15-minute single-use link to replace a lost primary admin device
npm.cmd run auth:replace-admin-link
```

For automated off-site encrypted Restic backups + Healthchecks.io heartbeat pings on a Linux host, configure `RESTIC_REPOSITORY`, `RESTIC_PASSWORD`, and `HEALTHCHECKS_PING_URL` and schedule [`scripts/backup-offsite.sh`](scripts/backup-offsite.sh).

---

## 7. Verification & Testing Suite

All automated tests run against an isolated test database (`./data/db/test-archive.db`) and isolated media/backup directories (`./data/test-media`, `./data/test-backups`), leaving your live database (`./data/db/archive.db`) untouched.

```powershell
# Run TypeScript typecheck / lint verification
npm.cmd run lint

# Run the complete Vitest test suite (M1 through M10 + Remediation Audit Regression Tests)
npx.cmd vitest run
```
