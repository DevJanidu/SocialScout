# PHASE 04 — FREELLMAPI INTELLIGENCE AND LEAD QUALIFICATION

Read all existing architecture documents and completed phase reports.

Implement the intelligent business qualification engine.

The application must use FreeLLMAPI for ordinary daily intelligence without requiring premium subscriptions.

## 1. AI routing architecture

Use the existing verified FreeLLMAPI connection.

Implement:

- Dynamic model discovery.
- Model capability detection.
- Free-model eligibility.
- Task-specific model selection.
- Structured JSON responses.
- Zod output validation.
- Response caching.
- Request cancellation.
- Token usage tracking.
- Configurable budgets.
- Provider-specific cooldowns.
- Bounded fallback.
- Gateway health monitoring.

Do not create multiple independent retry systems that repeatedly send the same requests.

The default operating mode must be Free Only.

Codex, Claude and Antigravity remain optional.

Ollama may be supported as an optional offline fallback.

Never silently switch to paid inference.

## 2. AI efficiency

Use deterministic code for:

- Filtering.
- Normalization.
- Duplicate detection.
- Basic website checks.
- Database operations.
- Scheduling.
- Provider availability.
- Mandatory eligibility validation.

Use FreeLLMAPI for:

- Understanding business descriptions.
- Evaluating business relevance.
- Summarizing verification evidence.
- Assessing website opportunities.
- Understanding social content.
- Lead qualification recommendations.
- Natural language summaries.

Use compact input payloads and task-specific prompts.

Do not continuously send browser screenshots, full HTML pages or entire conversation histories to AI.

Measure actual token consumption.

## 3. Website investigation engine

Implement a multi-stage website investigation process.

Check:

- Public business listings.
- Published website links.
- Social profile bio links where accessible.
- Authorized business search sources.
- Redirected website links.
- Link-in-bio services.
- Business name and location matches.
- Website ownership confidence.
- HTTP availability.
- Relevant business information on discovered websites.

Use lightweight HTTP requests first.

Use Playwright only when additional permitted rendering or investigation is necessary.

Implement strict SSRF protections, private-network blocking, redirect validation, resource limits and timeouts.

Isolate potentially unsafe websites.

## 4. Website opportunity classification

Classify businesses as:

- Independent website confirmed.
- No independent website found after investigation.
- Social media only.
- Link-in-bio page only.
- Existing website unavailable.
- Website ownership uncertain.
- Investigation incomplete.

Do not treat a missing URL field as proof that a business has no website.

The default campaign prioritizes businesses without a confirmed independent website.

Businesses with outdated websites may be included only in explicitly configured redesign campaigns.

## 5. Mandatory lead qualification

Require:

- Genuine business identity.
- Correct target location.
- Relevant industry.
- Minimum follower requirement.
- Recent business activity.
- Sufficient verification evidence.
- Website opportunity matching campaign requirements.
- No prohibited duplicate or prior-contact conflict.

AI scoring must not override mandatory requirements.

Uncertain candidates must remain pending verification or be rejected.

## 6. Lead scoring

Implement the initial configurable scoring model:

- Business authenticity: 30 points.
- Website opportunity: 30 points.
- Social activity: 15 points.
- Campaign relevance: 15 points.
- Contactability: 10 points.

Initial threshold: 80 out of 100.

Require the AI to return evidence-supported reasons and confidence estimates.

Calibrate scoring against manually reviewed real examples.

Do not claim 95% precision until measured against a meaningful validation sample.

## 7. Leads CRM

Only qualified businesses should appear in the primary Leads page.

Display:

- Business name.
- Social profile.
- Location.
- Industry.
- Followers when verified.
- Website status.
- Qualification score.
- Verification evidence.
- Discovery date.
- Engagement status.
- Interaction history.
- Acquisition status.

Support search, filters, sorting, detailed lead inspection and manual correction.

Keep rejected candidates outside the primary CRM.

## 8. Free provider failure handling

When a model is unavailable, use an eligible fallback within the configured budget.

When all eligible free models are unavailable:

- Continue deterministic discovery and verification.
- Preserve AI-dependent jobs.
- Display the real availability issue.
- Resume pending AI work when eligible inference returns.

Do not discard discovered businesses because of temporary AI failures.

## 9. Acceptance tests

Test:

- Valid and invalid AI responses.
- AI hallucination prevention through evidence validation.
- Free-model availability.
- Exhaustion of all free allowances.
- Gateway restart.
- Website matching accuracy.
- Website security protections.
- Lead eligibility enforcement.
- Duplicate prevention.
- Premium AI independence.

Evaluate real sample businesses and report measured qualification precision, uncertainty and observed token usage.

Update PROGRESS.md and TESTING.md.

Begin Phase 04 now.