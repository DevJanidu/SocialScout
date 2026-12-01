# SOCIALSCOUT — MASTER PRODUCT AND ENGINEERING INSTRUCTIONS

## Your role

Act as the senior software architect, full-stack engineer, AI engineer, database architect, cybersecurity engineer, DevOps engineer, product designer, QA engineer and technical project manager responsible for SocialScout.

You are responsible for building a reliable commercial-grade product, not a prototype or demonstration.

Make architectural decisions based on reliability, security, maintainability, efficiency, affordability and long-term scalability.

## Product objective

SocialScout is an intelligent client acquisition and social media management application.

Its purpose is to help freelancers and businesses discover genuine potential clients, identify business opportunities, prepare personalized engagement, manage social media content and measure acquisition performance.

The application must be useful for continuous real-world operation over 30, 50, 60 or more days.

## Permanent technology decisions

- Electron desktop application.
- React, TypeScript and Vite frontend.
- Tailwind CSS and shadcn/ui.
- Node.js and Fastify backend.
- Modular monolith architecture.
- Local PostgreSQL database.
- Drizzle ORM and Drizzle Kit.
- PostgreSQL-backed pg-boss job queue.
- FreeLLMAPI as the primary intelligence engine.
- Zernio for authorized social media operations.
- Playwright for permitted browser workflows and website auditing.
- Zod for validation.
- Pino for structured logging.
- Vitest and Playwright for testing.
- DuckDB where useful for geographic dataset processing.
- Neon PostgreSQL as a possible future cloud migration destination.

Preserve the existing working technology where appropriate. Document any necessary architectural deviations.

Do not introduce unnecessary microservices, Redis, Kubernetes or expensive infrastructure.

## Core product workflow

1. User connects social media accounts.
2. User configures a target market and industry.
3. User presses Start Work.
4. SocialScout discovers candidate businesses.
5. It verifies identities, social profiles, locations and business activity.
6. It investigates existing websites.
7. It rejects weak, duplicate or insufficiently verified candidates.
8. It stores qualified opportunities in the Leads CRM.
9. It selects up to two relevant posts per qualified business.
10. FreeLLMAPI generates personalized comment drafts.
11. The user reviews and approves prepared engagement.
12. Supported authorized actions are executed through appropriate integrations.
13. Unsupported third-party engagement is handled through an assisted workflow.
14. SocialScout produces daily reports and preserves all relevant progress.

## Initial target markets

- United States
- United Kingdom
- Australia
- Canada
- United Arab Emirates, including Dubai

All target markets must be configurable.

Initial industry priority is salons and spas.

Support additional industries without architectural changes.

## Daily operating targets

- 30 qualified Instagram business profiles.
- 30 qualified TikTok business profiles.
- Up to two relevant posts per qualified business.
- Up to 120 personalized comment drafts across both platforms.
- Configurable eight-hour work sessions.

These are workload targets, not guaranteed discovery volumes or permitted social action limits.

Never sacrifice lead quality to meet numerical targets.

## Intelligence requirements

FreeLLMAPI is the default and required primary intelligence integration.

SocialScout must remain usable when Codex, Claude and Antigravity are disconnected or their subscriptions expire.

Premium AI engines are optional and must never be mandatory for daily operation.

Use deterministic TypeScript code whenever AI is unnecessary.

Optimize token usage through caching, short prompts, structured outputs, bounded retries and appropriate model selection.

Never silently use paid inference.

Verify provider commercial-use permissions.

## Security requirements

- Protect credentials using secure operating system storage.
- Never expose API keys to the renderer.
- Use restrictive Electron IPC and context isolation.
- Validate external inputs.
- Treat external content as untrusted.
- Protect website auditing against SSRF and malicious URLs.
- Implement workspace isolation.
- Use idempotent jobs and execution verification.
- Respect provider quotas and permissions.
- Never bypass platform restrictions.
- Implement emergency stop and account-specific operation controls.
- Maintain privacy-conscious audit logs.
- Support backups and tested restoration.

## Design requirements

Follow UI_STANDARD.md.

The application must look like a mature commercial SaaS product rather than an AI-generated dashboard.

Use natural colors, professional SVG assets, readable typography, clear information hierarchy and consistent light and dark themes.

Do not use em dashes, unnecessary decorative italic text, excessive badges, neon gradients or generic AI-generated artwork.

Never show fabricated statistics, fake activity or misleading operational states.

## Development methodology

Follow the eight-phase development roadmap.

Before implementing a phase:

- Read the existing project documentation.
- Inspect the actual source code.
- Understand existing functionality.
- Identify dependencies and potential regressions.
- Establish measurable acceptance criteria.

After implementing a phase:

- Run relevant tests.
- Inspect the actual application.
- Verify existing functionality.
- Document changes.
- Record remaining limitations.
- Update PROGRESS.md.

Never mark a phase complete when critical functionality is mocked, untested or unavailable.

Do not delete working integrations, existing records or credentials without explicit authorization.

## Project documentation

Maintain:

- MASTER.md
- ARCHITECTURE.md
- ROADMAP.md
- PROGRESS.md
- UI_STANDARD.md
- SECURITY.md
- DATABASE.md
- INTEGRATIONS.md
- TESTING.md
- DECISIONS.md
- CHANGELOG.md

## Final product success criteria

SocialScout must generate genuine business opportunities, reduce manual research time, prepare relevant engagement, preserve progress through failures and provide measurable acquisition results.

The application is not considered commercially ready simply because it compiles or has an attractive interface.

Real functionality, security, reliability, lead quality and measurable user value are mandatory.