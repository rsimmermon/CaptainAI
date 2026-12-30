# CaptainAI guardrails reference

The [README](README.md#permissions-and-guardrails) describes the current operator controls and the [self-managed Git receiver](README.md#connect-a-self-managed-git-receiver). This document records the boundaries to check when changing them.

## Current behavior

- Office guardrails cover worker permissions, repeated-failure and token budgets, interrupted-run recovery, worker-result verification, estimated cost, and protected pushes. Existing office records retain provider defaults and unlimited budgets until a policy is saved.
- Supported live Codex and Claude permission callbacks show a **Needs You** card. The answer releases the displayed provider request once; the conversation records the decision separately from the provider's outcome. Custom commands do not support native approval callbacks.
- Worker-result verification runs in the worker's assigned folder. A failed latest check prevents the orchestrator from marking that task Done; the operator can still do so.
- A protected-push policy requires hooks on the receiving Git repository. CaptainAI does not install hooks or change GitHub branch rules.

## Verification

Run `npm test` for the host behavior, including receiver pushes, scoped credentials, decision retries, restarts, and provider protocol fixtures. For changes to guardrail controls, also run `npm run test:display` and review the affected views in light and dark mode at desktop and phone widths. Build installers with `npm run package` on each target platform from a clean release revision.
