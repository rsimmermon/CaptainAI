# CaptainAI guardrails handoff

## Current state

Guardrails are packaged in CaptainAI 0.1.11. The Windows x64 installer is in `release/installer/x64/CaptainAI-0.1.11-x64-Setup.exe`. Changes remain local and uncommitted. The verification used disposable office data and Git repositories.

Open **Manage office → Properties → Permissions & guardrails**. The README covers provider controls, budget behavior and installing the self-managed Git receiver. Existing offices retain their previous defaults.

## Verification

- All 42 tests passed on Windows. The suite exercises real local Git pushes, scoped receiver authentication, duplicate decisions, disconnects, expiry, restart recovery, provider protocol fixtures, budget rollover, compaction telemetry and repeated failure handling.
- The packaged web interface was exercised in Electron at 1200px and 390px. The desktop client saved the worker policy and denied a request. A separate paired client approved a second request. Both decisions were verified against persisted office state.
- The interrupted Claude test was missing a line terminator in its simulated user message. Its fixture now uses the same framing as the production runner and has a bounded timeout.
- The installer was built. The live installed application and provider accounts were left alone.

## Deployment boundaries

Protected pushes require the receiving Git administrator to install both hooks. GitHub.com uses GitHub-side rules. No live Git receiver or GitHub branch rule was configured. Native approvals apply to supported provider callbacks. Usage limits use reported tokens and take effect between turns; model-backed tool runs and a physical phone were not exercised.

The working tree also contains earlier installer, output-file and task-dialog changes. Preserve them when reviewing or committing.
