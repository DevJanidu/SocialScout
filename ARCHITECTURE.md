# ARCHITECTURE.md — SocialScout System Architecture & Phase 01 Capability Audit

## 1. Architectural Pattern: Modular Monolith + Independent Background Worker

SocialScout is structured as a **local-first modular monolith** with clean domain boundaries so all core business logic (`src/core/`) remains independent of Electron (`src/electron/`) and can run either inside the desktop app or inside a standalone Node.js / Fastify cloud backend (Neon PostgreSQL compatible).

```mermaid
flowchart LR
  UI["Electron Renderer (React + Vite + Tailwind)"] -->|Restrictive IPC| Main["Electron Main Process"]
  Main --> Core["Core Modular Monolith (src/core)"]
  Core --> API["Local Fastify Internal API (127.0.0.1)"]
  Core --> Worker["Background Orchestrator & Worker Loop"]
  Worker --> Queue["Job Queue (Current: SQLite task_queue -> Phase 02: pg-boss)"]
  Core --> DB["Database (Current: SQLite WAL -> Phase 02: Local PostgreSQL 19)"]
  Core --> AI["Intelligence Router (FreeLLMAPI Primary / Free Only Default)"]
  Core --> Social["Zernio Managed Social Adapter (Instagram / TikTok)"]
  Core --> Audit["Playwright SSRF-Guarded Website Auditor"]
  Core --> Geo["Phase 03: DuckDB + Overture Maps Places Pipeline"]
```

### Independent Module Boundaries (`src/core/`)
- `ai/`: Provider adapters (`freellmapi`, `ollama`, `openai-compatible`, `anthropic-compatible`, `gemini`, CLI runtimes), `AIAuthManager` (14-state machine), `IntelligenceRouter` (`free_only` default), `AIRequestCache`, `AIUsageTracker`, `FreeIntelligenceService`.
- `discovery/`: `BusinessDiscoveryService` (normalization, dedupe, CSV/manual ingestion) and `AutonomousLeadQualifier` (deterministic pre-gates + FreeLLMAPI authenticity check + minimal rejection dedupe).
- `auditing/`: `WebsiteAuditEngine` (deterministic HTTP/Playwright checks behind `url-guard.ts` SSRF protection).
- `scoring/`: `LeadScoringService` (explainable 0–100 deterministic scoring).
- `engagement/`: `EngagementService` (duplicate-protected user-assisted draft queue).
- `social/`: `ZernioService` (official REST API + `GET /v1/accounts/{id}/health` + safe main-process avatar caching), `SocialAccountService`, `PlatformCapabilityValidator`.
- `orchestrator/`, `queue/`, `scheduler/`, `reliability/`: Persistent queue, 7 agents, timezone-aware cron scheduler, independent OS watchdog, `MasterSupervisor`, `ResilientTaskRunner`, `AgentMemoryService`.
- `security/` & `logging/`: Electron `safeStorage` (Windows DPAPI) + AES-256-GCM vault, URL/SSRF validator, Pino secret-redacted logger.

---

## 2. Phase 01 — Complete Existing Application Capability Audit

Every subsystem was audited directly against source code and live runtime tests (never confusing UI presence with backend capability):

