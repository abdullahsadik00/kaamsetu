# 13 — KaamSetu Deployment, Operations and Release Management

> **Source of truth for:** environments, CI/CD, hosting, monitoring, backups, and how releases are made.
> **Status (20 Nov 2026):** pilot staging hosting decided (D-026): Render free web service (Singapore) + Supabase free PostgreSQL (Mumbai), defined in `render.yaml`; nightly encrypted backup in `.github/workflows/backup-staging.yml`; uptime ping from an external monitor. App builds run on EAS (`mobile/eas.json`; local Windows builds hit the 260-character path limit). **23 Nov 2026 (D-046):** that free setup is now production until KaamSetu earns; there is no separate always-on staging.

## 1. Environments

| Environment | Purpose | Data | When needed |
|---|---|---|---|
| development | Your PC. Local PostgreSQL (or Docker), Expo dev build | Synthetic seed | Phase 3 (PostgreSQL install pending, Q-02) |
| staging | Production-like; test builds for you and pilot testers | Synthetic + test accounts | **Not kept while on free tiers (D-046)**: local + CI instead; comes back with paid hosting |
| production | Pilot business, then paying tenants | Real | The free Render + Supabase server (D-046) |

## 2. Hosting

### Pilot staging (D-026, ₹0/month)

| Component | Choice | Notes |
|---|---|---|
| API | Render free web service `kaamsetu-api-staging`, Singapore, from `render.yaml` | Deploys on every push to `main`; start command runs `prisma migrate deploy` first; `TRUST_PROXY=1`; sleeps after 15 min without traffic |
| Database | Supabase free, Mumbai (`ap-south-1`) | Use the **session pooler** connection string (IPv4); 500 MB; pauses after 7 idle days |
| Keep-alive and uptime | External monitor (UptimeRobot free) on `GET /health` every 5 min | `/health` touches the database, so it keeps both Render and Supabase awake and alerts by email when down |
| Backups | GitHub Actions nightly `pg_dump` → GPG AES-256 → artifact, 14 days | Secrets `STAGING_BACKUP_DATABASE_URL`, `STAGING_BACKUP_PASSPHRASE`; app schema only; restore proven by `restore-test.yml` (monthly and on demand, T5.7) |
| Files | Cloudflare R2 free (10 GB) | Added with photos (T4.8) |
| App builds | EAS Build, `preview` profile (APK pointing at staging) | Same EAS signing key as development builds |

### Production on free tiers (D-046, 23 Nov 2026)

The pilot setup above, with `NODE_ENV=production` (the server will not start without `SENTRY_DSN`, `SUPPORT_EMAIL`, `SUPPORT_WHATSAPP`). Address unchanged. Limits to watch: Render 750 free hours a month for the whole workspace (one always-awake service uses ~744, so never add a second awake free service), Supabase 500 MB (backup run fails at 400 MB), Supabase pauses after a week without activity (the app and nightly backup keep it active).

**Move to paid** at the first of: first paying business, database ≥ 400 MB, Render hours or sleeping causing trouble, more than about 3 businesses using it daily. Shortlist: DigitalOcean Bangalore (App Platform + managed Postgres with point-in-time recovery, ~₹1,700/month), Render paid + Supabase Pro (~₹2,700/month, API stays in Singapore), AWS Lightsail Mumbai (we run the server). Steps: `RUNBOOK.md` §10.

### Production when paid (proposal: Q-09 paid part)

Criteria: Indian or nearby region, managed PostgreSQL with automated backups and point-in-time recovery, low fixed cost for a solo developer, simple deploys.

| Component | Proposal |
|---|---|
| API | One container (Dockerfile) on a managed container platform, or one small VM in Mumbai region |
| Database | Managed PostgreSQL 16+ with daily snapshots + point-in-time recovery |
| Files | S3-compatible private bucket (photos, bill PDFs) |
| Mobile builds | Expo EAS Build; updates through Google Play internal testing track, then production |
| Over-the-air JS updates | EAS Update for bug fixes only; native changes go through Play Store |
| Push | Expo Notifications (FCM underneath) |

Any choice must be recorded in `DECISION_LOG.md` with cost per month.

## 3. CI/CD

