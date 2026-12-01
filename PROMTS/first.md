# SocialScout — Critical Full-System Audit, Autonomous Workflow & PostgreSQL Correction

## 1. Primary objective

Inspect, repair, complete, and validate the entire existing SocialScout application.

The application currently has a functional-looking interface, connected social accounts, AI connections, individual agents, background workers, a scheduler, and a task queue. However, it does not demonstrate the intended end-to-end autonomous daily workflow.

SocialScout must operate as an intelligent, one-click client acquisition assistant, not a collection of independent tools that require continuous manual operation.

Do not rebuild the application from scratch. Preserve the existing architecture, visual identity, working integrations, and functional components wherever appropriate.

Do not make superficial UI changes while leaving the underlying functionality incomplete.

## 2. Audit all seven original development phases

Before modifying anything, inspect the entire project repository, original implementation instructions, phase documentation, source code, database configuration, migrations, background processes, API services, and integrations.

Verify every requirement from the original instructions and Phases 1–7.

Classify each requirement as:

- Fully implemented and tested
- Implemented but not tested
- Partially implemented
- Missing
- Broken
- Placeholder or simulated functionality

Create an internal implementation checklist and systematically resolve every missing, incomplete, or broken requirement.

Do not assume that a feature works simply because its interface exists.

Verify actual backend execution, data persistence, and communication between components.

If the original phase instructions cannot be located, explicitly identify that limitation instead of inventing completed requirements.

## 3. Correct the application startup behaviour

The application currently displays "This computer · Running" and "Waiting for scheduled work" immediately after opening.

This is incorrect for a newly opened application without an active work session.

Opening SocialScout must not automatically initiate business discovery, AI processing, website audits, or other operational agents.

The application may initialize its database, internal API, authentication services, scheduler infrastructure, and lightweight health monitoring. However, operational work must remain inactive until explicitly started.

Separate application health from operational work status.

Implement a persistent work-session state machine with the following states:

- Idle
- Starting
- Running
- Paused
- On Break
- Resuming
- Ending
- Completed
- Blocked
- Error
- Interrupted
- Emergency Stopped

The application must accurately reflect its actual operational state.

Do not display Running simply because the internal server, scheduler, or watchdog is running.

## 4. Implement the correct Home dashboard controls

Redesign the existing Home dashboard controls around a simple daily working lifecycle.

### Before starting work

Display:

- Status: Ready to start
- Primary button: Start Day
- Active agents: 0
- Active tasks: 0
- Session duration: Not started
- Last completed work session
- Today's planned workload
- Connection readiness

The primary Start Day button must be prominent and immediately understandable.

### While working

Replace Start Day with:

- Pause Work
- Take a Break
- End Day

Display actual progress, current agent, current task, elapsed session duration, and remaining workload.

### While paused

Display:

- Resume Work
- End Day

Pausing must prevent new operational tasks from starting and safely checkpoint active tasks.

### While on a break

Display:

- Resume Work
- Remaining break duration, if configured
- End Day

Breaks must be optional and must not require artificial human-behaviour simulation.

### After completion

Display:

- Day Completed
- View Daily Report
- Start New Session

All completed results must remain accessible.

### Emergency stop

Retain the emergency stop functionality.

It must immediately prevent new operational work, cancel active tasks where safely possible, and require explicit user action before restarting.

## 5. Implement a genuine one-click daily workflow

Pressing Start Day must activate the entire operational pipeline automatically.

The user must not need to navigate to individual automation pages and press Run Now.

The central orchestrator must coordinate all enabled agents, enforce task dependencies, track daily targets, manage errors, and advance the workflow automatically.

Implement the following operational pipeline.

### Stage 1 — Preflight validation

Check:

- PostgreSQL connectivity
- Database schema and migration status
- Required integrations
- Discovery source availability
- AI provider availability
- Campaign configuration
- Remaining usage limits
- Existing unfinished tasks
- Available system resources

Identify which stages can proceed and which are blocked.

Show clear explanations and recovery actions for missing requirements.

