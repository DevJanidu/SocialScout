# PROGRESS.md — AI Social Media & Client Acquisition Platform

## Project Status: Phase 07 — Production Audit & 30-Day Internal Pilot Preparation Complete ✅ (Ready to Begin Real 30-Day Internal Pilot; Commercial SaaS Not Started)

**Phase 07 — Real-World Production Testing and Optimization** preparation and independent full-application audit are complete across **20 test suites (44/44 tests)**, `0` high/critical production dependency vulnerabilities (`pnpm audit --prod`), strict typecheck, lint, production build, and live Electron smoke test. **The 30-day real calendar internal pilot has NOT yet been completed (0/30 real days recorded)**, and **commercial SaaS conversion has NOT been started**.

Full audit report: [`PRODUCTION_READINESS.md`](./PRODUCTION_READINESS.md).

---

### Phase 07 — Production Audit, Security Hardening & Pilot Readiness Summary

- [x] **Security & Dependency Remediation (`package.json`, `src/shared/schemas/index.ts`, `src/core/ai/free-intelligence-service.ts`, `src/core/reliability/resource-monitor.ts`)**
  - Upgraded `zod` from `3.25.76` to `4.6.7`, resolving high-severity `GHSA-mrhx-c7xc-m3w5` (`0` high/critical prod vulnerabilities). Fixed Zod v4 `.partial()` default-overwrite behavior in `updateAIConnectionSchema`.
  - Added `sanitizeUntrustedText()` prompt-injection defense on external business bios, names, and captions before FreeLLMAPI prompt assembly.
  - Added `freeDiskGb` and `lowDiskSpace` (`< 3 GB` threshold) detection to `ResourceMonitor`.
- [x] **UI_STANDARD.md Audit & Cleanup**
  - Audited all renderer files and removed the last 4 user-facing em dashes (`ProviderUsageCard.tsx`, `SocialAccountsPanel.tsx`, `SettingsModal.tsx`, `WebsiteAuditsPage.tsx`); verified 0 `<em>`/`italic` tags and strict Electron sandbox flags (`contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`).
- [x] **30 / 50 / 60-Day Internal Production Pilot Tracker (`src/core/analytics/pilot-tracker.ts`)**
  - Tracks all 14 commercial acquisition KPIs across 30, 50, and 60-day windows and strictly enforces `is30DayPilotComplete === false` until 30 distinct real calendar days are recorded.
- [x] **Lead Quality Evaluation Benchmark & Phase 07 Acceptance Suite (`tests/phase7-production-readiness.test.ts` — 20/20 Suites, 44/44 Tests)**
  - Evaluated a 10-business unmanipulated validation dataset (4 qualifying + 6 hard non-qualifying cases): **`100%` qualification precision** (`>= 95%` target), **`100%` accuracy**, `0` false positives, `233` tokens per qualified lead, `premiumCalls === 0`.
- [x] **Production Readiness Report & Documentation**
  - Created `PRODUCTION_READINESS.md` and updated `PROGRESS.md`, `TESTING.md`, `SECURITY.md`, and `CHANGELOG.md`.

---

### Phase 06 — Autonomous Daily Operations & Orchestration Summary

- [x] **Central Deterministic Daily Operations Engine (`src/core/orchestrator/daily-operations-engine.ts`)**
  - Deterministic state machine (`idle`, `running`, `paused`, `on_break`, `ended`, `emergency_stopped`) with zero LLM-driven supervisor agents.
  - Implements **Start Work** (validates DB health, active campaigns, and provider availability), **Pause**, **Resume**, **Take a Break** (with automatic resume on `tick()`), **End Day** (stops acquisition, preserves pending work, generates daily report), **Emergency Stop** (cancels running ops, blocks new external side effects, honestly documents non-reversibility of already-submitted external calls), and **Background Mode** (with separate `allowScheduledPublishingOutsideSession` policy and explicit local-power requirement note).
- [x] **Configurable Daily Targets & Honest Shortfall Reporting**
  - Defaults to an **8-hour** session (`480` min), **30 qualified Instagram profiles**, **30 qualified TikTok profiles**, up to **2 posts/business**, and up to **120 comment drafts**.
  - Tracks unique qualified businesses separately from platform-specific IG/TikTok lead counts, never fabricating weak or duplicate leads, and reports actual shortfall reasons.
- [x] **Centralized 8-State Provider Availability & i5/16GB Resource Guardrails**
  - Classifies AI and social providers across all 8 canonical states (`ready`, `temporarily_unavailable`, `rate_limited`, `authentication_expired`, `permission_missing`, `disconnected`, `no_eligible_free_models`, `permanent_failure`).
  - `computeResourceBudget()` tunes worker concurrency (`2` normal -> `1` elevated/critical), browser pages (`max 1`, disabled under critical RSS), and AI concurrency for Intel i5 8th-gen / 16 GB RAM / no GPU Windows machines.
- [x] **Deterministic Daily Reports & Multi-Format Export**
  - Computes all 20 required metrics deterministically from runtime/database state, uses FreeLLMAPI (`free_only`) only for optional natural-language summaries, and exports to **JSON**, **Markdown**, and **CSV**.
- [x] **Live Overview Dashboard Refinement (`src/renderer/pages/OverviewPage.tsx`)**
  - Displays live pending task counts alongside work session elapsed time, active agents, break countdown, emergency stop, and explicit local background-mode power notice without falsely claiming autonomous running when idle.
- [x] **Phase 06 Acceptance Tests (`tests/phase6-daily-operations.test.ts` — 19/19 Suites, 43/43 Tests)**
  - Verified Start Work preflight, all 8 provider states, resource guardrails, Pause/Resume, scheduled break auto-resume, internet interruption/recovery, full app/worker/DB restart persistence with zero duplicate tasks, End Day daily report + JSON/Markdown/CSV export, Emergency Stop, and `premiumCalls === 0`.

---

### Phase 05 — Smart Engagement & Zernio Social Management Summary

- [x] **Standardized Social Platform Adapter Abstraction (`src/core/social/platform-adapter.ts`)**
  - Implemented `SocialPlatformAdapter` and `PlatformAdapterRegistry` for **Instagram** (`post | reel | story | carousel`), **TikTok** (`video | photo`), and future adapters (**Facebook**, **LinkedIn**).
  - Strictly separates `publishing`, `contentDiscovery`, `incomingEngagement`, `thirdPartyEngagement`, `analytics`, and `accountManagement` — never assuming publishing grants third-party comment/like/follow automation (`supportsAutoComment/Like/Follow === false`).
- [x] **Smart Post Selection, FreeLLMAPI Comment Intelligence & Interaction History (`src/core/engagement/smart-engagement-engine.ts`)**
  - Selects up to **2 meaningful, relevant posts** per qualified business (handling 0-post, 1-post, missing-data, and 2-post cap scenarios honestly without fabricating posts or comments).
  - Drafts concise, authentic comments using FreeLLMAPI in `free_only` mode (`premiumCalls === 0`), blocking generic compliments, fabricated customer claims, hard-sell pitches, and repetitive templates via combined unigram Jaccard + bigram similarity detection (`computeCommentSimilarity`).
  - Implements permission-aware execution (`user_assisted` + `user_confirmed` vs `official_api` + `api_verified`), full interaction history, duplicate-post prevention, and permanent respect for businesses that decline communication.
- [x] **Zernio Publishing Scheduler & Incoming Engagement Automation (`src/core/social/zernio-manager.ts`)**
  - Supports content drafts, media assets, Instagram (`post | reel | story | carousel`) and TikTok (`video | photo` with consent validation) format/permission checks, scheduled publication, content calendar, and publication history.
  - Prevents duplicate live posts after ambiguous failures (`AmbiguousPublishError` / 5xx / timeout) via `pending_reconciliation` + `idempotencyKey` reconciliation before retry.
  - Implements FreeLLMAPI-assisted incoming comment/DM automation respecting account permissions, 24-hour messaging windows, consent, configurable approval, and automatic escalation of sensitive/dispute conversations to the user.
- [x] **Upgraded Engagement Approval Queue UI (`src/renderer/pages/EngagementPage.tsx`)**
  - Displays platform logo, business profile, location, qualification score, selected post context, verified post URL, prior interaction count, and inline comment editing.
  - Provides **Edit**, **Approve**, **Reject**, **Skip**, **Open Post**, **Copy Comment**, and **Mark Completed** controls plus status filtering, clearly distinguishing user-confirmed completion from API-verified completion.
- [x] **Phase 05 Acceptance Tests (`tests/phase5-engagement-social.test.ts` — 18/18 Suites, 42/42 Tests)**
  - Verified all platform adapter separations, 0/1/2-post selection, missing post data, comment relevance, duplicate/similarity blocking, edit/approve/reject/skip, assisted workflow, Zernio publishing format & permission enforcement, ambiguous-failure reconciliation (zero duplicates), authorized incoming auto-replies, 24h DM window & sensitive escalation, and `premiumCalls === 0`.

---

### Phase 04 — FreeLLMAPI Intelligence & Lead Qualification Summary

- [x] **Multi-Stage SSRF-Protected Website Investigator (`src/core/auditing/website-investigator.ts`)**
  - Classifies every business into one of the 7 required states: `independent_website_confirmed`, `no_independent_website_found`, `social_media_only`, `link_in_bio_only`, `existing_website_unavailable`, `website_ownership_uncertain`, and `investigation_incomplete`.
  - Validates every initial URL and redirect hop with `validateOutboundUrl` (blocks loopback/private/metadata IPs), caps HTML reads at 512 KB, extracts title/H1/canonical/phone/text evidence, and scores ownership confidence against business name tokens, city, and phone.
  - Never treats an absent URL alone as proof of no website unless directory/listing checks were performed (`investigation_incomplete` otherwise).
