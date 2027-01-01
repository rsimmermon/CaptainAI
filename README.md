# <img src="web/icon-192.png" width="56" height="56" align="absmiddle" alt=""> CaptainAI

CaptainAI is an Electron desktop app for managing a repo and its AI agents as an office. The Node.js host owns the work queue, task board and conversation history. A paired phone uses the same office through a responsive web app. Keep the host running while using the phone.

## Run on Windows, macOS or Linux

Install Node.js 22.12 or newer, then run these commands in this folder.

```sh
npm ci
npm start
```

When no office is selected, CaptainAI shows an office chooser. New office setup guides you through choosing an existing project folder, setting the orchestrator's avatar, name, engine, model and reasoning effort, then naming and reviewing the office. The desktop setup includes a folder picker; on a paired phone, enter the host folder's absolute path. The CaptainAI button opens **Manage Offices** in a focused popup. **Currently displayed** identifies the office in the launching window. Cancel or open that same office to return to the current view. Opening a different office lets you replace the office in that window or open an additional workspace window. Both windows share the same host. The popup also lets you rename an office, edit its orchestrator, or delete it. Deletion requires typing the office name and removes CaptainAI's saved board, conversation, automation, queue and uploaded attachments for that office. The project folder and dedicated agent worktrees remain on disk. An office with a run in progress cannot be deleted until that run finishes.

Use the **Appearance** button (◐) in the header to choose **System**, **Light**, or **Dark**. The choice takes effect across the office views, dialogs, and open desktop windows. System follows the device appearance. Each desktop or phone browser keeps its own choice locally.

The header also shows plan usage for each of Claude, Codex and Antigravity installed on the host, as the percentage used of the session and weekly limits that the service reports. Select the meters for reset times and **Refresh**. A triangle marks 80% or more, a clock marks a figure older than 25 minutes, and a dash means no figure is available. Figures cover the whole account, including use outside CaptainAI. While a page is open, the host asks each service's own CLI at most once every ten minutes, or 30 minutes after a check that fails or reports no limits. Refresh can check again after one minute. The host keeps the result in memory and never reads your credentials. Claude's figures come from an experimental part of Claude Code and may stop working after an update.

`npm run package` produces the native desktop distribution in `release/<platform>-<architecture>/`. Run it on each target operating system and architecture. Distribute the whole Windows or Linux folder. On macOS, it also creates a versioned DMG in `release/` with CaptainAI.app and an Applications shortcut. The macOS build uses local ad-hoc signing. Distribution certificates and notarization are outside this build. On Linux, run `./install-launcher.sh` from the extracted release folder to add CaptainAI to your application menu. Run it again if you move the folder.

On Apple Silicon, open `release/CaptainAI-<version>-mac-arm64.dmg` and drag CaptainAI to Applications. The unpacked bundle is also available at `release/darwin-arm64/CaptainAI.app`. Build from a clean release revision before installing.

The macOS DMG uses the CaptainAI hat as its mounted volume icon and a Finder background with a large drag-to-Applications cue. The background is a still image. To edit it, run `swift scripts/dmg-background.swift` on macOS; if you change icon positions in `scripts/dmg-layout.applescript`, run `CAPTAIN_DMG_REFRESH_LAYOUT=1 npm run package` from an interactive macOS session to refresh the saved layout. Normal builds use the saved layout and do not require Finder scripting.

On Windows, run `npm run installer:win` to build the per-user Squirrel installer in `release/installer/<architecture>/`. Distribute the versioned `Setup.exe`. After setup finishes, open CaptainAI from Start. Uninstall it from Windows Installed apps. Office data lives separately in the user profile.


## Work in an office

One window holds every office. The **Offices** list at the bottom of the navigation shows each office with its orchestrator’s status, such as Idle, Working, Sleeping or Needs You; select one to switch. The line also names a specialist whose turn is running, and reads Needs You when any agent in that office has an open question. Select the **Offices** heading to close or reopen the list; while closed, it still says when another office needs you. Choose **+ New** to open another office, or select the CaptainAI logo to rename, delete or open one in a separate window.

