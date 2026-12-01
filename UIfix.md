# PHASE 1.2 — FULL UI/UX REDESIGN FOR ACQUISITION OS

Read MASTER.md, PROGRESS.md, and inspect the entire existing codebase.

The current Phase 1 foundation is functionally useful, but the UI/UX is not acceptable yet.

Stop adding new complexity for now.

Your job is to redesign the entire user interface and user experience of the application so it feels:

- smooth
- premium
- clean
- easy to understand
- welcoming to non-technical users
- similar in clarity and polish to MausBot-style desktop UI patterns

This is a UI/UX redesign phase, not a backend rewrite.

Preserve the existing backend architecture, database, scheduler, task queue, and working logic wherever possible.

Do not rebuild the application from scratch.
Do not remove real working functionality.
Do not fabricate states or connections.
Do not introduce unnecessary technical complexity into the visible UI.

---

## 1. Design goal

Transform the current “developer dashboard” feeling into a polished desktop product for normal users.

The new experience should feel like a premium desktop app inspired by:
- MausBot
- Linear
- Notion
- Raycast
- modern desktop settings panels

The UI should feel:
- calm
- readable
- spacious
- minimal
- highly organized
- low-friction
- guided
- confidence-building

A low-technical user should be able to:
- understand what the app does
- connect AI providers without fear
- connect social accounts clearly
- start using the app without reading technical documentation

---

## 2. Core design principles

Apply these principles everywhere:

- Simplicity over density
- Large readable typography
- Strong visual hierarchy
- Fewer visible controls at once
- Progressive disclosure
- Beginner-first experience
- Advanced settings hidden by default
- Clear status language
- Friendly, non-technical wording
- Smooth desktop-grade interactions
- Consistent spacing and alignment
- Premium dark aesthetic
- Minimal visual noise
- Real empty states and onboarding guidance
- Avoid dashboard clutter

---

## 3. Preserve backend, redesign frontend

Do NOT replace the core architecture unless necessary.

Preserve:
- existing data models
- AI engine system
- scheduler
- task queue
- orchestrator
- settings persistence
- logs
- audits
- integrations logic

You may reorganize how those systems are shown to the user.

Prioritize UX clarity over exposing internal system structure.

---

## 4. New information architecture

Redesign navigation for simplicity.

### Primary sidebar structure

WORKSPACE
- Home
- Leads
- Campaigns
- Activity

CONNECTIONS
- AI
- Social Accounts
- Apps

TOOLS
- Discovery
- Website Audit
- Engagement

SETTINGS
- General
- Advanced

If necessary, combine some existing pages or move technical items under Advanced.

### Rules
- Task Queue, Logs, Usage & Limits, Scheduler internals, database diagnostics, and low-level system controls should not dominate the main navigation.
- Move those into Settings → Advanced or diagnostics sections.
- The main navigation must feel clean and simple.

---

## 5. Visual style requirements

Build a premium dark UI system.

### Style language
- dark charcoal background
- subtle borders
- soft shadows
- rounded panels
- clean inputs
- balanced spacing
- muted secondary text
- bright but restrained accent colors
- smooth hover/focus states
- polished modal overlays

### Typography
Use a clean modern font such as Inter.

Recommended sizing:
- App/page title: 28–32px
- Section title: 20–22px
- Card title: 16–18px
- Body text: 14–16px
- Secondary text: 13–14px
- Sidebar labels: 14px
- Buttons: 14–15px

Line height must be comfortable and easy to read.

Increase readability significantly compared with the current UI.

### Layout
- Use more breathing room.
- Avoid long horizontally stretched cards when not necessary.
- Use strong alignment and consistent spacing scale.
- Content should feel centered and intentional, not scattered.

---

## 6. Sidebar redesign

Redesign the sidebar to feel much closer to the smoothness of the provided inspiration.

Requirements:
- compact but readable
- large enough text
- subtle active states
- clean grouped sections
- good icon alignment
- optional search at top
- profile/account area at bottom
- simple status indicators
- not overly boxy or cluttered

The sidebar should feel like a real desktop app, not an admin panel.

---

## 7. Home page redesign

The current overview should be redesigned into a more approachable “control center”.

### Home should show:
- overall health/status
- connected AI count
- connected social account count
- businesses discovered
- qualified leads
- recent activity
- next scheduled actions
- onboarding prompts when setup is incomplete

### Important:
Do NOT overwhelm the user with internal system metrics at first glance.

Instead:
- show key outcomes
- show setup progress
- show suggested next steps

Use a cleaner “what to do next” structure.

---

## 8. AI page redesign

This is one of the most important pages.

The current AI page is too technical and intimidating.

Redesign it so the user sees a simple list of providers with clean actions:
- Set up
- Manage
- Reconnect
- Connected
- Needs attention

### Visible provider card content should be simple:
- provider icon
- provider name
- short friendly description
- connection status
- primary action button

Examples:
- Claude — Connect your Claude account
- Codex — Connect your ChatGPT / Codex account
- Gemini — Connect your Google account
- FreeLLMAPI — Use free model gateways
- Ollama — Run local AI on your computer

### Do NOT show raw API fields immediately.

Instead, use:
- guided modal
- step-by-step setup
- basic mode by default
- advanced configuration hidden behind “Advanced options”

### Setup modal structure
When user clicks Set up:
1. show friendly explanation
2. choose connection method
3. authenticate or paste required credential only if needed
4. show success / failure clearly
5. allow optional advanced options

