# UI testing

All commands run from the checkout being tested. Electron tests use separate temporary databases and browser sessions. Never point test fixtures at a personal application database.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run test:ui` | Fast React component, shell, and state coordination tests |
| `npm run test:ui:coverage` | Renderer coverage report and enforced thresholds |
| `npm run test:ui:e2e` | Build and run the seven dedicated interface tests in Electron |
| `npm run check` | Strict TypeScript, lint, all unit/component tests, production build |
| `npm run test:e2e` | All Electron acceptance tests, including backend integration and browser isolation |

Before functional commits also run `uv run ruff check scripts` and `uv run pyright`. Keep `JOBAPPLYER_LIVE_OLLAMA=0` for deterministic verification; the existing explicit live-model opt-in is outside these UI tests.

## Behavior coverage

| Area | Regression checks |
| --- | --- |
| Workspace coordination | Initial load failure/retry; subscription races against initial loads and command results; duplicate exclusion; immediate stop during a pending command; failure recovery; unsubscribe and late completion cleanup |
| Desktop shell | Startup states; lazy navigation; active-section semantics; draft preservation; scroll reset; subscribed workflow status; Pause; dismissible errors; modal/drawer opening and focus restoration |
| Opportunity overview | Search normalization; every filter category; oldest/newest/company sorting; empty/no-match recovery; selection; all queue commands; disabled actions; reserved vs confirmed usage; progress cap; bounded activity history; escaped untrusted event text |
| Add opportunity | Shared-schema and real-browser native validation; trimming; failed input preservation; busy/cancel behavior; keyboard submission; persistence and URL deduplication after restart |
| Opportunity detail | All 11 statuses and their allowed actions; exact job IDs/commands; busy/running guards; document commands; evidence and descriptions; resume approval prerequisite; missing-PDF refusal and regeneration |
| Candidate answers | Observed question is read-only; scope required; blank answers blocked; context disclosure; exact question and trimmed answer dispatch; failed input preserved; stale scope rejected by real IPC; changed questions reset the draft |
| Submission verification | Uncertain jobs expose no ordinary retry/resume/skip; explicit confirmation command; missing browser ownership rejected; successful confirmation updates daily usage and persists after restart |
| Knowledge | Length validation; dirty/saved state; failed saves; external updates and discard; newer typing preserved when earlier saves finish; running/busy guards; navigation and restart persistence |
| Settings | Numeric bounds/fractions; local-only Ollama host; seconds-to-milliseconds conversion; auto-submission switch and notice; runtime paths; partial drafts merge with untouched live preferences; failed/save/discard states; newer edits survive pending saves; diagnostics gating and deduplication |
| Browser sessions | Loading/empty/image/error states; serial polling; recovery; stale-session responses ignored; pending requests/timers stop after unmount; session-specific commands; login blocked during automation; application session cannot be redirected by a login control |
| Accessibility/layout | WCAG 2 A/AA and 2.1 AA axe audits on all main sections, add/review/verification/answer dialogs; keyboard filters; focus containment and restoration; skip link; reduced-motion mode; no horizontal page overflow at 1060×720 |

## Harness and limits

React Testing Library renders actual Mantine components with user-event interactions. Test helpers replace only missing jsdom layout APIs and the validated preload boundary. Deferred promises test races deterministically; fake timers test polling without wall-clock sleeps. Tests assert visible behavior and IPC contracts rather than CSS class snapshots or component internals.

Coverage includes every renderer screen, form, UI primitive and coordination module. `main.tsx` (root mounting, theme, startup error boundary) and TypeScript declarations are excluded from component coverage; production startup runs in Electron. The root error boundary's crash/reload path is not currently fault-injected. Coverage thresholds are 90% lines/statements/functions and 85% branches, enforced by `test:ui:coverage`; ordinary `check` includes behavior tests but does not collect coverage.

The dedicated Electron tests use the production build and real preload/main-process validation. Existing full application, recovery, progression and remote-browser tests additionally cover document generation, successful approval, scoped-answer continuation, cancellation and submission. They remain required alongside the focused interface suite.

HTML coverage is written to ignored `coverage/ui/index.html`. Interface screenshots are written to ignored `test-results/` for visual review; they are not pixel-diff baselines. Automated axe checks and overflow assertions do not replace manual design review or screen-reader testing. These fixtures establish deterministic UI behavior, not reliability against live models or authenticated employers.

## Verified result

The isolated overhaul checkout initially passed `npm run check` (123 tests, including 59 UI tests), `npm run test:ui:coverage`, all 14 tests in `npm run test:e2e`, Ruff, and Pyright on September 26, 2026. After incorporating main through `e91a100`, the same gates passed with 127 unit/component tests (including the same 59 UI tests) and 14 Electron tests. The settings persistence scenario now also checks migration from the old Qwen alias to the explicit quantized default, preserving unrelated preferences. Renderer coverage remains 98.82% lines, 98.92% statements, 97.56% functions, and 96.58% branches. All audited states passed axe without rule exclusions. See [the integration record](interface-overhaul.md#integration-record) for preserved upstream behaviors and merge details.
