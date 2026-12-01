# MANDATORY PHASE COMPLETION AUDIT

Act as an independent senior software architect, QA engineer and security reviewer.

Review the phase that was just implemented.

Do not trust previous completion messages or unchecked task lists.

Inspect the actual source code, database, application UI, runtime logs and available test results.

## Verify

- All phase requirements were implemented.
- All acceptance criteria have corresponding evidence.
- No critical functionality is mocked.
- No fake statistics are displayed.
- No existing functionality was broken.
- No unnecessary dependencies were introduced.
- No security regressions were introduced.
- No secrets are exposed.
- No unauthorized external operations occur.
- Error handling is complete.
- Database changes are safe.
- Background jobs recover correctly.
- UI components are connected to real data.
- Documentation matches actual implementation.

Run appropriate automated and manual tests.

Correct defects discovered during the review.

Re-run affected tests after corrections.

## Final report

Provide:

1. Implemented functionality.
2. Files modified.
3. Database changes.
4. Tests executed.
5. Tests passed.
6. Tests failed.
7. Bugs discovered and corrected.
8. Remaining limitations.
9. External dependencies and blockers.
10. Security findings.
11. Performance observations.
12. Readiness assessment.

Classify the phase as:

- Complete.
- Complete with documented noncritical limitations.
- Incomplete.
- Blocked.

Do not mark the phase complete if critical requirements are unverified or unavailable.

Update PROGRESS.md, TESTING.md and CHANGELOG.md.

Do not automatically proceed to the next development phase.

Perform the audit now.