- [x] **Deterministic Eligibility Gate & 5-Factor 100-Point Lead Qualifier (`src/core/scoring/phase4-qualifier.ts`)**
  - Enforces exact 5-factor scoring (`30` authenticity / `30` website opportunity / `15` social activity / `15` campaign relevance / `10` contactability) with configurable qualification threshold (`80/100`).
  - Deterministic mandatory requirements (minimum followers, target country, recent activity, website opportunity, prior contact exclusion) run BEFORE AI and cannot be overridden by AI hallucinations (short-circuits at `0` AI tokens).
  - Preserves candidates as `postponed_ai_unavailable` when all free allowances are exhausted (never discards candidates, never silently falls back to paid Codex/Claude/Antigravity) and holds malformed AI JSON responses as `pending_verification`.
- [x] **AI Router & Local Gateway Resilience Fixes (`src/core/ai/router.ts`, `src/core/ai/providers/base-openai.ts`)**
  - Fixed malformed structured JSON (`INVALID_RESPONSE`) handling in `IntelligenceRouter` so it returns `resolvedVia: 'error'` (routing candidates to `pending_verification`) without degrading FreeLLMAPI health.
  - Added single transient socket retry in `BaseOpenAICompatibleProvider.fetchWithTimeout()` so local FreeLLMAPI Desktop restarts recover seamlessly without failing on stale keep-alive sockets.
- [x] **Upgraded Leads CRM UI (`src/renderer/pages/LeadsPage.tsx`)**
  - Added real-time search (name, industry, city, country), stage filtering (`all`, `new`, `qualified`, `audited`, `engaged`, `contacted`, `archived`), and sorting (`Highest score`, `Recently updated`, `Name A-Z`).
- [x] **Phase 04 Real-Data Calibration & Acceptance Tests (`tests/phase4-intelligence-qualification.test.ts` — 17/17 Suites, 41/41 Tests)**
  - Verified all 7 website classifications, direct & redirect SSRF blocking, AI hallucination blocking (`0` tokens), malformed JSON -> `pending_verification`, FreeLLMAPI gateway restart & recovery, allowance exhaustion preservation, and `premiumCalls === 0`.
  - **Measured Calibration Metrics**: `4` real-shape candidates evaluated, `100%` precision (`2` true positives, `0` false positives), `1` uncertain candidate held in `pending_verification`, `800` total AI tokens observed across the batch (`~160` tokens/evaluated candidate), `0` paid/premium calls.

---

### Phase 03 — Autonomous Business Discovery Engine Summary

- [x] **Standardized Discovery Provider Interface (`src/core/discovery/provider-types.ts`)**
  - Pluggable `DiscoveryProvider` contract exposing supported countries, industries, fields, license (`CDLA-Permissive-2.0`), commercial-use eligibility, quotas, capabilities, honest limitations, availability checks, and cancellable cursor-paginated search.
- [x] **Real Overture Maps Places + DuckDB Provider (`src/core/discovery/overture-provider.ts`)**
  - Uses `@duckdb/node-api` (native Windows x64) for selective `bbox.xmin/xmax/ymin/ymax` + category pushdown queries against Overture Maps Places (`s3://overturemaps-us-west-2/release/2026-11-18.0/theme=places/type=place/*` or local Parquet files) across `US`, `UK`, `AU`, `CA`, and `AE` (Dubai) without downloading global datasets.
  - Never fabricates missing `followerCount` or `recentActivityAt` (explicitly `null` = unknown).
- [x] **Deterministic Identity Matching, Authenticity Gate & Canonical Cross-Platform Dedupe (`src/core/discovery/identity-matcher.ts`)**
  - `computeIdentityMatchScore()` scores domain, phone, city/location, and normalized name/handle evidence (`matched` / `ambiguous_needs_verification` / `no_match`), preventing false matches across cities.
  - `buildCanonicalBusinessKey()` maps legal-suffix variants (`Salon` vs `Salon Ltd`) and cross-platform Instagram + TikTok profiles to one canonical business identity.
  - `evaluateDiscoveryCandidate()` enforces `minFollowerCount: 100`, target markets, exclusion lists, website checks, and strictly keeps candidates missing mandatory follower/activity verification in `pending_verification` (never polluting permanent Leads CRM).
- [x] **Persistent Incremental Discovery Engine & UI (`src/core/discovery/discovery-engine.ts`, `DiscoverBusinessesPage.tsx`)**
  - Persists search cursors, discovery metrics, pending verification queue, and minimal rejection/promotion dedupe hashes in `agent_memory` (`agent_business_discovery`) so interrupted runs resume cleanly after restarts.
  - Upgraded **Discovery** page with primary **Run discovery batch** control, live provider readiness, active campaign/markets, real candidate/pending/rejected/qualified counts, and kept Add Business & Import CSV as secondary tools.
- [x] **Acceptance Tests (`tests/phase3-business-discovery.test.ts` — 16/16 Suites, 40/40 Tests)**
  - Verified real DuckDB Overture-schema Parquet queries, geographic isolation (Austin vs London vs Dubai), honest `null` unknown fields, cursor resumption across restart, identity matching, cross-platform canonical dedupe, and strict separation of unqualified candidates from Leads CRM.

---

### Phase 02 — Local PostgreSQL 19, `pg-boss` & Security Hardening Summary

- [x] **Normalized 24-Table PostgreSQL Drizzle Schema & Version-Controlled Migrations (`src/core/postgres/schema.ts`, `drizzle.pg.config.ts`, `drizzle-pg/0000_faithful_purple_man.sql`)**
  - Implemented all 24 normalized tables (`users`, `workspaces`, `workspace_members`, `campaigns`, `social_accounts`, `ai_providers`, `business_candidates`, `businesses`, `business_profiles`, `business_evidence`, `leads`, `website_audits`, `social_posts`, `engagement_drafts`, `engagement_history`, `approval_records`, `agent_sessions`, `tasks`, `scheduled_posts`, `ai_usage`, `provider_limits`, `daily_reports`, `audit_logs`, `settings`) with `workspace_id`, foreign keys, unique constraints, indexes, `timestamptz`, and `jsonb` — 100% Neon PostgreSQL compatible.
- [x] **Least-Privilege Roles & PostgreSQL Row-Level Security (`src/core/postgres/client.ts`)**
  - Conservative `pg.Pool` (`max: 5`) tuned for 16 GB RAM / Core i5 systems, idempotent `close()`, idle pool error handling, separate `socialscout_migrator` (table owner/DDL/backups) vs `socialscout_app` (`NOSUPERUSER NOBYPASSRLS`) roles, and `withWorkspace()` transaction-scoped `set_config('app.current_workspace_id', ..., true)` enforcing RLS isolation across all 21 workspace-scoped tables.
- [x] **Repeatable SQLite → PostgreSQL Migrator (`src/core/postgres/sqlite-migrator.ts`)**
  - Creates a verified pre-migration SQLite backup (never deletes or modifies the original DB), preserves IDs, relationships, and encrypted `secret_ref` pointers (zero plaintext secrets), prevents duplicate migrations (`sqlite_migration_v1`), and verifies record counts & integrity.
- [x] **`pg-boss` Persistent Job Queue & Independent Worker (`src/core/postgres/pg-boss-worker.ts`)**
  - All 11 domain queues (`business.discovery`, `profile.verification`, `website.investigation`, `ai.qualification`, `post.analysis`, `engagement.drafting`, `publishing.scheduled`, `account.health_check`, `reporting.daily`, `data.maintenance`, `backup.verification`) + `socialscout.dead_letter`, singleton idempotency (`singletonKey` + `singletonSeconds`), bounded exponential retries, priority, cancellation, provider cooldowns, single-instance PID lockfile, heartbeats, and graceful shutdown.
- [x] **Automated `pg_dump` Backup & Isolated Restore Verification (`src/core/postgres/backup-service.ts`)**
  - Custom-format (`-Fc`) `pg_dump` backups, retention pruning, `pg_restore --list` integrity verification, and safe restore verification into a separate temporary test database (never overwriting the primary database).
- [x] **Security & Market Updates (`src/core/server/internal-api.ts`, `src/shared/constants/domain.ts`)**
  - Added per-session random Bearer token auth on local Fastify `/api/v1/*` routes (`401` on unauthorized local probes).
  - Added `CA` (Canada) and `AE` (United Arab Emirates / Dubai) to `TARGET_COUNTRIES`.
- [x] **Live PostgreSQL 19.0 Acceptance Tests (`tests/phase2-postgres-foundation.test.ts` — 15/15 Suites, 39/39 Tests)**
  - Verified live PG 19 init, least-privilege RLS cross-tenant isolation, SQLite migration + duplicate guard + secret protection, `pg-boss` durability/idempotency/cancellation/execution, `pg_dump` backup + isolated test-DB restore, and real `pg_ctl restart` reconnection recovery.

---

### Phase 01 — Technical Audit & Feasibility Summary

- [x] **1. Existing Application Capability Audit (`ARCHITECTURE.md`)**
  - Classified every subsystem honestly across `Implemented and verified`, `Partially implemented`, `Missing`, and `Blocked by external permissions`.
- [x] **2. FreeLLMAPI Live Verification (`INTEGRATIONS.md`)**
  - Verified FreeLLMAPI Desktop active on `http://127.0.0.1:31415` (`401 Unauthorized` without key, proving auth enforcement), `free_only` independence (`premiumCalls === 0` in `tests/independent-free-ai.test.ts`), `35,000` daily limit, and documented upstream commercial-use allowlist requirement.
- [x] **3. Zernio Capability Matrix (`INTEGRATIONS.md`)**
  - Documented Instagram & TikTok support for identity, health (`GET /v1/accounts/{id}/health`), publishing, scheduling, analytics, own-post comments, DMs/Comment-to-DM, webhooks (cloud-only), token auto-renewal, and permanent user-assisted boundary for third-party outbound commenting.
- [x] **4. Business Discovery Feasibility Matrix (`INTEGRATIONS.md`)**
  - Evaluated **Overture Maps Places** (CDLA-Permissive-2.0, free via DuckDB GeoParquet, primary Phase 03 source), **Foursquare OS Places** (Apache 2.0), **Instagram Business Discovery API** (handle verifier only, no city/niche search), **Google Places API** (optional paid enricher), and documented the **TikTok commercial discovery API blocker**.