- **Home** shows the active assignment, the worker’s latest update and tool activity, queued turns, and questions requiring your input. Open the worker’s session for the full transcript or message the orchestrator below.
- **Version Control** pages through the office repository's pull requests and shows the GitHub account used by the host. Each row shows colored repository labels after the title, relative opened time, and source and target branch chips. Use **Filters** to choose state, author (a GitHub username or `@me`), and draft status. The pager shows the matching count and offers 25, 50, 100, or 300 rows per page. Select a title to open the PR, or use **Refresh** to reload the list. Install GitHub CLI on the host and sign in with `gh auth login`. Filtered searches use GitHub search, which limits navigation to the first 1,000 matches; the list reports that limit if you request a page beyond it.
- **Tasks** organizes cards into To-Do, In-Progress, Blocked, Needs-Input and Done. Open a card to edit its brief, status, assignee or delivery plan.
  - A **Delivery plan** is optional. It holds an expected outcome, acceptance criteria, the phases that apply (Analysis, Design, Code, Unit tests and fixes, QA/UAT, Release) and the current phase, which appears on the card. Workers receive the outcome, criteria and current phase with their assignment.
  - Phase is separate from status: changing one never changes the other, and any applicable phase can follow any other. A Done task keeps its last phase in its details.
  - Changes to an existing outcome or its criteria are recorded in Conversations with the old and new text.
  - CaptainAI versions without delivery plans drop a task's plan when they save that task.
- **Conversations** shows operator messages, handoffs, results, questions and failures in order. Linked cards open the associated task.
- **Agents** configures each CLI, model, thinking level, role description and goals. Choose a role template to fill the description and goals, then edit either field. Both appear on the agent card and in the session. The orchestrator panel and worker cards show status and the percentage of the model context window used. Expand Agents in the navigation to search names and recent notes or open a session. A Codex or Claude agent shows Sleeping when its saved session has no live process. Opening a session window reads the office transcript without waking the agent.

Choose **Agents → Open session** to read one agent’s transcript. Each message names its sender and recipient, or only the sender for status with no recipient, once per run of messages from the same voice. Your messages sit in a bubble on the right and agents’ replies use the full width as formatted text. A worker’s turn is recorded step by step, as in a terminal: each command, file edit and tool call is one quiet line, and its arrow opens the whole command with the end of its output. A failed command is marked, and the model’s reasoning appears as a **Thinking** line when the provider supplies it. While a turn runs, the line under the transcript names the agent, what it is doing now, how long the turn has run and when its last step was recorded. Host status is smaller and marked off by a rule. Longer messages fold with **Show More** underneath. The composer shows the agent’s status, model, thinking level and context usage. Selecting a specialist in Conversations or writing in their session sends the orchestrator a request with that specialist identified. The orchestrator chooses the assignee and records the work on the board.

Send a follow-up during a run to queue it on the host. Pending messages appear on connected devices and can be removed until delivery begins. Enter or Return sends a prompt containing text. Shift+Enter, Ctrl+Enter and Cmd+Enter insert a line break. Paste an image, drop files onto the composer, or use the paperclip. Review or remove the attachments before sending. The paper-plane button also sends attachment-only prompts. Drafts support up to 10 files totaling 24 MiB, with a 7 MiB limit per native image.

The first orchestrator review receives the office snapshot. Subsequent reviews on the same provider session receive new messages, changed or removed roster, task and question records, and the current queue. The orchestrator can reply, change a task or dispatch work. When no specialist fits, it adds one itself in the shared folder, up to eight agents per office. It can pick any built-in engine installed on the host, so a rule such as “use Antigravity for UI work and Claude for backend work” in the orchestrator’s goals applies to new specialists. Without a choice the specialist uses the orchestrator’s engine and model (the CLI default model if its own is an orchestrator model); on another engine it starts with that CLI’s default model and effort. An orchestrator on a custom engine cannot add specialists, and the approval mode limits which engines a new worker can use. In Add/Edit Agent, choose **Shared office folder** (the default) or **Dedicated Git worktree**. On the first dedicated run, the host creates a branch at the office checkout’s current commit and a checkout beside the repository under `.captain-worktrees/<office ID>/<agent ID>`. Each later run reuses it, including uncommitted edits. Switching to shared mode or deleting the agent preserves its worktree for review. Worktrees separate checkouts; CLI and OS permissions govern access outside the working directory. Each office processes one run at a time. Worker results return to the orchestrator for review. The host saves queued work between restarts. It records each dispatch and completed reply before applying the result to the office. On restart, it applies saved replies, checks identifiable Codex turns for a finished report, and asks the orchestrator to reconcile uncertain outcomes against recorded evidence. If the outcome remains uncertain, an answerable recovery question appears. If the run left no evidence or the office uses a custom orchestrator, CaptainAI goes directly to the question.

