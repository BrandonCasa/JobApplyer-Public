# JobApplyer

JobApplyer is a Windows Electron workspace for finding external job applications, preparing source-grounded PDFs, and completing employer forms. Browser work runs in a private headless PyDoll/Chromium process. Jev selects observed browser targets and navigation steps; a separately selected generative model drafts candidate wording. Remote pages receive no Node, preload, filesystem, or generic IPC access.

## Setup

The packaged app includes Python, PyDoll, Chromium, the document renderer, fonts, and TeX tooling. No system Python or uv installation is needed. Configure candidate facts, search preferences, a TypeSafe Jev key, and a generation provider in Settings. Jev is a hosted service even when text generation uses local Ollama. Available generation providers are Ollama, OpenAI, Anthropic, Gemini, OpenRouter, and a configurable OpenAI-compatible endpoint. Keys are stored by the main process with Windows Electron safeStorage and are never returned in settings snapshots.

For source development use Node 26+, npm 12+, and uv. Run `npm install`, `uv sync`, `npm run prepare:browser`, then `npm run dev`. Ollama is optional when an API generation provider is selected. The default local model is `qwen3:14b-q4_K_M`; select a model available on your Ollama server. The app never silently switches providers.

The mailbox settings connect Gmail or Outlook using OAuth and read-only mail access for registration verification. The current build requires a Google or Microsoft desktop OAuth client ID configured by the developer or user. Publisher OAuth configuration and live provider verification are release dependencies; a connected mailbox is not implied by selecting its provider.

## Candidate data

The app starts with an empty candidate profile and stores its workspace in the JobApplyer Public application data folder. Enter your facts in the Knowledge view. The bundled résumé and cover letter use a fictional candidate so you can try document generation.

Before using the app for a real application, customize the document templates in a private copy. Edit the header, jobs, education, and skills in `templates/resume.original.tex`, then run `python scripts/prepare_template.py` to regenerate the résumé template and its fields. Edit `templates/cover_letter.tex` separately. Keep your customized templates private.

## Workflow and recovery

Add or discover a job, prepare its source-grounded resume and cover letter, then apply. The app can enter saved facts, use Jev to rank validated text variants and observed options, create an origin-bound employer account, process a correlated verification message, and submit without per-field approval. Missing candidate facts, uncovered declarations, CAPTCHA/SMS challenges, inaccessible browser regions, and low-confidence decisions stop the affected application.

Every consequential click is journaled before dispatch. An uncertain submission or registration is never retried automatically. Use the job's recovery controls to inspect evidence and explicitly resolve an uncertain result. Headless operation means the browser cannot be brought forward for manual takeover; previews and recorded state remain available, but a live challenge requiring manual interaction pauses the run. Existing Electron browser profiles remain untouched. New PyDoll profiles start signed out, so sites that require an interactive sign-in are currently unsupported in headless mode until a credential-based flow is provided.

The application uses humanized PyDoll clicking, typing, pointer movement, and scrolling for ordinary controls. Passwords and verification codes use exact event-based entry. Humanization is timing behavior, not a guarantee that a site will accept automation.

## Verification

Run `npm run check`, `npm run test:e2e`, `uv run ruff check scripts`, `uv run pyright`, `npm run documents`, and `node scripts/smoke-package.mjs` after `npm run package`. The packaged smoke uses an isolated data directory and removes system Python/uv from PATH while exercising the bundled headless browser. Tests use controlled fixtures; live employer and OAuth flows require separate authorized test accounts.

See [Verification](docs/verification.md) for the GitHub Actions checks.
