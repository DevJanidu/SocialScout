# MASTER.md — SocialScout Master Product & Engineering Standard

> Permanent engineering and product standard for SocialScout (adopted from `PROMTS/INSTRUCTIONS.md`).

## 1. Product Objective

SocialScout is a commercial-grade, local-first desktop client acquisition and social media management platform designed for continuous real-world operation over 30, 50, 60, or more days.

Its purpose is to help freelancers and businesses:
- Discover genuine potential clients across configurable target markets and industries.
- Verify business identities, social profiles, locations, and recent activity.
- Investigate existing websites and surface real upgrade opportunities.
- Prepare genuine, personalized engagement drafts for human review.
- Manage authorized social media publishing and measure acquisition performance.

## 2. Permanent Technology Decisions

- **Desktop runtime**: Electron (strict context isolation, sandboxed renderer, restrictive IPC).
- **Frontend**: React, TypeScript, Vite, Tailwind CSS, Radix/shadcn-style primitives, Zustand, TanStack Query.
- **Backend**: Node.js + Fastify modular monolith with an independent background worker architecture.
- **Database**: Local **PostgreSQL 19** (migrating from current SQLite WAL in Phase 02) via **Drizzle ORM** and **Drizzle Kit**, preserving clean compatibility with future **Neon PostgreSQL** cloud migration.
- **Job Queue**: PostgreSQL-backed **pg-boss** (migrating from current SQLite `task_queue` in Phase 02).
- **Primary AI Intelligence Engine**: **FreeLLMAPI** (`free_only` default mode). Premium AI engines (Codex, Claude, Antigravity, OpenAI/Anthropic/Gemini APIs) are strictly optional and never required for daily operation.
- **Social Media Integration**: **Zernio** for authorized social media account management, publishing, scheduling, analytics, and supported inbox workflows.
- **Browser & Website Auditing**: **Playwright** (permitted website auditing and authorized workflows only; never unauthorized scraping or stealth bypasses).
- **Geographic Dataset Processing**: **DuckDB** (where useful for querying Overture Maps Places GeoParquet datasets).
- **Validation, Logging & Testing**: Zod, Pino (secret-redacted), Vitest, Playwright.
- **Infrastructure discipline**: No unnecessary microservices, Redis, Kubernetes, or paid cloud infrastructure.

## 3. Core Product Workflow

1. User connects social media accounts (via Zernio) and FreeLLMAPI.
2. User configures target market(s) and industry.
3. User presses **Start work**.
4. SocialScout discovers candidate businesses from commercially permitted sources.
5. Deterministic rules verify identities, locations, follower floors, and recent activity.
6. Website auditor investigates existing websites safely (SSRF-protected).
7. Weak, duplicate, or unverified candidates are rejected and cached minimally in deduplication memory.
8. Only sufficiently verified opportunities are promoted to the permanent **Leads CRM**.
9. Up to two relevant recent posts per qualified business are selected.
10. **FreeLLMAPI** generates personalized, non-promotional comment drafts.
11. User reviews and approves prepared engagement.
12. Officially authorized actions execute via Zernio; unsupported third-party actions route to the user-assisted workflow.
13. Daily reports and persistent progress survive restarts, outages, and rate limits.

## 4. Initial Target Markets & Daily Workload Targets

### Configurable Target Markets
- United States (`US`)
- United Kingdom (`UK`)
- Australia (`AU`)
- Canada (`CA`)
- United Arab Emirates (`AE`, including Dubai)

Initial industry priority: **Salons and Spas** (extensible to any industry without architectural changes).

### Daily Operating Workload Targets (Never Sacrifice Quality for Volume)
- 30 qualified Instagram business profiles
- 30 qualified TikTok business profiles
- Up to 2 relevant posts per qualified business
- Up to 120 personalized comment drafts across both platforms
- Configurable 8-hour work sessions with scheduled agent breaks

## 5. Intelligence, Security & Design Standards

- **Intelligence**: `free_only` default mode; deterministic TypeScript first; compact structured JSON prompts; SQLite/PostgreSQL response caching; strict zero silent fallback to paid inference; commercial-use verification for free models.
- **Security**: OS-backed credential storage (Electron `safeStorage` / Windows DPAPI), zero API keys exposed to renderer, Zod input validation, SSRF-protected website auditing, idempotent jobs, emergency stop, privacy-conscious audit logs, tested backups & restores. See `SECURITY.md`.
- **Design**: Strictly follows `UI_STANDARD.md` (commercial SaaS craft, bundled Inter Variable typography, authentic bundled SVG logos, truthful operational states, zero em dashes, zero fabricated metrics, polished Light & Dark themes).

## 6. Documentation & Eight-Phase Roadmap

Maintained project documentation:
- `MASTER.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `PROGRESS.md`, `UI_STANDARD.md`, `SECURITY.md`, `DATABASE.md`, `INTEGRATIONS.md`, `TESTING.md`, `DECISIONS.md`, `CHANGELOG.md`.

Every phase must pass a complete acceptance audit before advancing. No phase is marked complete while critical functionality is mocked, untested, or unavailable.
