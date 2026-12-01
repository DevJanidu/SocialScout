# DECISIONS.md — Architecture Decision Records (ADRs)

## ADR-001: Local-First Modular Monolith with Electron + Fastify
- **Decision**: Keep all domain logic inside `src/core/` independent of Electron (`src/electron/`), using a single modular monolith with an independent background worker rather than microservices, Redis, or Kubernetes.
- **Rationale**: Runs smoothly on standard 16 GB RAM / Core i5 Windows laptops with zero cloud infrastructure cost while remaining portable to a cloud Fastify backend later.

## ADR-002: Local PostgreSQL 19 + Drizzle ORM + `pg-boss` (Neon-Compatible)
- **Decision**: Migrate from SQLite WAL to local **PostgreSQL 19** (already installed and running as `postgresql-x64-19` on port `5432`) with Drizzle ORM and `pg-boss` in Phase 02.
- **Rationale**: Eliminates SQLite write-lock contention during 30–60+ day continuous multi-agent operation, provides transactional `SKIP LOCKED` job queues via `pg-boss`, and enables 1-config migration to **Neon PostgreSQL** in the future.

## ADR-003: Dedicated `E:` Storage Volume for Data, Backups & DuckDB Caches
- **Decision**: Place DuckDB Overture Maps caches, database backups, and heavy tablespace data on `E:` (875.93 GB free) rather than `C:` (only 6.36 GB free).
- **Rationale**: Prevents OS disk exhaustion on the system drive during geographic dataset processing and multi-month operation.

## ADR-004: FreeLLMAPI as Primary Intelligence Engine (`free_only` Default)
- **Decision**: Default SocialScout to `free_only` intelligence mode with FreeLLMAPI (`35,000` daily request limit) as the primary engine and deterministic TypeScript for all non-AI logic. Unconditionally block paid/premium providers in `free_only` mode.
- **Rationale**: Ensures SocialScout remains 100% operational even when Codex, Claude, and Antigravity are disconnected or subscriptions expire, with zero risk of silent paid API spend.

## ADR-005: Zernio as Managed Social Media Integration Layer
- **Decision**: Use Zernio's official REST API (`https://zernio.com/api/v1`) for Instagram and TikTok OAuth, account health (`GET /v1/accounts/{id}/health`), publishing, scheduling, analytics, and own-post comment management.
- **Rationale**: Avoids requiring individual users to apply for Meta/TikTok developer apps while staying 100% within official platform permissions and automatic token refresh.

## ADR-006: Overture Maps Places (CDLA-Permissive-2.0) + DuckDB for Commercial Discovery
- **Decision**: Use Overture Maps Places GeoParquet queried via DuckDB (supplemented by Foursquare OS Places and optional Instagram Business Discovery verification) as the primary commercially licensed business discovery source in Phase 03.
- **Rationale**: Free, globally comprehensive (US, UK, AU, CA, UAE), commercially permissible under CDLA-Permissive-2.0 without copyleft share-alike obligations, and requires zero unauthorized scraping.

## ADR-007: Strict User-Assisted Boundary for Third-Party Social Engagement & TikTok Discovery
- **Decision**: Never implement stealth browser scraping, auto-following, or unsolicited automated commenting on third-party Instagram/TikTok accounts. Route unsupported third-party engagement and TikTok profile review to the User-Assisted Engagement Queue.
- **Rationale**: Protects user accounts from permanent suspension and complies with Meta and TikTok developer terms.
