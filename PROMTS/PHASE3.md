# PHASE 03 — AUTONOMOUS BUSINESS DISCOVERY ENGINE

Read MASTER.md and the completed Phase 01 and Phase 02 documentation.

Implement a real business discovery engine capable of discovering potential clients without requiring manual CSV imports.

## 1. Discovery provider architecture

Create a standardized discovery provider interface.

Each provider must expose:

- Supported countries.
- Supported industries.
- Supported data fields.
- Licensing information.
- Commercial-use eligibility.
- Availability.
- Quota information.
- Search capabilities.
- Data provenance.
- Error states.

Use Overture Maps Places data if Phase 01 confirms its suitability.

Use additional licensed or officially authorized data sources where necessary.

Do not tie the entire discovery engine to one external provider.

For large geographic datasets, use selective DuckDB queries and geographic filtering instead of downloading unnecessary global data.

## 2. Campaign configuration

Allow users to configure:

- Target countries.
- Target cities.
- Industries.
- Business categories.
- Minimum follower count.
- Preferred social platforms.
- Daily qualified lead targets.
- Business activity requirements.
- Website requirements.
- Excluded businesses.
- Previously contacted business policy.

Default to salons and spas.

Initial platform targets:

- Instagram: 30 qualified business profiles per day.
- TikTok: 30 qualified business profiles per day.

Allow future platforms without redesigning the core system.

## 3. Business data collection

Collect available and permitted business information:

- Business name.
- Industry.
- Country.
- City.
- Public business address.
- Public business contact details.
- Website URL.
- Instagram profile URL.
- TikTok profile URL.
- Social username.
- Follower count.
- Recent activity evidence.
- Source URL.
- Discovery timestamp.

Never invent missing information.

Represent unavailable information as unknown.

Avoid collecting unnecessary personal information about business owners.

## 4. Social profile matching

Create a deterministic identity matching pipeline using available evidence.

Compare:

- Business names.
- Locations.
- Public business descriptions.
- Website domains.
- Published social links.
- Public business contact information.

Assign a confidence score to each match.

Do not assume similarly named businesses are identical.

Send ambiguous matches to further verification.

Only use approved discovery sources and permitted platform capabilities.

If TikTok profile or content access cannot be established through an authorized source, expose this limitation clearly instead of fabricating functionality.

## 5. Business authenticity

Verify that candidates represent genuine businesses.

Use evidence of:

- Real business operations.
- Relevant products or services.
- Consistent geographic identity.
- Recent public activity.
- Matching social profile.
- Sufficient follower count.

The default minimum follower requirement is 100.

Follower count alone is not proof of authenticity.

Profiles with unavailable mandatory verification data must remain unqualified.

## 6. Duplicate prevention

Implement:

- Canonical social profile identifiers.
- Normalized business names.
- Canonical website domains.
- Business identity matching.
- Cross-platform duplicate detection.
- Historical lead checks.
- Unique database constraints.

A business with Instagram and TikTok profiles must be represented by one canonical business identity with multiple associated profiles.

Track unique businesses separately from platform-specific lead counts.

Keep minimal rejection history for deduplication.

## 7. Discovery execution

Integrate discovery with pg-boss.

Support:

- Persistent search cursors.
- Checkpointing.
- Incremental discovery.
- Provider availability checks.
- Quota-aware execution.
- Cancellation.
- Crash recovery.
- Pause and resume.
- Configurable resource budgets.

Use deterministic code for discovery and basic filtering.

Do not consume AI tokens for straightforward filtering and normalization tasks.

## 8. Discovery page

Implement a premium SaaS-quality Discovery page.

Display:

- Selected campaign.
- Target markets.
- Target industries.
- Discovery progress.
- Candidates found.
- Verified profiles.
- Rejected candidates.
- Pending verification.
- Qualified leads.
- Provider availability.
- Genuine operational errors.

Use real database and worker events.

Manual imports may remain available as secondary functionality but must not be the primary discovery workflow.

## 9. Acceptance criteria

Verify with real permitted data:

- Businesses can be discovered automatically.
- Results match configured countries and industries.
- Profile identities are supported by evidence.
- Duplicate records are prevented.
- Missing information is not fabricated.
- Interrupted discovery resumes correctly.
- Provider limits are respected.
- Unqualified candidates do not appear as qualified CRM leads.

Document actual discovery coverage and observed limitations separately for Instagram and TikTok.

Update PROGRESS.md and INTEGRATIONS.md.

Begin Phase 03 now.