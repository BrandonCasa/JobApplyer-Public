# PyDoll worker

Electron main launches `worker.py` with bundled Python using `-I -B` and owns its
stdin/stdout. The protocol is newline-delimited JSON, version 1; see
`protocol.schema.json`. Remote pages have no channel to this process.

One worker owns one browser profile. `start` requires an absolute `profileDir`
and accepts an absolute `browserPath`, `headless`, and host `timezone`.
`navigate`, `snapshot`, `act`, `key`, `scroll`, `history`, `open_tab`, `tabs`,
`switch_tab`, `screenshot`, `show`, and `close` return one response per request.
`cancel` targets a request ID. Every `act` requires the current observation
revision, snapshot-local element ID, and a unique action ID. Action IDs are
committed to `action-ledger.sqlite` in the profile before dispatch and cannot
be retried after a process restart. A cancelled or timed-out browser call closes
owned Chrome because PyDoll can be interrupted between input down/up events.

Observations include all discoverable top-document, open-shadow, same-origin
frame, and PyDoll-accessible cross-origin frame controls. Frame completeness is
false when a frame cannot be inspected. Closed shadow roots and canvas-only
controls cannot be enumerated as DOM elements. `act` checks that field meaning
and value still match the selected observation, then uses PyDoll humanized
clicking, typing, dragging, and scrolling. Passwords and verification-code
fields use exact keystrokes. Headless mode has no manual browser takeover.

Run the local integration fixture with:

```powershell
uv run python scripts/browser_worker/test_worker.py
```

The fixture exercises real headless Chrome, UTF-8 text, humanized input,
cross-origin frames, open shadow roots, tab switching, history, overlay and
stale-target rejection, and action-ID persistence. A PyDoll 2.27 headless click
that calls `window.open()` can stall; the regression test requires an uncertain
timeout and browser closure in that case. It does not treat the popup as a
successful action.
