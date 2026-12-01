# JobApplyer

- Use npm, Node 26+, TypeScript strict, React, Electron.
- Keep privileged code in `src/main`; expose only validated IPC through the preload.
- Remote browser pages must never receive Node, preload, filesystem, or generic IPC access.
- Never invent candidate facts. Unknown answers and verification challenges pause for the user.
- After setup, grounded document wording, employer registration, mailbox verification, and final submission may proceed without per-field approval. Use only source-backed facts and saved declaration preferences; unresolved identity or consent questions pause.
- Model output is untrusted data: schema validate and restrict it to observed controls.
- Jev selects browser actions from complete observed controls without a generative navigation planner. PyDoll runs headlessly with humanized interactions for ordinary controls; never let a model disable humanization.
- Record submission intent before clicking. An uncertain submission must never be retried automatically.
- Do not commit browser profiles, application artifacts, runtime databases, or secrets.
- Run `npm run check`, `npm run test:e2e`, `uv run ruff check scripts`, and `uv run pyright` before functional commits.

`docs/architecture.md` is the ownership, contract, and recovery map. Keep it current when changing boundaries.