Codex and Claude keep their processes available between turns. The orchestrator stays ready after first use. Specialists sleep after 20 idle minutes by default. Set the host environment variable `CAPTAIN_AGENT_IDLE_MINUTES` to a number from 0 to 1440 to change that interval (0 releases a specialist immediately after a turn). Sleeping agents resume by their own provider session ID. Each office, agent, workspace, and read-only or working role has its own conversation scope. Changing an agent’s engine, model or workspace starts a fresh scope. Custom executables continue using the configured arguments and receive the last recorded update for the same task when available.

While an agent is working, **Stop** beside the message box ends that turn and, for every engine, the commands it is running. A program the agent left running in the background can keep running. Other offices keep running and queued work continues. A task in progress moves to Needs-Input and is marked as stopped, so the orchestrator leaves it until you ask, any verification result for unfinished work is cleared, the stopped turn does not restart or trigger automations, and files already changed stay changed. To take up a stopped task, send `Resume <task title or ID>`, answer its open question, or move its card. **Resume** by itself applies when exactly one stopped task matches the chat (the whole office for the orchestrator, or the specialist’s own tasks). Stop is recorded for the orchestrator’s next review. Compaction cannot be stopped this way.

## Configure an engine

Sign in to Claude Code, Codex or the Antigravity CLI (`agy`) on the host and make the CLI available to the desktop process. Sign-in happens in a terminal (for Claude Code, `claude auth login`), not by sending `/login` from CaptainAI. Use model names and effort settings supported by your installed CLI. A blank model or effort uses the CLI default. Claude uses its configured noninteractive permissions. Codex workers use its workspace-write sandbox. Agent processes inherit the host account's environment.

Antigravity workers may edit files. It cannot ask for approval in this mode, so it refuses shell commands unless `permissions.allow` in `~/.gemini/antigravity-cli/settings.json` permits them, for example `command(git)`. Ask and restricted file modes are unavailable for Antigravity workers. An Antigravity orchestrator is held read-only. Reasoning effort applies only when the model is left at the CLI default; a chosen model sets its own. Its context meter shows tokens without a window size, and context compaction rules skip it.

The context meter shows the last reported model window usage, including instructions and tool definitions. Claude orchestrator turns exclude configured MCP servers so an unrelated tool catalog does not fill the office context; Claude workers retain their usual MCP setup. After this launch setting changes, an existing orchestrator starts a fresh provider session on its next turn and receives the saved office history as a checkpoint.

For another installed agent, choose **Custom**, enter an executable and put one argument on each line. Arguments support `{model}`, `{effort}`, `{root}` and `{prompt}`. The host also writes the prompt to stdin and reads the response from stdout. Use a wrapper for an engine that only offers an interactive terminal. A custom orchestrator must follow the JSON decision format included in its prompt. A worker may return plain text or a JSON envelope such as:

```json
{"output":"Finished the assignment.","context":"4,120 / 128,000 tokens"}
```

Claude context comes from the most recent model response. Codex context comes from token-count telemetry for the specific run. The card shows “Unavailable” until the adapter has a measurement. Idle agents display the last run’s reading.

## Pair a phone

1. Make the host reachable through HTTPS from the phone. A private HTTPS reverse proxy can forward to the default loopback listener at `127.0.0.1:7411`. Alternatively, configure the built-in HTTPS listener using the variables below. The phone and desktop must trust its certificate.
2. In the desktop sidebar, choose **Pair phone**, enter the reachable HTTPS origin and copy the generated link to the phone. The link is single-use and expires after five minutes.
3. Open the link in the phone browser. Use **Add to Home Screen** for a standalone shortcut. The phone can switch offices, send messages, edit tasks and manage agents. A paired device stays paired across host restarts; the host stores only a hash of its token in `devices.json` in the data folder. To revoke access, choose **Pair phone → Unpair all devices** on the desktop.

A paired device has operator access to every office on this host, including custom executable configuration. Share pairing links with trusted operators.

| Environment variable | Purpose |
| --- | --- |
| `CAPTAIN_LISTEN` | Listener address. Defaults to `127.0.0.1`. For direct HTTPS, use a hostname covered by the certificate that resolves to the host's LAN address. |
| `CAPTAIN_PORT` | Listener port, default 7411. |
| `CAPTAIN_CERT`, `CAPTAIN_KEY` | Paths to PEM certificate chain and private key for direct HTTPS. |
| `CAPTAIN_PUBLIC_URL` | HTTPS origin prefilled in the pairing dialog. |
| `CAPTAIN_DATA` | Override the office state directory. Electron defaults to its per-user app data directory. |