### Stage 2 — Business discovery

Automatically discover genuine businesses from configured, commercially permitted sources.

Use the existing Overture Maps Places integration and other properly configured authorized sources.

Target the following markets by default:

- United States
- United Kingdom
- Australia
- Canada
- United Arab Emirates, with Dubai as a priority

Prioritize:

- Hair salons
- Beauty salons
- Barbershops
- Spas
- Nail salons
- Restaurants
- Cafés
- Cleaning businesses
- Auto detailing businesses
- Other configured local service businesses

Keep the target markets, industries, cities, and workload configurable.

Never generate fake business records.

Store the original source and discovery timestamp for every business.

### Stage 3 — Business verification and enrichment

Verify discovered businesses and enrich available information.

Collect permitted public business information, including:

- Business name
- Business category
- Country and city
- Business address
- Website
- Public business contact information
- Instagram profile
- TikTok profile
- Other relevant public business profiles
- Source references
- Verification status
- Verification confidence

Distinguish verified information from unverified or missing information.

Avoid duplicate businesses and duplicate social profiles.

### Stage 4 — Website audit

Automatically determine whether businesses have:

- No identifiable website
- An outdated website
- A broken or unavailable website
- Poor mobile responsiveness
- Missing booking functionality where relevant
- Missing contact or enquiry functionality
- Other verifiable website improvement opportunities

Do not classify a business as having no website solely because one discovery source does not contain a website URL.

Use deterministic checks before AI analysis.

Record supporting evidence for every audit result.

### Stage 5 — Lead qualification

Automatically score and rank verified businesses according to genuine website development opportunities and outreach suitability.

Prioritize businesses with no website or a website with meaningful improvement opportunities.

Use explainable deterministic scoring where possible.

Use AI only for tasks where it provides meaningful additional value.

Store all qualified leads in PostgreSQL.

The Leads page must update automatically as qualification progresses.

### Stage 6 — Engagement research and preparation

Identify relevant recent social media posts from qualified businesses using supported, authorized integrations.

Prepare genuine, context-aware engagement drafts based on the actual available post content.

Never invent post content or claim to have inspected inaccessible media.

Avoid generic, repetitive, promotional, or misleading comments.

Prepare a configurable daily workload of engagement opportunities, with up to two relevant post opportunities per qualified business where appropriate.

Automatically organize the results into the engagement queue.

Research, selection, drafting, and queue preparation should require no individual manual agent activation.

Actual third-party social engagement must use supported platform capabilities and required user authorization. Where automated actions are unsupported, provide a streamlined assisted-posting workflow.

Clearly distinguish drafted, approved, published, failed, and unsupported actions.

### Stage 7 — Daily report and completion

Automatically generate a comprehensive daily report containing:

- Businesses discovered
- Businesses verified
- Qualified leads
- Businesses without websites
- Businesses with improvement opportunities
- Websites audited
- Relevant social posts identified
- Engagement drafts prepared
- Confirmed engagement actions
- Failed or skipped tasks
- AI requests and token usage
- Provider errors
- Work-session duration
- Remaining opportunities

Save the report permanently.

Automatically finish the daily work session when the configured workload has been completed or all remaining tasks have reached a legitimate terminal state.

Do not continue running unnecessary tasks indefinitely.

## 6. Fix the agent orchestration architecture

The existing automation page contains individual Run Now buttons.

These must not be necessary for normal operation.

Move individual Run Now controls into an optional Advanced Diagnostics section for development and troubleshooting.

The normal automation page should focus on:

- Agent enabled or disabled status
- Current operational status
- Agent responsibilities
- Daily workload configuration
- Preferred AI provider
- Progress
- Last successful execution
- Next scheduled execution, when applicable
- Errors and dependencies

The central orchestrator must be responsible for coordinating all agents.

Implement:

- Dependency-aware task execution
- Event-driven task handoffs
- Persistent task state
- Task priorities
- Controlled concurrency
- Idempotency
- Duplicate execution protection
- Retry limits
- Error recovery
- Cancellation
- Checkpointing
- Graceful shutdown
- Work-session isolation

