# Verification

## Reproducible commands

Use Node 26.2.0, npm 12.1.0, uv 0.11.32 and locked CPython 3.14.3. Run `npm ci` and `uv sync --frozen`. Windows source setup uses `scripts/setup.ps1` for Tectonic/fonts and installed Chrome; alternatively set `JOBAPPLYER_TEST_CHROME` to the provisioned Chrome executable. Packages independently bundle CPython 3.12.13 and pinned Chrome.

Formatted TypeScript, JSON and CSS use LF checkout rules on every host. The generated worker schema is compared byte-for-byte; Git line-ending conversion must not create false contract drift. Outlook callback tests connect independently through IPv4 and IPv6 loopback (when the host supports IPv6), validate Host/state rejection, and verify listener cleanup. This catches the Linux failure where resolving `localhost` selected a different family for the listener and callback client.

- `npm run verify:fast`: typecheck, Ruff/Pyright, protocol drift/conformance, typing/import/complexity/exhaustiveness checks. No browser or provider traffic.
- `npm run verify -- full-source`: all four repository gates, preflight real document rendering, Electron/Chrome scenarios, Python worker tests.
- `npm run verify -- packaged-acceptance`: Windows only, requires a clean committed checkout; full source gates, local package, bundled-runtime smoke without developer PATH/Python, packaged Electron scenarios, SHA/hash provenance in ignored `output/package-provenance.json`.
- `npm run hooks:install`: installs the npm-managed deterministic pre-commit hook. It does not replace full source verification before functional commits.
- Linux: `bash scripts/provision-linux.sh`, then `node scripts/verify.mjs quality` and `bash scripts/linux-browser-checks.sh`. The browser script provisions a disposable D-Bus/keyring session and Xvfb, verifies actual secret storage, then runs all browser suites. Its test-only Electron bootstrap removes Playwright's forced basic password-store switch so the real Linux encrypted backend can be tested.
- Docker: `docker build -f Dockerfile.verify -t jobapplyer-verify .`; `docker run --rm --init --cap-add=SYS_ADMIN --shm-size=1g jobapplyer-verify`. SYS_ADMIN is only for this disposable container's Chrome sandbox; no production application privilege change. Chromium sandboxing remains enabled.

The quality and browser jobs run on GitHub-hosted Ubuntu runners for pushes to main, pull requests, and manual runs. Each job builds the verification image from the checkout and runs its checks in a disposable container. The workflow uses read-only repository access and uploads no artifacts.

## Scenario to evidence matrix

| Plan requirement | Executable evidence |
| --- | --- |
| Eligibility, denial reasons, settings bounds | job-policy, targeted-apply, UI and interface tests |
| Grounding, unsupported facts, declarations and consent | resume-policy, answer-policy, Jev, accounts and core tests; app preparation/restart e2e |
| IPC/model/unobserved targets | contracts/policy tests, complete observation validation, real stale-control browser test |
| Ownership, stale answers, concurrent commands | targeted-apply/core tests, interface stale-answer and recovery scenarios; serialized TransitionService |
| Durable reservation atomicity | action-recovery duplicate-insert transaction regression |
| Worker claim/completion/restart, lost main completion | `journals.spec.ts` real HTTP+Chrome+SQLite scenario; Python durable-ledger test |
| Cancellation after actual HTTP effect | journals e2e cancels after server receives request, reopens both journals, asserts one effect and uncertain state |
| Duplicate requests/actions, incompatible/malformed messages | worker-session adversarial subprocess tests, shared protocol fixture tests in both languages, worker restart duplicate-action integration |
| Migration, incomplete backup, live/orphan writers, interrupted restore | action-journal and data-restoration tests using real SQLite and rollback subprocesses |
| Secrets, isolation, persistence and process cleanup | secrets/sessions/recovery e2e; journal fixture removes owned profile after worker shutdown; bundled smoke |
| Exhaustiveness, import direction, cycles, escapes, complexity, schema drift | scripts/check-*.mjs plus worker-contract.mjs, negative controls and fixed baseline debt |

Acceptance logs are intentionally local/ignored: `baseline-*.log`, `final-source.log`, `linux-*.log`, `journal-integration.log`, package logs and `output/package-provenance.json`. They contain controlled fixture data; CI prints bounded failures/runtime versions and never uploads traces.

The scoped runner profile follows [Ubuntu's documented user-namespace profile pattern](https://ubuntu.com/blog/ubuntu-23-10-restricted-unprivileged-user-namespaces). It does not disable AppArmor globally or pass Chrome a no-sandbox flag.