For a host without a desktop, `npm run host` prints a private administrator link and stores data in `~/.captainai` by default.

## Office data

The state directory holds `offices.json` (rosters, boards, queues, questions and automations) and a `history/` folder with one append-only conversation log per office. Each change appends only new or edited messages, and the host compacts a log at startup once superseded lines outnumber its messages. Conversation history is kept in full. The first start after upgrading from a version that stored conversations inside `offices.json` moves them into `history/` and leaves a one-time copy of the old file at `offices.json.pre-history`. To back up or move an installation, copy the whole directory with the host stopped.

## Verification

`npm test` compiles the TypeScript host and exercises pairing, office isolation, orchestrator protection, dispatch, context reporting, persistence and final board review using a deterministic runner. Set `CAPTAIN_TEST_CLI=1` to run that workflow through a real child process with a local fixture CLI. Both modes run without AI credentials.

For display changes, run `npm run test:display` in a desktop session. It opens an isolated Electron office with sample PRs and sample AI usage, checks Home, Tasks, Conversations, Automations, Agents, and Version Control at desktop and phone widths in light and dark mode, and writes screenshots to a temporary folder. Review the screenshots and any edited dialogs or menus in both modes.

## Opening files and links

In **Conversations** or an agent session, click the filename beneath a worker report or the orchestrator’s handoff. Workers report deliverable paths in the `Outputs` array alongside their `Report`. CaptainAI resolves these against the working folder for that assignment, including dedicated worktrees. The file remains in that workspace.

Markdown opens in a reading dialog. On desktop, PDFs, spreadsheets, other supported documents, and local or uploaded images open in their associated OS application. Other outputs download. Paired browsers download files to the device. Local document and image paths in older messages also work when the file still exists in the office or the relevant agent worktree. For paths containing spaces, use backticks or a Markdown link with an angle-bracketed destination.

Click a web address or Markdown web link to open it in the desktop’s default browser, or a new tab on a paired browser. On desktop, linked PNG, JPEG, GIF and WebP images open in the OS viewer using a temporary local copy.

## Office automations

Every office starts with **Compact agent context** enabled. Open its **Edit** dialog to adjust the thresholds or fallback interval. At the end of a turn, the rule checks each Codex or Claude session against its own window. The defaults are 50% below 500,000 tokens and 30% at or above 500,000. Sessions without a token count use a 40-minute fallback, as do windows with a threshold set to zero. Compaction runs between turns and records the provider-confirmed outcome in run history. Claude accepts the action message as a focus instruction. Custom commands have no host-managed session to compact. Existing offices receive the rule once when the updated host opens them.

Three more rules start paused in each office. **Office heartbeat** checks every two minutes and asks the orchestrator to review outstanding work after five quiet minutes. **Clear a full session** checks every two hours and releases idle provider sessions at 90% usage (80% for large windows). Its optional instruction accompanies the next turn. **Clear on task switch** starts a fresh worker session when a different task arrives after at least 60 minutes in the session and the previous task has a recorded report. The report stays in Conversations as the handoff. Each rule can be edited or deleted independently.

Interval and weekly rules can also request compaction when they fire. This uses the office’s enabled compaction rules and their measured thresholds. Scheduled instructions reach the orchestrator with the selected specialist as a preference.

Open **Automations → New automation** on desktop or a paired phone. Choose a trigger, optional conditions, and an action. **Test rule** previews the draft against office data without saving or running it. Enable the rule and save it to arm it.

Intervals start one interval after enabling. Weekly schedules follow the selected days, local time and IANA time zone. A nonexistent local time during a spring clock change is skipped; a repeated local time fires once. The local host checks due work every ten seconds while running. After sleep or restart, each overdue schedule catches up once and records the missed period.

Event rules can watch operator prompt submission, successful turns (including questions), completed worker reports, failed turns, transitions to Done, or time spent Blocked. The changed-files condition uses paths the worker reports for that assignment. Conditions can also filter by agent, task status, existing task title, or pending questions. Open-task title checks are case-insensitive substrings. Pending-question checks use the linked task when present and otherwise the whole office.

Choose a Conversations notification to avoid an additional model call, or send an instruction to the orchestrator with an optional preferred specialist. Matching worker-report instructions join the normal result review. The same rule cannot repeat within the resulting chain of automated handoffs. Each rule retains its latest 100 history entries.

## Notifications

