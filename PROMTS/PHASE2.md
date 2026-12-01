# PHASE 02 — LOCAL POSTGRESQL AND PRODUCTION INFRASTRUCTURE

Read MASTER.md and all Phase 01 findings.

Implement the secure infrastructure foundation for SocialScout.

## 1. Local PostgreSQL

Use a supported PostgreSQL version installed locally on Windows.

Prefer a native PostgreSQL service for the initial desktop deployment unless the existing environment requires another approach.

Do not require Neon, Docker or cloud database subscriptions for local operation.

Use:

- PostgreSQL.
- Drizzle ORM.
- Drizzle Kit.
- Node.js pg connection pooling.
- Version-controlled migrations.

Configure PostgreSQL for localhost access only.

Create a dedicated SocialScout database and least-privilege application database role.

Do not run normal application operations using a PostgreSQL superuser.

Use separate migration privileges where practical.

Store database credentials securely.

Initial resource configuration should be conservative for a Windows computer with 16GB RAM and an older Intel i5 processor.

Start with a small connection pool and limited worker concurrency. Measure performance before increasing resource usage.

## 2. SQLite migration

Preserve the existing SQLite database.

Implement a repeatable migration process that:

- Creates a verified backup.
- Inspects the existing schema.
- Maps data types and identifiers.
- Migrates application records.
- Preserves relationships.
- Verifies record counts.
- Checks referential integrity.
- Validates important settings.
- Prevents duplicate migrations.
- Supports rollback before production cutover.

Preserve existing social media and AI integrations.

Migrate credential references safely without exporting secrets into plaintext logs or SQL dumps.

Do not remove the original database until the PostgreSQL migration is verified.

## 3. Production database schema

Design normalized tables for:

- users
- workspaces
- workspace_members
- campaigns
- social_accounts
- ai_providers
- business_candidates
- businesses
- business_profiles
- business_evidence
- leads
- website_audits
- social_posts
- engagement_drafts
- engagement_history
- approval_records
- agent_sessions
- tasks
- scheduled_posts
- ai_usage
- provider_limits
- daily_reports
- audit_logs
- settings

Reuse existing equivalent tables where appropriate.

Implement workspace IDs, foreign keys, uniqueness constraints, indexes, timestamps and explicit lifecycle states.

Design customer isolation from the beginning.

Use PostgreSQL row-level security where appropriate and test that one workspace cannot access another workspace's records.

## 4. Persistent job queue

Integrate pg-boss using PostgreSQL.

Create independently managed job types for:

- Business discovery.
- Profile verification.
- Website investigation.
- AI qualification.
- Post analysis.
- Engagement drafting.
- Scheduled publishing.
- Account health checks.
- Daily reporting.
- Data maintenance.
- Backup verification.

Use pg-boss and application records consistently. Avoid competing sources of truth for task status.

Implement:

- Durable jobs.
- Job leases and recovery.
- Bounded retries.
- Exponential backoff.
- Dead-letter handling.
- Idempotency.
- Cancellation.
- Priorities.
- Concurrency controls.
- Provider-specific cooldowns.
- Graceful shutdown.

Treat external side effects as potentially uncertain after a crash. Verify their status before retrying.

## 5. Independent background worker

Separate the worker runtime from the renderer.

Closing the dashboard must not interrupt eligible jobs when background mode is enabled.

Implement:

- Worker supervision.
- Health monitoring.
- Heartbeats.
- Crash recovery.
- Resource limits.
- Controlled startup.
- Graceful shutdown.
- Prevention of duplicate worker processes.

Do not require multiple permanently running AI agents.

## 6. Security

Implement secure Electron architecture:

- Context isolation.
- Restricted preload API.
- IPC allowlists.
- Input validation.
- Renderer sandboxing where compatible.
- Content Security Policy.
- Safe external URL handling.
- No direct renderer database access.
- No direct renderer access to secrets.

Keep local backend access restricted to authorized application processes.

Use the operating system's secure credential storage.

Prevent sensitive values from appearing in frontend state, logs and diagnostic exports.

## 7. Database backup and restoration

Implement:

- Configurable automated pg_dump backups.
- Secure backup storage.
- Backup retention rules.
- Backup integrity checks.
- Restore into a separate test database.
- Clear backup and restore status in Settings.

Never overwrite the primary database during routine restore testing.

Provide a safe recovery procedure for disk failure or accidental data loss.

## 8. Future Neon compatibility

Keep database connection configuration portable.

Do not use Windows-specific SQL or unnecessary database extensions.

Document future migration requirements for Neon PostgreSQL, including pooled versus direct connections, queue compatibility, migrations and compute availability.

## 9. Acceptance tests

Test:

- Clean database initialization.
- SQLite migration.
- Data integrity.
- Application restart.
- PostgreSQL restart.
- Worker crash recovery.
- Duplicate job prevention.
- Job cancellation.
- Workspace isolation.
- Credential protection.
- Backup and restoration.
- Existing integration functionality.

Launch the application and verify its actual behavior.

Update DATABASE.md, SECURITY.md, ARCHITECTURE.md, TESTING.md and PROGRESS.md.

Do not begin Phase 03 until this foundation has passed its acceptance tests.

Begin Phase 02 now.