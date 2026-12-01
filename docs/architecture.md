# Architecture and invariants

## Ownership

| Concern | Owner | Consumers / boundary evidence |
| --- | --- | --- |
| Job command eligibility and denial reasons | `src/shared/job-policy.ts` | TransitionService reevaluates current state; Engine queue; JobDetail presentation. `job-policy.test.ts`, `targeted-apply.test.ts` |
| Settings bounds | `src/shared/setting-limits.ts` | Zod settings contract and SettingsView controls; UI milliseconds conversion remains a projection |
| IPC / persisted domain shapes | `src/shared/contracts.ts`, Store hydration schemas | Preload exposes named validated commands only; `index.ts` verifies originating frame; malformed state fails hydration |
| Worker wire protocol | `src/shared/worker-contract.ts` | TS inference/runtime validation and generated `protocol.schema.json`; Python `protocol.py` validates independently; shared conformance fixtures |
| Workflow orchestration | `src/main/engine.ts` | Grounded documents, observed Jev choices, origin-bound accounts/mailbox; no generic navigation planner |
| Browser lifecycle and transport | `src/main/pydoll-browsers.ts` | One startup promise and serialized request queue per session; protocol handshake before use; process-tree cancellation |
| Browser input and worker durability | `scripts/browser_worker/worker.py`, `action_ledger.py` | Complete observation, target semantics/focus revalidation, trusted humanization, durable claim/completion |
| Main persistence and effect reservations | `src/main/store.ts` | Submission intent and main journal insert share one SQLite transaction; no transaction spans network/browser awaits |
| Reconciliation meaning | `src/main/action-recovery.ts` | Store commits journal/domain outcome; inspection obtains independent worker evidence; user explicitly resolves uncertainty |
| Document provenance | `documents.ts`, `resume-policy.ts`, `scripts/render.py` | Source-backed fields, revision validation, independent PDF checks; model output is data |

Renderer/shared modules have no filesystem, process, secret, Electron-main, or unrestricted IPC capability. Remote pages run in separate headless Chrome, never an Electron privileged WebContents. Main owns credentials; snapshots expose presence only. Challenges, unsupported identity/consent, incomplete observations, stale answers, and rate limits pause. Saved declaration preferences remain the only authority for those answers.

## Lifecycle and concurrency

Job progress, document approval, application-session ownership, employer account state, and transient Engine execution remain separate boundaries. `TransitionService.serialize` orders job/answer commands and run startup. The handler reevaluates policy; asynchronous document/answer/inspection work checks job and owner freshness before committing. Engine has one run, one application owner, serial preparation/provider calls, and navigation pacing. WorkerSession has one request tail; Python also has a browser lock and a separate cancellation path. Late/duplicate/unknown replies terminate the owned worker instead of completing another request. Startup promises prevent concurrent workers for one profile.

Stopping aborts the active operation. Before browser dispatch, a reservation with no worker claim can cancel. After possible input, cancellation is uncertainty; releasing a subprocess does not prove that the employer rejected input. Cleanup owns only the app's worker/process tree and temporary test profiles. A separate SQLite `data-writer-lock.sqlite` is held across the application lifetime; the OS releases it on a crash.

The worker's `StartupChrome` adapter waits up to five seconds for Chrome to publish its initial page target after the debugging endpoint becomes ready. This polls target observations only during startup; it never restarts the browser or replays navigation/input. Normal PyDoll initialization and worker cancellation cleanup remain in effect.

## Two journals and interruptions

Each action binds ID, job, session, observation revision, target, and operation. Main records first; submission-risk actions reserve daily capacity and intent atomically. Worker validates the live target, claims the same ID in its own SQLite ledger, executes humanized input, durably completes, then acknowledges. Main completion follows acknowledgement. Browser completion never means employer acceptance: only receipt evidence or explicit user confirmation settles submission.

| Interruption/evidence | Recovery |
| --- | --- |
| Main reservation fails | Intent and insertion roll back together; no dispatch |
| Main recorded, worker absent | Cancelled before dispatch; matching registration intent returns to prepared |
| Main dispatched, worker absent | Uncertain; missing evidence cannot disprove input |
| Worker claim, no completion | Uncertain; retain ID, never retry automatically |
| Worker completed, main acknowledgement/completion lost | Reconcile browser completion; no invented employer receipt |
| Binding mismatch or legacy worker row | Uncertain; explicit inspection/resolution |
| Duplicate action/request | Reject; process-lifetime request IDs and durable action IDs are separate |

Unresolved actions gate apply, resume, answer, and retry. Discovery effects have a durable config journal and block discovery/login/description navigation until explicit resolution in Browser Sessions. This preserves the current page for inspection. Registration, verification links, Enter, and observed-link navigation use the durable action contract. No generic irreversible-action retry exists.

## Compatibility and restoration

Main SQLite stays at existing schema version 2. Worker ledger table is unchanged; its state value is versioned JSON format 2, independently of transport v2. Old workers still reject existing IDs, but old application code lacks the new recovery interpretation. Deploy TS and Python resources together; incompatible handshake fails closed. Code rollback is distinct from restoring a data snapshot and must not permit old code to bypass unresolved evidence.

Legacy schema migration occurs before workers start, under the application writer lease. `VACUUM INTO` creates consistent main/worker snapshots; companion knowledge/encrypted-secret files and worker snapshots have a format-1 SHA256 manifest. Missing/changed/unsupported manifests fail before migration. Workers hold exclusive ledger connections, so orphan workers block migration/restoration rather than race it.

`node scripts/rollback-data.mjs <database>` validates without restoring; `--confirm` requires the application/worker locks, checkpoints WAL, validates every hash, and refuses any post-upgrade action evidence. It cannot undo account creation or employer submissions. It retains uniquely named originals and writes a format-2 restoration marker before replacing files. Main/worker startup refuses a partial restore. `--recover-originals` verifies and restores originals after interruption; original copies remain. Install the matching application only after successful restoration. Do not delete journals, marker files, or claims to force automation.

## Verification and change discipline

See [verification.md](verification.md) for commands/evidence and [refactor-ledger.md](refactor-ledger.md) for reviewed slices. Architecture scripts enforce directions/cycles and privileged boundaries, escape identities against the immutable baseline, generated contract drift, complexity ratchets, and exhaustive TS/Python negative controls. They do not prove semantic policy ownership; independent reviews do that. Existing complexity debt is visible, with four narrow reviewed exceptions. New external values enter through validators, not casts.