To hear from an office without the app open, choose the office's properties, then **Notifications**, and enter an HTTPS webhook address. The host posts JSON `{"text": "[Office name] …"}`, the shape Slack-style incoming webhooks accept, when:

- a question opens for you, including permission and push decisions;
- a task reaches Done;
- a run fails;
- an automation with the **notify** action fires.

Saving sends a test message, and the dialog shows whether the last delivery succeeded. Each question and each completion is announced once; questions already waiting when the host starts are not repeated. Deliveries are attempted once with a ten-second limit and are not retried. Messages contain question and task text, so point the webhook at a private channel. The address is stored with the office data and is shown to clients only as its host name.

## Permissions and guardrails

Open **Manage office → Properties → Permissions & guardrails**. Existing offices keep their provider defaults and unlimited turn budgets until you save a policy. The settings apply to manual and automated work.

- **Worker permissions.** Under provider defaults, Claude workers use auto review and send requests needing a person to **Needs You**. Ask mode routes Bash, Edit and Write through **Needs You**; Codex can send untrusted command requests there. Restricted file mode requires Claude workers and removes shell access. An approval releases the displayed provider request once. The conversation records the decision separately from the outcome when the provider reports it. CaptainAI adds common local tool directories, including Bun, to agent PATH.
- **Run limits.** Set a repeated-failure threshold to pause affected tasks. Resume a paused task from the same dialog, or cancel the task from the board. Daily token limits apply to provider-reported usage and hold subsequent turns until midnight UTC or a limit change. An active turn can exceed its threshold. Missing provider usage is unmetered. Custom commands do not support native approval callbacks or token metering.
- **Interrupted runs.** When closing or restarting the app cuts a turn off, CaptainAI asks one question with **Resume** and **Don’t resume**. Resume sends the agent back to the same turn in its saved session, told to check what is already done before repeating anything; it needs no written answer. Choose **Resume automatically** to skip the question: the host resumes by itself, records that in the conversation, and asks you only after two automatic attempts on the same turn. Custom commands have no saved session, so they always ask.
- **Verify worker results.** Enter an executable and its arguments, one per line, to have the host check each completed work turn itself. The command runs in the worker's folder without a shell, with a ten-minute limit; for a shell line, use an executable such as `/bin/zsh` with the arguments `-lc` and the line. The orchestrator's review receives the exit code, the end of the output, the workspace's latest commit and its uncommitted files. While the latest check for a task failed, the host refuses an orchestrator decision that marks the task Done; the board shows the result on the task, and a failure is sent to the office webhook. You can still mark the task Done yourself. Verification runs only for offices with a command set.
- **Estimated cost.** Enter your own price per million tokens to see an approximate dollar figure beside today's reported usage. It is one blended rate applied to provider-reported totals, not a bill.
- **Protected pushes.** Choose a receiver label, branch, and Allow, Ask, or Block. Enforcement requires hooks on the receiving repository. GitHub.com uses its own branch rulesets. Setting a branch name in CaptainAI does not change a GitHub repository.

### Connect a self-managed Git receiver

1. On the desktop, choose **Receiver setup → Issue receiver credential**. Save the displayed JSON to a private file on the Git server. Use an HTTPS host address reachable from that server, or a loopback address for a local receiver. Issuing a new credential invalidates the old one.
2. Copy `scripts/git-receiver.cjs` to the Git server (packaged distributions include it in `resources`). Use Node.js 22.12 or later. Keep the helper, configuration, and receiver hooks under the receiver administrator’s control, outside agent-writable directories.
3. In the bare repository’s executable `pre-receive` hook, run the command below with the incoming ref updates on standard input. Use absolute paths appropriate to your server.

   ```sh
   #!/bin/sh
   exec /usr/bin/node /opt/captainai/git-receiver.cjs before /etc/captainai/receiver.json
   ```

   Install a `post-receive` hook with the same command and `after` in place of `before`. If the server already has hooks, integrate both checks using the same original stdin and preserve every existing pre-receive rejection. The post-receive call records the completed update.
4. Test with a disposable branch first. For **Ask**, push the protected ref separately, inspect the old and new object IDs under **Needs You**, then approve or deny. A disconnected or unanswered request expires after two minutes. If the host is unreachable, the pre-receive hook rejects the push.

## Project guides

See the [agent guide](AGENTS.md) for architecture and development conventions, [office questions](docs/office-questions.md) for the question lifecycle, and [contribution policy](.github/CONTRIBUTING.md) for repository maintenance.