- [x] **5. Local PostgreSQL 19 Readiness Audit (`DATABASE.md`)**
  - Verified **PostgreSQL 19.0** (`C:\Program Files\PostgreSQL\19\bin\psql.exe`) installed and running as Windows service `postgresql-x64-19` on port `5432`.
  - Audited current SQLite DB (`776 KB`, 27 tables — untouched) and hardware (`15.9 GB RAM`, `Intel Core i5-8400`).
  - Identified critical disk risk: Drive `C:` has only **6.36 GB free** while Drive `E:` has **875.93 GB free** — Phase 02 PostgreSQL/DuckDB data & backups will target `E:`.
- [x] **6. Security Audit & Full Architecture Docs (`SECURITY.md`, `ROADMAP.md`, `DECISIONS.md`, `TESTING.md`, `CHANGELOG.md`)**
  - Documented 5 concrete security & operational risks (upstream FreeLLMAPI commercial terms, localhost Fastify token auth, `C:` disk space, prompt injection from untrusted bios, and platform account safety) with Phase 02–06 mitigations.
- [x] **7. Regression Acceptance Audit**
  - `pnpm run typecheck`, `pnpm run lint`, `pnpm test` (**14/14 suites, 38/38 tests**), `pnpm run build`, and `AGENT_OS_SMOKE_TEST=1 npx electron .` verified green with zero damage to existing data or credentials.

---

### Production UI/UX Design Standard, App Icon & Visual Audit

- [x] **SocialScout App Icon & Branding (`assets/socialscout-icon.ico`, `assets/socialscout-icon.png`, `src/renderer/assets/socialscout-logo.png`)**
  - Processed uploaded logo into rounded-square transparent PNG & Windows `.ico` assets; wired into `BrowserWindow` taskbar/window icon, Windows `AppUserModelId`, system tray icon (`src/electron/tray.ts`), and in-app titlebar/sidebar brand mark (`AppBrandLogo`).
- [x] **Centralized Design System (`UI_STANDARD.md`, `globals.css`, `primitives.tsx`, `feature-icons.tsx`, `brand-icons.tsx`)**
  - Applied exact Dark (`#111111` / `#141414` / `#1C1C1C` / `#2680EB`) and Light (`#F7F7F8` / `#FFFFFF` / `#1769D8`) color tokens, typography scale (`26px` page title, `18px` section title, `30px` tabular metric, `14px` body), `prefers-reduced-motion`, custom-styled `Select` dropdowns, dot-based `StatusIndicator`, exact page max-widths (`1440px`, `1600px`, `1280px`, `1100px`, `1000px`), `224px` sidebar (`40px` nav rows), and 24x24 geometric `feature-icons.tsx` + bundled `tiktok.svg` and dark-mode `.icon-invert-dark` contrast fix for monochrome logos (Ollama/OpenAI).
- [x] **Rethought Home Overview & Truthful States (`src/renderer/pages/OverviewPage.tsx`)**
  - Concise `"Overview"` header + work controls, compact horizontal Work Session bar with truthful state (`Working`, `Waiting for scheduled work`, `Waiting for AI availability`, `On break`, `Paused`, `Stopped`, `Stopped (emergency)`), 4 primary business outcome cards, dedicated Connected Services panel with real logos/avatars, truthful vertical Current Work list, filtered user-facing Recent Activity feed, and compact Quick Actions.
- [x] **Live Electron Visual Audit & Functional Regression Verification**
  - Captured and inspected 11 live Electron screenshots across Light & Dark themes and `1280×720`, `1440×900`, and `1920×1080` viewports: `0` horizontal overflows (`docOverflow: false`, `mainOverflow: false`), `0` broken images, and verified fixes for dark-mode monochrome icon contrast and internal debug log filtering.
  - All **14/14 test suites (38/38 tests)**, `typecheck`, `lint`, `build`, and Electron smoke test pass cleanly.

---

### Independent Free AI Operations (FreeLLMAPI-First Architecture)

- [x] **Strict `free_only` Intelligence Mode (Default) (`src/shared/constants/domain.ts`, `src/core/settings/settings-service.ts`, `src/core/ai/router.ts`)**
  - Made `free_only` the default intelligence mode across the entire application.
  - Enforced unconditional zero-premium blocking in `IntelligenceRouter`: in `free_only` mode, all premium/paid providers (`chatgpt_api`, `custom_anthropic`, `google_gemini`, `claude`, `openai_codex`, `google_antigravity`) are strictly blocked (`blocked_by_free_only_mode`), even if `allowPremium` or `preferredConnectionId` is passed — never silently switches from free inference to paid inference.
  - Ranked `FreeLLMAPI` as primary (`rank 1`), optional local `Ollama` as secondary (`rank 2`), and enforced compact context/output budgets (`maxInputChars: 2200`, `maxOutputTokens: 512`).
- [x] **Lightweight Free Intelligence Service (`src/core/ai/free-intelligence-service.ts`)**
  - Structured-JSON-only FreeLLMAPI workflows for business authenticity/classification, genuine non-promotional comment drafting, compact website audit summaries (zero raw HTML/DOM), and daily performance summaries + campaign recommendations.
  - Backed by SQLite response caching (`AIRequestCache`) and in-flight request deduplication so repeated analyses consume `0` tokens.
- [x] **CSV-Free Autonomous Lead Qualification Pipeline (`src/core/discovery/autonomous-qualifier.ts`, `src/core/container.ts`)**
  - Deterministic pre-qualification gates (0 AI tokens): configurable follower floor (`>= 100`), target regions (`US`, `UK`, `AU`), recent posting activity (`<= 45 days`), no verified existing website, and persistent rejected-candidate dedupe cache (`agent_memory` under `agent_business_discovery`).
  - Promotes **only** sufficiently verified, authentic businesses into the permanent `leads` CRM; stores minimal hashed dedupe records for rejected candidates so they are skipped in future cycles without spending AI tokens.
  - Registered `discovery.qualify_candidate` background orchestrator task with automatic postponement when FreeLLMAPI is offline, rate-limited, or exhausted, while deterministic tasks continue running uninterrupted.
- [x] **UI Updates (`src/renderer/pages/AIEnginesPage.tsx`, `src/renderer/components/connections/AIProvidersPanel.tsx`)**
  - Promoted **FreeLLMAPI** to the top primary AI provider slot and added **Free Only** as the first, default intelligence mode selector.
  - Added plain-English Free AI Operations telemetry cards displaying Primary AI Engine, Available Free Models, Gateway Health, AI Requests Today, Tokens Consumed Today, Cache Savings, Pending AI Tasks, and Provider Availability.
- [x] **Mandatory Acceptance Test Suite (`tests/independent-free-ai.test.ts` — 14/14 Suites, 38/38 Tests Passed)**
  - Verified full daily acquisition workflow with Claude, Codex, and Antigravity completely disconnected and only FreeLLMAPI active, plus a trap paid provider proving **`premiumCalls === 0`** across all scenarios.
  - Measured AI consumption in test workflow: `0` tokens for deterministic pre-filters & dedupe skips, `~165` tokens per compact structured JSON assessment/draft/analysis, `0` tokens on cached repeats.
  - Verified all fault simulations: premium exhaustion, free model HTTP 500 failure, free provider 429 + `Retry-After` rate-limit cooldown, gateway disconnection (deterministic tasks continue while AI tasks postpone), orchestrator pause/resume, exhaustion of all free allowances, and full state persistence across application restart.
- [x] **Remaining Limitations (Documented Honestly)**
  - Live external social business discovery feeds (authorized US/UK/AU Instagram/TikTok directory APIs) are pluggable via `AutonomousLeadQualifier.qualifyCandidate(...)` and scheduled `discovery.qualify_candidate` tasks; third-party Instagram/TikTok commenting remains intentionally user-assisted where official APIs do not authorize automated third-party commenting.

---

### UI Refinement + Production Dashboard Upgrade (SocialScout Control Center)

- [x] **Global Layout Widening & Standardized Primitives (`src/renderer/components/ui/primitives.tsx`, `AppShell.tsx`)**
  - Added reusable `PageContainer` (`wide`: `max-w-[1380px]`, `comfortable`: `max-w-[1160px]`) and `StatCard` components so desktop views breathe naturally instead of squeezing into narrow `max-w-3xl` / `max-w-4xl` columns.
  - Upgraded `Badge`, `dangerOutline`, `Card`, `GroupedList`, `CardHeader`, `PageHeader`, and toast notifications to use semantic CSS variables (`--success`, `--warning`, `--danger`, `--accent`) for crisp contrast in both Light and Dark themes.
- [x] **Home Operations Control Center (`src/renderer/pages/OverviewPage.tsx`, `src/renderer/stores/ui-store.ts`)**
  - **Top Hero / Live Operations Bar**: Live status pill (`Running autonomously`, `On scheduled break`, `Paused`, `Standing by`, `Emergency stopped`), daily work session duration, agent pacing/break countdown with auto-resume (`15m / 30m / 60m`), Background Mode switch, and operational controls (**Start Work / Resume**, **Pause**, **Take Break**, **End Day**, **Emergency Stop**).
  - **8 Primary KPI Cards**: AI Providers Ready, Social Accounts Connected, Businesses Discovered, Qualified Leads Saved, Active Agents, Running Tasks, Review Queue, and Website Audits Completed — all backed by live IPC queries.
  - **"What SocialScout is doing today"**: 7-stage human-friendly autonomous acquisition workflow pipeline.
  - **Recent Activity & Scheduled Next**: Side-by-side live activity feed and automation/break timeline.
  - **Quick Actions**: 6 polished product action cards linking to Discovery, Leads, Engagement Queue, Social Accounts, Website Audit, and AI Connections.
- [x] **Page-Wide Refinement & Autonomous-First Copy**
  - Widened and refined `SocialAccountsPage`, `AIEnginesPage` (added readiness summary strips), `IntegrationsPage`, `DiscoverBusinessesPage` (autonomous-first framing while keeping CSV import & manual add accessible), `LeadsPage`, `EngagementPage`, `WebsiteAuditsPage`, `AgentsPage`, `ActivityPage`, `CampaignsPage`, `AnalyticsPage`, `SettingsPage`, `TaskQueuePage`, `UsageLimitsPage`, and `LogsPage`.