### Connection language
Use friendly wording:
- “Connect your account”
- “Ready to use”
- “Needs attention”
- “Reconnect”
- “Advanced options”

Avoid overloading users with:
- base URLs
- max tokens
- rate limits
- timeouts
- manual model identifiers
unless they explicitly expand advanced settings.

---

## 9. Social accounts page redesign

This page must be simple and confidence-building.

For each platform:
- Instagram
- TikTok
- Facebook (future)
- LinkedIn (future)

Show:
- icon
- platform name
- current state
- what is supported
- primary action button

### Supported capabilities should be described simply:
Examples:
- “Connect your official account”
- “Prepare comments for review”
- “View supported actions”
- “Some actions require official approval”
- “Third-party automated liking/commenting is not supported”

Use plain English.
Do not present the user with a giant technical capability matrix first.

Advanced details can exist behind expandable sections.

---

## 10. Settings redesign

The current settings screen should become cleaner and more polished, similar to the inspiration settings dialogs.

### Split settings into:
- General
- AI
- Connections
- Appearance
- Advanced

### General should include:
- theme
- timezone
- keep running in tray
- notifications
- simple app behavior

### Advanced should include:
- concurrency
- budgets
- diagnostics
- backup
- database info
- developer tools
- raw logs
- lifecycle controls

Do not show paths, WAL status, or system internals prominently in General settings.

Those belong in Advanced / Diagnostics.

---

## 11. Modals, dialogs, and setup flows

Redesign modals to feel premium and soft.

Requirements:
- clear title
- short helpful description
- focused content
- not overly tall
- strong close controls
- clear primary button
- secondary actions de-emphasized
- smooth transitions
- consistent padding and radii

Use modal flows extensively for:
- AI setup
- social account setup
- app connections
- onboarding
- confirmations
- advanced details

These should feel similar in quality and clarity to the inspiration.

---

## 12. Page-specific UX simplifications

### Agents page
Current agent page is too technical.

Redesign to show:
- friendly agent cards
- what each agent does
- current status
- last run
- next run
- simple enable/disable
- Run now button

Hide deep execution details unless expanded.

### Website Audit page
Make it simple:
- select business
- start audit
- see clean findings
- show results in clear grouped categories

### Leads page
Focus on:
- name
- business type
- location
- website status
- social presence
- lead score
- recommended action

### Engagement page
Focus on:
- suggested draft
- platform
- business
- review status
- queue state

---

## 13. Empty states and onboarding

Every empty page must feel helpful, not blank.

Examples:
- No AI connected yet → show guided CTA
- No businesses imported yet → show import CTA
- No audits yet → explain what audits do
- No leads yet → explain the workflow

Each empty state should:
- explain purpose
- give next step
- have one clear action button

---

## 14. Language rewrite

Rewrite visible UI text throughout the app.

Replace technical/developer language with friendly product language.

Examples:
- “AI Engines” can remain, but simplify descriptions.
- “Persistent Task Queue” should not be a major visible term for standard users.
- “Usage & Limits” should become easier to understand.
- “Not configured” can remain, but “Set up now” is better for action.
- “Dead-letter” should be hidden from ordinary UI.

All user-facing wording should feel calm, concise, and easy to understand.

---

## 15. Smoothness and motion

Improve the app feel through subtle motion.

Implement:
- smooth hover states
- smooth panel transitions
- clean modal opening/closing
- polite loading skeletons
- subtle toggle animations
- polished focus states

Do not over-animate.
Motion should communicate quality, not flashiness.

---

## 16. Design system and component cleanup

Create or refine a reusable design system:
- buttons
- chips
- status pills
- cards
- inputs
- dropdowns
- toggles
- tabs
- empty states
- modals
- list items
- section headers

Reduce visual inconsistency.
Standardize sizing, spacing, and interaction rules.

---

## 17. Non-technical user requirement

This is critical.

The app must be usable by someone with very low technical knowledge.

That means:
- do not expose implementation details unless requested
- do not force users to understand APIs
- do not make account setup scary
- do not show too many advanced controls
- do not overwhelm with system architecture

Advanced users may access deeper options under Advanced mode.

Normal users should see only what helps them use the app.

---

## 18. Advanced mode

Implement a clear Advanced Mode concept.

Default state:
- beginner-friendly interface
- simplified setup
- fewer technical controls

Advanced Mode:
- more settings
- diagnostics
- developer details
- raw connection settings
- queue/log visibility

This mode should be optional and off by default.

---

## 19. What to preserve

Do not break:
- existing routes unless reorganizing carefully
- existing data
- settings persistence
- orchestrator control
- scheduler behavior
- integrations logic
- audits logic
- task execution

If a page is restructured, preserve functionality.

---

## 20. Acceptance criteria

This redesign is successful only when:
- the app feels significantly more premium
- typography is noticeably larger and easier to read
- non-technical users can understand main workflows
- AI setup feels guided and clean
- social account setup feels simple and safe
- navigation is less overwhelming
- advanced technical details are hidden unless needed
- the UI feels smooth and cohesive
- the experience clearly reflects the inspiration quality
- existing working functionality is preserved

---

## 21. Deliverables

After implementation, provide:
- summary of UI/UX changes
- updated navigation structure
- new design system summary
- simplified user flows
- screenshots of redesigned major pages
- list of preserved backend features
- known limitations
- recommended next phase

Begin the redesign now.