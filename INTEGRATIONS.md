# INTEGRATIONS.md — Live Integration Verification & Discovery Feasibility Matrices

## 1. FreeLLMAPI Verification Audit

Audited against the live local installation (`FreeLLMAPI Desktop v0.16.55`) and `tests/freellmapi-desktop.test.ts` + `tests/independent-free-ai.test.ts`:

| Capability | Status | Findings & Safeguards |
|---|---|---|
| Configured Endpoint | **Verified** | `http://127.0.0.1:31415/v1` (auto-detects Desktop `31415` and self-hosted `3001`). |
| Authentication | **Verified** | Live probe to `http://127.0.0.1:31415/api/health` returned `401 Unauthorized` without key; unified API key stored in OS `safeStorage`. |
| Dynamic Model Discovery | **Verified** | `GET /v1/models` dynamically discovers available models and preserves `auto` / `auto:<strategy>` routing. |
| Structured JSON Generation | **Verified** | Enforced via `FreeIntelligenceService` + Zod validation with compact payloads (`<= 2,200` chars). |
| Request Cancellation | **Verified** | `AbortController` wired through `IntelligenceRouter.cancelActiveRequest()`. |
| Error & Rate-Limit Handling | **Verified** | HTTP 500 bounded handling; HTTP 429 honors `Retry-After` cooldowns and postpones AI tasks cleanly. |
| Local Daily Quota & Limits | **Verified** | Configured at `35,000` req/day default with SQLite response caching and in-flight deduplication. |
| Independence from Paid AI | **Verified** | Tested in `free_only` mode with Codex, Claude, and Antigravity completely disconnected (`premiumCalls === 0`). |
| Commercial-Use Permissions | **Action Required (Ongoing Policy)** | FreeLLMAPI aggregates upstream free-tier providers (e.g., Groq, OpenRouter free, Cerebras, Mistral free). Upstream terms vary per provider (some prohibit commercial resale or log prompts). **Mitigation**: Maintain a configurable allowed-provider / commercial-safe model allowlist in Phase 02/03 and never send sensitive customer PII to free upstream models. |

---

## 2. Zernio Integration Capability Matrix (Instagram & TikTok)

Verified against live connected accounts (`@janidudevstudio` on Instagram, `@janidu_dev` on TikTok) and current official Zernio documentation (`https://docs.zernio.com/`):

| Capability | Instagram (via Zernio) | TikTok (via Zernio) | Notes & Constraints |
|---|---|---|---|
| Account Identity & Avatars | **Supported & Verified** | **Supported & Verified** | Retrieved via `GET /v1/accounts`; avatars safely cached as `data:` URIs in main process. |
| Connection Health & Token Renewal | **Supported & Verified** | **Supported & Verified** | `GET /v1/accounts/{id}/health`; TikTok 24h access tokens auto-refresh via Zernio refresh token. |
| Publishing (`POST /v1/posts`) | **Supported (Not yet wired)** | **Supported (Not yet wired)** | IG: Feed, Carousels (up to 20), Stories, Reels (Business/Creator only). TikTok: Video & photo with consent/privacy flags. |
| Scheduling & Queuing | **Supported (Not yet wired)** | **Supported (Not yet wired)** | Zernio queues and paces posts within TikTok daily caps automatically. |
| Analytics (`/v1/analytics`) | **Permission-Dependent** | **Permission-Dependent** | Requires `permissions.canFetchAnalytics === true` on connected account; returns impressions, reach, likes, comments, followers. |
| Incoming Comments & Replies (`/v1/comments`) | **Supported (Own Posts Only)** | **Permission-Dependent (Own Posts)** | Read, reply, hide/moderate comments on your **own** connected posts. |
| Incoming DMs / Comment-to-DM | **Supported (IG Business)** | **Limited / Restricted** | Meta allows replies within 24h messaging window or keyword Comment-to-DM on own IG posts. |
| Webhooks (`POST /v1/webhooks`) | **Supported (Requires Public HTTPS)** | **Supported (Requires Public HTTPS)** | Desktop app behind NAT cannot receive webhooks directly; use polling locally and webhooks only in future cloud mode. |
| **Outbound Commenting on Third-Party Posts** | **UNSUPPORTED / BLOCKED** | **UNSUPPORTED / BLOCKED** | Meta & TikTok APIs prohibit automated unsolicited commenting on arbitrary third-party accounts. Routed to SocialScout's **User-Assisted Engagement Queue**. |
| **Auto-Following / Mass DM Cold Outreach** | **UNSUPPORTED / PROHIBITED** | **UNSUPPORTED / PROHIBITED** | Permanently disabled by policy and platform terms. |

