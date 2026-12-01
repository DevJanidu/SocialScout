# CHANGELOG.md — SocialScout Engineering History

## [Phase 07 — Production Audit & 30-Day Pilot Readiness] - 2026-12-01
### Added
- Created `PRODUCTION_READINESS.md` with full functional, security, lead-quality, and performance audit results plus 30-day pilot operating guide.
- Added `PilotTrackerService` (`src/core/analytics/pilot-tracker.ts`) supporting 30, 50, and 60-day internal pilot reporting windows with honest 30-day completion gating.
- Added `sanitizeUntrustedText()` prompt-injection defense in `FreeIntelligenceService` and `< 3 GB` low-disk-space monitoring in `ResourceMonitor`.
- Added `tests/phase7-production-readiness.test.ts` (10-business lead quality validation benchmark achieving 100% precision and 0 false positives).
### Fixed
- Remediated high-severity `zod` vulnerability (`GHSA-mrhx-c7xc-m3w5`) by upgrading to `zod 4.6.7` and updating `updateAIConnectionSchema` for Zod v4 partial semantics (`0` high/critical prod vulnerabilities).
- Removed remaining 4 user-facing em dashes across renderer components for strict `UI_STANDARD.md` compliance.

## [Phases 02–06 — PostgreSQL 19, Discovery, Qualification, Engagement & Daily Operations] - 2026-12-01
### Added
- **Phase 02**: 24-table Drizzle PostgreSQL schema, least-privilege RLS (`socialscout_app`), SQLite -> PG migrator, 11 `pg-boss` durable queues, `pg_dump` backup/restore, localhost Bearer token auth, and `CA`/`AE` markets.
- **Phase 03**: Overture Maps Places + DuckDB (`@duckdb/node-api`) discovery provider, deterministic identity matcher, canonical cross-platform dedupe, cursor-resumable `AutonomousDiscoveryEngine`, and upgraded Discovery UI.
- **Phase 04**: Multi-stage SSRF-protected 7-state website investigator, 5-factor 100-point lead qualifier (`80/100` threshold, deterministic pre-gates blocking AI hallucinations), router invalid-JSON fix, gateway restart stale-socket retry, and Leads CRM search/filter/sort.
- **Phase 05**: `PlatformAdapterRegistry` (IG/TikTok/FB/LinkedIn), `SmartEngagementEngine` (0/1/2-post cap, FreeLLMAPI comment intelligence + similarity guard, assisted workflow, interaction history), `ZernioPublishingService` (idempotent ambiguous-failure reconciliation), `IncomingEngagementService` (24h DM window + sensitive escalation), and upgraded Engagement Queue UI.
- **Phase 06**: Deterministic `DailyOperationsEngine` (8h work sessions, Start Work preflight, Pause/Resume/Breaks, 30 IG / 30 TikTok targets, 8 provider states, i5/16GB resource guardrails, Emergency Stop, and JSON/Markdown/CSV daily reports).

## [Phase 01 — Technical Audit & Feasibility] - 2026-12-01
### Added
- Adopted permanent Master Product & Engineering Standard in `MASTER.md`.
- Created complete Phase 01 architecture and audit documentation: `ARCHITECTURE.md`, `DATABASE.md`, `INTEGRATIONS.md`, `SECURITY.md`, `ROADMAP.md`, `DECISIONS.md`, `TESTING.md`, and `CHANGELOG.md`.
- Completed read-only Windows environment & PostgreSQL 19.0 readiness audit (identified `postgresql-x64-19` running on port `5432` and `C:` low disk space `6.36 GB` vs `E:` `875.93 GB`).
- Documented Zernio Instagram/TikTok capability matrix and commercially permitted discovery feasibility matrix (Overture Maps Places CDLA-Permissive-2.0 via DuckDB, Instagram Business Discovery limits, TikTok commercial API blocker).

## [Pre-Phase 01 Foundation & UI Standardization] - 2026-12-01
### Added
- Bundled SocialScout rounded-square app icon (`.ico`, `.png`, tray, in-app brand mark) and local `@fontsource-variable/inter` typography with smooth Windows ClearType rendering.
- Implemented browser-grade Back/Forward navigation history (titlebar buttons, Windows `app-command` mouse side buttons, `Alt+Left`/`Alt+Right`, `popstate`).
- Implemented `UI_STANDARD.md` design system, 24x24 SVG feature icon registry, truthful Home Overview states, and verified 11 live Electron visual captures.
- Implemented Independent Free AI Operations (`free_only` default mode, `FreeIntelligenceService`, `AutonomousLeadQualifier`, `35,000` FreeLLMAPI daily request limit, `tests/independent-free-ai.test.ts`).
- Implemented Phase 2.1 Zernio connection foundation with `GET /v1/accounts/{id}/health` and safe main-process avatar `data:` URI caching.
- Implemented Native AI Account Authentication (14-state machine), live Codex app-server usage dashboard, FreeLLMAPI Desktop `127.0.0.1:31415` detection, 99% reliability chaos suite, and SQLite WAL core foundation.
