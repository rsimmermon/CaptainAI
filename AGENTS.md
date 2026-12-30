# CaptainAI project guide

CaptainAI is a local-first desktop workspace for supervising AI coding agents. An Office binds a repository root, a roster and exactly one orchestrator. Operators use the Electron desktop app or a paired phone to assign work, follow progress and answer questions.

## Product goals

- Give the operator a chronological record of decisions, assignments, questions and results.
- Keep the orchestrator responsible for assigning repository work and reviewing each worker’s report. A message entered in a specialist’s session carries that specialist as a preference to the orchestrator.
- Support locally installed Codex, Claude and custom CLI adapters on Windows, macOS and Linux.
- Preserve queued work and decisions across restarts. Clearly identify interrupted runs and verify a dispatch before presenting it as successful.
- Use CaptainAI’s own terminology, artwork and documentation.

## Code map

| Location | Responsibility |
| --- | --- |
| `src/desktop.ts`, `src/preload.ts` | Electron lifecycle, native clipboard and the renderer bridge |
| `src/host.ts`, `src/office.ts` | Authenticated HTTP API, office state, task board, queue and persistence |
| `src/runner.ts`, `src/catalog.ts`, `src/context.ts` | Local CLI discovery, process execution and context reporting |
| `src/worktree.ts`, `src/attachments.ts` | Working directories and host-managed uploads |
| `src/questions.ts`, `src/question-card.ts` | Question validation, answer types and shared answer cards |
| `src/automations.ts` | Rule validation, conditions and schedule calculations |
| `web/` | Shared desktop and phone interface, appearance controls, styles and bundled assets |
| `tests/`, `scripts/` | Behavioral and display tests, native clipboard checks and platform packaging |

## Implementation conventions

Use TypeScript for host logic. Keep the browser UI usable through the same authenticated API on desktop and phone. Use stable IDs for agents, tasks and questions. Preserve compatibility with existing office records when adding fields. Keep CLI arguments separate from the executable and honor the working folder assigned to each turn.

Reuse the shared Markdown renderer and question cards across views. Keep model configuration distinct from live activity. Exercise behavior through the host or renderer entry point, including restart and retry paths when changing persistent state.

## Development and verification

Use Node.js 22.12 or newer. Install locked dependencies with `npm ci`, run the app with `npm start`, and run `npm test` before submitting changes. Use `npm run package` on each target platform to produce its native distribution. The desktop build workflow also exercises native clipboard behavior.

Review UI changes in both light and dark mode at desktop and phone widths before submitting them.

Keep local build artifacts in `release/` for the operator to install. Do not copy development builds into `~/Applications` or `/Applications`. Install an app there only when the operator explicitly requests it and the build comes from a clean, committed release revision.

Commit source, the dependency lockfile, tests, documentation and required runtime assets. Keep dependencies, generated builds, live office records, attachments and local credentials outside version control.

## Maintenance

Rob Simmermon (`@rsimmermon`, `robsimmtech@gmail.com`) maintains the repository and reviews external pull requests. Contributors can propose changes from branches in their own forks. See the README for setup, phone pairing, workspace modes and automation behavior.

For maintainer-side commits, use only the maintainer’s Git identity. Never add AI-agent co-author trailers, signatures, contributor credits, generated-by notices, or other attribution to commits, tags, pull requests, issues, comments, releases, or other repository actions. Check the final author, committer, message and any outgoing text before publication.
