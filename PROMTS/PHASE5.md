# PHASE 05 — SMART ENGAGEMENT AND SOCIAL MEDIA MANAGEMENT

Read MASTER.md and the completed discovery and qualification documentation.

Implement a complete engagement preparation and social media management engine.

## 1. Social platform abstraction

Create a standardized platform adapter interface.

Initially support:

- Instagram.
- TikTok.

Allow future integrations with Facebook, LinkedIn and other platforms.

Each adapter must declare its verified capabilities, permissions, connection health and execution requirements.

Separate:

- Publishing.
- Content discovery.
- Incoming engagement.
- Third-party engagement.
- Analytics.
- Account management.

Do not assume a publishing integration also provides arbitrary third-party engagement capabilities.

## 2. Smart post selection

For every qualified business, investigate available recent social content using authorized sources.

Analyze available:

- Captions.
- Published descriptions.
- Post dates.
- Content categories.
- Public engagement metadata.
- Relevant media where permitted.
- Business relevance.
- Previous interaction history.

Select up to two suitable posts per business.

Prefer meaningful, relevant content over selecting posts purely because they have high engagement.

If only one suitable post exists, select one.

If insufficient information is available, do not fabricate a second post or draft a comment without context.

Store canonical post identifiers, verified post URLs and supporting evidence.

## 3. Personalized comment intelligence

Use FreeLLMAPI exclusively in Free Only mode.

Generate concise and natural comments based on actual post content.

Comments must:

- Be relevant to the individual post.
- Avoid generic repetitive compliments.
- Avoid unsupported claims.
- Avoid pretending to be a customer.
- Avoid fabricated personal experiences.
- Avoid unnecessary advertisements.
- Avoid irrelevant website offers.
- Respect the business's language and context.

Generate distinct comments for different posts.

Use similarity detection to prevent repeated templates.

Never invent visual details that the available model or content data cannot verify.

## 4. Engagement approval queue

Build a production-quality Engagement page.

Every engagement item must show:

- Platform logo.
- Business profile.
- Business location.
- Qualification score.
- Selected post.
- Verified post URL.
- Available post preview.
- Suggested comment.
- Reason the post was selected.
- Prior interaction history.

Provide:

- Edit.
- Approve.
- Reject.
- Skip.
- Open Post.
- Copy Comment.
- Mark Completed.

Support reviewing multiple prepared drafts efficiently.

Approval must not automatically grant permission to execute unsupported platform actions.

## 5. Engagement execution

Implement a permission-aware execution layer.

For officially supported and authorized operations, use the appropriate integration.

For unsupported third-party comments and likes, provide an efficient assisted workflow:

- Open the exact post.
- Copy the approved comment.
- Allow the user to perform the final interaction.
- Record user-confirmed completion.

Clearly distinguish user-confirmed completion from API-verified completion.

Do not use automated browser interactions to bypass platform restrictions.

Do not implement automated following.

Do not assume that lower action frequency makes unsupported automation authorized.

## 6. Zernio publishing

Preserve existing Zernio connections.

Implement supported publishing capabilities according to verified account permissions.

Support:

- Content drafts.
- Media uploads.
- Captions.
- Platform-specific settings.
- Scheduled publication.
- Content calendar.
- Publication status.
- Failure handling.
- Publication history.

Support the available Instagram post, Reel, Story and carousel formats.

Support available TikTok video and photo publishing formats.

Verify format eligibility and authorization before submission.

Do not duplicate publishing after ambiguous failures.

## 7. Incoming engagement

Implement supported incoming comment and message management.

Use FreeLLMAPI to prepare context-aware responses.

Support automatic replies only where the account has appropriate permissions and the user has enabled the workflow.

Provide configurable approval requirements.

Respect messaging windows, consent requirements and platform rules.

Escalate uncertain or sensitive conversations to the user.

## 8. Interaction history

Store:

- Business identity.
- Social platform.
- Post identifier.
- Draft comment.
- Approved comment.
- Approval timestamp.
- Execution method.
- Execution status.
- Verification method.
- Interaction timestamp.
- Subsequent business responses.
- Acquisition outcome.

Prevent duplicate engagement with previously processed posts.

Respect businesses that decline communication.

## 9. Acceptance tests

Test:

- Selection of relevant posts.
- Zero-post and one-post scenarios.
- Two-post maximum.
- Comment relevance.
- Duplicate comment detection.
- Approval and rejection.
- Edited drafts.
- Assisted engagement.
- Authorized API execution.
- Publishing failure recovery.
- Account permission changes.
- Missing post data