For example, website auditing should start automatically when verified businesses with websites become available.

Lead qualification should automatically update when audit results become available.

Engagement preparation should begin when eligible qualified leads become available.

Do not run all agents blindly in parallel without respecting their dependencies.

## 7. Fix business discovery returning zero results

The current screenshots show:

- Discovery tasks marked completed
- Zero discovered businesses
- Zero verified businesses
- Zero qualified leads
- Zero website audits
- Zero AI requests

Investigate this thoroughly.

Trace the complete execution of discovery.sync and the existing discovery adapters.

Verify:

- Overture Maps data availability
- DuckDB connectivity
- Dataset URLs and release configuration
- Dataset schema compatibility
- Geographic filtering
- Country and city mapping
- Business category mappings
- Query execution
- Pagination
- Data normalization
- Candidate insertion
- Database transactions
- Duplicate filtering
- Campaign assignment
- Agent task dependencies

Ensure discovery.sync actually performs business discovery when invoked as part of a discovery workload, rather than merely synchronizing an empty existing dataset.

Do not report a productive task as successful when nothing was processed without explaining why.

Distinguish between:

- Completed with results
- Completed with no matching results
- Skipped because prerequisites were missing
- Failed because the source was unavailable
- Blocked by provider limits

Run a real discovery test using a small configured market and industry.

Verify that genuine business records are retrieved and persisted successfully.

Do not insert mock businesses to make the dashboard appear functional.

## 8. Fix the campaign system

The Campaigns page currently displays no campaigns, while the Discovery page displays an existing Salons & Spas Discovery campaign.

Investigate and resolve this inconsistency.

Campaigns, discovery settings, automation settings, and daily sessions must reference a consistent persistent data model.

On a fresh installation without campaigns, provide a simple first-run setup experience.

Offer a configurable default campaign covering the target industries and markets described above.

The user must be able to review and modify the default campaign before starting the first day.

Campaign configuration must persist across application restarts.

Do not require the user to recreate a campaign every day.

## 9. Critical PostgreSQL database investigation and correction

The current Task Queue page explicitly states that jobs are persisted in local SQLite.

The application logs also mention a local database without clearly identifying the database engine.

This raises concerns that the PostgreSQL implementation from the original requirements is missing, incomplete, or not being used by the actual application.

Inspect the entire database architecture.

Identify:

- Which database engine is currently active
- Which ORM or database library is being used
- Whether PostgreSQL dependencies exist
- Whether DATABASE_URL is configured
- Whether PostgreSQL is installed and running locally
- Whether the expected database exists
- Whether database credentials are correct
- Whether database migrations have been executed
- Whether different application modules use different databases
- Whether SQLite is being used as an undocumented fallback
- Whether PostgreSQL contains actual application tables and records

Do not simply change interface labels from SQLite to PostgreSQL.

Implement genuine PostgreSQL persistence.

Use local PostgreSQL as the primary database for the current desktop application.

Keep the architecture compatible with Neon PostgreSQL or another remote PostgreSQL deployment in the future.

If PostgreSQL is not installed, provide an appropriate setup workflow. Do not silently install system services, expose network ports, or request elevated permissions without informing the user.

Create a dedicated SocialScout database if it does not already exist, using properly scoped credentials.

Use a configurable DATABASE_URL and secure secret storage.

Do not hardcode database passwords or credentials in source code.

### PostgreSQL persistence requirements

Ensure the following functional areas have appropriate persistent PostgreSQL storage:

- Workspace settings
- Campaigns
- Businesses
- Discovery sources
- Social profiles
- Social post references
- Verification results
- Website audits
- Lead scores
- Qualified leads
- Engagement drafts
- Engagement history
- Agent configurations
- Agent execution history
- Daily work sessions
- Task queue
- Scheduled tasks
- AI provider metadata
- AI usage records
- Daily reports
- Activity history

Inspect the existing schema and reuse appropriate tables instead of unnecessarily duplicating them.