Phase 3 foundation (task T3.9). **Implemented 19 Nov 2026** in `.github/workflows/ci.yml` for the push/PR checks below; deploy steps come with staging (T3.10). Mobile lint and type-check are non-blocking until the shell replaces the Expo demo template (T3.6).
- On every push: install, lint, type-check, unit tests for mobile and backend; backend integration tests against a PostgreSQL service container.
- On merge to `main`: build the backend image, run migrations against staging, deploy to staging.
- Production deploy: manual trigger from a tagged release, after staging check.
- Database migrations: Prisma Migrate, forward-only, reviewed SQL, run before the new API version starts; destructive changes split into expand → migrate data → contract releases.

## 4. Monitoring and alerts

**Free phase (D-046):** UptimeRobot every 5 min with push to the phone, Sentry alerts (app or email), GitHub notifications for failed workflows (backup, database size ≥ 400 MB, near-empty dump), Render email on failed deploy. Setup: `RUNBOOK.md` §9. Targets below apply once paid.

- Uptime check on `/health` every minute; alert on 2 failures.
- Error tracking for API and app (Sentry or equivalent).
- Alerts to your phone for: API down, error spike, failed backup, DB storage > 80 %.
- Weekly glance at: sync `NEEDS_ATTENTION` count, failed photo uploads, OTP delivery failures.

## 5. Backup and recovery

**Pilot staging (20 Nov 2026):** nightly `backup-staging.yml` (02:00 IST) dumps the `public` schema, encrypts it with `STAGING_BACKUP_PASSPHRASE` and keeps it 30 days (14 until D-046); the run also fails when the dump is almost empty or the database is ≥ 400 MB. `restore-test.yml` restores the newest one into a clean PostgreSQL 17 and checks migrations and row counts (first run: 5 s). To restore for real: download the artifact, `gpg -d <file>.dump.gpg > db.dump`, then `pg_restore --clean --no-owner --schema=public -d "<target URL>" db.dump`. Without the passphrase (in your password manager) the backups cannot be opened. There is no point-in-time recovery on the free plan: at most one day of data can be lost.

### Setting up the pilot business (until T4.1/T4.2)

From `backend/`, with `DATABASE_URL` (Supabase session pooler) and `OTP_HASH_SECRET` (copied from Render › Environment) set in that PowerShell window only:

- `npm run pilot -- create-business --name "…" --phone <business mobile> --city Pune --owner-name "…" --owner-phone <owner mobile> --yes` prints the owner's 7-day invite code.
- `npm run pilot -- add-staff --business-phone <business mobile> --name "…" --phone <mobile> --role senior|helper --yes`, then the owner invites them in the app (More › Employees).
- `npm run pilot -- owner-invite --business-phone … --yes` issues a new owner code; `npm run pilot -- list --business-phone …` shows who has joined.

The script prints the target database host and changes nothing without `--yes`.

**Monthly:** `npm run pilot -- purge-closed` (dry run), then with `--yes`, permanently removes businesses closed by "Delete my account" more than 30 days ago, as the privacy policy promises.


- Automated daily database backup + point-in-time recovery, retained ≥ 14 days in pilot, ≥ 30 days at launch.
- Object storage versioning on.
- **Restore test before pilot and every quarter**: restore to a scratch database, run a checksum query, record the time it took.
- Targets for pilot: lose at most 1 hour of server data (RPO), back online within 4 hours (RTO). Field data on phones is not lost in either case because the outbox resends it.

## 6. Release management

- App version: `MAJOR.MINOR.PATCH` (semver) in `app.json`, with an always-increasing Android `versionCode`. API version in the URL (`/api/v1`) changes only for breaking changes.
- Backend must support the **previous app version** at all times, because technicians update late. Breaking API changes need a new endpoint or field, not a changed one.
- Each release: changelog entry, tag `vX.Y.Z`, staging check, real-device smoke test (core loop + offline), then production.
- Minimum supported app version is enforced by the API (`426 Upgrade Required` with a friendly "Please update the app" screen) only when truly necessary.

## 7. Runbook

Written 22 Nov 2026 for pilot staging: **`docs/RUNBOOK.md`**. Update it when production is chosen (T6.1). It covers how to: deploy, roll back, restore a backup, revoke a lost device, rotate secrets, handle a suspected data breach (who to tell, by when), and answer "my work is not sending".
