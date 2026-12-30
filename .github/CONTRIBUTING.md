# Contributing to CaptainAI

Code contributions are welcome through pull requests. Rob Simmermon (@rsimmermon) maintains the repository and decides what to merge. You do not need write access to propose a change.

1. Fork the repository and create a branch for one focused change.
2. Use Node.js 22.12 or newer and run `npm ci`.
3. Make the change and run `npm test`. For interface changes, check desktop and phone widths in both light and dark mode.
4. Open a pull request against `rsimmermon/CaptainAI:main`. Describe the change, why it is needed, and how you tested it. Include screenshots for visible interface changes.

See [AGENTS.md](../AGENTS.md) for the code map and project conventions. The maintainer reviews PRs and may request revisions before merging. Please keep generated builds, credentials, live office records and attachments out of commits.