Store sensitive integration credentials using the existing secure credential storage mechanism or an equivalent encrypted solution.

### Migration and data protection

If existing data is stored in SQLite:

1. Back up the existing database.
2. Inspect its schema and relationships.
3. Create and apply PostgreSQL migrations.
4. Safely migrate existing application data.
5. Validate record counts and relationships.
6. Verify that all operational services use PostgreSQL.
7. Preserve the original backup until migration is confirmed successful.

Do not delete existing records, connected accounts, AI configurations, or integration credentials.

DuckDB may remain as a specialized analytical engine for Overture Maps discovery. It must not replace PostgreSQL as the primary operational database.

If SQLite remains for a deliberate auxiliary purpose, document its exact role. Do not allow it to become an undocumented fallback for operational persistence.

### Database management interface

Add a Database section under application settings.

Display:

- Database engine
- Connection status
- Host
- Port
- Database name
- Schema
- Migration status
- Database version
- Last successful connection
- Table count
- Record counts by functional category

Provide a Test Connection button and useful troubleshooting information.

Never display database passwords or complete sensitive connection strings.

The database and its application tables must be visible through a standard PostgreSQL client such as pgAdmin when using the correct server and database.

Verify this through actual database queries, not simulated interface values.

## 10. Correct AI provider usage

Preserve the existing working integrations with:

- FreeLLMAPI
- Ollama
- Codex
- Google Antigravity
- Claude
- Other existing configured providers

Do not break currently connected providers.

FreeLLMAPI should remain the preferred option in Free Only mode.

Verify that the provider can successfully execute an actual inference request. A successful connection check alone is insufficient.

Use deterministic processing for tasks that do not require AI.

Use AI selectively for:

- Complex business classification
- Lead enrichment
- Contextual website assessment
- Engagement draft generation
- Content preparation
- Daily summary generation

Implement:

- Task-specific provider routing
- Model availability checks
- Token budgeting
- Response caching
- Structured output validation
- Provider fallback
- Error handling
- Accurate request and token accounting

Do not silently use paid models in Free Only mode.

Display actual provider limits where available. Clearly distinguish user-configured budgets from externally verified provider quotas.

Use official and supported authentication methods. Do not extract private browser tokens or bypass provider authentication restrictions.

## 11. Optimize background operation and resource usage

The application must remain lightweight and efficient on a Windows computer with an Intel i5 eighth-generation processor, 16GB RAM, and no dedicated GPU.

Do not run seven heavy processes continuously when no work is available.

Prefer lightweight workers with controlled concurrency and event-driven execution.

When idle:

- Stop operational AI requests.
- Stop discovery batches.
- Stop unnecessary website audits.
- Avoid repeated database writes.
- Maintain only essential application services.

During an active session, allow background operation when enabled.

Minimizing the application must not accidentally terminate an active session.

Opening or restarting the application must not create a duplicate scheduler, watchdog, orchestrator, or operational session.

If an active session was interrupted by application closure or computer restart, display a Resume Previous Session option by default.

Never start a new daily session automatically merely because the application was opened.

## 12. Improve the Home dashboard usability

The current Home dashboard makes it difficult to understand where to start.

Transform it into a genuine operational control centre while preserving the existing clean visual design.

Display:

- One primary work-session action
- Today's campaign
- Current session status
- Overall daily progress
- Current operational stage
- Active agent and task
- Completed workload
- Remaining workload
- Newly discovered businesses
- Qualified leads
- Completed website audits
- Engagement drafts
- Recent meaningful activity
- Connected service health
- Estimated remaining workload

Use actual backend events for live progress.

Do not use artificial progress animations or fabricated completion percentages.

Provide useful first-run guidance when no work session has been completed.

Replace vague Waiting statuses with actionable explanations, such as:

- Ready to start your day
- Discovering businesses
- Verifying businesses
- Auditing websites
- Qualifying leads
- Preparing engagement drafts
- Generating daily report
- Daily workload completed
- Waiting for an external provider
- Paused by user
- Database connection required

