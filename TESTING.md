# TESTING.md — SocialScout Verification & Quality Assurance Strategy

## 1. Automated Test Suite (20 Suites, 44 Tests — All Passing)

| Suite | Coverage |
|---|---|
| `tests/phase7-production-readiness.test.ts` | Prompt-injection sanitization (`sanitizeUntrustedText`), low-disk-space protection (`< 3 GB`), 10-business lead quality validation benchmark (`100%` precision, `0` FP, `233` tokens/qualified lead), and 30/50/60-day `PilotTrackerService` enforcing real 30-day completion gate. |
| `tests/phase6-daily-operations.test.ts` | Start Work preflight, 8-hour work sessions, 30 IG / 30 TikTok targets (unique vs platform counts), all 8 provider availability states, i5/16GB resource budgets, Pause/Resume, scheduled break auto-resume, internet interruption probe, full app/worker/DB restart persistence & duplicate prevention, End Day deterministic daily reports (JSON/Markdown/CSV), Emergency Stop, and `premiumCalls === 0`. |
| `tests/phase5-engagement-social.test.ts` | Platform adapter capability separation (IG/TikTok/FB/LinkedIn), 0/1/2-post selection, missing post data, FreeLLMAPI comment generation (`premiumCalls === 0`), similarity/duplicate blocking, edit/approve/reject/skip, assisted workflow (`user_confirmed`), Zernio publishing formats/permissions & idempotent ambiguous-failure reconciliation, incoming auto-reply (`api_verified`), 24h DM window, and sensitive escalation. |
| `tests/phase4-intelligence-qualification.test.ts` | All 7 website classifications, SSRF direct & redirect guards, deterministic mandatory eligibility blocking AI hallucinations (`0` tokens), invalid AI JSON -> `pending_verification`, calibrated precision & token measurement, FreeLLMAPI gateway restart recovery, allowance exhaustion preservation, and `premiumCalls === 0`. |
| `tests/phase3-business-discovery.test.ts` | Real DuckDB selective GeoParquet queries on Overture Maps Places schema, geographic isolation (Austin vs London vs Dubai), honest `null` unknown fields, cursor resumption across restart, deterministic identity matching, canonical cross-platform dedupe, and strict candidate/Leads separation. |
| `tests/phase2-postgres-foundation.test.ts` | Live native PostgreSQL 19.0 initialization, least-privilege RLS cross-tenant isolation, SQLite -> PostgreSQL migration + duplicate guard + secret protection, `pg-boss` durability/idempotency/cancellation/execution, `pg_dump` backup + isolated test-DB restore, and `pg_ctl restart` reconnection recovery. |
| `tests/independent-free-ai.test.ts` | Full FreeLLMAPI-only daily workflow, `free_only` zero-premium invariant (`premiumCalls === 0`), deterministic pre-filters, AI authenticity rejection, caching, 500/429/offline/budget-exhaustion faults, pause/resume, and restart persistence. |
| `tests/freellmapi-desktop.test.ts` | Live OS detection of FreeLLMAPI Desktop on `127.0.0.1:31415`, dynamic `/v1/models`, `auto` routing, usage tracking, gateway shutdown & recovery. |
| `tests/zernio-integration.test.ts` | Zernio `GET /v1/accounts/{id}/health`, TikTok 24h token health accuracy, safe main-process avatar `data:` URI caching + 404 fallback, capability mapping, disconnect, and read-only safety. |
| `tests/native-ai-auth.test.ts` | 14-state auth machine, Antigravity ACP code flow, Codex OAuth/device-code isolation, Claude compliance, and real local runtime detection. |
| `tests/ai-usage-dashboard.test.ts` | Live Codex app-server usage windows, exhausted usage staying authenticated, honest Antigravity unavailable usage, and reset persistence. |
| `tests/phase2-ai-intelligence.test.ts` | OpenAI Responses, Anthropic, Gemini, FreeLLMAPI route probing, intelligence modes, and error/cancellation recovery. |
| `tests/reliability-chaos.test.ts` | 11 fault modes + 100-task chaos benchmark (100% completion, 100% recovery, 100% duplicate prevention, 0 internal failures). |
| `tests/audit-long-running.test.ts` | SSRF/redirect blocking, DB indexes, settings persistence, 250-business CSV batching, idle Chromium reaping. |
| `tests/discovery-audit-scoring.test.ts` | CSV import, deduplication, website audit, explainable 0–100 lead scoring. |
| `tests/queue-orchestrator-scheduler.test.ts` | Priority, idempotency, pause/stop/emergency stop, crash recovery, timezone-aware cron. |
| `tests/ai-providers-and-router.test.ts` | FreeLLMAPI & Ollama discovery, cache hits, fallback, usage tracking. |
| `tests/database-and-settings.test.ts` | SQLite WAL initialization, schema integrity, settings persistence. |
| `tests/internal-api.test.ts` | Localhost Fastify `/health` and `/api/v1/dashboard`. |
| `tests/security.test.ts` | SSRF & URL validation, secret redaction. |

## 2. Desktop Visual, Navigation & Smoke Verification
- **Electron Smoke Test**: `AGENT_OS_SMOKE_TEST=1 npx electron .` verifies SQLite WAL health, 7 agents, orchestrator startup, and OS `safeStorage` backend.
- **Playwright Live Electron Visual Audit**: Verified 11 captures across Light & Dark themes and `1280×720`, `1440×900`, `1920×1080` (`0` overflows, `0` broken images).
- **Playwright Live Navigation Audit**: Verified Back/Forward history across titlebar buttons, `Alt+Left`/`Alt+Right`, mouse side buttons 3/4, and forward-branch truncation.

## 3. Standard Verification Command
```powershell
pnpm run typecheck; if ($LASTEXITCODE -eq 0) { pnpm run lint }; if ($LASTEXITCODE -eq 0) { pnpm test }; if ($LASTEXITCODE -eq 0) { pnpm run build }; if ($LASTEXITCODE -eq 0) { $env:AGENT_OS_SMOKE_TEST='1'; npx electron . }
```
