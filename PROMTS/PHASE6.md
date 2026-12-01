# PHASE 06 — AUTONOMOUS DAILY OPERATIONS AND ORCHESTRATION

Read MASTER.md and all completed phase documentation.

Connect the implemented discovery, qualification, engagement and publishing systems into a persistent autonomous workflow.

## 1. Central orchestrator

Build one central orchestration service responsible for:

- Work sessions.
- Campaign execution.
- Task scheduling.
- Worker allocation.
- Provider availability.
- Resource budgets.
- Daily progress.
- Pause and resume.
- Error recovery.
- Session completion.

Use deterministic state machines.

Do not create unnecessary LLM-driven supervisor agents.

Each workflow must have explicit input requirements, dependencies, permitted operations and completion conditions.

## 2. Work session controls

Implement:

- Start Work.
- Pause.
- Resume.
- Take a Break.
- End Day.
- Emergency Stop.
- Background Mode.

Start Work should validate required connections, database health, active campaigns and available providers.

Pause should stop dispatching new jobs and safely checkpoint or drain running tasks.

Resume should continue unfinished eligible jobs.

End Day should stop acquisition work, preserve pending jobs and produce a session report.

Define separately how scheduled social publishing behaves outside acquisition work sessions.

Emergency Stop must prevent new external side effects and cancel running operations where possible.

Do not claim that already-submitted external operations can always be reversed.

## 3. Daily workflow

Default to an eight-hour configurable work session.

Run discovery and qualification continuously according to campaign needs.

Prepare engagement drafts as verified post information becomes available.

Process jobs based on priorities, resource availability and provider permissions.

Do not delay all useful results until the end of the day.

Present qualified leads and completed drafts as they become available.

Use actual progress events.

## 4. Configurable daily targets

Default targets:

- 30 qualified Instagram profiles.
- 30 qualified TikTok profiles.
- Up to two suitable posts per business.
- Up to 120 comment drafts.

Support configurable targets and future platforms.

Never create weak, fabricated or duplicate leads to fill a quota.

Distinguish unique businesses from platform-specific profiles.

When a target is not achievable, report the actual reason.

## 5. Background operation

Support Windows system tray operation.

The worker should continue when the dashboard closes if background mode is enabled.

Implement:

- Background health monitoring.
- Configurable startup behavior.
- Single-instance protection.
- Worker supervision.
- Network interruption recovery.
- PostgreSQL recovery.
- FreeLLMAPI recovery.
- Pending job persistence.
- Safe operating system shutdown handling.

Explain clearly that local execution requires the computer to remain powered on and awake.

## 6. Resource optimization

Optimize for a Windows computer with:

- Intel i5 8th-generation processor.
- 16GB RAM.
- No dedicated GPU.

Use conservative worker concurrency.

Limit simultaneous browser pages.

Prefer lightweight HTTP operations.

Close unused browser contexts.

Limit AI concurrency according to actual gateway capacity.

Measure CPU usage, memory consumption, database usage and application responsiveness.

Prevent runaway background processes.

## 7. Provider availability management

Implement centralized provider health and quota monitoring.

Distinguish:

- Ready.
- Temporarily unavailable.
- Rate limited.
- Authentication expired.
- Permission missing.
- Disconnected.
- No eligible free models.
- Permanent failure.

Respect documented quotas and Retry-After responses.

Continue independent work when another provider becomes unavailable.

Do not bypass account restrictions or provider limitations.

## 8. Live dashboard

Redesign or update Home according to UI_STANDARD.md.

Display genuine information about:

- Current work session.
- Current task.
- Discovery progress.
- Qualified businesses.
- Website checks.
- Engagement drafts.
- Connected accounts.
- Pending tasks.
- Background mode.
- AI availability.
- Recent meaningful activity.

Do not show Running autonomously when no eligible work is running.

Use natural wording and professional SVG assets.

Keep technical diagnostics in an advanced section.

## 9. Daily reports

Generate a daily report containing:

- Session duration.
- Businesses discovered.
- Unique qualified businesses.
- Instagram lead count.
- TikTok lead count.
- Rejected candidates.
- Website checks completed.
- Posts selected.
- Engagement drafts prepared.
- User approvals.
- Confirmed interactions.
- Published content.
- Incoming responses.
- Interested prospects.
- Meetings booked.
- Acquired clients.
- AI requests and tokens.
- Provider failures.
- Pending work.
- Target shortfalls and reasons.

Calculate numerical metrics deterministically from the database.

Use FreeLLMAPI only for optional natural language summaries.

Allow exporting reports in useful formats.

## 10. Acceptance tests

Test complete work sessions with:

- Premium AI providers disabled.
- FreeLLMAPI available.
- Temporary free-model exhaustion.
- Internet interruptions.
- Database restart.
- Worker restart.
- Application restart.
- Pause and resume.
- Scheduled breaks.
- Background operation.
- End Day.
- Emergency Stop.

Verify that pending work resumes correctly and that unauthorized or duplicate actions do not occur.

Update ARCHITECTURE.md, PROGRESS.md and TESTING.md.

Begin Phase 06 now.