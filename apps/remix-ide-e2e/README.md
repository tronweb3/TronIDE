# Nightwatch regression harness

`pnpm e2e:golden:run` runs the 12 legacy regression files after the existing
build/server/driver prerequisites are ready. `E2E_BASE_URL` selects the target;
`CHROME_BIN` selects the browser binary. Use a fresh, isolated browser profile,
not a user's connected-wallet profile. Never run the CI cleanup wrappers on a
host checkout: they remove build outputs and installed dependencies.

## Browser health before application triage

Keep the configured viewport instead of switching to the host OS fullscreen
size. On macOS, a Chrome for Testing headless session may load the application
and execute JavaScript while native animation frames stop advancing. This can
freeze modal transitions, delay terminal rows, and make screenshots time out.
These symptoms are not sufficient evidence of a product defect.

A minimal browser check is to schedule two nested `requestAnimationFrame`
callbacks on a blank page, wait with the driver's timer, and assert that both
ran. In the observed Chrome/ChromeDriver 148.0.7778.96 macOS session, no frames
ran in 1.5 seconds; the matching Playwright Headless Shell advanced normally.
Use that matching shell via `CHROME_BIN` when this failure is reproduced. Match
the driver version too; do not replace native animation scheduling in the app
or silently retry failed tests until they pass.

## Stable interactions

- File creation: wait for the new file's **active tab**, not only its tree row,
  before writing the Ace fixture.
- Compilation: compile once, then wait for the expected contract options. Do
  not restart compilation on each poll or invoke private UI recovery hooks.
- Terminal: call `ensureTerminal()` before inspecting logs or debugging. The
  helper opens a collapsed panel through the header toggle and leaves an open
  panel open.
- Modals: use actual controls, scroll fields into view, and assert the current
  inline validation message. Clicking a container's center may hit a different
  control after a layout change.
- Events: inspect decoded events separately from the expandable raw logs.
  Check named, typed arguments and Base58 display addresses while retaining
  raw address, topic, and ABI-byte assertions.
- Preserve first failures and distinguish harness/environment failures from
  product regressions. A successful diagnostic is not a full business-flow pass.
