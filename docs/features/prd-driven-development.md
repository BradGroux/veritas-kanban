# PRD-Driven Autonomous Development

> Legacy workspace reference. The commands and screens below apply to the earlier stack. See the [VERITAS 7 handbook](../README.md) for current instructions.

A systematic approach to autonomous AI-driven feature development that transforms product requirements into working code through iterative, quality-gated execution.

> 👤 **For human users:** This guide shows you how to set up PRD-driven autonomous development with your own AI agents.
>
> 🤖 **For AI agents:** This guide contains the procedures you need to execute autonomous development workflows using VK's API.

### Select the lifecycle owner

A Veritas-managed run receives an existing attempt. Follow the [managed-run protocol](../AGENTS-TEMPLATE.md#shared-protocol-for-managed-harnesses), report the result and verification to the adapter, and omit manual start, timers, telemetry and terminal callbacks. The lifecycle examples below are for an independently launched, external worker. An external worker reporting a Veritas attempt must use the [external self-reporting protocol](../AGENTS-TEMPLATE.md#external-self-reporting-agents) and keep the same attempt and runtime identities through completion. A plain task status update does not complete a provider attempt.

The walkthrough uses a fresh board task without a provider attempt. The external worker reports its own run events and timer. Confirm that `enforcement.autoTelemetry` and `enforcement.autoTimeTracking` are both off and the task has `autoCompleteOnSubtasks` disabled. If the workspace already automates a step, leave that step to Veritas. Do not change shared settings to run this example. See the [worker handoff](../../prompt-registry/worker-handoff.md) for the separate managed and CLI prompts.

The request outlines below use the default origin. Set `VK_API_URL` to your server origin and supply `X-API-Key: ${VK_API_KEY}` and `Content-Type: application/json` for authenticated JSON requests. Substitute the actual task ID, subtask ID and other placeholders. Stop on an unexpected response and read back current state before retrying a write.

## Overview

PRD-Driven Autonomous Development is a pattern for building software where an AI agent reads a product requirements document (PRD), breaks it into implementable user stories, autonomously codes each story with quality gates, commits the work, and iterates until all stories are complete. Each iteration runs in fresh context, with memory preserved through git history, progress files, and the PRD itself.

Veritas Kanban natively supports the complete workflow—from PRD creation to autonomous implementation—without requiring external orchestration tools.

**Core benefits:**

- **Predictable quality** — The review and closing comment gates check completion evidence
- **Compound learning** — Progress files capture lessons; later iterations benefit from earlier ones
- **Fresh context per iteration** — Each story starts clean; no context window bloat
- **Real-time visibility** — Squad Chat shows exactly what agents are doing each iteration
- **Full audit trail** — Git history + telemetry + time tracking = complete execution record

## How VK Supports This Pattern

Veritas Kanban provides native infrastructure for every phase of autonomous development:

| Phase                    | VK Feature                   | What It Does                                                   |
| ------------------------ | ---------------------------- | -------------------------------------------------------------- |
| **Requirements**         | Task Templates               | Define PRD-style templates with user stories as subtasks       |
| **Story Breakdown**      | Subtasks & Dependencies      | Break PRDs into implementable stories with acceptance criteria |
| **Autonomous Execution** | Sub-agent orchestration      | `sessions_spawn` for fresh-context iterations per story        |
| **Quality Gates**        | Enforcement Gates            | reviewGate (4×10 scoring), closingComments, autoTelemetry      |
| **Real-Time Monitoring** | Squad Chat                   | Live narrative of agent progress, step-by-step                 |
| **Memory Persistence**   | Git Workflow + Time Tracking | Worktree isolation, automatic commits, full time accounting    |
| **Success Tracking**     | Telemetry & Analytics        | Run success rates, token usage, duration metrics per story     |
| **Error Learning**       | Error Learning Service       | Record failures, similarity search for recurring issues        |

---

## Setup (For Humans)

### Prerequisites

Before setting up PRD-driven autonomous development:

1. **VK server running** — `http://localhost:3001` (or your configured port)
2. **API access** — API key configured (server-side `VERITAS_API_KEYS` with an appropriately scoped entry, client-side `VK_API_KEY`)
3. **Git repository** — Your project is a git repository
4. **Quality checks** — You have automated checks (tests, linters, typecheck)
5. **OpenClaw integration** (optional) — For `sessions_spawn` sub-agent orchestration

### Step 1: Create a PRD Task Template

Use the API below to save a template with reusable story subtasks. In the web app, **Templates → New Template** lets you save task defaults in the **Feature** category, but you must add the stories to the created task separately. Configure [workspace enforcement](#1-check-workspace-enforcement) independently.

```bash
curl -fsS -X POST "${VK_API_URL}/api/templates" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: ${VK_API_KEY}" \
  -d '{
    "name": "Feature Development PRD",
    "category": "feature",
    "taskDefaults": {
      "type": "code",
      "priority": "medium",
      "descriptionTemplate": "{{goal_description}}"
    },
    "subtaskTemplates": [
      {"title": "US-001: {{story_1}}", "order": 0},
      {"title": "US-002: {{story_2}}", "order": 1},
      {"title": "US-003: {{story_3}}", "order": 2}
    ]
  }'
```

### Step 2: Create Progress File Location

Create a workspace directory for progress tracking:

```bash
mkdir -p .veritas-kanban
touch .veritas-kanban/progress.md
```

This file will be shared across all iterations for compound learning.

### Step 3: Configure Agent Prompt

Create an agent prompt file (or store in your orchestration system):

```markdown
# Agent Prompt: PRD-Driven Autonomous Development

Integration mode: external self-reporting board worker, no provider attempt.
Follow the external HTTP workflow once per task. Use manual timers and run events only when their automatic settings are off. Do not run the CLI lifecycle in parallel.

TASK: {{task.id}} — {{task.title}}

PRD:
{{task.description}}

USER STORIES (implement in order):
{{task.subtasks}}

PROGRESS FILE: .veritas-kanban/progress.md

INSTRUCTIONS:

1. Read progress file (previous iterations' learnings)
2. Pick next incomplete user story from subtasks
3. Implement story with tests
4. Run quality checks: typecheck, lint, unit tests
5. If checks fail, fix and retry (max 2 attempts)
6. If checks pass and commits are authorized, commit: "feat(story-id): description"
7. Append to progress file: what you did, what you learned
8. Mark subtask complete via API
9. Post to Squad Chat at each major step
10. Repeat until all stories done

QUALITY CHECKS (the code review gate requires four 10/10 scores):

- Code: Well-structured, idiomatic, no duplication
- Docs: Inline comments, README updates
- Safety: Input validation, error handling, no secrets
- Testing: Unit tests, edge cases covered

VK_API_URL: http://localhost:3001
SQUAD_CHAT_ENDPOINT: POST /api/chat/squad

When all subtasks are complete, satisfy the review and closing comment requirements. Stop the timer, PATCH /api/tasks/{{task.id}} with {"status":"done"}, verify the task and report completion once.
```

### Step 4: Test the Workflow

Create a fresh task from the template in the UI or use these requests. Keep the returned `data.id` as `TASK_ID`. Use the server-generated subtask IDs when updating stories.

```http
POST http://localhost:3001/api/tasks
{"title":"Feature: Test PRD Workflow","type":"code","description":"Verify PRD-driven autonomous development setup"}

POST http://localhost:3001/api/tasks/{TASK_ID}/subtasks
{"title":"US-001: Create hello-world function"}

POST http://localhost:3001/api/tasks/{TASK_ID}/subtasks
{"title":"US-002: Add unit tests"}

POST http://localhost:3001/api/tasks/{TASK_ID}/subtasks
{"title":"US-003: Update documentation"}
```

Assign the task to one external worker. Monitor the Activity page or Squad Chat.

---

## Execution Workflow (For AI Agents)

> 🤖 **AI Agents:** This section contains the step-by-step procedure for executing PRD-driven autonomous development.

### Agent Execution Loop

Integration mode: external self-reporting board worker. Follow this loop once for the entire PRD. Managed workers use the [managed handoff](../../prompt-registry/worker-handoff.md#managed-worker) instead.

#### Pre-Execution Setup

1. **Fetch task details:**

   ```http
   GET http://localhost:3001/api/tasks/{TASK_ID}
   ```

2. **Verify it's a PRD task:**
   - Check: `task.subtasks.length > 0`
   - Verify there is no active attempt or running timer and the task is ready to start.
   - Read `GET /api/settings/features` if authorized, or confirm the workspace enforcement settings with the operator. Check `data.enforcement.reviewGate` and `data.enforcement.closingComments`.

3. **Announce start to Squad Chat:**

   ```http
   POST http://localhost:3001/api/chat/squad
   {
     "agent": "YOUR_AGENT_NAME",
     "message": "Starting {{task.title}} — {{task.subtasks.length}} stories",
     "model": "YOUR_MODEL_NAME",
     "tags": ["prd-driven", "autonomous"]
   }
   ```

4. **Start board work and time tracking:**

   ```http
   PATCH http://localhost:3001/api/tasks/{TASK_ID}
   {"status":"in-progress"}

   POST http://localhost:3001/api/tasks/{TASK_ID}/time/start
   ```

5. **Emit telemetry start:**
   ```http
   POST http://localhost:3001/api/telemetry/events
   {
     "type": "run.started",
     "taskId": "{TASK_ID}",
     "agent": "YOUR_AGENT_NAME"
   }
   ```

#### Iteration Loop (For Each Story)

**Step 1: Read progress file**

```bash
# Check if progress file exists
if [ -f .veritas-kanban/progress.md ]; then
  PROGRESS=$(cat .veritas-kanban/progress.md)
fi
```

Parse previous learnings to inform current implementation.

**Step 2: Find next incomplete story**

```bash
TASK=$(curl -fsS -H "X-API-Key: ${VK_API_KEY}" "${VK_API_URL}/api/tasks/${TASK_ID}") || exit 1
STORY=$(jq -c 'first(.data.subtasks[] | select(.completed == false))' <<< "$TASK")
CURRENT_STORY_ID=$(jq -r '.id' <<< "$STORY")
CURRENT_STORY_TITLE=$(jq -r '.title' <<< "$STORY")
```

If no incomplete stories remain, proceed to **Completion** section.

**Step 3: Announce story start**

```http
POST http://localhost:3001/api/chat/squad
{
  "agent": "YOUR_AGENT_NAME",
  "message": "{{CURRENT_STORY_TITLE}}: Implementing...",
  "model": "YOUR_MODEL_NAME",
  "tags": ["prd-driven"]
}
```

**Step 4: Implement the story**

Write code to satisfy the story's requirements. Consider:

- Acceptance criteria from the story description
- Patterns and learnings from progress file
- Code quality gates (structure, idioms, no duplication)

**Step 5: Write tests**

Create unit tests covering:

- Happy path (success case)
- Edge cases
- Error handling
- Minimum 80% coverage (configurable)

**Step 6: Run quality checks**

Use the checks selected for the assigned repository. For example, when focused verification is authorized for this workspace, set `PACKAGE`, `CHANGED_FILE` and `FOCUSED_TEST` to the affected package and paths.

```bash
pnpm --filter "$PACKAGE" typecheck
EXIT_CODE_TYPECHECK=$?
pnpm exec eslint "$CHANGED_FILE"
EXIT_CODE_LINT=$?
pnpm --filter "$PACKAGE" exec vitest run "$FOCUSED_TEST"
EXIT_CODE_TEST=$?
```

**If any check fails:**

```http
# Announce failure
POST http://localhost:3001/api/chat/squad
{
  "agent": "YOUR_AGENT_NAME",
  "message": "{{CURRENT_STORY_TITLE}}: Quality check failed (typecheck: {{EXIT_CODE_TYPECHECK}}, lint: {{EXIT_CODE_LINT}}, test: {{EXIT_CODE_TEST}}) — fixing...",
  "model": "YOUR_MODEL_NAME",
  "tags": ["prd-driven", "retry"]
}

# Fix issues and retry (max 2 attempts)
# If 2 failures, escalate:
PATCH http://localhost:3001/api/tasks/{TASK_ID}
{
  "status": "blocked",
  "blockedReason": {"category":"technical-snag","note":"Quality checks failing after 2 attempts — human review needed"}
}

POST http://localhost:3001/api/tasks/{TASK_ID}/comments
{
  "text": "Story {{CURRENT_STORY_TITLE}} blocked: quality checks failing. Errors:\n\n{{ERROR_DETAILS}}",
  "author": "YOUR_AGENT_NAME"
}

```

Exit the loop and follow [error handling](#error-handling).

**Step 7: Commit changes when authorized**

```bash
git add -- "$CHANGED_FILE"
git commit -m "feat({{CURRENT_STORY_ID}}): {{CURRENT_STORY_TITLE}}"
COMMIT_HASH=$(git rev-parse --short HEAD)

```

```http
# Announce commit
POST http://localhost:3001/api/chat/squad
{
  "agent": "YOUR_AGENT_NAME",
  "message": "{{CURRENT_STORY_TITLE}}: Tests passing — committed ({{COMMIT_HASH}})",
  "model": "YOUR_MODEL_NAME",
  "tags": ["prd-driven", "commit"]
}
```

**Step 8: Update progress file**

```bash
cat >> .veritas-kanban/progress.md << EOF

## Iteration {{ITERATION_NUM}}: {{CURRENT_STORY_ID}} ({{CURRENT_STORY_TITLE}})
**Started:** $(date -u +"%Y-%m-%d %H:%M")
**Duration:** {{ELAPSED_TIME}}
**Commit:** {{COMMIT_HASH}}

**What I did:**
- {{IMPLEMENTATION_SUMMARY}}

**What I learned:**
- {{KEY_LEARNINGS}}

**Status:** ✅ Complete

---

EOF
```

**Step 9: Mark subtask complete**

```http
PATCH http://localhost:3001/api/tasks/{TASK_ID}/subtasks/{CURRENT_STORY_ID}
{"completed":true}

# Announce completion
POST http://localhost:3001/api/chat/squad
{
  "agent": "YOUR_AGENT_NAME",
  "message": "{{CURRENT_STORY_TITLE}}: Complete — marked as done",
  "model": "YOUR_MODEL_NAME",
  "tags": ["prd-driven", "complete"]
}
```

**Step 10: Repeat**

Loop back to **Step 2** to find the next incomplete story.

#### Completion Phase

When all subtasks are complete:

**Step 1: Record the actual review**

Use the authorized reviewer's results. For code tasks with `reviewGate` enabled, completion requires four scores of 10. If the reviewer requests changes, address them and request another review. The example assumes approval and an empty review comment list.

```http
PATCH http://localhost:3001/api/tasks/{TASK_ID}
{
  "review": {"decision":"approved","summary":"All stories verified."},
  "reviewScores": [10, 10, 10, 10],
  "reviewComments": [
    {
      "id": "review_fixture_1",
      "file": "README.md",
      "line": 1,
      "content": "Delivered the hello-world function, tests and usage documentation.",
      "created": "2026-10-23T12:00:00Z"
    }
  ]
}
```

`closingComments` requires at least one `reviewComments` entry with `content` of 20 or more characters. Replace the sample metadata with actual review details. A PATCH replaces the array, so preserve existing entries and append the new one. Send the latest task ETag in `If-Match` and refresh on a conflict.

**Scoring guidelines:**

- **Code:** Well-structured, idiomatic, no duplication
- **Docs:** Inline comments, README updates, clear explanations
- **Safety:** Input validation, error handling, no hardcoded secrets
- **Testing:** Unit tests, edge cases, ≥80% coverage

**Step 2: Share a summary in the task discussion (optional)**

Discussion comments are separate from the review comments checked by the gate.

```http
POST http://localhost:3001/api/tasks/{TASK_ID}/comments
{
  "text": "Completed {{task.title}}:\n{{STORY_SUMMARY_LIST}}\n\nAll tests passing, security review clean.",
  "author": "YOUR_AGENT_NAME"
}
```

**Step 3: Finalize progress file**

```bash
cat >> .veritas-kanban/progress.md << EOF

## Summary
**Total duration:** {{TOTAL_ELAPSED}}
**Stories completed:** {{COMPLETED_COUNT}}/{{TOTAL_COUNT}}
**Commits:** {{COMMIT_COUNT}}
**Quality gates:** All passed
**Final review score:** Code {{CODE_SCORE}}, Docs {{DOCS_SCORE}}, Safety {{SAFETY_SCORE}}, Testing {{TESTING_SCORE}}
EOF
```

**Step 4: Stop time tracking**

```http
POST http://localhost:3001/api/tasks/{TASK_ID}/time/stop
```

**Step 5: Mark the board task complete and verify it**

```http
PATCH http://localhost:3001/api/tasks/{TASK_ID}
{"status":"done"}

GET http://localhost:3001/api/tasks/{TASK_ID}
```

Confirm `data.status` is `done` and all `data.subtasks` have `completed: true`. If the transition fails, resolve the reported gate or escalate. Do not report success early.

**Step 6: Report completion once**

Report token usage only when known. Omit `cost` if pricing is unavailable.

```http
POST http://localhost:3001/api/telemetry/events
{
  "type": "run.completed",
  "taskId": "{TASK_ID}",
  "agent": "YOUR_AGENT_NAME",
  "durationMs": {{DURATION_MS}},
  "success": true
}

# Report token usage
POST http://localhost:3001/api/telemetry/events
{
  "type": "run.tokens",
  "taskId": "{TASK_ID}",
  "agent": "YOUR_AGENT_NAME",
  "model": "YOUR_MODEL_NAME",
  "inputTokens": {{INPUT_TOKENS}},
  "outputTokens": {{OUTPUT_TOKENS}},
  "cacheTokens": {{CACHE_TOKENS}},
  "cost": {{COST_USD}}
}
```

Read `GET /api/telemetry/events/task/{TASK_ID}` and confirm one `run.started` and one `run.completed` for this run. If a write timed out, reconcile the task and event history before taking further action.

**Step 7: Announce completion**

```http
POST http://localhost:3001/api/chat/squad
{
  "agent": "YOUR_AGENT_NAME",
  "message": "{{task.title}}: Complete — {{COMPLETED_COUNT}} stories, {{COMMIT_COUNT}} commits, {{TOTAL_ELAPSED}}",
  "model": "YOUR_MODEL_NAME",
  "tags": ["prd-driven", "complete"]
}
```

#### Error Handling

When ending a blocked or failed run, stop any manually started timer and report a single `run.completed` with `success: false` and a concise error. Keep the board task blocked while waiting for help.

**On API errors:**

```http
# Log error details
POST http://localhost:3001/api/errors/submit
{
  "taskId": "{TASK_ID}",
  "errorType": "api",
  "errorMessage": "Request failed at {{API_ENDPOINT}}",
  "attemptDescription": "{{ATTEMPTED_FIX}}"
}

# Notify via Squad Chat
POST http://localhost:3001/api/chat/squad
{
  "agent": "YOUR_AGENT_NAME",
  "message": "ERROR: API call failed ({{API_ENDPOINT}}) — {{ERROR_MESSAGE}}",
  "model": "YOUR_MODEL_NAME",
  "tags": ["prd-driven", "error"]
}
```

**On quality check failures (after 2 attempts):**

Block task and escalate to human (see Step 6 retry logic above).

**On git conflicts:**

```http
PATCH http://localhost:3001/api/tasks/{TASK_ID}
{
  "status": "blocked",
  "blockedReason": {"category":"technical-snag","note":"Git merge conflict — human resolution needed"}
}
```

---

## Example: Building an OAuth2 Feature

### Human Setup

**Step 1: Create PRD task**

Create `Feature: OAuth2 Social Login` with the goal of signing in through Google, GitHub or Microsoft. Use the [task and subtask requests](#step-4-test-the-workflow) for these six stories.

1. Google OAuth provider setup
2. GitHub OAuth provider setup
3. Microsoft OAuth provider setup
4. Unified OAuth callback handler
5. User account linking logic
6. OAuth settings UI

**Step 2: Assign one external worker**

Give the worker the returned task ID (shown as `OAUTH-042` below) and the external HTTP prompt. Do not start a managed provider for the same work.

**Step 3: Monitor progress**

- Watch Squad Chat for real-time updates
- Check Activity page for status changes
- Review commits in task detail panel

**Step 4: Review and merge**

When the worker submits the changes for review, inspect the diff and commits before the worker marks the task done. Record the actual scores and review comments on the task. If the review gate applies, request revisions until all four scores meet the gate. Only then should the worker complete the task. Merge through your repository’s normal review process.

### Agent Execution

Agent receives task `OAUTH-042` and follows the execution workflow:

**Iteration 1: Google OAuth setup**

- Read progress file (empty on first run)
- Implement Google OAuth config
- Write tests
- Run quality checks (pass)
- Commit: `feat(US-001): Google OAuth provider setup`
- Update progress file with learnings
- Mark US-001 complete
- **Duration:** 8m 32s

**Iteration 2: GitHub OAuth setup**

- Read progress file (learns about HTTPS redirect URIs from iteration 1)
- Implement GitHub OAuth config
- Reuse redirect handler pattern from US-001
- Write tests
- Run quality checks (pass)
- Commit: `feat(US-002): GitHub OAuth provider setup`
- Update progress file
- Mark US-002 complete
- **Duration:** 6m 18s

**Iterations 3-6:** (Microsoft OAuth, callback handler, account linking, settings UI)

**Completion:**

- All 6 stories complete
- Record actual review scores and any required review comment
- Add closing comment
- Stop the timer, mark the task complete and verify readback
- Report completion and observed token usage (156k tokens, 43m duration)

### Expected Result

```
Feature: OAuth2 Social Login (6 stories)
├─ 6 commits (one per story)
├─ 27 files changed
├─ 43 minutes total duration
├─ 156k tokens consumed
├─ 100% test coverage
└─ Zero security issues
```

---

## Configuration Tips

### 1. Check Workspace Enforcement

The operator can inspect `GET /api/settings/features`. The settings belong under `enforcement` in the feature settings, outside the task and template. This external HTTP example assumes the following values.

```json
{
  "enforcement": {
    "reviewGate": true,
    "closingComments": true,
    "autoTelemetry": false,
    "autoTimeTracking": false
  }
}
```

With `autoTelemetry` enabled, the board transitions to `in-progress` and `done` already generate start and completion events. Omit those manual events. With `autoTimeTracking` enabled, omit the timer calls. A managed run always leaves the lifecycle to its adapter.

### 2. Structure PRDs with Clear Acceptance Criteria

Every story should have measurable acceptance criteria:

```markdown
## User Story: US-001

**Title:** Google OAuth provider setup

**Acceptance Criteria:**

- OAuth2 config created with client ID/secret from environment
- Redirect URI handler implemented at `/auth/google/callback`
- Token exchange logic with error handling for invalid codes
- Unit tests covering success and failure cases
- README updated with Google OAuth setup instructions
```

### 3. Use Progress Files for Compound Learning

The progress file is the agent's memory across iterations:

**What to capture:**

- Implementation decisions and rationale
- Technical gotchas or edge cases discovered
- Patterns that worked well
- Things to avoid in future stories

**Example entry:**

```markdown
## Iteration 1: US-001 (Google OAuth setup)

**What I learned:**

- Google requires HTTPS redirect URIs in production (localhost OK in dev)
- Token expiry is 1 hour — need refresh token logic for long sessions
- State parameter is critical for CSRF protection — never skip it
- Scopes: `email` and `profile` are sufficient for basic login
```

Later stories can reference these learnings.

### 4. Tune Agent Prompts for Deterministic Quality

Make quality checks explicit and deterministic:

```markdown
Integration mode: external board worker.
Follow repository instructions and the assigned verification gates before committing.
Check types and lint for the changed packages. Run the focused regression tests authorized for this task.
If a check fails, read the output, fix the issue and rerun affected checks.
Escalate two sequential failures on the same story. Do not commit with failing checks.
```

### 5. Check Run Telemetry

Use the task ID to inspect run events and the project to compare success rates. The run metrics response includes `successRate`.

```http
GET /api/telemetry/events?taskId={TASK_ID}&type=run.started,run.completed
GET /api/telemetry/events?taskId={TASK_ID}&type=run.tokens
GET /api/metrics/runs?project={PROJECT}&period=7d
```

### 6. Configure Retry and Escalation Policies

Set clear thresholds for when agent should retry vs. escalate:

**Retry scenarios:**

- Quality checks fail (max 2 attempts per story)
- API rate limit hit (exponential backoff)
- Transient test failures (flaky tests)

**Escalation scenarios:**

- 2 consecutive quality check failures on same story
- Git merge conflicts
- API authentication errors
- Ambiguous requirements in story

### 7. Set Up Squad Chat Monitoring

Squad Chat provides real-time visibility — ensure it's configured:

```bash
# Test Squad Chat posting
curl -fsS -X POST "${VK_API_URL}/api/chat/squad" \
  -H "Content-Type: application/json" \
  -H "X-API-Key: ${VK_API_KEY}" \
  -d '{
    "agent": "test-agent",
    "message": "Squad Chat test",
    "model": "test",
    "tags": ["test"]
  }'
```

If successful, your VK instance supports Squad Chat monitoring.

---

## When to Use

### ✅ Use PRD-Driven Autonomous Development When:

- **Requirements are clear** — Well-defined user stories with measurable acceptance criteria
- **Stories are independent** — Each story can be implemented without complex dependencies on others
- **Quality is measurable** — You have deterministic quality checks (tests, linters, typecheck)
- **Iterations are small** — Each story is ≤30 minutes of work
- **Memory needs are low** — Context carries via git history + progress files, not multi-turn chat
- **You want reproducibility** — Same PRD + same instructions should produce consistent results
- **Parallel execution is possible** — Multiple agents can work on different features simultaneously

### ❌ Don't Use When:

- **Requirements are vague** — "Make it better" or "Add some features" without specifics
- **Stories are tightly coupled** — Story 3 can't start until Story 2's implementation details are known
- **Quality is subjective** — No automated checks; human judgment required for every decision
- **Iterations are long** — Stories require hours of work with many back-and-forth design decisions
- **High context needs** — Agent must remember nuanced architectural decisions across many turns
- **Rapid exploration** — You're prototyping and pivoting frequently on requirements
- **High-risk changes** — Database migrations, authentication changes, or anything that could cause data loss

### When NOT to Use (Detailed)

**Exploratory development:**

If you're not sure what you want, or you're rapidly iterating on a prototype, use interactive chat-based development instead. PRD-driven autonomous development assumes you know the destination—it's optimized for execution, not exploration.

**Complex architectural decisions:**

Stories that require weighing multiple design tradeoffs (e.g., "Design the data model for multi-tenancy") benefit from interactive conversation, not autonomous iteration. Use PRD-driven development _after_ architecture is settled.

**High-risk changes:**

Database migrations, authentication changes, or anything that could cause data loss should have human oversight at every step. Don't run these autonomously.

**Research tasks:**

If the task is "Research the best approach to X," that's not a PRD—that's an exploratory task. Use research-type tasks with interactive agents instead.

---

## Comparison to Interactive Development

| Dimension           | PRD-Driven Autonomous                        | Interactive Chat-Based                           |
| ------------------- | -------------------------------------------- | ------------------------------------------------ |
| **Context**         | Fresh per iteration                          | Continuous conversation                          |
| **Memory**          | Git + progress files                         | LLM context window                               |
| **Speed**           | Parallel/batch-able                          | Sequential, human-paced                          |
| **Oversight**       | Quality gates only                           | Human in the loop constantly                     |
| **Best for**        | Known requirements, repetitive patterns      | Exploration, complex decisions                   |
| **Failure mode**    | Predictable (quality gate rejects)           | Unpredictable (context drift, hallucination)     |
| **Token usage**     | High (fresh context per iteration)           | Moderate (continuous context)                    |
| **Scalability**     | High (multiple agents on different features) | Low (one human can only guide one agent at once) |
| **Audit trail**     | Complete (git + telemetry + time tracking)   | Incomplete (chat logs only)                      |
| **Reproducibility** | High (same PRD → same result)                | Low (different conversation → different result)  |

### Hybrid Approach (Recommended)

Use interactive development to design and build the first iteration, then use PRD-driven autonomous development to replicate the pattern across multiple similar features.

**Example workflow:**

1. **Iteration 1 (interactive):** Build OAuth2 for Google
   - Human guides architectural decisions
   - Agent asks clarifying questions
   - Human reviews each commit
   - Establish patterns and conventions

2. **Capture the pattern:** Document the approach in a PRD template
   - What worked well (design decisions)
   - What to avoid (gotchas discovered)
   - Code patterns to follow
   - Quality thresholds

3. **Iterations 2+ (autonomous):** Add GitHub, Microsoft, Twitter OAuth
   - Agent follows established patterns
   - Quality gates enforce consistency
   - Human reviews only at completion
   - Parallelizable (multiple agents on different providers)

**Result:** 4x faster delivery, consistent quality, human oversight where it matters.

---

## Troubleshooting

### Agent Not Marking Subtasks Complete

**Symptom:** Agent completes story but doesn't mark subtask as complete.

**Check:**

1. API endpoint format: `PATCH /api/tasks/{TASK_ID}/subtasks/{SUBTASK_ID}`
2. Subtask ID is correct (check `GET /api/tasks/{TASK_ID}` response)
3. Authorization header is present

**Fix:** Ensure agent has correct subtask ID from task fetch.

### Quality Checks Failing Repeatedly

**Symptom:** Agent retries same story 3+ times with same errors.

**Check:**

1. Error messages from quality checks
2. Whether agent is reading error output
3. Whether fixes are addressing root cause

**Fix:** Improve agent prompt to parse error messages and make targeted fixes.

### Progress File Not Growing

**Symptom:** Progress file exists but has no entries after multiple iterations.

**Check:**

1. File path: `.veritas-kanban/progress.md`
2. File permissions (agent can write)
3. Agent prompt includes progress file update step

**Fix:** Verify agent has write access and is executing Step 8 (update progress file).

### Squad Chat Silent

**Symptom:** Agent working but no Squad Chat messages.

**Check:**

1. Squad Chat endpoint: `POST http://localhost:3001/api/chat/squad`
2. Authorization header
3. Required fields: `agent` and `message`. The `model` and `tags` fields are optional.

**Fix:** Test Squad Chat endpoint manually, verify agent is posting at each major step.

### Telemetry Missing

**Symptom:** No telemetry events recorded for agent runs.

**Check:**

1. `run.started` event sent at beginning
2. `run.completed` event sent at end
3. `run.tokens` event sent when token counts are available

**Fix:** Identify which component owns each event and inspect the task event history before retrying. A managed worker must never duplicate adapter telemetry.

---

## API Reference Summary

Quick reference for agents executing PRD-driven workflows:

| Endpoint                               | Method | Purpose                                     |
| -------------------------------------- | ------ | ------------------------------------------- |
| `/api/tasks/{id}`                      | GET    | Fetch task details and subtasks             |
| `/api/tasks/{id}/subtasks/{subtaskId}` | PATCH  | Mark subtask complete                       |
| `/api/tasks/{id}/time/start`           | POST   | Start time tracking                         |
| `/api/tasks/{id}/time/stop`            | POST   | Stop time tracking                          |
| `/api/tasks/{id}`                      | PATCH  | Save review, scores and review comments     |
| `/api/tasks/{id}/comments`             | POST   | Add discussion comment                      |
| `/api/tasks/{id}`                      | PATCH  | Set status and any structured blockedReason |
| `/api/chat/squad`                      | POST   | Post to Squad Chat                          |
| `/api/telemetry/events`                | POST   | Emit telemetry events                       |
| `/api/telemetry/events/task/{id}`      | GET    | Check task event history                    |
| `/api/errors/submit`                   | POST   | Record error for learning                   |

See the [API reference](../API-REFERENCE.md) for additional endpoints.

---

_Last updated: 2026-02-12 · [Back to Features](../FEATURES.md)_