---

## 3. Commercially Permitted Business Discovery Feasibility Matrix

Evaluated for target markets (`US`, `UK`, `AU`, `CA`, `AE`/Dubai) and priority vertical (**Salons & Spas**):

| Discovery Source | Fields Provided | Licensing & Commercial Use | Cost & Quotas | Coverage & Quality | Technical Complexity | Verdict |
|---|---|---|---|---|---|---|
| **Overture Maps Places** (via DuckDB GeoParquet) | Name, category taxonomy, country/city/address, `websites[]`, `socials[]` (IG/FB/etc.), `phones[]`, `confidence`, lat/lng | **CDLA-Permissive-2.0** (commercial use fully permitted, no share-alike; attribution required) | **Free** (public AWS S3 / Azure Parquet; zero API key fees) | Excellent global coverage across US, UK, AU, CA, UAE; good local business density; social links partial (requires verification) | Low-Medium (DuckDB `httpfs` + `spatial` bounding-box queries, stored on `E:`) | **PRIMARY SOURCE (Phase 03)** |
| **Instagram Graph API — Business Discovery** | Public follower/media counts, bio, website, recent media captions (for known IG Business/Creator handles only) | Official Meta API (requires connected IG Business account & Meta app review) | Free within dynamic Meta rolling rate limits | High accuracy for verifying known IG handles; **cannot search/browse by city or niche**; excludes personal & age-gated accounts; redacts licensed audio URLs | Medium (requires handle from Overture/directory first) | **SECONDARY VERIFIER (for IG handles)** |
| **Google Places API (New)** | Name, category, address, phone, website, ratings, open status | Commercial use permitted under Google Maps Platform ToS (strict caching limits — cannot permanently store non-ID fields indefinitely without refresh) | Paid per request (free monthly tier limited) | Best-in-class freshness & website accuracy | Low (REST API) | **OPTIONAL ENRICHER (budget-gated)** |
| **Foursquare OS Places** | Name, category, address, website, phone, social handles | Apache 2.0 (open dataset) | Free | Strong US/UK/AU/CA POI coverage; complements Overture | Low (Parquet via DuckDB) | **SECONDARY FREE SOURCE** |
| **TikTok Research / Display / Commercial APIs** | Research API: academic/non-commercial only. Display API: own connected user only. | **Commercial lead discovery is PROHIBITED** on Research API; no public commercial business/FYP search API exists | N/A for commercial discovery | **Blocked** for automated commercial TikTok business discovery | N/A (policy blocker) | **BLOCKED — use Overture `socials[]` + website link extraction + authorized manual/assisted discovery** |

### Key Technical Blocker Documented (Honest Feasibility)
- **TikTok Business Discovery Blocker**: TikTok provides **no commercially permitted API** to search arbitrary public TikTok business profiles or pull recent posts from third-party TikTok accounts for lead generation.
- **Compliant Resolution**: Discover real businesses via **Overture Maps Places** (DuckDB) + **website link extraction** (identifying businesses that link a TikTok handle or lack a website), then use **User-Assisted TikTok Review** where official APIs do not permit automated reads/comments. Never use unauthorized scraping or stealth browser bypasses.