Ensure all counters and statuses across the application are consistent.

## 13. Improve activity, task queue, and logs

Activity must represent meaningful operational work, not just repetitive internal health checks.

Display real business discovery, verification, website audit, lead qualification, and engagement preparation events.

Every operational task must record:

- Task identifier
- Work-session identifier
- Agent
- Task type
- Start time
- Completion time
- Execution status
- Records processed
- Results produced
- Failure reason
- Retry information

Allow advanced filtering of health checks and system initialization events.

The Task Queue must show actual persisted task states.

A task that processed zero records must include an explanation.

Protect sensitive information in logs.

## 14. Complete end-to-end testing

Do not finish this task after implementing the UI or writing code.

Run comprehensive functional tests against the actual application.

### Test A — Fresh launch

Open SocialScout without an active session.

Expected:

- Status is Ready to Start.
- Start Day is visible.
- Zero operational agents are active.
- No operational workload starts automatically.

### Test B — Database verification

Verify:

- PostgreSQL is connected.
- The actual database exists.
- Required tables exist.
- Migrations are applied.
- Real application records persist.
- Restarting the application does not lose data.

### Test C — One-click workflow

Configure a small genuine discovery workload and press Start Day once.

Verify automatic execution of:

- Discovery
- Verification
- Website auditing
- Lead qualification
- Engagement preparation, where permitted data is available
- Daily reporting

No individual Run Now button should be required.

### Test D — Pause and resume

Pause an active session.

Verify that new tasks stop starting and active work is safely checkpointed.

Resume and verify continuation without duplicate processing.

### Test E — End Day

End an active session.

Verify that no new operational tasks are launched, existing work is handled safely, and a partial daily report is saved.

### Test F — Automatic completion

Allow a small daily workload to finish.

Verify that the system automatically enters Day Completed and stops operational processing.

### Test G — Restart and recovery

Restart the application during an interrupted session.

Verify that the session can be recovered without duplicate records, duplicate workers, or duplicate task execution.

### Test H — Provider and database failures

Simulate controlled failures involving:

- PostgreSQL disconnection
- Discovery provider failure
- AI provider unavailability
- Invalid campaign configuration
- Usage limits

Verify meaningful error states, safe recovery, and accurate reporting.

### Test I — Existing functionality regression

Confirm that currently working integrations and features remain functional, including Zernio, Instagram, TikTok, FreeLLMAPI, secure credential storage, and existing application navigation.

Never publish test comments or messages to real third-party accounts without appropriate authorization.

## 15. Final implementation requirements

Follow these strict requirements:

- Do not rebuild the application unnecessarily.
- Do not introduce mock data.
- Do not create placeholder functionality.
- Do not fake agent execution.
- Do not fake database connectivity.
- Do not fake AI requests.
- Do not hide backend errors behind successful UI states.
- Do not remove currently working integrations.
- Do not unnecessarily change the existing design language.
- Do not require manual activation of each operational agent.
- Do not initiate work automatically on application launch.
- Do not allow undocumented SQLite fallback.
- Do not mark features complete without testing them.

Work directly on the existing project and complete all necessary code changes, database migrations, orchestration improvements, frontend adjustments, and validation.

## 16. Final implementation report

After completing the work, provide a detailed report containing:

1. Original phase implementation audit.
2. Root causes of the existing issues.
3. Missing features identified.
4. Features repaired or implemented.
5. Database engine and connection verification.
6. PostgreSQL database name and schema.
7. Migration results.
8. Real discovery test results.
9. Real AI inference test results.
10. One-click workflow test results.
11. Files and architectural components modified.
12. Remaining limitations or unsupported integrations.
13. Exact instructions for launching and using SocialScout.

Do not claim successful completion unless the relevant functionality has actually been tested.

The final application must allow the user to open SocialScout, press Start Day once, and have the entire supported daily workload coordinated automatically until completion.

Begin by inspecting the existing codebase and identifying the root causes. Then implement the corrections and execute the required tests.