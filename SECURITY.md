# SECURITY.md — SocialScout Security Architecture & Phase 01 Risk Audit

## 1. Implemented Security Controls (Verified)

| Control | Implementation | Verification |
|---|---|---|
| OS-Backed Credential Storage | Electron `safeStorage` (Windows DPAPI) with AES-256-GCM fallback (`src/core/security/secret-store.ts`, `src/electron/safe-storage.ts`) | Verified in Electron smoke test (`secretBackend: "electron-os-safeStorage"`) |
| Zero Secret Exposure to Renderer | API keys & OAuth tokens remain in main process; renderer receives only boolean `hasApiKey` and masked hints | Audited across `ipc-handlers.ts` & `preload.ts` |
| Restrictive Electron Sandbox | `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, blocked `will-navigate` & `setWindowOpenHandler` | Verified in `src/electron/main.ts` |
| Strict Content Security Policy | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data:; connect-src 'self' http://localhost:* http://127.0.0.1:*;` | Verified in `src/renderer/index.html`; avatars fetched & validated in main process |
| SSRF & Outbound URL Guard | Blocks private IPs, loopback, link-local, IPv6-mapped IPv4, embedded credentials, non-HTTP schemes, and SSRF redirects (`src/core/security/url-guard.ts`) | Verified in `tests/security.test.ts` & `tests/audit-long-running.test.ts` |
| Secret-Redacted Structured Logging | Pino logger redacts Bearer tokens, API keys, and sensitive fields with 5 MB log rotation | Verified in `src/core/logging/logger.ts` |
| Input Validation | Zod schemas validate all IPC inputs, AI JSON outputs, and settings patches | Verified across `src/shared/schemas/index.ts` |
| Emergency Stop & Human Approval | Immediate orchestrator halt + mandatory human review for third-party engagement | Verified in `tests/queue-orchestrator-scheduler.test.ts` |

---

## 2. Phase 01 Identified Security & Operational Risks (Mitigation Plan)

| # | Risk | Severity | Mitigation Plan |
|---|---|---|---|
| 1 | **Upstream FreeLLMAPI Provider Data Retention / Commercial Terms**: Free upstream providers aggregated by FreeLLMAPI may log prompts or restrict commercial use. | **High** | Never send private user credentials, personal customer PII, or confidential data to free AI models; send only public business metadata; add a commercial-safe model allowlist in Phase 02/03. |
| 2 | **Local Fastify Internal API (`127.0.0.1:47831`)**: Bound strictly to localhost, requires per-session random Bearer token auth (`401` on unauthorized probes). | **Resolved (Phase 02)** | Implemented in `src/core/server/internal-api.ts` and verified in `tests/internal-api.test.ts`. |
| 3 | **Local PostgreSQL 19 Credentials & Disk Exhaustion (`C:` 6.36 GB free)**: Least-privilege role `socialscout_app` (`NOSUPERUSER NOBYPASSRLS`) + RLS isolation + low-disk-space guard (`< 3 GB`). | **Resolved (Phase 02 & 07)** | Implemented in `src/core/postgres/client.ts` and `src/core/reliability/resource-monitor.ts`; verified in `tests/phase2-postgres-foundation.test.ts` & `tests/phase7-production-readiness.test.ts`. |
| 4 | **Untrusted External Business Content (Prompt Injection)**: Social bios, post captions, and website titles could contain prompt-injection strings. | **Resolved (Phase 07)** | Implemented `sanitizeUntrustedText()` in `src/core/ai/free-intelligence-service.ts` + strict Zod JSON schemas + deterministic mandatory eligibility pre-gates (`tests/phase7-production-readiness.test.ts`). |
| 5 | **Third-Party Platform Account Suspension Risk**: Automated scraping, auto-following, or unsolicited API spamming violates Instagram/TikTok terms. | **Enforced (Permanent Policy)** | Permanently prohibited across `PlatformAdapterRegistry`, `PlatformCapabilityValidator`, and `SmartEngagementEngine`; third-party engagement is user-assisted only. |
| 6 | **Production Dependency Vulnerability (`zod < 4.6.6`, `GHSA-mrhx-c7xc-m3w5`)**: High-severity DoS vulnerability in Zod v3. | **Resolved (Phase 07)** | Upgraded to `zod 4.6.7`, fixed Zod v4 partial schema defaults in `src/shared/schemas/index.ts`, verified `pnpm audit --prod --audit-level=high` = 0 vulnerabilities. |
