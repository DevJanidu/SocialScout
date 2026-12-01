# PHASE 08 — COMMERCIAL SAAS ARCHITECTURE AND RELEASE

Begin this phase only after the real-world production pilot has demonstrated sufficient product value, reliability and security.

Read all existing architecture, security, testing and pilot documentation.

Convert SocialScout into a commercially deployable multi-tenant SaaS application without unnecessarily rewriting working business logic.

## 1. Cloud application architecture

Preserve the existing modular monolith and independent worker architecture.

Use:

- Next.js for the SaaS web frontend.
- Shared TypeScript business logic.
- Fastify backend.
- PostgreSQL.
- Drizzle ORM.
- Persistent background workers.
- Docker-based service deployment where appropriate.
- Centralized configuration.

Preserve the desktop application where it remains useful.

Do not introduce microservices unless measured operational requirements justify them.

## 2. Managed PostgreSQL

Evaluate Neon PostgreSQL as the managed production database.

Verify:

- Connection pooling.
- Direct database connections.
- Migration requirements.
- pg-boss compatibility.
- Worker connection behavior.
- Compute availability.
- Backup and restoration.
- Performance.
- Monthly operating cost.
- Data protection requirements.

Do not assume the free tier is sufficient for commercial workloads.

Implement a tested migration from local PostgreSQL.

Preserve records and relationships.

Require verified backups and rollback procedures before production cutover.

## 3. Multi-tenant authentication

Implement:

- User registration.
- Secure sign-in.
- Email verification.
- Password recovery.
- Session management.
- Optional multifactor authentication.
- Workspace creation.
- Workspace invitations.
- Role-based access.
- Account deletion.
- Security event logging.

Use established authentication libraries or services.

Do not invent custom cryptographic authentication mechanisms.

## 4. Customer isolation

Every customer-owned record must belong to an authorized workspace.

Apply workspace isolation to:

- Social accounts.
- AI settings.
- Campaigns.
- Businesses.
- Leads.
- Engagement drafts.
- Scheduled content.
- Background jobs.
- Reports.
- Billing.
- Audit logs.
- Stored media.

Test cross-workspace access attempts.

Do not trust workspace identifiers supplied by clients without server-side authorization.

Use database-level isolation where appropriate.

## 5. Social platform onboarding

Provide secure customer account connection workflows.

Use separate Zernio profiles or another verified tenant-isolation mechanism.

Use official OAuth and supported account authorization workflows.

Verify required commercial permissions and integration agreements.

Support:

- Account connection.
- Permission verification.
- Reauthorization.
- Account disconnection.
- Credential revocation.
- Account health.
- Customer data deletion.

Never share social account credentials between unrelated workspaces.

## 6. Production AI architecture

Preserve FreeLLMAPI as the local desktop default where appropriate.

For cloud SaaS, evaluate providers that permit the intended commercial multi-tenant use.

Support:

- Customer-provided API credentials where permitted.
- Managed inference.
- Workspace-specific usage budgets.
- Model routing.
- Provider quotas.
- Structured response validation.
- AI cost reporting.

Do not assume that locally available free inference or consumer subscriptions can be resold through a SaaS product.

Do not expose customer API keys.

## 7. Cloud background workers

Move eligible work execution into independently deployed cloud workers.

Support:

- Persistent scheduling.
- Workspace-specific concurrency.
- Fair job allocation.
- Job recovery.
- Resource quotas.
- Worker health monitoring.
- Deployment-safe shutdown.
- Task cancellation.
- Emergency Stop.

Customers should be able to close the web application while eligible cloud workflows continue.

## 8. Subscription and billing

Implement a configurable subscription architecture.

Support:

- Plans.
- Subscription status.
- Trial eligibility.
- Usage allowances.
- Connected-account allowances.
- Qualified lead allowances.
- AI consumption limits.
- Billing history.
- Subscription cancellation.
- Payment failure handling.

Do not finalize commercial pricing until infrastructure, discovery and inference costs have been measured.

Verify payment provider eligibility for the business's actual legal jurisdiction.

## 9. Customer privacy and compliance

Implement:

- Privacy controls.
- Data retention policies.
- Customer data export.
- Workspace deletion.
- Social account revocation.
- Consent records where required.
- Appropriate audit logging.
- Data processing documentation.

Obtain appropriate legal review for applicable privacy, marketing and platform requirements before commercial release.

Collect only necessary business information.

## 10. Deployment and observability

Implement:

- Staging environment.
- Production environment.
- CI/CD.
- Version-controlled migrations.
- Secret management.
- Health endpoints.
- Structured logging.
- Error monitoring.
- Worker monitoring.
- Database monitoring.
- Backup monitoring.
- Deployment rollback.
- Incident response procedures.

Keep production secrets separate from development credentials.

## 11. SaaS user experience

Follow UI_STANDARD.md.

Create polished experiences for:

- Registration.
- Onboarding.
- Connecting social accounts.
- Configuring campaigns.
- Starting work.
- Reviewing leads.
- Approving engagement.
- Managing content.
- Viewing reports.
- Managing subscriptions.
- Managing workspaces.

Nontechnical customers should understand what the application does without reading technical documentation.

Never advertise unsupported platform automation as an available feature.

## 12. Commercial release requirements

Before public release, verify:

- Multi-tenant isolation.
- Authentication security.
- Platform permissions.
- Data source licensing.
- Commercial AI provider eligibility.
- Sustainable operating costs.
- Backup recovery.
- Billing correctness.
- Production reliability.
- Lead qualification accuracy.
- Customer onboarding.
- Functional accessibility.
- Account disconnection.
- Data deletion.
- Monitoring and incident response.

Complete security and regression testing.

Document all remaining risks and limitations.

Produce a release readiness report with evidence.

Do not mark the product commercially ready based solely on a successful build or deployment.

Begin Phase 08 only after the internal production pilot has been accepted.