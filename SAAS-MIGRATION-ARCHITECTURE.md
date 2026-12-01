# SocialScout — Non-Disruptive SaaS Migration Architecture

## 1. Current Portable Core Boundaries (`src/core/`)
Verified: **`0` imports from `electron`** inside `src/core/`. All desktop-specific bindings (`BrowserWindow`, `safeStorage`, `ipcMain`, `Tray`) are strictly isolated in `src/electron/`.

| Portable Interface | Desktop Implementation | Future SaaS Implementation |
| :--- | :--- | :--- |
| `DatabaseContext` (`src/core/database/client.ts`) | Local PostgreSQL (`SocialScout`) | Managed PostgreSQL (Neon / RDS) with `workspace_id` + RLS |
| `SecretStore` (`src/core/security/secret-store.ts`) | `ElectronSafeSecretStore` (Windows DPAPI) | KMS / Vault envelope-encrypted per-tenant secrets |
| `AgentOSBridge` (`src/shared/ipc.ts`) | Electron `contextBridge` + `ipcRenderer` | HTTPS REST/WebSocket client targeting `apps/api` (Fastify) |
| `InternalApiServer` (`src/core/server/internal-api.ts`) | Local Fastify (`127.0.0.1:47831`) + `/api/webhooks/zernio` | Cloud Fastify API behind TLS + JWT/Session Auth |
| `BrowserRuntimeManager` / `WebsiteQualityEngine` | Local Playwright Chromium + injected `dataDir/screenshots` | Containerized Playwright worker pool + S3/R2 screenshot storage |
| `IntelligenceRouter` (`src/core/ai/router.ts`) | FreeLLMAPI / Ollama / Codex / Antigravity / Claude | Managed Cloud AI Gateway / BYOK per workspace |
| `UnifiedInboxService` & `ZernioClient` | Centralized rate-limit coordinator + webhook/poller | Multi-tenant Zernio webhook router + per-workspace rate buckets |

## 2. Recommended Modular Monolith Migration Path (When Ready for SaaS)
1. Extract `src/core/` and `src/shared/` into `packages/core` and `packages/shared` (zero rewrite required).
2. Add `workspaces` + `users` tables and nullable->not-null `workspace_id` foreign keys on operational tables (`campaigns`, `businesses`, `leads`, `daily_work_sessions`, `inbox_conversations`, `social_accounts`, `ai_connections`).
3. Swap `src/renderer/lib/api.ts` transport from `window.agentOS` (Electron IPC) to `fetch` + WebSocket against `InternalApiServer` (`apps/api`).
4. Move Playwright website audits to an isolated container worker queue and object storage (S3/R2) for screenshots.
5. Add workspace usage metering on `ai_usage` and `search_provider_cache` plus subscription billing.