- [x] **Verification**
  - `pnpm run typecheck`, `pnpm run lint`, `pnpm test` (**13/13 suites, 37/37 tests passed**), `pnpm run build`, and `AGENT_OS_SMOKE_TEST=1 npx electron .` (`PASSED`) all green.

---

### Phase 2.1 — Zernio Connection Foundation & Social Account Health Fix

- [x] **Root Cause Fixes (Broken Profile Pictures & False TikTok "Expiring Soon" Warning)**
  - **Profile pictures**: `src/renderer/index.html` enforces a strict `img-src 'self' data:` CSP, which blocked external Instagram/TikTok CDN URLs. Fixed securely without weakening CSP by fetching validated avatars in the main process (`fetchSafeAvatarDataUrl()`, no-referrer, 256 KB cap, `image/*` validation) and caching them as `data:<mime>;base64,...` URIs, plus a React `onError` fallback to bundled platform logos (`E:\SOCIAL MEDIA ACQUISITION\icons`).
  - **TikTok "Expiring soon" false warning**: TikTok OAuth access tokens expire every 24 hours and are automatically refreshed by Zernio via the long-lived refresh token; our initial adapter naively applied a `<= 7 days` threshold to `tokenExpiresAt`. Fixed by calling Zernio's official **`GET /v1/accounts/{accountId}/health`** endpoint (`status`, `tokenStatus.valid`, `tokenStatus.needsRefresh`, `permissions.canPost`, `permissions.canFetchAnalytics`, `permissions.missingRequired`, `issues`, `recommendations`) and persisting `health_details_json` (Migration `0008_social_health_details`).
- [x] **7 Independent Connection Health States & MausBot-Style Social Accounts UI (`SocialAccountsPanel.tsx`)**
  - Implemented `connected`, `connected_refresh_required`, `expiring_soon`, `reconnection_required`, `missing_permissions`, `disconnected`, and `unable_to_verify`.
  - Simplified each row to Profile picture + platform logo overlay, Platform name, `@username`, status dot, **Manage** button, and **`...` three-dot menu** (`Refresh account`, `View profile`, `View permissions`, `Connection details`, `Reconnect`, `Disconnect`), with a single `"Connections powered by Zernio"` footer + **Refresh accounts** button.
  - Replaced outdated Meta/TikTok developer approval boilerplate with real Zernio-reported capabilities (`canPost`, `canFetchAnalytics`, granted scopes), added stale-aware auto-refresh on page open + 15-minute background health checks, and replaced remaining `Acquisition OS` branding with `SocialScout`.
- [x] **Verification (`tests/zernio-integration.test.ts` — 13/13 Suites, 37/37 Tests Passed)**
  - Verified `GET /v1/accounts/{id}/health`, 24-hour TikTok token staying `connected` when healthy, safe `data:image/png;base64,...` avatar caching + 404 fallback, real `canPost`/`canFetchAnalytics` capability mapping, `missing_permissions` and `reconnection_required` states, browser OAuth reconnect, restart persistence, clean disconnect, and 100% read-only HTTP (`GET` only, zero `/posts` requests).

---

### FreeLLMAPI Desktop Integration & Intelligent Routing

- [x] **Automatic Gateway Detection (`src/core/ai/auth/adapters/freellmapi-auth-adapter.ts`, `src/shared/constants/domain.ts`)**
  - Updated default FreeLLMAPI desktop gateway URL to `http://127.0.0.1:31415/v1` and implemented `resolveFreeLLMAPIGateway()` to automatically probe custom URLs, official desktop port `31415`, and self-hosted server port `3001` via `/v1/models` before reporting status.
- [x] **OpenAI-Compatible API, `auto` Routing & Health Stats (`src/core/ai/providers/freellmapi.ts`, `src/core/ai/router.ts`)**
  - Dynamic `/v1/models` discovery preserving `auto` (default initial model) and `auto:*` routing strategies without hardcoding online model catalogs.
  - Safe `GET /api/health` statistics polling when authenticated, and `IntelligenceRouter` priority in `balanced` / `economy` modes with deterministic-first execution.
- [x] **Beginner-Friendly Connection UI & Model Picker (`AIProvidersPanel.tsx`, `model-selector.tsx`)**
  - Displays `"FreeLLMAPI Gateway Detected"`, **Open Dashboard**, and **Connect** with auto-populated detected URL, Copy Key instructions, OS-backed `SecretStore` credential storage, Advanced options hiding manual URL/timeouts, and `Automatic Routing` grouping in `ModelSelectorPopover`.
- [x] **Verification (`tests/freellmapi-desktop.test.ts` — 12/12 Suites, 36/36 Tests Passed)**
  - Verified live detection against the running FreeLLMAPI desktop app on `127.0.0.1:31415` (`running: true`, `not_signed_in` before key verification) plus full end-to-end mock verification of unified key auth, `auto` routing, usage recording, gateway shutdown, and recovery.

---

### AI Account Status, Live Usage Dashboard & Premium Model Selector

- [x] **Separated Account, Usage & Execution Readiness States (`src/shared/types/index.ts`, `src/core/database/schema.ts`, `src/core/database/client.ts` Migration `0006_ai_usage_and_reasoning`)**
  - Separated `authState` (`authenticated`), `usageState` (`available` | `low` | `exhausted` | `unavailable` | `unknown`), `executionReady`, `status` (`ready` | `quota_exhausted`), and `usageSnapshot` (`ProviderUsageSnapshotDTO`).
  - An account with exhausted usage now remains `authenticated` and connected — never falsely marked signed out and never showing a `Sign in` button.
- [x] **Codex App Server Usage Integration (`src/core/ai/auth/adapters/codex-auth-adapter.ts`, `src/core/ai/auth/usage-helpers.ts`)**
  - Implemented `account/read`, `account/rateLimits/read`, `account/rateLimits/updated`, `account/usage/read`, and `model/list` (including `supportedReasoningEfforts` & `defaultReasoningEffort`).
  - Parses all quota windows dynamically (`rateLimits` + `rateLimitsByLimitId` — 5-hour, weekly, monthly, and model-specific limits), credits, lifetime tokens, exact reset timestamps, and human-readable countdowns without hardcoding windows or sending inference prompts.
- [x] **Automatic Usage Monitoring & Agent Quota Postponement (`src/core/ai/auth/auth-manager.ts`, `src/core/ai/router.ts`, `src/core/container.ts`)**
  - Added `getProviderUsage()`, `refreshProviderUsage()`, bounded background `startUsageMonitor()`, and `scheduleResetRecheck()` timers at reported quota reset times.
  - `IntelligenceRouter.isEligible()` skips `quota_exhausted` / `usageState === 'exhausted'` providers and postpones tasks to `nextResetAt` without bypassing quotas or silently activating paid API billing, while preserving model preferences.
