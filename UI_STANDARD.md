# SOCIALSCOUT — PRODUCTION UI/UX DESIGN STANDARD

## 1. Objective

SocialScout is a production desktop SaaS application with a calm, professional, naturally designed interface inspired by the craft of MausBot, Linear, Raycast, Stripe, and Notion while preserving SocialScout's independent product identity.

## 2. Non-negotiable design rules

- No em dashes in user-facing text.
- No unnecessary `<em>` tags or decorative italic text.
- No AI-generated marketing language.
- No excessive gradients, neon colors, glowing elements, or glassmorphism.
- No cartoon illustrations or generic AI-generated artwork.
- No excessive status badges or unnecessary nested cards.
- No decorative elements without a functional purpose.
- No oversized hero sections or repetitive explanatory subtitles beneath every heading.
- No fabricated statistics or activity.
- No unnecessary animations.
- No identical card layouts for every type of information.

## 3. Global design tokens

### Dark theme

| Token | Value |
|---|---|
| Main background | `#111111` |
| Sidebar | `#141414` |
| Primary surface | `#1C1C1C` |
| Elevated surface | `#242424` |
| Hover surface | `#292929` |
| Active surface | `#303030` |
| Border | `#2D2D2D` |
| Primary text | `#F2F2F2` |
| Secondary text | `#B0B0B0` |
| Muted text | `#8C8C8C` |
| Primary accent | `#2680EB` |
| Success | `#34B87A` |
| Warning | `#D9A441` |
| Error | `#E05C5C` |

### Light theme

| Token | Value |
|---|---|
| Main background | `#F7F7F8` |
| Sidebar | `#FFFFFF` |
| Primary surface | `#FFFFFF` |
| Elevated surface | `#F1F2F4` |
| Hover surface | `#ECEEF0` |
| Active surface | `#E7E9ED` |
| Border | `#E0E2E6` |
| Primary text | `#191B20` |
| Secondary text | `#525866` |
| Muted text | `#69707D` |
| Primary accent | `#1769D8` |
| Success | `#16845B` |
| Warning | `#9A6700` |
| Error | `#CC3939` |

## 4. Typography

Primary font: Inter with native system fallback. Line heights between 1.4 and 1.6. Tabular numbers for numerical statistics. Monospace reserved for technical diagnostics.

| Component | Font size | Weight |
|---|---:|---:|
| Page title | 26px | 600 |
| Section title | 18px | 600 |
| Card title | 14px | 500 |
| Main metric | 30px | 600 |
| Body text | 14px | 400 |
| Sidebar navigation | 14px | 500 |
| Button label | 14px | 500 |
| Secondary description | 13px | 400 |
| Metadata | 12px | 400 |
| Table headers | 12px | 500 |

## 5. Spacing system

Scale: `4px, 8px, 12px, 16px, 20px, 24px, 32px, 40px, 48px`.
- Main page padding: `28–32px`
- Section spacing: `28–32px`
- Card padding: `20px`
- Card grid gap: `16px`
- List row padding: `12–16px`
- Modal padding: `24px`
- Input spacing: `12–16px`
- Icon-to-label spacing: `10px`

## 6. Desktop application layout

### Sidebar
- Default width: `224px` (expanded `~240px`, collapsed `64px` if supported)
- Navigation row height: `40px`, icon size `18–20px`, active radius `8px`
- Workspace and settings access at bottom

### Main content maximum widths
- Home: `1440px`
- Leads: `1600px`
- Campaigns, Discovery, Activity, Website Audit, Engagement: `1440px`
- Automations: `1280px`
- AI Connections, Social Accounts: `1100px`
- Settings: `1000px`

## 7. Component specifications

- **Buttons**: Standard `36px`, primary `40px`, small `30–32px`, radius `8px`, horizontal padding `14–16px`, icon `16px`. Only one primary action dominates a section.
- **Cards**: Radius `12px`, `1px` border, `20px` padding, minimal/no shadow in dark mode, subtle elevation in light mode. Prefer lists and grouped surfaces where clearer.
- **Inputs**: Height `38–40px`, radius `8px`, `14px` text, clear keyboard focus.
- **Dropdowns & popovers**: Consistent surface & border, radius `10px`, searchable for long lists, keyboard navigation, selected checkmark.
- **Status indicators**: Simple colored dots with readable labels (`Connected`, `Working`, `Waiting`, `On break`, `Paused`, `Needs attention`, `Offline`). Do not convert every status into a colored pill.

## 8. Professional SVG icon system

- Authentic bundled brand logos for Instagram, TikTok, Facebook, LinkedIn, Zernio, Codex, OpenAI, Claude, Google Gemini, Google Antigravity, FreeLLMAPI, Ollama.
- Clean 24×24 geometric feature icons with restrained natural colors.
- Never rely on absolute Windows file paths at runtime; bundle all assets via the centralized SVG registry.

## 9. Home dashboard & truthful states

- Header: `"Overview"` + `"Monitor your daily work and new business opportunities."` with work controls on the right (**Start work**, **Pause / Resume**, **Take a break**, **End day**) and restrained **Emergency stop**.
- Compact horizontal work session bar (status, duration, active agents, background mode, next break).
- 4 primary business outcome cards (`100–120px` height): Businesses discovered, Qualified leads, Engagements prepared, Website checks completed.
- Compact Connected Services section with authentic provider logos, avatars, and real status.
- Vertical Current Work list showing truthful agent state (never showing `Active` or `Running autonomously` when 0 tasks are running).
- Meaningful Recent Activity feed (internal debug/maintenance events moved to Advanced diagnostics) + compact Quick Actions.

## 10. Motion, accessibility & writing

- Transitions: `120–180ms` standard, up to `220ms` for dialogs; respect `prefers-reduced-motion`.
- Direct, concise, human-written interface copy with no em dashes or marketing fluff.
