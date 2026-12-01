# PHASE 01 — TECHNICAL AUDIT AND FEASIBILITY

Read MASTER.md, PROGRESS.md, UI_STANDARD.md and all existing project documentation.

Perform a complete technical audit of SocialScout before introducing major architectural changes.

## 1. Existing application audit

Inspect:

- Frontend architecture.
- Backend architecture.
- Existing SQLite database.
- Database schemas.
- Electron main and renderer processes.
- Authentication.
- Secure credential storage.
- Agent orchestrator.
- Task scheduling.
- Background execution.
- FreeLLMAPI integration.
- Codex, Claude and Antigravity integrations.
- Zernio integration.
- Connected Instagram and TikTok accounts.
- Existing discovery functionality.
- Existing engagement functionality.
- Current UI and operational states.

Classify each feature as:

- Implemented and verified.
- Implemented but untested.
- Partially implemented.
- Mocked or simulated.
- Missing.
- Blocked by external permissions.

Do not confuse UI availability with backend functionality.

## 2. Verify FreeLLMAPI

Inspect the existing gateway connection.

Verify:

- Actual configured endpoint.
- Authentication.
- Model discovery.
- Model availability.
- Structured JSON generation.
- Request cancellation.
- Error handling.
- Rate-limit responses.
- Provider quotas.
- Free-model availability.
- Commercial-use permissions.

Do not assume all models exposed through the gateway are free or commercially authorized.

Test whether SocialScout remains operational with Codex, Claude and Antigravity disconnected, using a safe test configuration without removing existing credentials.

## 3. Verify Zernio integration

Inspect the connected Instagram and TikTok accounts.

Verify available capabilities individually:

- Account identity.
- Connection health.
- Publishing.
- Scheduling.
- Supported media formats.
- Analytics.
- Incoming comments.
- Comment replies.
- Incoming messages.
- Webhooks.
- Token expiration and renewal.

Use current official documentation.

Do not publish test content, send messages or disconnect real accounts without authorization.

Create a capability matrix showing supported, unsupported and permission-dependent features.

## 4. Business discovery feasibility

Investigate commercially permitted discovery sources.

Evaluate Overture Maps Places data and other suitable licensed business directories or authorized search APIs.

Determine whether each source provides:

- Business name.
- Industry.
- Country and city.
- Business address.
- Website information.
- Instagram profile links.
- TikTok profile links.
- Business contact details.
- Verification evidence.

Evaluate official Instagram Business Discovery capabilities and their limitations.

Investigate whether commercially permitted TikTok profile and post discovery sources are available.

Do not assume that restricted research APIs are suitable for commercial lead generation.

Do not implement unauthorized scraping, stealth browser automation or platform restriction bypasses.

Create a feasibility matrix for each data source covering:

- Data coverage.
- Data quality.
- Licensing.
- Commercial usage.
- Cost.
- Quotas.
- Technical complexity.
- Reliability.
- Geographic coverage.

## 5. Local PostgreSQL readiness

Inspect the current Windows environment.

Check:

- Whether PostgreSQL is installed.
- Available PostgreSQL versions.
- Local database service status.
- Available ports.
- Disk capacity.
- Resource requirements.
- Existing SQLite data volume.
- Migration complexity.

Design the migration to local PostgreSQL with Drizzle ORM and pg-boss.

Do not delete or replace the existing database during this phase.

## 6. Architecture documentation

Create or update:

- ARCHITECTURE.md
- ROADMAP.md
- DATABASE.md
- SECURITY.md
- INTEGRATIONS.md
- DECISIONS.md
- TESTING.md

Document the modular monolith architecture and independent background worker.

Preserve compatibility with a future Neon PostgreSQL migration.

## 7. Acceptance criteria

Phase 01 is complete only when:

- Existing capabilities have been accurately classified.
- FreeLLMAPI readiness has been verified.
- Zernio permissions have been documented.
- Discovery sources have been evaluated.
- Local PostgreSQL migration has been planned.
- Major security risks have been identified.
- Technical blockers are clearly documented.
- No existing working functionality has been damaged.

Update PROGRESS.md with actual findings and test evidence.

Do not begin Phase 02 automatically.

Begin Phase 01 now.