- [x] **Premium Usage Card, Bundled Brand Icons & Reusable `ModelSelectorPopover`**
  - Bundled authentic SVG brand assets from `icons/` into `src/renderer/assets/icons/` (`codex.svg`, `antigravity.svg`, `claude.svg`, `ollama-filled.svg`, `openai-chatgpt.svg`, `instagram.svg`) via [brand-icons.tsx](file:///e:/SOCIAL%20MEDIA%20ACQUISITION/src/renderer/components/ui/brand-icons.tsx).
  - Built accessible `@radix-ui/react-popover` [ModelSelectorPopover](file:///e:/SOCIAL%20MEDIA%20ACQUISITION/src/renderer/components/ui/model-selector.tsx) with search, family grouping (`GPT`, `Claude`, `Gemini`, `Orchestrator`, `Open Models`), reasoning-level pill grouping (`Low`, `Medium`, `High`, `XHigh`), checkmarks, keyboard navigation, and boundary collision handling.
  - Built [ProviderUsageCard](file:///e:/SOCIAL%20MEDIA%20ACQUISITION/src/renderer/components/connections/ProviderUsageCard.tsx) inside [AIProvidersPanel](file:///e:/SOCIAL%20MEDIA%20ACQUISITION/src/renderer/components/connections/AIProvidersPanel.tsx) showing dynamic quota bars, reset countdowns, `Refresh` button, official usage dashboard links, `"Connected — Usage limit reached"`, `"Usage information unavailable"` where unsupported, and clearly separated SocialScout local usage.
- [x] **Verification (`tests/ai-usage-dashboard.test.ts` + Full Suite — 11/11 Files, 34/34 Tests Passed)**
  - Verified all 10 usage scenarios (available usage, exhausted usage staying authenticated, expired auth, usage reset, multiple & model-specific quota windows, unavailable usage for Antigravity, restart persistence, disconnect, and zero inference calls during usage refresh) plus live OS verification against real `codex-cli 0.172.0` (`authenticated`, `Monthly allowance: 71% used / 29% remaining`, `lifetimeTokens: 64271615`).

---

### Critical Bug Fix — AI Authentication Lifecycle & False Connection States

#### 1. Forensic Root Causes Identified (Verified Live Against Real `agy.exe` v1.5.18 on Windows)
1. **Missing Authorization Code Submission Flow (`agy acp --login` reads from `stdin`)**: Live probing proved `agy acp --login` prints `Open this link in a browser to log in with Google: <url>` followed by `Then paste the authorization code, or the full URL of the page you land on, and press Enter:` to **stdout**, then waits indefinitely on `stdin` for the authorization code. Sending an invalid code triggers a real Google OAuth2 exchange (`oauth2: "invalid_grant" "Malformed auth code."`, exit code `1`). Previously, the adapter never wrote to `stdin` and the UI had no authorization code input field.
2. **Host-Session Bleed + `session/new` Model Catalog False Positive**: Even inside a newly created unauthenticated profile, probing `agy acp --stdio` (`session/new`) returned `sessionId` + 20 `availableModels` from the host machine's pre-existing Antigravity session. When the user closed Settings, navigated to Dashboard, and reopened Settings, the remounted panel automatically ran `checkAuthentication('google_antigravity')`, which overwrote the unfinished sign-in row to `connected` / `"Verified just now"` with models enabled.
3. **Renderer-Only Pending Auth Flow State**: Pending `activeFlows` were stored only in React component state inside `AIProvidersPanel`. Navigating away from Settings unmounted the panel and dropped the active flow view instead of hydrating it from the backend.
4. **Windows `--app-data-dir` Path Validation Bug**: `agy acp` rejects absolute paths for `--app-data-dir` (`must not be absolute`); it requires an absolute `--gemini-dir <profileDir>/gemini` paired with a relative `--app-data-dir agy-profile`.
5. **No Startup Reconciliation for Interrupted Flows**: Pending authentication states persisted to SQLite before an unexpected restart were never safely invalidated on startup.

#### 2. Implemented Architectural & UI Corrections
- [x] **Strict 14-State Authentication Machine (`src/shared/constants/domain.ts`, `src/core/ai/auth/state-machine.ts`)**
  - Replaced loose status flags with explicit states: `not_configured`, `checking_runtime`, `runtime_available`, `not_signed_in`, `auth_initiated`, `waiting_for_browser_auth`, `waiting_for_auth_code`, `verifying_auth`, `authenticated`, `auth_failed`, `auth_expired`, `cancelled`, `disconnected`, and `usage_limit_reached`.
  - Enforced `canTransitionAuthState()` transition validation in `AIAuthManager.persistVerification()`, legacy state normalization (`normalizePersistedAuthState()`), and monotonic `attemptId` tracking (`connectionAttemptSeq`) so stale background probes can never overwrite a newer or active sign-in attempt.
- [x] **Separated Verification Checks (`AuthVerificationChecksDTO`)**
  - Every provider check now explicitly separates `runtimeInstalled`, `runtimeRunning`, `protocolInitialized`, `modelCatalogAvailable`, `accountAuthenticated`, `executionAuthorized`, and `usageAvailable`. Model discovery alone NEVER transitions a connection to `authenticated`.
- [x] **Antigravity ACP Code Submission, Isolation & Honest Identity (`src/core/ai/auth/adapters/antigravity-auth-adapter.ts`)**
  - Detects `agy acp --login` stdout prompt and transitions to `waiting_for_auth_code` (`requiresCodeInput: true`).
  - Implemented `completeAuthentication(flowId, callbackUrlOrCode)` writing `${submitted}\n` to `child.stdin`, immediately zeroing the code variable (never logged or persisted), classifying `invalid_grant` / `Malformed auth code` → `auth_failed` and `code_expired` / `expired` → `auth_expired`, and running `verifyPostLogin()` only after exit code `0`.
  - Fixed Windows isolated profile flags (`--gemini-dir <abs>` + relative `--app-data-dir agy-profile` + `AGY_ACP_FORCE_FILE_STORAGE=1`) and added `.agy-auth-verified.json` isolated-profile gating so secondary accounts NEVER inherit the host PC's primary Antigravity session.
  - Refuses to auto-promote any unverified connection (`!authVerifiedAt && authState !== 'authenticated'`) to `authenticated` on probe alone.
  - Displays honest account identity (`identityAvailable: false`, `accountEmail: null` — never fabricating an email or plan when ACP does not expose it).
- [x] **Backend Active-Flow Persistence, Startup Reconciliation & Explicit Host Adoption (`src/core/ai/auth/auth-manager.ts`, `src/core/container.ts`)**
  - Added `listActiveAuthFlows()` (`ai:auth-list-active-flows`) so navigating away and reopening Settings restores the exact pending authorization code panel.
  - Protected `checkAuthentication()` and `verifyConnection()` so active pending flows are returned intact and NEVER overwritten by background probes.
  - Added `reconcileOnStartup()` (invoked in `createAppRuntime()`) to safely reset any interrupted pending DB rows (`auth_initiated`, `waiting_for_browser_auth`, `waiting_for_auth_code`, `verifying_auth`) to `not_signed_in` across crashes/restarts.
  - Added explicit `adoptExistingSession()` (`ai:auth-adopt-existing`) when a pre-existing host session is detected on an unconfigured provider.
- [x] **Inline Authorization Code UI (`src/renderer/components/connections/AIProvidersPanel.tsx`)**
  - Hydrates pending flows from backend (`useQuery(['ai-auth-active-flows'])`) and auto-expands any provider with an active flow on reopen.
  - Renders inline authorization code panel (`Open Google sign-in`, code `<Input>`, `Verify & Finish` disabled when empty, `Cancel`, `Retry`, clear error states, immediate React state wipe in `finally`).
  - Disables/hides model selectors and Per-Task Model Preferences entries for non-authenticated connections, and displays `"Account identity unavailable from runtime"` honestly when email is not exposed.
- [x] **Execution & Dashboard Gating Across All Providers (`src/core/ai/router.ts`, `src/core/analytics/analytics-service.ts`, all 6 auth adapters)**
  - `AIAuthManager.executeNativeTask()`, `switchAccount()`, and `listModels()` strictly require `authenticated` (throwing `AUTHENTICATION_REQUIRED` otherwise).
  - `IntelligenceRouter.isEligible()` rejects pending, failed, expired, cancelled, disconnected, and unconfigured connections.
  - `CampaignAndAnalyticsService.getDashboardSnapshot()` counts `connectedAiEngines` ONLY when `enabled && status === 'ready' && authState === 'authenticated'`.
  - Audited and aligned all providers (`google_antigravity`, `openai_codex`, `claude`, `freellmapi`, `ollama`, and API-key providers) to the 14-state machine and `AuthVerificationChecksDTO`.

#### 3. Verification Results (`tests/native-ai-auth.test.ts` — 10/10 Suites, 31/31 Tests Passed)
- **All 14 Mandatory Lifecycle Scenarios (Automated Mock Protocol Suite)**: **PASSED** — (1) start without code stays `waiting_for_auth_code`, (2) navigate away + background probe preserves `waiting_for_auth_code`, (3) reopen Settings restores pending panel via `listActiveAuthFlows()`, (4) invalid code → `auth_failed`, (5) expired code → `auth_expired`, (6) valid code → `verifying_auth` → `authenticated` with models, (7) cancel terminates process → `cancelled`, (8) cold restart `reconcileOnStartup()` invalidates interrupted flow → `not_signed_in`, (9) detect & explicitly adopt existing host session without fabricating email, (10) second isolated account never inherits Account 1's session even under host-session bleed, (11) expired session → `auth_expired` + blocks execution, (12) model catalog without auth (`modelCatalogAvailable: true`, `accountAuthenticated: false`) stays `not_signed_in` with `listModels() === []`, (13) pre-auth execution (`executeNativeTask` + `aiRouter.route`) rejected and Dashboard `connectedAiEngines === 0`, (14) post-auth authorized execution succeeds.
- **Real Local OS Runtime Verification (Live Isolated Check on This Windows Host)**: **PASSED** — without modifying `~/.codex` or `~/.gemini`:
  - **Google Antigravity (`agy.exe` `1.5.18`, ACP `1.5.18`)**: Verified live host session (`existingSystemSessionDetected: true`, 20 models) AND ran real `agy.exe acp --login` inside an isolated throwaway profile, verified `waiting_for_auth_code` survived background checks, and submitted `INVALID_LIVE_TEST_CODE_99999` → real Google OAuth2 rejected it cleanly as `auth_failed` (`accountAuthenticated: false`).
  - **OpenAI Codex (`codex-cli 0.172.0`)**: Live `codex app-server` confirmed `labsorvion@gmail.com` (`Plus`, 10 models, `usage_limit_reached`).
  - **Claude (`2.1.322`)**: `supportsAccountSignIn: false` enforced per Anthropic compliance policy.
  - **FreeLLMAPI & Ollama**: Honestly reported `not_configured` (not installed/running on host).
- **Build & Live Electron Desktop Smoke Test**: `pnpm run typecheck` (0 errors), `pnpm run lint` (0 errors), `pnpm run build` (clean), and `AGENT_OS_SMOKE_TEST=1 npx electron .` (`smokeTest: "PASSED"`, `databaseHealthy: true`, `secretBackend: "electron-os-safeStorage"`).

#### 4. Remaining Honest Limitations
- **Live Interactive Google OAuth Valid Code**: Unattended tests cannot complete a live Google browser login consent screen to obtain a real valid single-use authorization code; live `agy.exe` testing verified the full launch → Google URL → `waiting_for_auth_code` → stdin submission → Google OAuth2 invalid-code rejection roundtrip, while valid-code completion was verified end-to-end against a faithful `agy acp --login` protocol mock.
- **Antigravity ACP Account Email**: Unmodified `agy acp --stdio` does not return the signed-in Google email address in `initialize` or `session/new`; the UI states `"Account identity unavailable from runtime"` rather than guessing or reading undocumented files.

---

### Native AI Account Authentication — Architecture, Verification & Provider Compliance

- [x] **Reference Research (`CoeusInstitute/openmausbot`, License: Apache-2.0)**
  - Studied OpenMausBot's provider auth architecture (`server/provider-auth-sessions.ts`, `server/account-signin.ts`, `server/drivers/codex-identity.ts`, `server/drivers/codex-device-auth.ts`, `server/drivers/antigravity-acp.ts`, `apps/docs/content/docs/providers/antigravity.mdx`).
  - Verified official provider policies independently before implementing any flow (never copying prohibited third-party OAuth mechanisms).
- [x] **Centralized `AIAuthManager` (`src/core/ai/auth/auth-manager.ts`) + Migration `0005_native_ai_auth`**
  - Implemented `detectRuntime()`, `getRuntimeVersion()`, `checkAuthentication()`, `startAuthentication()`, `getAuthFlowStatus()`, `completeAuthentication()`, `cancelAuthentication()`, `getAccountIdentity()`, `refreshConnection()`, `listAccounts()`, `switchAccount()`, `disconnectAccount()`, `listModels()`, `verifyConnection()`, and `executeNativeTask()`.
  - Added all 11 persisted authentication states (`checking_installation`, `installation_required`, `not_signed_in`, `waiting_for_browser_auth`, `waiting_for_verification`, `verifying_account`, `connected`, `needs_attention`, `auth_expired`, `usage_limit_reached`, `disconnected`) and account identity columns (`account_email`, `account_label`, `account_plan`, `account_external_id`, `profile_dir`, `is_active_account`, `auth_verified_at`).
  - Strictly separated runtime detection, account authentication, account verification, and AI execution — executables alone NEVER mark a provider `connected`.
- [x] **Implemented Providers & Verified Authentication Methods**
  - **OpenAI Codex (`codex-auth-adapter.ts`)**: Official `codex app-server --stdio` JSON-RPC 2.0 (`initialize`, `initialized`, `account/read`, `account/rateLimits/read`, `model/list`, `account/login/start`, `account/login/cancel`, `thread/start`, `turn/start`) + official `codex login --device-auth`. Primary account preserves `~/.codex` untouched; additional accounts use isolated `CODEX_HOME` profiles. `OPENAI_API_KEY` is stripped from Codex account env to enforce strict billing separation from direct OpenAI Responses API (`chatgpt_api`).
  - **Google Antigravity (`antigravity-auth-adapter.ts`)**: Unmodified official `agy acp --stdio` (`initialize`, `session/new`, `session/prompt`) and `agy acp --login` official Google browser sign-in. Discovers real ACP models and supports isolated multi-account `--app-data-dir` / `--gemini-dir` profiles. Never proxies raw Google OAuth tokens into an HTTP inference endpoint; direct Gemini Developer API (`google_gemini`) stays completely separate.
  - **Claude (`claude-auth-adapter.ts`)**: Detects local `claude` CLI + read-only `claude auth status` for status visibility only. Strictly enforces Anthropic's Legal & Compliance policy (`https://code.claude.com/docs/en/legal-and-compliance`) by **refusing third-party Claude.ai subscription OAuth sign-in** and guiding users to official **Anthropic API key** connections (with live `v1/models` verification) or optional custom Anthropic-compatible endpoints.
  - **FreeLLMAPI (`freellmapi-auth-adapter.ts`)**: Auto-detects local installations and running local gateway (`http://localhost:3001`), opens the official dashboard, requests the unified key only when the gateway returns `401`/`403`, discovers models & supported routes, and tucks manual gateway URL into Advanced options.
  - **Ollama (`ollama-auth-adapter.ts`)**: Auto-detects local `ollama` CLI and daemon (`127.0.0.1:11434`), requires zero credentials, discovers pulled local models, and gives installation / `ollama pull` guidance when missing.
- [x] **Account-First MausBot-Style UI (`src/renderer/components/connections/AIProvidersPanel.tsx`)**
  - Auto-probes runtime & account state on panel expand (`Check again` header action), displays verified account email/plan/state dots, primary `Sign in` / `Device code` / `Sign in with Google` / `Connect` buttons, live waiting/device-code banners with `Cancel`, `...` account menu (`Switch`, `Reconnect`, `Disconnect`, `Remove`), `+ Add another account (isolated profile)`, separate optional API key section, and collapsible `Runtime installation & updates` / `Advanced configuration`.
- [x] **Test Results (`tests/native-ai-auth.test.ts` — Mock vs Real OS Verification Clearly Separated)**
  - **Automated Mock Protocol Suite (14 acceptance scenarios)**: PASSED — verified missing-runtime guidance, not-signed-in separation, official browser sign-in, device-code sign-in, Antigravity ACP sign-in, verified identity & model discovery, native task execution (`thread/start` + `turn/start`, `session/prompt`), full restart persistence, multi-account isolation & switching, expired auth recovery (`auth_expired`), flow cancellation, Claude third-party OAuth refusal + Anthropic API key verification, FreeLLMAPI & Ollama local flows, connection disconnect/removal, and API billing separation.
  - **Real Local OS Runtime Verification (Read-Only on this Windows Host)**: PASSED — verified against real installed binaries without modifying user credentials:
    - **OpenAI Codex**: `codex-cli 0.172.0` detected → live `codex app-server` confirmed `labsorvion@gmail.com` (`Plus`), **10 live models**, and accurate `usage_limit_reached` ("You're out of Codex messages").
    - **Google Antigravity**: `agy 1.5.18 (ACP 1.5.18)` detected → live `agy acp --stdio` confirmed `connected` session and **20 live models**.
    - **Claude**: `2.1.322 (Claude Code)` detected → `supportsAccountSignIn: false` enforced per Anthropic policy.
    - **FreeLLMAPI & Ollama**: Honestly detected as `installation_required` (neither running on this host).
- **Provider Restrictions & Remaining Blockers**
  - **Claude consumer subscriptions**: Prohibited by Anthropic for third-party app OAuth reuse; Anthropic API key is the only officially permitted connection method.
  - **Interactive browser OAuth click-through**: Automated tests cannot click through live Google/OpenAI browser login screens unattended; live verification confirmed read-only handshake, real account identity, real usage-limit detection, and real 10/20 model discovery on the installed runtimes, while interactive browser completion/cancellation was verified against local protocol mocks.
  - **Antigravity ACP account email**: The unmodified `agy acp --stdio` `initialize`/`session/new` responses do not currently return the signed-in Google email string, so Antigravity displays a verified ACP session label (`Google Account (Antigravity ACP)`) plus discovered model count rather than guessing an email from disk.

---

### Core System Audit — Production Readiness Fixes & Verification

- [x] **Security & Electron IPC Hardening**
  - [x] Fixed IPv6-mapped IPv4 SSRF bypass (`::ffff:127.0.0.1`, `::ffff:7f00:1`, `::ffff:169.254.169.254`, `::ffff:10.x`) and restricted `allowLocalhost` to loopback hosts only (`src/core/security/url-guard.ts`)
  - [x] Fixed SSRF-via-HTTP-302-redirect in `WebsiteAuditEngine` by manually validating every redirect hop (max 5 hops) + capped response reads at `1.5 MB` (`src/core/auditing/website-auditor.ts`)
  - [x] Fixed catastrophic O(N²) ReDoS backtracking vulnerability in `EMAIL_REGEX` / `PHONE_REGEX` when auditing pages with large inline data payloads (`src/core/auditing/website-auditor.ts`)
  - [x] Hardened Electron IPC (`src/electron/ipc-handlers.ts`, `src/electron/main.ts`): trusted `senderFrame` verification, strict `z.enum(AI_PROVIDER_TYPES)` for CLI discovery, bounded `limit` queries, `validateOutboundUrl` in `setWindowOpenHandler`, exact renderer `index.html` allowlist in `will-navigate`, and 8-second bounded shutdown watchdog in `before-quit`
  - [x] Hardened CLI path validation (`src/core/ai/providers/cli-runtime.ts`) to require regular files and reject shell metacharacters before `cmd.exe /d /s /c` or `execFile`
- [x] **Database Performance, Indexes & Log Retention**
  - [x] Added Migration `0004_audit_performance_indexes` with 9 composite/time-series indexes across `website_audits`, `lead_scores`, `task_queue`, `ai_usage`, `activity_logs`, `reliability_events`, and `task_attempts`
  - [x] Eliminated severe 3N+1 query loop in `BusinessDiscoveryService.listBusinesses()` (rewritten to 4 parallel batch queries + O(N) Map assembly + pagination), N+1 loop in `AIProviderRegistry.refreshModels()`, and full-table scans in `AIProviderRegistry.getConnection()`, `LeadScoringService.updateStage()`, `AIUsageTracker.checkConnectionBudget()`, `AgentOrchestrator.listAgents()`, `PersistentTaskQueue.getStats()`, and `CampaignAndAnalyticsService.getDashboardSnapshot()`
  - [x] Added lightweight `dbCtx.ping()` (`SELECT 1`) for frequent dashboard polling while throttling full `PRAGMA quick_check` to periodic supervisor checks (5 min) and on-demand diagnostics
  - [x] Fixed Pino log rotation bug where rotated streams dropped writes (switched to rotating proxy `Writable`), throttled synchronous `statSync` checks, and added bounded DB retention pruning (`logger.pruneOldLogs`, `taskQueue.pruneHistory`, watchdog 2MB log cap) wired into `system.daily_reset` and periodic supervisor maintenance
- [x] **Concurrency, Race Conditions, Memory & Browser Lifecycle**
  - [x] Fixed `AIProviderRegistry.testConnection()` cooldown-reset bug where `retryAfterAt` was not cleared after a successful health check
  - [x] Fixed `AgentOrchestrator.executeClaimed()` `executionsToday` day-rollover / concurrent overwrite race (atomic SQL increment) and added hard `AbortSignal` racing so hung handlers cannot leak worker slots
  - [x] Reduced idle CPU burn on 16GB Windows machines: throttled idle lease recovery to 15s, cached worker concurrency for 10s, adjusted idle poll interval to 2.5s (with instant wake on enqueue/trigger/retry), and disabled background React Query polling when window is hidden/minimized (`refetchIntervalInBackground: false`)
  - [x] Fixed `PersistentTaskQueue` concurrent `idempotencyKey` race condition and guarded lease recovery/resumption with conditional `status` checks
  - [x] Fixed `BrowserRuntimeManager` concurrent Chromium launch race (launch-promise mutex preventing orphaned processes) and added 90-second automatic idle headless Chromium reaping
  - [x] Pruned stale `rpmTimestamps` entries in `IntelligenceRouter` and cleared DNS timeout timers in `ResourceMonitor`
- [x] **Dead Code, Dependencies & Large-Dataset UI**
  - [x] Removed unused dead file `src/core/ai/providers/cli-stubs.ts` and pruned 6 unused `@radix-ui/*` packages (`-19` packages removed from `node_modules`)
  - [x] Added 50-item incremental pagination (`Load 50 more`) to `DiscoverBusinessesPage` and `LeadsPage` plus error toast handlers
  - [x] Added `"lint": "tsc --noEmit --noUnusedLocals --noUnusedParameters"` and cleaned all unused imports/variables
- [x] **Extended Reliability & Audit Suite (`tests/audit-long-running.test.ts`)**
  - [x] Verified SSRF/IPv6/redirect blocking, ReDoS resilience on 2.5MB HTML, all 9 DB indexes, log rotation & retention cap, 250-business CSV import + dedupe + pagination, multi-cycle simulated provider outages / quota exhaustion / network drops / concurrent 10-way idempotency races / duplicate scheduled jobs / expired leases / hung timeouts / restart recovery, and idle Chromium auto-reaping (simulated extended multi-cycle fault tests — not a 30-day real-time soak test)

---

### Phase Two — Multi-Provider AI Intelligence System Checklist

- [x] **Documented Provider Integrations (CLI Runtimes vs Inference APIs)**
  - [x] **Claude Code CLI**, **OpenAI Codex CLI**, **Google Antigravity Runtime** (`src/core/ai/providers/cli-runtime.ts`): Real OS executable discovery, `--version` detection, documented sign-in commands (`claude login`, `codex login`, `agy auth login`), strictly separated from raw inference endpoints with zero token scraping
  - [x] **OpenAI Responses API** (`src/core/ai/providers/openai-responses.ts`): Official `POST /v1/responses` + `input_tokens`/`output_tokens` accounting + seamless `/v1/chat/completions` proxy fallback
  - [x] **Anthropic API** (`anthropic-compatible.ts`), **Google Gemini API** (`gemini.ts`), **Ollama** (`ollama.ts`), **Custom OpenAI/Anthropic APIs**
  - [x] **FreeLLMAPI** (`freellmapi.ts`): Dynamic `/v1/models` discovery + safe `OPTIONS`/`GET` gateway route verification (`/models`, `/chat/completions`, `/responses`, `/messages`) stored on connection records
- [x] **Expandable AI Connection Interface (`src/renderer/components/connections/AIProvidersPanel.tsx`)**
  - [x] Intelligence Mode segmented selector (`Economy` / `Balanced` / `Performance`) persisted to SQLite
  - [x] Individual expandable panels showing icon, status, API vs CLI auth options, CLI executable/version discovery, configured connections, model picker, health/latency, daily/monthly usage & RPM, last successful connection, last error, Test / Add / Remove actions, and collapsible Per-Task Model Preferences
- [x] **Routing Intelligence & Usage Optimization (`src/core/ai/router.ts`, `registry.ts`, `usage.ts`, `cache.ts`)**
  - [x] `ECONOMY`, `BALANCED`, and `PERFORMANCE` modes with adaptive context compression, token caps, and tier prioritization
  - [x] Per-agent (`assignedConnectionId`) and per-task (`taskModelPreferences`) overrides
  - [x] Input/output token accounting + automatic character-based token estimation when a provider omits exact usage
  - [x] Per-provider sliding-window RPM rate limits, daily/monthly budgets, provider-specific UTC quota reset schedules (`quotaResetHourUtc`), queue-based quota recovery, circuit breakers, cooldowns, and live request cancellation (`cancelActiveRequest`)
  - [x] Deterministic tasks continue uninterrupted when all AI connections are unavailable
- [x] **Database Migration & IPC**
  - [x] `drizzle/0002_normal_the_hood.sql` & runtime migration `0003_phase_2_ai_intelligence` adding `rate_limit_rpm`, `quota_reset_hour_utc`, `cli_path`, `cli_version`, and `detected_routes_json`
  - [x] IPC endpoints for `ai.discoverCli` and `ai.cancelRequest`
- [x] **Comprehensive Phase Two Test Suite (`tests/phase2-ai-intelligence.test.ts`)**
  - [x] Verified valid credentials, invalid credentials (401), unavailable provider, unsupported model (404), rate limits & RPM caps, exhausted budgets, abrupt network drop, malformed JSON, estimated token accounting, Economy/Balanced/Performance modes, per-task preferences, live user cancellation, application restart during AI execution, and real OS CLI executable discovery (clearly distinguishing local mock provider tests from real OS CLI checks)

---

### Phase 1.5 — 99% Reliability Architecture Checklist

- [x] **Centralized Master Supervisor (`src/core/reliability/supervisor.ts`)**
  - [x] Live health monitoring across database, orchestrator, scheduler, browser runtime, network connectivity, AI providers, and memory/event-loop resources
  - [x] Graceful degradation modes: `healthy`, `degraded_offline`, `degraded_ai_unavailable`, `degraded_memory_pressure`, `emergency_stopped`
  - [x] Automatic postponement during outages and automatic resumption of postponed work upon network or provider recovery
  - [x] Memory-pressure shedding (releases idle/active Chromium instances and pauses low-priority work at critical RSS thresholds, auto-resumes when pressure normalizes)
  - [x] Periodic SQLite integrity checks (`PRAGMA quick_check`) and automated backups with retention pruning
- [x] **Independent Watchdog Process (`src/core/reliability/watchdog.ts`)**
  - [x] Spawns an isolated OS child process (`ELECTRON_RUN_AS_NODE=1` in desktop mode, pure Node in test/CLI mode)
  - [x] Tracks heartbeats to `watchdog-heartbeat.json`, detects stalls/missed beats, records incidents to `watchdog-events.log`, and shuts down cleanly
- [x] **Persistent Task Checkpoints & Idempotent Action Dedupe Ledger (`src/core/database/schema.ts`, `src/core/queue/task-queue.ts`, `drizzle/0001_curvy_sunset_bain.sql`)**
  - [x] Added `task_checkpoints`, `action_dedupe_ledger`, and `reliability_events` tables (27 SQLite WAL tables total)
  - [x] Transparent live DB proxy in `src/core/database/client.ts` so hot backup restores seamlessly update all long-lived services without stale client handles
  - [x] Step-level crash recovery skips already-checkpointed steps without repeating side effects
- [x] **Independent 4-Stage Pipeline (`src/core/reliability/pipeline.ts`)**
  - [x] `PlanningEngine`, `ExecutionEngine` (`ResilientTaskRunner`), `VerificationEngine`, and `RecoveryEngine`
  - [x] Separates internal system outcomes (`internal_success`, `internal_failure`, `recovered_failure`, `duplicate_prevented`) from external/policy blocks (`external_unavailable`, `auth_required`, `unsupported_platform_action`)
- [x] **Long-Term Agent Memory (`src/core/memory/agent-memory.ts`)**
  - [x] Persistent SQLite `agent_memory` store with namespaced keys and TTL expiration pruning
- [x] **Hybrid Platform Capability Validator & Browser Crash Recovery (`src/core/social/platform-capabilities.ts`, `src/core/browser/browser-manager.ts`)**
  - [x] Explicit pre-execution capability & token-expiration gate distinguishing Official API, Authorized Playwright, User-Assisted, and Unsupported actions
  - [x] Automatic Chromium crash detection (`Target closed` / `Browser closed`), context cleanup, browser reset, and retry
- [x] **Hardened Multi-Provider AI Fallback & Advanced Diagnostics UI**
  - [x] Auto-fallback across 401 expired auth, 429 quota exhaustion (respecting `Retry-After`), 5xx outages, and invalid JSON responses
  - [x] Live Supervisor, Watchdog, Memory/Lag, Network, and Reliability Metrics panel inside **Settings → Advanced → Diagnostics & Data** and Fastify `/api/v1/diagnostics`
- [x] **Chaos Testing & Measured Reliability Benchmark (`tests/reliability-chaos.test.ts`)**
  - [x] Simulated all 11 fault modes: application crash, unexpected shutdown/watchdog stall, browser crash, network disconnect/reconnect, AI outage, 429 quota exhaustion, invalid AI JSON, expired AI & social auth, DB backup/restore, duplicate tasks/actions, and memory pressure
  - [x] **Measured 100-Task Fault-Injected Benchmark** (20% injected transient faults + 25 duplicate submissions + 5 unsupported social requests):
    - Eligible core task completion rate: **100%** (100/100)
    - Recoverable technical fault recovery rate: **100%** (20/20)
    - Duplicate prevention rate: **100%** (25/25 prevented; 0 duplicate side effects)
    - Internal failures: **0** (5 unsupported social actions cleanly reported separately)
    - AI tokens consumed on deterministic core benchmark: **0**
    - Measured process RSS during benchmark: **265 MB**

---

### Phase 1.2 — UI/UX Redesign Checklist

- [x] **Design System & Typography (`src/renderer/styles/globals.css`, `src/renderer/components/ui/`)**
  - [x] Neutral dark charcoal palette (`#0d0d0d` canvas, `#121212` sidebar, `#1c1c1c` grouped cards, `#2a2a2a` pill buttons, `#1d74f5` restrained blue accent) + persisted Light mode
  - [x] Upgraded Inter typography scale (`28px` page titles, `15–16px` headings/items, `14–14.5px` body, `13.5px` helper copy; monospace strictly reserved for Advanced Mode)
  - [x] Real SVG logos (`brand-icons.tsx`) for Claude, OpenAI/Codex, Google Gemini, Antigravity, FreeLLMAPI, Ollama, Custom API, Instagram, TikTok, Facebook, and LinkedIn
  - [x] Smooth lightweight modal, expand, hover, and toggle animations + loading skeletons
- [x] **Simplified Navigation & Global Chrome (`src/renderer/components/layout/AppShell.tsx`)**
  - [x] Clean 3-section beginner sidebar (`Workspace`, `Tools`, `Connections`) with top Search bar and bottom Workspace/Account popover menu (`Ctrl+,` shortcut)
  - [x] Quiet titlebar with subtle `This computer · Running` status popover (Start / Pause / Stop / Emergency Stop tucked cleanly out of visual clutter)
  - [x] Technical pages (`Analytics`, `Task Queue`, `Usage & Limits`, `System Logs`) hidden by default and unlocked via `Advanced mode`
- [x] **MausBot-Inspired Settings Modal (`src/renderer/components/settings/SettingsModal.tsx`)**
  - [x] Dedicated left navigation rail, live Settings Search, grouped categories (`This computer`, `AI`, `Social Accounts`, `Apps`, `General`, `Appearance`), and bottom-left `Advanced mode` toggle (OFF by default, persisted in SQLite)
- [x] **Guided AI Provider & Social Account Flows (`src/renderer/components/connections/`)**
  - [x] Clean expandable provider list (`Claude`, `OpenAI Codex / ChatGPT`, `Google Gemini / Antigravity`, `FreeLLMAPI`, `Ollama`, + expandable `More providers`)
  - [x] Dedicated one-click local flows for Ollama and FreeLLMAPI, guided API key flows with external links, and technical budgets/URLs hidden behind collapsible `Advanced options`
  - [x] Plain-English Social Accounts setup with honest capability disclosure and safety messaging
  - [x] Searchable `Apps & Tools` directory with category filter pills
- [x] **All Everyday Pages Redesigned & Visually Verified**
  - [x] Home (interactive onboarding checklist + outcome cards), Automations (friendly assistants + blue toggles + scheduled routines), Discovery, Leads, Website Audit, Engagement, Campaigns, Activity, and Advanced diagnostics
  - [x] Visually inspected live Electron captures across `1380×880` and `1040×680` window sizes and fixed modal centering, compact card spacing, and friendly copy

---

### Phase One — Core Foundation Checklist

- [x] **1. Project Initialization & Tooling**
  - [x] `package.json`, `pnpm-workspace.yaml`, `tsconfig.json`, `vite.config.ts`, `vitest.config.ts`, `drizzle.config.ts`, `.gitignore`
  - [x] Installed dependencies with `pnpm` and verified Electron 39 + `@libsql/client` + Vite 7 + Drizzle ORM runtime compatibility
  - [x] Dev (`scripts/dev.ts`) and production (`pnpm build`) scripts

- [x] **2. Shared Types, Schemas & IPC Contract**
  - [x] `src/shared/constants/domain.ts` — countries (`US`, `UK`, `AU`), 15 initial industries, 9 AI provider types, 8 connection states, 7 capabilities, 11 router categories, 7 agents, 9 agent lifecycle states, 16 sidebar routes
  - [x] `src/shared/schemas/index.ts` — Zod validation schemas for all IPC handlers and domain models
  - [x] `src/shared/ipc.ts` & `src/shared/types/index.ts` — Strongly typed IPC contract and DTOs

- [x] **3. Database Layer (SQLite WAL + Drizzle ORM)**
  - [x] `src/core/database/schema.ts` — All 23 required Drizzle tables + `scheduled_jobs` (24 total) with indexes, foreign keys, unique constraints, and timestamps
  - [x] `src/core/database/client.ts` — SQLite WAL mode, foreign key enforcement, idempotent migrations, health check, backup & restore
  - [x] `drizzle/0000_ancient_lorna_dane.sql` — Generated Drizzle SQL migration artifact

- [x] **4. Security, Credentials & Structured Logging**
  - [x] `src/core/security/secret-store.ts` & `src/electron/safe-storage.ts` — OS-backed Electron `safeStorage` (Windows DPAPI / macOS Keychain) + AES-256-GCM fallback vault
  - [x] `src/core/security/url-guard.ts` — Outbound SSRF/private-IP/scheme URL validator & regex/object secret redaction
  - [x] `src/core/logging/logger.ts` — Pino structured logger with secret redaction, 5MB log rotation, graceful flush, and SQLite `activity_logs` sink

- [x] **5. AI Engine Adapter Architecture & Connections**
  - [x] `src/core/ai/types.ts` — Unified `AIProvider` interface & standardized error/usage types
  - [x] `src/core/ai/providers/freellmapi.ts` — First-class FreeLLMAPI provider (custom gateway URL, unified key, dynamic `/v1/models`, chat completions, streaming, structured JSON, cancellation, timeout)
  - [x] `src/core/ai/providers/openai-compatible.ts` — Generic OpenAI-compatible & ChatGPT-compatible API provider
  - [x] `src/core/ai/providers/ollama.ts` — Local Ollama provider (`/api/tags`, `/api/chat`, streaming)
  - [x] `src/core/ai/providers/anthropic-compatible.ts` & `gemini.ts` — Official Anthropic-compatible & Google Gemini API providers
  - [x] `src/core/ai/providers/cli-stubs.ts` — Honest CLI agent runtime stubs for Claude CLI, OpenAI Codex CLI, and Google Antigravity
  - [x] `src/core/ai/registry.ts` — Connection lifecycle, model discovery, health tracking, and encrypted secret refs

- [x] **6. Intelligent AI Router & Usage Optimization**
  - [x] `src/core/ai/router.ts` — 5-tier preference (Deterministic → Cache → Local Ollama → Budget API → Premium API when permitted), circuit breakers, backoff, `Retry-After` handling, automatic fallback, and postponement
  - [x] `src/core/ai/cache.ts` — Prompt compression, context limits, in-flight duplicate deduplication, and SQLite response caching
  - [x] `src/core/ai/usage.ts` — Persistent `ai_usage` recording, daily request & monthly token budget enforcement, and aggregation

- [x] **7. Persistent Task Queue, Agent Orchestrator & Scheduler**
  - [x] `src/core/queue/task-queue.ts` — SQLite-backed queue with priority, delayed scheduling, leases, heartbeats, bounded retries, exponential backoff, dead-letter queue, idempotency keys, and crash recovery
  - [x] `src/core/orchestrator/orchestrator.ts` — All 7 agents, 9 lifecycle states, working Start/Pause/Stop/Emergency Stop controls, cooperative cancellation, daily execution budgets
  - [x] `src/core/scheduler/scheduler.ts` — Persistent timezone-aware scheduler (`cron-parser`) with default system jobs surviving restarts

- [x] **8. Browser Runtime, Business Discovery, Website Auditing, Lead Scoring & Compliance Modules**
  - [x] `src/core/browser/browser-manager.ts` — Playwright Chromium manager (headed/headless, isolated contexts, URL safety guard, timeouts, screenshots)
  - [x] `src/core/discovery/business-service.ts` — Pluggable source adapter interface, manual creation, RFC-4180 CSV import, normalization, deduplication
  - [x] `src/core/auditing/website-auditor.ts` — Deterministic website audit engine (availability, HTTPS, mobile viewport, responsive signals, title, meta, bounded broken internal links, contact info, booking cues, basic a11y, performance; confirmed vs heuristic labels)
  - [x] `src/core/scoring/lead-scorer.ts` — Configurable, explainable 0–100 lead scoring engine (zero AI tokens required, no double-counting mutually exclusive website states)
  - [x] `src/core/social/social-service.ts` — Instagram, TikTok, and extensible Facebook/LinkedIn account manager with honest capability matrix
  - [x] `src/core/engagement/engagement-service.ts` — User-assisted engagement queue with duplicate prevention and compliance safeguards
  - [x] `src/core/analytics/analytics-service.ts` & `src/core/server/internal-api.ts` — Campaigns, dashboard telemetry, and localhost-only Fastify internal service

- [x] **9. Electron Desktop Shell & React Desktop UI**
  - [x] `src/electron/` — Context-isolated, sandboxed, nodeIntegration-disabled `BrowserWindow`, restricted preload bridge, Zod-validated IPC handlers, system tray mode, graceful shutdown
  - [x] `src/renderer/` — Dark-first desktop UI (plus persistent light theme toggle), native-feeling titlebar with live orchestrator & Emergency Stop controls, compact 4-section sidebar with all 16 functional routes, MausBot-inspired AI Engines console, and real data across every page

- [x] **10. Verification & Acceptance Criteria**
  - [x] `pnpm run typecheck` passes with 0 errors
  - [x] `pnpm test` passes all 6 test files (9/9 tests)
  - [x] `pnpm run build` builds renderer, main, and preload cleanly
  - [x] Live Electron smoke test verified (`databaseHealthy: true`, `totalAgents: 7`, `orchestratorMode: running`, `secretBackend: electron-os-safeStorage`)

---

### Technical Decisions

1. **`@libsql/client` local `file:` SQLite + WAL mode + `drizzle-orm/libsql`**: Provides pure local-first SQLite storage with WAL mode and N-API binaries that run identically in both system Node 24 (Vitest / Drizzle CLI) and Electron 39 without `NODE_MODULE_VERSION` ABI conflicts, while remaining future SaaS-compatible.
2. **Electron-Independent `src/core/` Container**: Zero Electron imports inside `src/core/`. Credential storage is injected via the `SecretStore` interface (`ElectronSafeSecretStore` in desktop mode, `EncryptedFileSecretStore` in headless/server/test mode).
3. **Zero-Token-First Architecture**: Deterministic business normalization, deduplication, website auditing, and 0–100 lead scoring all execute without spending AI tokens. The Intelligence Router only spends tokens when needed and prefers deterministic handlers → SQLite cache → local Ollama → budget APIs (FreeLLMAPI) → premium APIs (only when explicitly permitted).

---

### Known Limitations & Remaining Phases

- **Phase Two (Social OAuth, CLI Agent Runtimes & Discovery Sources)**:
  - Official OAuth callback flows for Instagram Graph API and TikTok Developer API (requires developer app registration).
  - Official documented CLI workflow execution for Claude CLI, OpenAI Codex CLI, and Google Antigravity.
  - Additional authorized business discovery source adapters (e.g., official Places / directory APIs).
  - AI-enriched lead qualification summaries and campaign workflow automation.
- **Phase Three (Extended Platforms, Content Scheduling & SaaS Readiness)**:
  - Facebook Pages and LinkedIn official OAuth integrations.
  - Content calendar scheduling, multi-tenant cloud deployment packaging, and installer distribution (`electron-builder`).
- **Playwright Chromium Binaries**:
  - Playwright is installed and wired into `BrowserRuntimeManager` and `WebsiteAuditEngine`. On a fresh machine without cached Chromium binaries, run `pnpm exec playwright install chromium` to enable full browser-rendered mobile overflow checks and audit screenshots; otherwise the auditing engine cleanly falls back to deterministic HTTP/HTML auditing and explicitly labels the engine used.