| Subsystem / Feature | Classification | Evidence & Notes |
|---|---|---|
| Electron Desktop Shell, Restrictive IPC & Preload | **Implemented and verified** | Context isolation, sandboxed renderer, native Back/Forward (`app-command`), custom SocialScout icon & tray (`src/electron/`). |
| Frontend Design System & Light/Dark Themes | **Implemented and verified** | Bundled Inter Variable font, `UI_STANDARD.md` tokens, 24x24 SVG registry, 11 live Electron captures with 0 overflow & 0 broken images. |
| SQLite WAL Database (27 Tables, Drizzle ORM) | **Implemented and verified** | `776 KB` live DB; WAL mode, foreign keys, backup & hot restore verified in tests. |
| Local PostgreSQL 19 + `pg-boss` Queue | **Implemented and verified** | 24-table Drizzle schema, least-privilege RLS (`socialscout_app`), SQLite migrator, 11 `pg-boss` queues, `pg_dump` backup/restore verified against live PostgreSQL 19.0 (`tests/phase2-postgres-foundation.test.ts`). |
| OS-Backed Credential Storage (DPAPI / `safeStorage`) | **Implemented and verified** | API keys encrypted at rest, never sent to renderer, redacted in Pino logs. |
| FreeLLMAPI Primary Intelligence Engine (`free_only`) | **Implemented and verified** | Live desktop gateway on `127.0.0.1:31415`, dynamic `/v1/models`, `auto` routing, structured JSON, `35,000` daily limit, stale-socket restart recovery, strict zero-premium enforcement (`tests/independent-free-ai.test.ts`, `tests/phase4-intelligence-qualification.test.ts`). |
| Codex / Antigravity / Claude Optional Integrations | **Implemented and verified** | 14-state auth machine, live Codex app-server usage, Antigravity ACP code flow, Claude CLI/API compliance (`tests/native-ai-auth.test.ts`). |
| Zernio Account Connection & Health Monitoring | **Implemented and verified** | Verified Instagram & TikTok discovery, `GET /v1/accounts/{id}/health`, safe main-process avatar caching, 7 health states (`tests/zernio-integration.test.ts`). |
| Zernio Content Publishing, Scheduling, Analytics & Inbox | **Implemented and verified** | Standardized `PlatformAdapterRegistry`, IG (`post|reel|story|carousel`) & TikTok (`video|photo`) format/permission checks, idempotent ambiguous-failure reconciliation, and authorized incoming comment/DM automation (`tests/phase5-engagement-social.test.ts`). |
| Automated Business Discovery (Overture Maps / DuckDB) | **Implemented and verified** | `@duckdb/node-api` selective GeoParquet queries, deterministic identity matching, canonical cross-platform dedupe, and cursor-resumable `AutonomousDiscoveryEngine` (`tests/phase3-business-discovery.test.ts`). |
| Target Markets (`US`, `UK`, `AU`, `CA`, `AE` / Dubai) | **Implemented and verified** | All 5 markets configured in `TARGET_COUNTRIES` and verified in Overture geographic isolation tests. |
| Website Investigation & 7-State Opportunity Classifier | **Implemented and verified** | Multi-stage SSRF-protected `investigateBusinessWebsite` + 5-factor 100-point `qualifyLeadPhase4` (`tests/phase4-intelligence-qualification.test.ts`). |
| Deterministic Lead Scoring & Autonomous Qualification | **Implemented and verified** | 5-factor 0-100 scoring (`30/30/15/15/10`, threshold `80/100`), deterministic mandatory eligibility blocking AI hallucinations (`0` tokens), and FreeLLMAPI authenticity check. |
| Smart Engagement Engine & User-Assisted Review Queue | **Implemented and verified** | Up to 2 relevant posts/business, FreeLLMAPI comment intelligence + similarity guard, Edit/Approve/Reject/Skip/Open/Copy/Mark Completed UI, and full interaction history (`tests/phase5-engagement-social.test.ts`). |
| Automated Third-Party Instagram/TikTok Outbound Commenting | **Blocked by external permissions** | Neither Meta Graph API nor TikTok API authorizes unsolicited automated commenting on arbitrary third-party business posts. Permanently routed to the user-assisted workflow. |
| Agent Orchestrator, Scheduler, Watchdog & Supervisor | **Implemented and verified** | 100-task chaos benchmark passed at 100% completion/recovery with 0 internal failures (`tests/reliability-chaos.test.ts`). |
| Central Daily Operations, Work Sessions, Breaks & Daily Reports | **Implemented and verified** | Deterministic `DailyOperationsEngine` (`daily-operations-engine.ts`) with Start Work preflight, 8h sessions, 30 IG / 30 TikTok targets, 8-state provider monitoring, i5/16GB resource guardrails, breaks, restart persistence, Emergency Stop, and JSON/Markdown/CSV daily reports (`tests/phase6-daily-operations.test.ts`). |

---

## 3. Cloud / Neon PostgreSQL Migration Compatibility

- All domain repositories operate strictly through Drizzle ORM query builders (zero Electron imports in `src/core/`).
- Moving from local PostgreSQL 19 (Phase 02) to **Neon PostgreSQL** requires only swapping the `DATABASE_URL` connection string and SSL configuration, with zero schema rewrites.
- Background jobs in `pg-boss` run directly on the same PostgreSQL database, eliminating any need for Redis or external brokers.
