# Office questions

The asking agent owns the question. The orchestrator sees every question, resolves routine ones from established office decisions, and directs work around outstanding decisions. The operator can answer from Conversations or the original session.

## Where questions appear

- **Conversations → Needs You** collects open operator questions across the selected office, oldest first. Each card names the agent and task, shows the original question and its choices, and links to the session. The default Conversations view also displays the answer cards above its composer. The conversation history links the question and its eventual answer by their shared ID.
- **Agent session** displays the same card above the composer. The shared TypeScript question card supports single-select radios, multi-select checkboxes, option descriptions, a written answer, and an explicit Send answer action. The host preserves supplied clarification item and choice IDs. A normal chat message remains a separate action.
- **Home** displays all open questions in the orchestrator conversation. The count opens Conversations filtered to Needs You.
- **Agents** displays each question on the card of the agent who asked it. **Tasks** displays questions below the linked task. Standalone chat questions appear in the conversation views and Agents.
- The desktop and paired phone submit answers through the same host endpoint.

## Who answers

An ordinary worker clarification first goes to the orchestrator for a bounded review. It can answer when the repo, office instructions, or an existing operator decision settles the matter. The answer records its author and supporting reference. If the question needs a preference, resolves conflicting instructions, or changes scope, the host exposes the original card to the operator. Provider requests explicitly requiring a human, including permission prompts, go straight to the operator with immediate visibility for the orchestrator. Permission and plan approval use their own controls and delivery contracts.

## What waits

For blocking questions, the requesting task enters **Needs-Input** and releases the office execution slot. The agent reads **Needs You** when operator input is required. Independent work can run. An informational question can remain open while the requester continues working. Multiple blocking questions on one task must all resolve before it is eligible to continue.

The current host starts one CLI process per turn and closes its input after sending the prompt. The host supports a structured question result that ends the turn. On answer, the host queues a continuation for the originating agent with its task, checkpoint, original question, and answer. Codex, Claude and custom commands receive answers in a new turn. The host records a provider request ID when supplied. Plan and permission cards record a decision about the described scope. Native CLI permission prompts require a live provider channel, which these adapters do not expose.

## Persistence and delivery

Store a question ID, office, originating agent, session or run, optional task, provider request ID, question items, blocking flag, and intended responder. Record the answer against that ID with its author, timestamp, selected options, and written notes. Keep the submitted answer distinct from its delivery status.

Accept only the first valid answer to an open question. Persist the answer and pending delivery together before acknowledging the client. A second device sees the accepted answer. A retry reuses the same delivery ID. Ordinary continuations survive host restarts. If the host restarts during delivery, the transcript shows “Delivery unconfirmed”. Review the outcome before sending a follow-up. Cancelling the task closes its open questions and suppresses any pending continuation. An answered task returns to **In-Progress** when execution actually resumes.

## Acceptance example

The build agent asks which release should receive a migration. The repo names two supported releases, so the orchestrator surfaces the question in **Needs You**. While it waits, the docs agent continues its own task. The operator picks release 2 on the phone. The desktop card shows the answer, the build agent receives it once, and the orchestrator sees which task can run next.
