# DATABASE.md — Current Database Audit & Local PostgreSQL 19 Migration Plan

## 1. Current Local Environment Audit (Measured)

Audited directly on the target Windows workstation on 2026-12-01 (read-only):

| Parameter | Measured Value | Assessment |
|---|---|---|
| OS & Hardware | Windows, Intel Core i5-8400 @ 2.80 GHz, 15.9 GB RAM | Meets commercial local-first profile |
| PostgreSQL Installed | **Yes — PostgreSQL 19.0** (`C:\Program Files\PostgreSQL\19\bin\psql.exe`) | Ready; add `bin` to PATH or configure binary path in Phase 02 |
| Windows Service | `postgresql-x64-19` — **Running** (`Status: 4`) | Active and healthy |
| Port `5432` | **In use** (listening by `postgresql-x64-19`) | Available for local `socialscout` database |
| Drive `C:` Free Space | **6.36 GB free** (111.81 GB used) | **CRITICAL RISK** — do NOT store large Parquet/Overture caches or heavy PG tablespaces on `C:` |
| Drive `E:` Free Space | **875.93 GB free** (55.56 GB used) | Recommended volume for SocialScout data, PG tablespace, backups & DuckDB caches |
| Drive `F:` Free Space | **232.05 GB free** (66.04 GB used) | Secondary available storage |
| Current SQLite DB | `C:\Users\janid\AppData\Roaming\social-media-acquisition-os\agent-os-data\agent-os.db` | **776 KB**, 27 tables (WAL mode) — very low migration volume |

> **Important Phase 01 Rule**: The existing SQLite database was inspected read-only and was NOT modified, deleted, or replaced during Phase 01.

---

## 2. Current SQLite Schema Inventory (27 Tables)

1. **Configuration & Security**: `settings`, `ai_connections`, `ai_models`, `ai_provider_health`, `social_accounts`.
2. **AI Optimization & Usage**: `ai_usage`, `ai_cache`.
3. **CRM & Pipeline**: `businesses`, `website_audits`, `leads`, `lead_scores`, `campaigns`, `campaign_leads`.
4. **Engagement & Content**: `engagement_drafts`, `engagement_history`, `content_items`, `analytics_events`.
5. **Orchestration & Reliability**: `agents`, `agent_runs`, `task_queue`, `task_attempts`, `task_checkpoints`, `action_dedupe_ledger`, `scheduled_jobs`, `agent_memory`, `reliability_events`, `activity_logs`.

---

## 3. Phase 02 Local PostgreSQL + Drizzle ORM + `pg-boss` Migration Design

### Target Architecture
- **Database**: Dedicated local PostgreSQL 19 database `socialscout` with dedicated role `socialscout_app` (least-privilege credentials stored in OS `safeStorage`).
- **Storage Placement**: Configure PostgreSQL tablespace or backup/DuckDB data directories on `E:\SocialScoutData` (875+ GB free) to protect the `C:` system drive (only 6.36 GB free).
- **ORM & Migrations**: Drizzle ORM (`drizzle-orm/node-postgres`) + `drizzle-kit` generating deterministic PostgreSQL SQL migrations (`drizzle-pg/`).
- **Job Queue (`pg-boss`)**:
  - Replaces custom SQLite `task_queue` polling with battle-tested PostgreSQL `SKIP LOCKED` transactions via `pg-boss`.
  - Preserves idempotency keys (`singletonKey`), retry backoff, expiration, dead-letter tracking, cron schedules (`boss.schedule`), and crash-safe recovery.
- **Neon PostgreSQL Compatibility**:
  - Use standard PostgreSQL types (`uuid`, `text`, `integer`, `boolean`, `jsonb`, `timestamptz`), avoiding Windows-only extensions.
  - Use pooled connection string via `pg.Pool` with configurable SSL (`sslmode=require` for Neon cloud, disabled for `127.0.0.1`).

### Safe Zero-Data-Loss Migration Strategy (Phase 02)
1. Take a verified SQLite backup snapshot before touching any data.
2. Run Drizzle PostgreSQL migrations to create all tables + indexes in `socialscout`.
3. Run an idempotent Node.js data-migrator script copying all existing rows (`settings`, `ai_connections`, `social_accounts`, `businesses`, `leads`, `campaigns`, `engagement_drafts`, `agent_memory`, etc.) from SQLite to PostgreSQL while preserving all IDs and encrypted secret references.
4. Verify row counts and foreign-key integrity on every table.
5. Keep the archived SQLite file as a read-only rollback backup until Phase 02 acceptance tests pass 100%.
