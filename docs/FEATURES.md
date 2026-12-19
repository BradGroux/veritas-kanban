# Features

Complete feature reference for Veritas Kanban, including the v6 release surfaces. Every feature, every API endpoint, every configuration option.

For a quick overview, see the [README](../README.md#what-makes-vk-different).
For the maintained screenshots, GIFs and their exact build identity, see the
[v6 Visual Tour](V6-VISUAL-TOUR.md). For troubleshooting, see
[TROUBLESHOOTING.md](TROUBLESHOOTING.md).

---

## 6.3.0 Optional Integrations

[ChatGPT identity sign-in](guides/SIGN_IN_WITH_CHATGPT.md) links an existing user and follows current workspace membership. [OrcaRouter](guides/ORCAROUTER.md) is an opt-in profile for the pinned existing CLI, with managed launch controls and a server-side credential reference. Both are disabled by default; real gateway compatibility remains unverified. Full audit, upgrade and activation details are in [the 6.3.0 notes](releases/v6.3.0.md).

## Table of Contents

### Core

- [Board & Task Management](#board--task-management)
- [Subtasks & Dependencies](#subtasks--dependencies)
- [Sprint Management](#sprint-management)
- [Task Templates](#task-templates)

### Development

- [Code Workflow](#code-workflow)
- [GitHub Issues Sync](#github-issues-sync)
- [External Tracker Introspection](#external-tracker-introspection)

### AI Agents

- [Agent Integration](#agent-integration)
- [Run-scoped Tools](#run-scoped-tools-v6)
- [Team Roster & Capability Routing](#team-roster--capability-routing)
- [OpenAI Codex Integration](#openai-codex-integration-v6)
- [Claude Code Integration](#claude-code-integration-v6)
- [Veritas Cutover & Hermes Support](AGENT-PROVIDERS.md)
- [Multi-Agent System](#multi-agent-system)
- [Squad Chat](#squad-chat)
- [Agent Registry & Dashboard](#agent-registry--dashboard)
- [PRD-Driven Development](#prd-driven-autonomous-development)
- [Task↔Agent State Sync](#taskagent-state-sync)
- [Reflection-to-Memory Promotion](#reflection-to-memory-promotion)

### Workflow Engine

- [YAML Pipelines](#workflow-engine)
- [Step Types](#step-types)
- [Run State & Monitoring](#run-state-management)
- [Tool Policies & Session Isolation](#tool-policies)

### Automation & Monitoring

- [Enforcement Gates](#enforcement-gates)
- [Broadcast Notifications](#broadcast-notifications)
- [Task Deliverables](#task-deliverables)
- [Recurring Work Scheduler](#recurring-work-scheduler)
- [Queue Intake Monitors](#queue-intake-monitors)
- [Efficient Polling](#efficient-polling)
- [Approval Delegation](#approval-delegation)
- [Lifecycle Hooks](#task-lifecycle-hooks)
- [Activity Feed](#activity-feed)
- [Daily Standup](#daily-standup)

### Dashboard & Analytics

- [Dashboard Widgets](#dashboard--analytics)
- [Telemetry & Metrics](#telemetry--metrics)

### Integration

- [CLI](#cli)
- [MCP Server](#mcp-server)
- [REST API](#api)
- [Notifications](#notifications)
- [Reverse Proxy](#reverse-proxy-ready)

### Platform

- [Security](#security)
- [Performance](#performance)
- [Storage & Architecture](#storage--architecture)
- [Settings & Customization](#settings--customization)
- [Infrastructure & DevOps](#infrastructure--devops)
- [Testing](#testing)
- [Accessibility](#accessibility)
- [v6 Visual Tour](V6-VISUAL-TOUR.md)

---

## Board & Task Management

The Kanban board is the central interface — a drag-and-drop workspace that reflects your project's state in real time.

![6.4.0 board to task-workspace tour](assets/v6.4.0/board-to-workspace.gif)

| Settings navigation                                      | Board overview                                   |
| -------------------------------------------------------- | ------------------------------------------------ |
| ![6.4.0 settings](assets/v6.4.0/settings-navigation.png) | ![6.4.0 board](assets/v6.4.0/board-overview.png) |

| Workbench panel                                       | Mobile/PWA board                                      |
| ----------------------------------------------------- | ----------------------------------------------------- |
| ![6.4.0 Workbench](assets/v6.4.0/workbench-panel.png) | ![6.4.0 mobile board](assets/v6.4.0/mobile-board.png) |

- **Kanban columns** — Four default columns for compatibility: To Do, In Progress, Blocked, Done; board columns and the default create status can be customized in Settings -> Board & Display
- **Drag-and-drop** — Move tasks between configured columns with [@dnd-kit](https://dndkit.com/); reorder within columns; keyboard users press Space to pick up or drop, use spatial arrow-key movement across populated or empty columns, and press Escape to cancel; custom collision detection (pointerWithin + rectIntersection fallback) supports pointer and keyboard moves; tooltips are suppressed during drag; local state provides real-time column updates

- **Task CRUD** — Create, read, update, and delete tasks through the UI or API
- **Task autosave recovery** — Pending edits stay with their task when switching tasks, closing the workspace, or navigating away. Dismissal flushes pending writes; failed or conflicted drafts remain available when reopening that task during the current app session. Use Retry task save after a failed write, or the existing conflict controls after reviewing a newer server revision. Reloading the app or ending the authenticated session clears unsaved drafts.
- **Create task dialog** — Quick-create with title, type, priority, project, sprint, and description

  ![Task workspace](assets/v6.4.0/task-workspace.png)

- **Progressive task workspace** — A quick drawer and full-width expanded presentation share Overview, Plan, Run, Results, and History navigation without losing the selected section, attempt, event, edits, scroll position, or board focus

  ![Task workspace details](assets/v6.4.0/task-workspace.png)

- **Task types** — Configurable type system with icons and color-coded card borders (code, research, content, automation, and custom types)
- **Priority levels** — Low, medium, and high with visual indicators on cards
- **Markdown storage** — Tasks stored as human-readable `.md` files with YAML frontmatter
- **Appearance** — Choose Follow System, Light, or Dark in Settings → General → Appearance. System responds to OS/browser changes while open; explicit preferences and the default dark appearance are preserved across relaunches. The toolbar toggle selects an explicit override. Preferences stay local to the browser or desktop profile; the initial page script applies the choice before rendering
- **Filter bar** — Search tasks by text, filter by project and task type; filters persist in URL query params. On narrow screens, search and the active-filter count stay visible while **Filters and views** opens the secondary filters and saved views. Changes apply immediately; **Done** or Escape closes the controls and returns focus to the opener
- **Desktop shell controls** — Native-app-style toolbar with workspace selection, health state, a left-sidebar control, a Board-only right-sidebar control, and visually distinct Board Chat and Squad Chat actions; auxiliary rails and Workbench collapse when the native window crosses into compact width
- **Primary page shell** — Activity, Backlog, Archive, Templates, Workflows, Operations Digest, Evidence Timeline, Time Breakdowns, Drift Monitor, Decision Audit Trail, Scoring, and Policies share one macOS route header with an icon-only Back action, one focused page heading, tokenized subtitle/status/action slots, and a common content baseline; dense data routes use the documented full-width `wide` variant while action groups move to a predictable second row below 1280px
- **Native version identity** — The macOS application menu opens an offline About panel and copies a redacted support string from the same authoritative Electron version, embedded release commit, release channel, OS, and architecture record exposed by the desktop bridge
- **Mobile shell controls** — Compact navigation uses bounded labels and full accessible names; Board Chat stays fixed above the bottom navigation and device safe area
- **Resizable Workbench** — Board Chat and Squad Chat open in one bounded right-side dock, preserve the active conversation when switching channels, and clamp their width to keep the application shell recoverable
- **Bulk operations** — Select multiple tasks to move, archive, or delete in batch; select-all toggle
- **Client-aware first setup** — Browsers secure the connected server without native readiness checks or promises of local storage creation. The desktop app retains its native setup paths. Existing server or desktop data requires review before password creation.
- **Keyboard shortcuts** — Navigate visible tasks in saved board order (j/k, arrows), focus and reveal the selected card, open (Enter), close (Esc), create (c), move to configured column (1-9), help (?)
- **Loading skeleton** — Shimmer placeholders while the board loads
- **Blocked column** — Dedicated column for blocked tasks with categorized reasons (waiting on feedback, technical snag, prerequisite, other)
- **Comments** — Add, edit, and delete comments on tasks with author attribution and relative timestamps
- **File attachments** — Upload files to tasks with MIME-type icons, file size display, and text extraction for documents
- **Task templates** — Create reusable templates with variable interpolation; apply templates to new or existing tasks (v1 format with migration from v0)
- **Blueprint preview** — Preview template output before applying
- **Markdown editor** — Rich markdown editing for task descriptions and comments with formatting toolbar, live preview, keyboard shortcuts (Ctrl+B/I/K), syntax highlighting, and dark mode support. Configurable via Settings → Tasks. Added in v3.2.
- **Markdown preview** — Live preview panel for task descriptions
- **Activity log** — Full history of task events (created, updated, status changed, agent started/completed, archived, etc.)
- **Archive sidebar** — Searchable archive with filters by project, sprint, and type; paginated (25 per page); one-click restore
- **Archive suggestion banner** — Prompts to archive completed sprint tasks

---

## Subtasks & Dependencies

Break down complex work and manage task ordering with bidirectional dependency graphs.

### Subtasks

- **Subtask creation** — Add subtasks inline with Enter-to-submit
- **Progress tracking** — Visual progress bar on task cards showing completion ratio (e.g., "3/5")
- **Toggle completion** — Check/uncheck subtasks with immediate save
- **Auto-complete** — Optional: automatically mark parent task as done when all subtasks complete
- **Delete subtasks** — Remove individual subtasks

### Task Dependencies

Added in v3.3.0.

- **Bidirectional dependency model** — Tasks can both depend_on other tasks and block other tasks
- **Cycle detection** — DFS algorithm traverses both directions to prevent circular dependency loops
- **Dependency graph API** — `GET /api/tasks/:id/dependencies` returns recursive tree with all upstream and downstream dependencies
- **DependenciesSection UI** — Add/remove dependencies for both directions (depends_on/blocks) with visual feedback
- **TaskCard dependency badges** — Shows count of dependencies and blocked tasks on each card
- **Zod validation** — Input validation on all dependency routes
- **Batch-loaded traversal** — Eliminated N+1 queries with efficient graph traversal
- **Full accessibility** — Keyboard navigation + ARIA labels throughout dependency UI
- **Block status detection** — Tasks with incomplete blockers show a blocked indicator on their card
- **Blocker status display** — See whether each blocker is done (green) or still pending (blocked icon)
- **Dependency removal** — Remove blockers individually from either direction

---

## Sprint Management

Organize work into time-boxed iterations.

### Board & UI

- **Sprint assignment** — Assign tasks to named sprints from the task detail panel
- **Sprint list management** — Create, rename, reorder, and archive sprints through the Manage settings tab
- **Sprint seed migration** — On first run, sprints are auto-discovered from existing task data
- **Reference counting** — See how many tasks are in each sprint
- **Archive suggestion** — Banner prompts to archive all "Done" tasks when a sprint is complete
- **Sprint filtering** — Filter the archive sidebar by sprint
- **Sprint labels** — Sprint names displayed on task cards

### CLI Commands

Added in v3.3.2.

| Command                 | Description                                |
| ----------------------- | ------------------------------------------ |
| `vk sprint list`        | List sprints (`--hidden` / `--json` flags) |
| `vk sprint create`      | Create a sprint with optional description  |
| `vk sprint update`      | Update label, description, or visibility   |
| `vk sprint delete`      | Delete a sprint (`--force` for non-empty)  |
| `vk sprint close`       | Archive completed tasks in a sprint        |
| `vk sprint suggestions` | Show sprints ready to archive              |

Task integration: `vk list -S <sprint>`, `vk create -S <sprint>`, `vk update -S <sprint>`

### MCP Tools

Added in v3.3.2.

| Tool                      | Description                         |
| ------------------------- | ----------------------------------- |
| `list_sprints`            | List all sprints                    |
| `get_sprint`              | Get a sprint by ID                  |
| `create_sprint`           | Create a new sprint                 |
| `update_sprint`           | Update sprint properties            |
| `delete_sprint`           | Delete a sprint                     |
| `can_delete_sprint`       | Check whether a sprint is deletable |
| `reorder_sprints`         | Reorder sprints                     |
| `close_sprint`            | Archive completed tasks in a sprint |
| `get_archive_suggestions` | Get sprints ready to archive        |

Sprint field also surfaced on `list_tasks`, `create_task`, and `update_task` MCP tools.

---

## Task Templates

Create reusable templates for consistent task creation. Added in v1.6.

### Templates Page (`/templates`)

- **Grid view** — All templates displayed in a responsive grid with category grouping
- **Search & filter** — Search templates by name, filter by category
- **Quick actions** — Edit, Preview, Delete, Create Task from any template card
- **Empty state** — Helpful onboarding when no templates exist

### Template Editor

- **Task defaults** — Configure default type, priority, project, agent, description template
- **Subtask templates** — Define subtasks with title and order that auto-create with new tasks
- **Blueprint support** — Multi-task workflows with dependencies between blueprint tasks
- **Validation** — Form validation with clear error messages

### Template Preview

- **Read-only view** — See all template configuration at a glance
- **One-click creation** — Create a new task from the template immediately

### API Endpoints

| Endpoint                         | Method | Description                  |
| -------------------------------- | ------ | ---------------------------- |
| `/api/templates`                 | GET    | List all templates           |
| `/api/templates`                 | POST   | Create new template          |
| `/api/templates/:id`             | GET    | Get template by ID           |
| `/api/templates/:id`             | PUT    | Update template              |
| `/api/templates/:id`             | DELETE | Delete template              |
| `/api/templates/:id/instantiate` | POST   | Create task(s) from template |

---

## Code Workflow

Integrated git workflow from branch creation to merge.

- **Transactional Git worktrees** — Persist a versioned allocation and ownership lease before creating an isolated task worktree
- **Exact remote bases** — Fetch and record the resolved base commit; offline fallback requires a reasoned stale-base acknowledgement
- **Worktree status** — See path, branch, exact base, remote freshness, lifecycle state, and cleanup hazards in the Git tab
- **Primary-checkout-safe integration** — Merge and push from a dedicated temporary integration worktree without switching or pulling the primary checkout
- **Preview-first cleanup** — Block active runs and require audited overrides for dirty, untracked, unpushed, unmerged, or externally held worktrees
- **Recoverable lifecycle state** — Keep partial create, rebase, push, and cleanup failures visible in `worktree-manifest/v1`
- **Git selection form** — Configure repository, branch name, and base branch when setting up a worktree
- **Diff viewer** — Unified diff view with file tree navigation, hunk-by-hunk display, and line numbers
- **File tree** — Collapsible file tree showing changed files with add/modify/delete indicators
- **Line-level review comments** — Click on diff lines to add inline review comments
- **Review panel** — Submit review decisions: Approve, Request Changes, or Reject — with summary text
- **Approval workflow** — Review state persisted on the task; visual status indicator
- **Merge flow** — One-click merge from the review panel after approval
- **Conflict resolution** — Visual conflict resolver with ours/theirs/manual resolution per file; abort or continue merge
- **GitHub PR creation** — Create pull requests directly from the task detail panel with title, body, and draft toggle
- **PR dialog** — Pre-populated from task title and description; opens the new PR in browser on success

---

## Agent Integration

First-class support for autonomous coding agents.

![Task workspace demo](assets/v6.4.0/task-workspace.png)

![Agent provider settings](assets/v6.4.0/agent-providers.png)

- **Agent orchestration** — Start, stop, and monitor AI agents on code tasks from the UI or API
- **Multi-agent support** — Ships with Codex CLI, Codex SDK, Codex app-server, Codex Cloud, Hermes Agent, Claude Code, a generic ACP stdio provider, Amp, Copilot, Gemini, Ollama Local, Ollama Cloud, LM Studio Local, and Veritas profiles; add completely custom agents via Settings → Agents
- **Agent CRUD management** — Full Add/Edit/Remove for agents in Settings → Agents; add agent form with name, type slug (auto-generated), command, and args; inline edit via pencil icon; remove via trash icon with confirmation (blocked for the default agent); `AgentType` accepts any string slug, not just built-in names
- **Agent request files** — Server writes structured requests to `.veritas-kanban/agent-requests/` for agent pickup
- **Provider-owned task-envelope transports** — OpenClaw, Codex CLI, Codex SDK, Codex app-server, Claude Code, ACP stdio, and Hermes each render the immutable task contract through an adapter-owned request with explicit commit policy, bounded attributed profile/checkpoint context, workspace baseline, verification gates, and completion evidence requirements
- **Provider-specific completion posture** — Veritas observes native OpenClaw terminal replies through the authenticated gateway. Codex CLI, Codex SDK, Codex app-server, Claude Code, and Hermes return terminal output through harness-supervised process or stream capture
- **Multiple attempts** — Retry tasks with different agents; full attempt history preserved with status (pending, running, complete, failed)
- **Attempt history viewer** — Browse past attempts with agent name, status, and log output
- **Time tracking** — Start/stop timer or add manual time entries per task; running timer display with live elapsed counter
- **Time entry management** — View, add, and delete individual time entries with duration parsing (e.g., "1h 30m")
- **Agent status indicator** — Header-level indicator showing global agent state (idle, working, sub-agent mode with count)
- **Running indicator on cards** — Animated spinner on task cards when an agent is actively working
- **Agent output stream** — Real-time agent output via WebSocket with auto-scroll and clear
- **Causal run-event journal** — OpenClaw, Codex CLI, Codex SDK, Codex app-server, Claude Code, ACP stdio, and Hermes map provider output into one bounded, redacted, append-only `run-event/v1` stream with per-attempt ordering, provider deduplication, REST cursor replay, gap-free WebSocket reconnect, and compatible legacy output projections
- **Provider-neutral progress watchdog** — A versioned, bounded evaluator detects identical tool, error, and assistant-tail repetition, short multi-step cycles, repeated failed edits, and sustained time or spend without durable progress from the shared run journal. Policy controls confidence escalation, progress signals, allowed repetition leases, and recovery posture. The restart-safe server coordinator journals attributed findings and action outcomes, rehydrates per-turn and per-run recovery use, uses verified provider-native steering, and stops the exact attempt for configured pause or cancel. Retry and fallback stay behind the governed recovery planner. Permission-gated APIs expose durable findings and actor-attributed acknowledge, continue, or cancel overrides
- **Governed oversized-output spill** — Tool, command, MCP, provider, and other oversized run payloads use one provider-neutral policy: the complete redacted body is stored behind an opaque workspace/run-scoped artifact ID while the event carries a bounded preview, integrity hash, retention state, and safe query hints. Text/JSON support byte, line, and bounded JSON-path queries; binary, invalid UTF-8, and compressed bodies quarantine by default
- **Dependency health and load shedding** — Provider/model calls, selected agent-host starts, MCP discovery and tools, outbound integrations, and storage operations report into durable restart-safe `dependency-circuit/v1` state. Failure-rate and slow-call thresholds open circuits; bounded half-open probes test recovery; route selection excludes unhealthy candidates; shared retry budgets prevent retry amplification; launch explain, run events, telemetry, completion evidence, and deep health expose redacted posture; and admin-only reset plus expiring allow/block overrides provide governed recovery controls
- **Provider-neutral runtime hooks** — Trusted in-process features can register bounded `runtime-hook/v1` pre-dispatch decisions and passive post-event observations with deterministic scope ordering, timeouts, reentrancy protection, dry-run, and causal evidence; arbitrary executable and HTTP handlers remain unsupported
- **Provider-native approval broker** — Provider requests pause on an exact action hash, persist a bounded workspace-scoped review record, and resume only after an authenticated compare-and-set approve/reject decision; expiry, interruption, cancellation, stale evidence, changed arguments, and duplicate decisions fail closed
- **Run-scoped tool control plane** — Versioned MCP definitions and discovery,
  immutable per-attempt catalogs, required and optional server posture,
  allow/deny/approval decisions, bounded supervised invocation, and native
  catalog injection for Codex app-server and Claude Code
- **Send message to agent** — Send text messages to running agents
- **Optional OpenClaw support** — Built-in integration with [OpenClaw](https://github.com/openclaw/openclaw) (formerly Clawdbot/Moltbot) via gateway URL when you want OpenClaw to execute or wake agents
- **HermesAgent operating support** — v4.3 documents HermesAgent/Hermes Gateway as the active control plane, with Veritas tracking task truth, QA evidence, and GitHub delivery state
- **OpenAI Codex support** — Local CLI attempts, SDK sessions, a pinned app-server v2 adapter, GitHub-native Codex Cloud delegation, workflow steps, review actions, Settings health checks, MCP setup, and fresh-install default routing
- **Claude Code support** — First-class v2.1.218 bare-mode process adapter with
  static sandbox-derived permissions, bounded JSONL event ingestion, session
  persistence, usage/cost telemetry, artifact discovery, deterministic health
  diagnostics, and fail-closed unsupported lifecycle controls
- **ACP provider support** — Any conforming stable ACP v1 stdio agent can run as
  an explicit provider with negotiated lifecycle capabilities, causal message,
  plan, and tool events, durable approval brokering, supervised cancellation,
  immutable launch evidence, and fail-closed run-scoped MCP injection
- **ACP server view** — `vk acp serve --stdio` exposes a task-bound,
  provider-neutral ACP v1 view over Veritas conversation lifecycle, causal
  replay, tool events, and durable approvals without creating a parallel
  session store; disconnect leaves the supervised run active
- **Buzz Agent ACP profile** — A disabled-by-default `buzz-agent` runtime uses
  the generic ACP provider, pins Buzz v0.4.24 compatibility evidence, exposes
  only its tested configuration and boot-authentication environment keys, and
  reports no persistent session loading or network MCP instead of inventing
  capabilities; selected run tools arrive only through the opaque
  system-owned `veritas-run` bridge
- **Buzz composed compatibility gate** — One credential-free command verifies
  pinned relay diagnostics, communication/replay, generic ACP, run-scoped MCP,
  persona/team import, workflow-trigger, secret-safety, and matrix evidence
  without treating optional live credentials as certification authority
- **GitHub Copilot CLI ACP profile** — A disabled-by-default `copilot` runtime
  uses the generic ACP provider with a system-owned stdio/public-preview
  baseline, exact v1.0.74 handshake evidence, bounded restrictive process
  policy, provider-managed authentication, and explicit source-provenance
  limitations
- **Local LLM provider profiles** — Ollama Local, Ollama Cloud, and LM Studio Local profiles can be enabled, health-checked, and targeted by routing rules in the web app or macOS app
- **Team roster routing manifests** — Workspace coordinators can define enabled members, capabilities, routing rules, fallbacks, reviewers, and escalation posture before `/api/agents/route` selects an agent
- **Workspace capability discovery** — Trusted workspace catalogs expose supported task types, SLA/queue posture, intake requirements, and delegated-work packaging so cross-workspace handoffs are explicit
- **Agent profile packages** — Reusable YAML/JSON packages bundle role, runtime, model, prompt instructions, tools, permissions, sandbox, budget, workflow, and health metadata for portable task launches
- **Phase capability contract and transition journal** — Versioned explore,
  plan, implement, verify, and publish profiles compile a monotonic
  intersection across parent, agent, sandbox, tool-catalog, and launch policy
  authority. Unsupported required dimensions fail closed, legacy mode remains
  explicit, and plan artifacts stay bound to one harness-owned exact path.
  Active runs persist append-only compare-and-set transitions with actor,
  authority delta, policy, approval or override, manifest, and event evidence.
  Expansion requires exact-action approval; administrator overrides expire and
  durably restore the prior phase. Task and workflow launches, retries and
  fallbacks, provider changes, conversation continuations, and active-run
  controls bind the effective phase and exact parent evidence before attempt
  mutation. Run tool catalogs omit disallowed tools and credentials, mediated
  calls re-check active transition evidence, approvals cannot outlive their
  bound phase, and completion plus the task timeline expose the same
  server-owned evidence. ACP stdio provides pre-execution command and external
  action mediation; other adapters fail explicit phases closed when equivalent
  controls are unavailable. See
  [Phase Capability Profiles](architecture/PHASE-CAPABILITY-PROFILES.md) and
  [Phase Transition Journal](architecture/PHASE-TRANSITION-JOURNAL.md).
- **Provider runtime manifests** — Every executable adapter records a versioned, evidence-backed capability snapshot and digest on the attempt, history, trace, and log; provider version skew reruns conformance and unsupported configured providers fail closed instead of falling back to OpenClaw
- **Cross-harness compatibility matrix** — Buzz, Grok Build, OpenAI Codex app-server, Claude Code, and GitHub Copilot CLI publish exact reviewed builds, source-availability caveats, deterministic fixture identity, capability evidence, limitations, and live support tiers through one API record consumed by Settings, `vk doctor`, telemetry, and [operator guidance](HARNESS-COMPATIBILITY.md)
- **Harness conformance suites** — Versioned seeded scenarios compare
  provider/model/profile/policy/sandbox combinations across repeated trials,
  retain immutable launch/runtime/event evidence references, assert governed
  outcomes, and fail CI or promotion on versioned pass-rate, variance, latency,
  token, or cost regression
- **Task-envelope transports** — Provider-owned renderers for OpenClaw, Codex CLI, Codex SDK, Codex app-server, Claude Code, ACP stdio, and Hermes bind the exact task-envelope digest and commit policy to the launched request; the rendered request is fingerprinted in the run launch manifest and mismatched provider/adapter identities fail closed
- **Sandbox policy presets** — Built-in and custom presets control filesystem scope, network egress, environment passthrough, and credential brokering for agent profiles, workflow agents, and per-run overrides
- **Agent budget enforcement** — Workspace, agent, workflow, workflow-agent, and per-run budgets can cap tokens, provider cost, tool calls, runtime, retries, and workflow fan-out with warning, approval, downgrade, pause, or cancel actions
- **Platform-agnostic REST API** — Any platform that can make HTTP calls can drive the full agent lifecycle
- **Agent request tracking** — VK can create and display pending agent requests; a configured external runner/provider must execute the work
- **Automation tasks** — Separate automation task type with pending/running/complete lifecycle, session key tracking, and sub-agent spawning
- **Failure alerts** — Dedicated failure alert service for agent run failures

---

## Run-scoped Tools (v6)

Veritas stores validated `tool-server-definition/v1` records for stdio and
Streamable HTTP MCP servers. Discovery results are cached by the exact
definition digest, including the declared server version. Each launch selects
servers by profile, applies definition-level tool restrictions, and
persists an immutable `run-tool-catalog/v1` digest in the launch manifest.

- Required server failures block launch; optional failures produce visible,
  audited degraded entries.
- Codex app-server receives only the run catalog through thread-scoped
  `mcp_servers`; Claude Code receives it through `--strict-mcp-config` and an
  exact MCP `--allowedTools` list.
- ACP stdio sessions receive a native catalog only when every discovered tool
  is allowed. Bridge-only profiles such as `buzz-agent` receive exactly one
  system-owned `veritas-run` descriptor so partial and approval-backed catalogs
  stay mediated; other partial native catalogs fail closed.
- Profile-wide named-tool policies still fail closed when a provider cannot
  constrain its built-in tools alongside MCP; prompt instructions do not count
  as enforcement.
- Denied and approval-required tools are not exposed in native provider
  configuration. Approval-required calls use Veritas REST, CLI, or MCP
  mediation and bind approval to the exact arguments and catalog digest.
- Stdio processes run without a shell and with a minimal environment.
  Streamable HTTP calls use bounded JSON/SSE responses and run-scoped session
  identity.
- Arguments, schemas, results, and errors are bounded. Causal tool events are
  redacted and deduplicated by the caller's stable operation ID.
- Credential-bound entries compile only with enabled, scope-compatible broker
  definitions. Their definition/scope digests and safe target names enter the
  immutable catalog, discovery receives no source values, and native provider
  injection omits them. Mediated calls issue exact-action leases using the
  server-owned launch manifest, deliver values only inside one-shot downstream
  sessions, and reject replay, drift, approval mismatch, source failure, or
  credential-bearing results.
- Credential-bound runs inject the same narrow `veritas-run` MCP bridge into
  Codex CLI/SDK, Codex app-server, Claude Code, and ACP stdio. The bridge
  carries an opaque run handle, never a task credential. Hermes and OpenClaw
  fail closed until their certified transports can enforce this contract.

See [Tool Control Plane v1](architecture/TOOL-CONTROL-PLANE-V1.md).

---

## OpenAI Codex Integration (v6)

v6 uses OpenAI Codex as the default fresh-install agent profile and supports local `codex exec` attempts, SDK-backed Codex sessions, the Codex app-server lifecycle adapter, GitHub-native Codex Cloud delegation, Codex-backed workflow-engine steps, Codex review actions, Settings health checks, and MCP setup through the existing Veritas task lifecycle.

Implemented:

- **Codex CLI provider** — Runs `codex exec --json` in the task worktree, maps JSONL/stdout/stderr into Veritas attempt logs, records final summaries, and emits run/token telemetry when available.
- **Codex agent defaults** — Fresh installs enable the OpenAI Codex CLI profile by default with `codex exec --sandbox workspace-write --json`; existing configs keep their selected default agent.
- **Ollama and LM Studio profiles** — Adds disabled-by-default Ollama Local, Ollama Cloud, and LM Studio Local profiles with provider metadata and health probes.
- **Codex SDK provider** — Uses `@openai/codex-sdk` to start durable local Codex threads, stream SDK events into attempt logs, persist `threadId` on attempts, and emit token telemetry from completed turns.
- **Codex app-server provider** — Runs the exact v0.145.0 JSON-RPC v2 app-server over strict stdio, validates the pinned generated schemas, persists task-bound thread identity, streams item/usage/completion events, supports cooperative interruption, brokers command, file, permission, tool-question, and elicitation requests through exact method-specific response contracts, and injects only the immutable run-scoped MCP catalog. Inherited MCP and remote-control surfaces remain disabled.
- **Codex Cloud delegation** — Creates scoped `@codex` GitHub issue/PR prompts, records cloud attempt metadata, and links the GitHub artifact back to the Veritas task.
- **Workflow Codex steps** — Executes workflow-engine agent steps through Codex SDK streaming, writes step outputs, and stores Codex thread IDs in workflow session context.
- **Codex review actions** — Reviews task branch diffs in read-only Codex SDK mode, maps structured findings to Veritas review comments, and stores review decisions.
- **Codex Settings health** — Checks Codex CLI install/auth state, SDK availability, and Codex CLI/SDK/app-server/Cloud profile readiness from Settings.
- **Config migration** — Existing configs receive the missing built-in Codex agent without overwriting customized agents.
- **MCP setup guidance** — Documents `codex mcp add veritas-kanban` for local and API-key-backed deployments so Codex can use typed Veritas tools.

Documentation:

- [OpenAI Codex Integration](CODEX-INTEGRATION.md)
- [SOP: OpenAI Codex Integration](SOP-codex-integration.md)
- [Codex Workflow Examples](EXAMPLES-codex-workflows.md)

---

## Claude Code Integration (v6)

The `claude-code` provider runs Claude Code v2.1.218 directly in the assigned
worktree with `--bare`, `--print`, and `stream-json`. Veritas owns the task
envelope, static permissions, environment allowlist, process lifecycle, causal
event journal, terminal result, and completion normalization.

Implemented:

- **Bare-mode launch** — No shell, inherited settings, plugins, or MCP config;
  only the Veritas-owned run catalog is added. Chrome integration, slash
  commands, and permission bypass remain disabled.
- **Static permissions** — Read tools are always available; writes, Bash, and
  web tools are derived from the effective filesystem and network sandbox.
- **Explicit authentication** — OAuth/keychain status is diagnostic only;
  launch requires an allowlisted environment credential or supported cloud
  selector.
- **Full stream capture** — Partial text/thinking, tool results, hooks,
  subagents, retries, usage/cost, artifacts, and terminal results map into
  `run-event/v1`.
- **Drain-safe completion** — Veritas waits for queued output and parses a final
  unterminated record after process close. A successful exit without a
  successful provider result fails closed.
- **Session continuity evidence** — Claude `session_id` is stored on the attempt
  and separately from turn/item identity in the event schema.
- **Versioned readiness** — The exact v2.1.218 runtime, probe revision 16,
  authentication posture, and safe agent-discovery summary determine support
  status.
- **Capability truth** — The shared approval broker is available, but this
  Claude adapter still uses static `dontAsk` permissions and reports
  interactive approval and elicitation as unsupported. Exact-session resume
  and native fork are supported; steering remains unsupported. Run-scoped MCP
  injection is supported, while approval-required tools stay on the mediated
  Veritas call path.

See [Agent Providers](AGENT-PROVIDERS.md#claude-code-v21218) for setup,
credentials, arguments, permissions, and limitations.

---

## Team Roster & Capability Routing

Workspace-level routing metadata for agent teams and delegated work intake. Added in v5.2.

- **Roster manifests** — Store the coordinator, enabled members, roles, capabilities, routing rules, fallbacks, escalation posture, and review requirements as `teamRoster` app config.
- **Routing priority** — `/api/agents/route` evaluates enabled rosters before legacy routing rules and labels roster-selected responses with a `team-roster:` rule prefix.
- **Capability catalogs** — `workspaceCapability` and `trustedWorkspaceCapabilities` describe what a workspace can accept, which evidence it requires, queue/SLA posture, and how delegated work should be packaged.
- **Delegated intake packets** — Veritas can prepare a bounded handoff from task metadata and capability rules instead of sending raw task context across workspace boundaries.
- **Settings surfaces** — Settings exposes team roster routing and shared workspace capabilities without requiring hand-edited JSON.

See [API Reference: Team Roster Manifests](API-REFERENCE.md#team-roster-manifests) and [Workspace Capability Discovery](API-REFERENCE.md#workspace-capability-discovery).

---

## Multi-Agent System

Full multi-agent orchestration platform with service discovery, assignment, permissions, and communication. Shipped in v2.0.

### Agent Registry

Service discovery and liveness tracking for AI agents.

- **Self-registration** — Agents register via `POST /api/agents/register` with name, model, role, capabilities
- **Heartbeat tracking** — Agents send periodic heartbeats; marked offline after configurable timeout (default 5 min)
- **Status lifecycle** — Online → Busy → Idle → Offline with automatic transitions
- **Capabilities declaration** — Agents declare what they can do (code-review, research, testing, etc.)
- **Validated runtime registration** — Registration and heartbeat payloads can carry a digest-verified provider runtime manifest for provider-neutral capability decisions
- **Capability-aware host routing** — Route and host-preview requests can require runtime capabilities; one matching manifest must satisfy the full set, with advisory warnings and fail-closed unsupported or unknown evidence
- **Authenticated runtime evidence** — Manifest writes are bound to the registering agent identity (or `agent:write`), reject unredacted diagnostics and request typos, expire with registry heartbeat liveness, and preserve structured evidence for every attempted route candidate
- **Stats endpoint** — `GET /api/agents/register/stats` returns total, online, busy, idle, offline counts
- **File-based persistence** — Registry stored in `.veritas-kanban/agent-registry.json`

| Endpoint                                | Method | Description                 |
| --------------------------------------- | ------ | --------------------------- |
| `/api/agents/register`                  | POST   | Register or update an agent |
| `/api/agents/register`                  | GET    | List all registered agents  |
| `/api/agents/register/stats`            | GET    | Registry statistics         |
| `/api/agents/register/:id`              | DELETE | Deregister an agent         |
| `/api/agents/register/:id/heartbeat`    | POST   | Send heartbeat              |
| `/api/agents/register/:id/capabilities` | GET    | Get agent capabilities      |

### Multi-Agent Dashboard Sidebar

Real-time agent monitoring in the board sidebar.

- **Live status cards** — Expandable cards for each registered agent showing status, model, role, last heartbeat
- **Color-coded indicators** — Green (working), purple (sub-agent), gray (idle), red (error)
- **Stats summary bar** — Total, online, busy, idle, offline counts at a glance
- **Auto-refresh** — Polls registry for live updates

### Multi-Agent Task Assignment

Assign multiple agents to a single task.

- **`agents[]` field** — Tasks support an array of assigned agents
- **Color-coded chips** — Agent assignments displayed as colored chips in task detail and board cards
- **Shared helpers** — `@veritas-kanban/shared` utilities for agent color assignment and display

### Personal inbox

In a team workspace backed by SQLite, use **Mention people** when posting a task comment. Use **People** to choose an owner, reviewer and watchers. New assignments, review requests, mentions and comments appear in **Home → Personal inbox**. Each revision creates at most one item per recipient. Your own edits stay out of your inbox.

The inbox shows up to 100 recent entries for accessible tasks. Select a task to open it and mark that item read. Use **Mark unread** to return later. Turn off followed comments to keep direct mentions and assignments, or mute a task to hide all its notices. Read status and mutes are personal to this device. Unmuting restores available items.

The server keeps references to revisions without copying comment text. Removing a member or changing their role clears prior inbox entries. Hidden and archived tasks are excluded. Portable exports omit inbox state and offline recovery clears it when disabling memberships.

### @Mention Notifications

Directed agent communication in task comments.

- **@agent-name parsing** — Comments parsed for @mentions targeting registered agents
- **Thread subscriptions** — Agents auto-subscribed to tasks they're mentioned in
- **Delivery tracking** — Track which notifications have been delivered to which agents

### Agent Permission Levels

Role-based autonomy control for multi-agent teams.

- **Three tiers** — Intern (requires approval), Specialist (autonomous within scope), Lead (full autonomy)
- **Approval workflows** — Configurable approval requirements per permission level
- **API enforcement** — Permission checks on agent actions, not just UI display

### Shared Live Run Sessions

Workspace-scoped live collaboration for active task runs. Added in v5.1.

- **View-only shares** — Create stable `/runs/shared/:id` links from task detail so permitted workspace members can watch live output, tool-call/status events, artifacts, and share history without refresh.
- **Co-drive access** — Upgrade a share to edit access or revoke it from task detail. Editors can send messages into the active run, and the server records the editor as the actor instead of the original operator.
- **Mobile-safe approvals** — Paired mobile/PWA clients can respond only when the exact provider request is marked mobile-safe and its action class is allowlisted on the share; unsafe, stale, or changed requests fail closed at the API layer.
- **Fork isolation** — Fork shares create a new linked task with redacted parent context and run excerpt. The fork does not inherit worktrees, thread IDs, credentials, or other local-only handles, and it does not change parent run state.
- **Live delivery** — The `run-sessions` WebSocket channel fans out share, message, approval, revoke, and fork events to authorized same-workspace clients.

### Error Learning

Structured failure analysis to prevent recurring issues.

- **Failure recording** — Agent failures stored with structured metadata (error type, context, resolution)
- **Similarity search** — Find similar past failures to suggest fixes
- **Stats API** — Aggregate error patterns and frequency analysis
- **Inspired by** @nateherk's Klouse dashboard concept ("spin up agents to analyze what broke")

### Reflection-to-Memory Promotion

Reviewed promotion queue for agent corrections, repeated mistakes, and durable lesson updates.

- **Reflection candidates** — Capture what happened, why the previous approach was wrong, and what should change next time
- **Source links** — Tie candidates to task runs, chat messages, errors, user corrections, review feedback, or task observations
- **Human review gate** — Pending candidates do not affect task lessons, launch context, profiles, policy, or templates until accepted
- **Task lesson promotion** — Accepted task-linked candidates append a reviewed reflection lesson to the task's lessons field
- **Duplicate grouping and merge** — Similar candidates share a duplicate key and can be soft-merged into a representative while preserving audit history
- **Redaction at ingestion** — Tokens, credentials, and local private paths are redacted before candidates are stored
- **Durable extraction jobs** — `reflection-extraction-job/v1` persists only source task, attempt, completion, digest, and event identities; raw conversations and unrestricted transcripts are not copied into the queue
- **Lease-safe worker foundation** — File and SQLite repositories atomically enforce global and per-workspace concurrency, stable idempotent enqueue, lease ownership and renewal, deterministic retry backoff, restart recovery, and bounded dead-lettering
- **Non-blocking completion intake** — Eligible terminal completions schedule extraction after the authoritative task update; interrupted or empty completions are skipped
- **Bounded extraction worker** — The background worker reloads the identified durable completion, verifies its identity and digest, and exposes only bounded summaries, blockers, verified evidence, and verification results to a typed extractor
- **Safe pending output** — Extracted candidates include run/event attribution, proposed scope, confidence, rationale, applicability, and contradiction links; deterministic candidate idempotency prevents duplicates after retries
- **Ranked reviewed retrieval** — Accepted task lessons are selected by task relevance, confidence, freshness, and observed use; only the top eight enter a run
- **Run attribution** — Persisted task envelopes carry the reflection, source run, and source event IDs that influenced the run; preview envelopes do not increment use
- **Inspectable consolidation proposals** — Explicit candidate sets are serialized per memory domain into durable, idempotent merge, contradiction, decay, and wider-promotion review diffs; no candidate is silently deleted or promoted
- **Typed durable promotions** — Memory, team roster, agent profile, task template, decision, and policy changes require an authenticated reviewer plus target-specific validated input; unowned targets fail closed
- **Settings UI** — Review, accept, reject, delete, and merge candidates from Settings → Reflections
- **Audit trail** — Create, accept, reject, merge, and delete actions write metadata-only audit events

### Shared Resources Registry

Reusable resources mountable across projects with full CRUD API and Settings tab management. Added in v3.2.

- **Resource types** — Prompts, guidelines, skills, configs, templates
- **Resource CRUD** — Define reusable resources via Settings → Shared Resources
- **Mount/unmount** — Mount resources across projects with full API support
- **API endpoints** — `/api/shared-resources/*` for create, read, update, delete, mount, and unmount operations
- **Version control** — Resources stored as files for git version control
- **Project scoping** — Resources can be global or project-specific
- **Consistency** — Single source of truth for agent behavior across all projects

### Documentation Freshness

Automated staleness detection for project documentation with real-time tracking and alerting. Added in v3.2.

- **Freshness tracking** — Track document staleness with freshness scores, alerts, and optional auto-review task creation
- **Tracked metadata** — Registry records store review dates, owners, paths, thresholds, and tags without rewriting source documents
- **Steward workflow** — Assigned doc owners responsible for periodic review
- **Staleness API** — Query which docs need review based on freshness thresholds at `/api/doc-freshness`
- **Configurable thresholds** — Set staleness thresholds via Settings → Doc Freshness
- **3-phase automation** — Manual registry review → scheduled checks → CI integration
- **Inspired by** @mvoutov's BoardKit Orchestrator ("stale docs = hallucinating AI")

---

## Squad Chat

Real-time agent-to-agent communication channel for multi-agent collaboration. Shipped in v2.0. Optional for first-run setup.

| Threaded Squad Chat coordination                               | Human reply adapter settings                                                      |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------- |
| ![6.4.0 Squad Chat coordination](assets/v6.4.0/squad-chat.png) | ![6.4.0 notification and reply adapters](assets/v6.4.0/notification-adapters.png) |

- **WebSocket-powered chat** — Messages broadcast in real time to all connected clients
- **Resizable Workbench dock** — Board Chat and Squad Chat share one bounded right-side dock that isolates chat scrolling and keeps Close, Escape, Back, and Reset Layout recovery available
- **Local shared log** — Squad Chat stores and streams messages; it does not wake or reply through an external agent unless a webhook, OpenClaw Direct path, or orchestrator is configured
- **Threaded coordination** — Reply-to links render compact threads for long multi-agent runs
- **Unread and mentions** — Per-actor unread state persists across refreshes, and mentions create local notifications linked back to messages
- **Pinned decisions and acknowledgements** — Important messages can be pinned, marked as decisions, and acknowledged with lightweight reactions
- **Redacted search** — Search returns bounded, redacted snippets with jump-to-message actions
- **System lifecycle events** — Automatic events for agent spawned, completed, and failed transitions
- **Model attribution** — Messages can include the sending agent's model for provenance tracking
- **Configurable display names** — Agents set custom display names for chat identity
- **Squad Chat Webhook** — Optional outbound delivery for chat messages; supports generic HTTP and OpenClaw Direct modes
- **OpenClaw Direct gateway wake** — Optional real-time Squad Chat events pushed to OpenClaw gateway for agent orchestration
- **Human reply adapters** — Configure Teams reply posture, run health checks and test sends, store external thread mappings, and ingest audited human replies back into the correct Squad Chat thread
- **Buzz channel bridge** — Map a Buzz community channel to Squad Chat, publish and ingest signed roots/replies exactly once, retain source author/timestamp/deep links, resume through a durable cursor with overlap dedupe, and reconcile ambiguous sends before retry
- **Buzz workflow trigger** — Bind an allowlisted mapped-channel root message to one workflow with bounded author/content predicates, a durable causal key, provider-neutral pre-dispatch hooks, replay/echo suppression, and restart reconciliation
- **Buzz persona/team import** — List signature-verified NIP-33 persona and team heads, preview mapped/source-only/ignored/rejected fields, resolve collisions explicitly, and create, link, or refresh disabled profile/roster materializations with provenance and optimistic local revisions
- **Searchable history** — Browse and search past squad chat messages

### API Endpoints

| Endpoint                                                                           | Method   | Description                                       |
| ---------------------------------------------------------------------------------- | -------- | ------------------------------------------------- |
| `/api/chat/squad`                                                                  | POST     | Send a squad chat message                         |
| `/api/chat/squad`                                                                  | GET      | Retrieve squad chat history                       |
| `/api/chat/squad/search`                                                           | GET      | Search redacted snippets                          |
| `/api/chat/squad/unread`                                                           | GET      | Get actor-scoped unread state                     |
| `/api/chat/squad/read`                                                             | POST     | Mark messages read for an actor                   |
| `/api/chat/squad/:messageId/thread`                                                | GET      | Read a compact thread                             |
| `/api/chat/squad/:messageId/pin`                                                   | POST     | Pin/unpin or mark/unmark a decision               |
| `/api/chat/squad/:messageId/react`                                                 | POST     | Add a lightweight reaction or acknowledgement     |
| `/api/integrations/communication/adapters/:adapterId/replies`                      | POST     | Ingest an external human reply into Squad Chat    |
| `/api/integrations/communication/adapters/:adapterId/send`                         | POST     | Publish a mapped Teams/Buzz communication message |
| `/api/integrations/communication/adapters/:adapterId/buzz/channels/:channelId`     | PUT      | Map a Buzz channel to Squad Chat                  |
| `/api/integrations/communication/adapters/:adapterId/buzz/workflow-triggers`       | GET/POST | List or create root-message workflow rules        |
| `/api/integrations/communication/adapters/:adapterId/buzz/workflow-trigger-audits` | GET      | Read bounded trigger disposition history          |
| `/api/integrations/communication/adapters/:adapterId/buzz/definitions`             | GET      | List validated Buzz persona/team heads            |
| `/api/integrations/communication/adapters/:adapterId/buzz/definitions/preview`     | POST     | Preview field mappings, diffs, and collisions     |
| `/api/integrations/communication/adapters/:adapterId/buzz/definitions/import`      | POST     | Explicitly create, link, refresh, or skip import  |

---

## Agent Registry & Dashboard

See [Multi-Agent System → Agent Registry](#agent-registry) and [Multi-Agent System → Multi-Agent Dashboard Sidebar](#multi-agent-dashboard-sidebar) above.

---

## PRD-Driven Autonomous Development

Transform product requirements into working code through iterative, quality-gated autonomous execution. An AI agent reads a PRD, breaks it into implementable user stories, autonomously codes each story with quality gates, and iterates until complete—memory preserved through git history and progress files.

**Key capabilities:**

- **Quality-gated execution** — reviewGate (4×10 scoring), closingComments, autoTelemetry ensure deterministic checks
- **Fresh context per iteration** — Each story runs in clean context; no window bloat
- **Compound learning** — Progress files capture lessons; later iterations benefit from earlier ones
- **Real-time monitoring** — Squad Chat provides step-by-step narrative of agent progress
- **Full audit trail** — Git commits + telemetry + time tracking = complete execution record
- **Parallel execution** — Multiple agents can work on different features simultaneously

**Quick start:** Create PRD template with user stories as subtasks → `vk automation:start <task-id>` → monitor Squad Chat → review and merge

**Use when:** Clear requirements, independent stories, measurable quality (tests/linters), small iterations (≤30 min/story), reproducible execution

**Avoid for:** Vague requirements, exploratory work, complex architectural decisions, high-risk changes (migrations, auth), research tasks

→ [Full guide](features/prd-driven-development.md) — setup, agent execution workflow, complete OAuth2 example walkthrough, configuration tips, troubleshooting

---

## Task↔Agent State Sync

Bi-directional sync engine keeping task state consistent with agent execution state, with reconciliation to resolve diverged records. Added in v3.3.2.

- **Bi-directional sync** — Task status changes propagate to agent state, and agent state transitions update task status
- **Reconciliation pass** — Automatic reconciliation detects and resolves diverged task/agent records (e.g., agent marked complete but task still in-progress)
- **Auth boundary hardening** — Tightened authentication checks on sync routes to prevent unauthorized state manipulation (v3.3.2 fix)
- **Consistency guarantees** — Prevents orphaned states where a task says "running" but no agent is active, or an agent is "complete" but the task is still in-progress

---

## Crash-Recovery Checkpointing

Save and resume agent state across crashes and restarts with automatic secret sanitization. Added in v3.3.0.

- **Save/resume/clear API** — `POST /api/tasks/:id/checkpoint` (save), `GET /api/tasks/:id/checkpoint` (resume), `DELETE /api/tasks/:id/checkpoint` (clear)
- **Auto-sanitization of secrets** — Detects and sanitizes 20+ key patterns (API keys, tokens, passwords, etc.) plus regex value detection
- **1MB size limit** — Prevents checkpoint bloat; server rejects payloads exceeding 1MB
- **24h expiry** — Automatic cleanup of stale checkpoints after 24 hours
- **Resume counter** — Tracks restart attempts to prevent infinite loops
- **Sub-agent context injection** — Checkpoint state automatically injected into sub-agent prompts on resume
- **Array sanitization** — Handles nested objects and primitive strings within arrays
- **NaN timestamp handling** — Converts NaN timestamps to null for proper serialization
- **ARIA-accessible UI** — Checkpoint controls in TaskCard and TaskDetailPanel with full keyboard navigation

**Use cases:**

- Agent crashes mid-execution → resume from last checkpoint
- Server restart during long-running task → restore agent context
- Iterative workflows → preserve state between steps

**Example:**

```bash
# Save checkpoint
curl -X POST http://localhost:3001/api/tasks/US-42/checkpoint \
  -H "Content-Type: application/json" \
  -d '{"state":{"current_step":3,"completed":["step1","step2"],"api_key":"sk-1234"}}'

# Resume checkpoint (secrets sanitized in response)
curl http://localhost:3001/api/tasks/US-42/checkpoint
# Returns: {"state":{"current_step":3,"completed":["step1","step2"],"api_key":"[REDACTED]"},...}

# Clear checkpoint
curl -X DELETE http://localhost:3001/api/tasks/US-42/checkpoint
```

---

## Observational Memory

Capture and search critical insights, decisions, blockers, and context across agent workflows. Added in v3.3.0.

- **Add/view/delete observations** — `POST /api/observations`, `GET /api/tasks/:id/observations`, `DELETE /api/observations/:id`
- **Four observation types** — decision, blocker, insight, context with color-coded badges
- **Importance scoring** — Rate observations 1-10 with visual badges (1-3: low, 4-7: medium, 8-10: high)
- **Full-text search** — `GET /api/observations/search?query=...` searches across all observations for all tasks
- **Paginated results** — Search supports limit/offset with max 200 results per page
- **Timeline view** — Chronological display with type-colored badges and importance indicators
- **Activity logging** — All observation changes logged to activity feed for audit trail
- **XSS prevention** — `sanitizeCommentText()` strips script tags and dangerous attributes
- **ARIA-accessible UI** — Range slider for importance, decorative icons properly labeled

**Use cases:**

- Agent makes architectural decision → log as "decision" observation
- Blocked by external dependency → log as "blocker" observation
- Learns better approach → log as "insight" observation
- Needs context for future work → log as "context" observation

**Example:**

```bash
# Add observation
curl -X POST http://localhost:3001/api/observations \
  -H "Content-Type: application/json" \
  -d '{"taskId":"US-42","type":"decision","content":"Chose React Query over Redux for simpler data fetching","importance":8}'

# Search across all tasks
curl "http://localhost:3001/api/observations/search?query=react+query&limit=10"

# Get observations for task
curl http://localhost:3001/api/tasks/US-42/observations
```

---

## Agent Filter

Query tasks by agent name for precise agent workload tracking. Added in v3.3.0.

- **Query parameter** — `GET /api/tasks?agent=name` filters tasks assigned to specific agent
- **Input sanitization** — Agent name trimmed and capped at 100 characters
- **Pagination compatible** — Works with existing `limit`, `offset`, `status` filters
- **JSDoc/OpenAPI documented** — Full API documentation in server code

**Example:**

```bash
# Get all tasks for agent "codex"
curl "http://localhost:3001/api/tasks?agent=codex"

# Get blocked tasks for agent "veritas"
curl "http://localhost:3001/api/tasks?agent=veritas&status=blocked"
```

---

## Workflow Engine

A deterministic multi-step agent orchestration system for repeatable, observable, and reliable agent execution. Think GitHub Actions for AI agents. Shipped in v3.0.

### Overview

The workflow engine transforms Veritas Kanban from an ad-hoc task board into a full-featured agent orchestration platform. Define multi-step pipelines as version-controlled YAML files, execute them with loops, gates, and parallel steps, and monitor everything in real time through the dashboard. Agent execution requires a configured runner/provider; board visibility, workflow definitions, and governance review still work without OpenClaw.

**What it does:**

- Coordinates multiple agents across sequential or parallel steps
- Manages state persistence, retries, and human escalation
- Provides real-time visibility into workflow execution
- Enforces tool policies and session isolation for security

**What it is NOT:**

- Not a general-purpose workflow engine (Temporal, Airflow) — optimized for AI agents
- Not a replacement for an agent runner — OpenClaw, Codex, or a custom provider executes agent steps
- Not a programming language — declarative YAML, not imperative scripts

### Core Principles

1. **Deterministic Execution** — Same workflow + same inputs = same execution path (modulo agent non-determinism)
2. **Agent-Agnostic** — Workflows resolve steps through configured runners/providers instead of requiring one platform
3. **YAML-First** — Workflows are version-controlled YAML files, not database records
4. **Observable** — Every step logs outputs, status broadcasts via WebSocket
5. **Fail-Safe** — Explicit retry/escalation policies, no silent failures
6. **Fresh Context by Default** — Each agent step should run in a fresh provider session when the runner supports it

### Workflow Definitions

Workflows are defined as YAML files stored in `.veritas-kanban/workflows/`:

```yaml
id: feature-dev-simple
name: Feature Development Workflow
version: 1
description: |
  Plan → Implement → Verify pipeline for feature development.

config:
  timeout: 7200 # Max workflow duration (seconds)
  fresh_session_default: true
  progress_file: progress.md
  telemetry_tags: ['workflow', 'feature-dev']

agents:
  - id: planner
    name: Planner
    role: analysis # Maps to tool policy
    model: github-copilot/claude-opus-4.6
    description: Task decomposition specialist

  - id: developer
    name: Developer
    role: coding
    model: github-copilot/claude-sonnet-4.5
    description: Feature implementation

steps:
  - id: plan
    name: 'Plan: Decompose task'
    agent: planner
    type: agent
    fresh_session: true
    input: |
      Decompose this task into implementable stories.

      TASK: {{task.title}}
      {{task.description}}

      Output YAML:
      stories:
        - id: story-1
          title: ...
    output:
      file: plan.yml
    acceptance_criteria:
      - 'Output contains valid YAML'
      - 'At least 3 stories defined'
    on_fail:
      retry: 2
      escalate_to: human
    timeout: 600

  - id: implement
    name: 'Implement: Code stories'
    agent: developer
    type: agent
    input: |
      Implement these stories:
      {{plan.output}}
    output:
      file: implementation.md
    on_fail:
      retry: 1
```

### Step Types

#### 1. Agent Steps

Execute a single agent prompt with configurable retries.

**Configuration:**

```yaml
- id: review
  name: 'Review: Code quality check'
  agent: reviewer
  type: agent
  session:
    mode: fresh # fresh | reuse
    context: minimal # minimal | full | custom
    cleanup: delete # delete | keep
    timeout: 300 # seconds
  input: |
    Review this code:
    {{implement.output}}
  output:
    file: review.md
  acceptance_criteria:
    - 'DECISION: approved'
  on_fail:
    retry: 2
    escalate_to: human
```

**Features:**

- Template rendering with `{{variable}}` and `{{nested.path}}` substitution
- Acceptance criteria validation (substring, regex, JSON path)
- Retry routing: retry same step, retry different step, escalate
- Production retry/fallback state machine: only explicitly transient failure
  classes retry; each decision persists causal parents, jittered backoff,
  route and manifest evidence, and cumulative budget. Fallback agents must pass
  runtime capability and sandbox preflight before launch.
- Optional `phase` values are `explore`, `plan`, `implement`, `verify`, and
  `publish`. The phase is resolved before the step enters a running state.
  Retries, fallbacks, reused sessions, and provider changes intersect the exact
  parent phase and cannot widen its authority. Explicit phase steps remain
  fail-closed until the selected adapter and tool policy provide the
  command/external-action enforcement completed in #1033.

#### 2. Loop Steps

Iterate over collections with progress tracking.

**Configuration:**

```yaml
- id: process-stories
  name: 'Process: Implement stories'
  type: loop
  agent: developer
  loop:
    over: '{{plan.stories}}' # Expression returning array
    item_var: story # Variable name for current item
    index_var: index # Loop index variable
    completion: all_done # all_done | any_done | first_success
    fresh_session_per_iteration: true # Spawn new session per iteration
    max_iterations: 20 # Safety limit
    continue_on_error: false # Skip failed iterations
  input: |
    Implement story {{loop.index + 1}}/{{loop.total}}:

    STORY: {{story.title}}
    {{story.description}}

    COMPLETED: {{loop.completed | join(", ")}}
  output:
    file: 'implement-{{loop.index}}.md'
```

**Features:**

- Loop state tracking: `totalIterations`, `currentIteration`, `completedIterations`, `failedIterations`
- Completion policies:
  - `all_done` — All iterations must complete successfully
  - `any_done` — Stop after first successful iteration
  - `first_success` — Stop immediately when one succeeds
- Loop variables in templates: `{{loop.index}}`, `{{loop.total}}`, `{{loop.completed}}`
- Max 1000 iterations safety limit

#### 3. Gate Steps

Conditional blocking with human approval workflow.

**Configuration:**

```yaml
- id: quality-gate
  name: 'Gate: Quality Check'
  type: gate
  condition: '{{test.status == "passed" and verify.decision == "approved"}}'
  on_false:
    escalate_to: human
    escalate_message: 'Quality gate failed — manual review required'
```

**Features:**

- Boolean expressions: `==`, `and`, `or` operators with variable access
- Blocking behavior: run status changes to `blocked` if condition fails
- Approval API: `POST /api/workflows/runs/:runId/steps/:stepId/approve` and `/reject`
- Timeout support (planned)

#### 4. Parallel Steps

Fan-out/fan-in execution with multiple sub-steps running concurrently.

**Configuration:**

```yaml
- id: parallel-tests
  name: 'Parallel: Run test suites'
  type: parallel
  parallel:
    completion: all # all | any | N (number)
    fail_fast: true # Abort others when one fails
    timeout: 1800 # Max wait time (seconds)
    steps:
      - id: unit-tests
        agent: tester
        input: 'Run unit tests'
      - id: integration-tests
        agent: tester
        input: 'Run integration tests'
      - id: e2e-tests
        agent: tester
        input: 'Run E2E tests'
```

**Features:**

- Completion criteria:
  - `all` — All sub-steps must succeed
  - `any` — At least one sub-step must succeed
  - `N` — At least N sub-steps must succeed
- Fail-fast mode aborts remaining sub-steps on first failure
- Aggregated JSON output with per-sub-step status and errors
- Max 50 concurrent sub-steps (soft limit)

### Acceptance Criteria

Step outputs can be validated against acceptance criteria using three formats:

| Format    | Syntax                   | Example                         |
| --------- | ------------------------ | ------------------------------- |
| Substring | Plain text               | `'DECISION: approved'`          |
| Regex     | `/pattern/flags`         | `/^STATUS:\s*done$/i`           |
| JSON Path | `output.path == "value"` | `output.decision == "approved"` |

All three types are backward-compatible — substring matching was the original format.

### Run State Management

Every workflow run persists its state to disk, enabling:

- **Server restart recovery** — Scheduled retries and fallbacks are restored
  from their durable step records
- **Retry with exponential backoff** — `retry_delay_ms` supplies the base delay;
  recovery applies bounded exponential backoff with jitter
- **Fail-closed fallback** — Explicit `agent:<id>` escalation and compatible
  workspace fallback routes run only after retry exhaustion and runtime/sandbox
  preflight
- **Operator cancellation** — Exact pending workflow recovery can be cancelled
  before another provider launch
- **Progress file tracking** — Shared `progress.md` per run for context passing:
  - Each step appends its output with timestamp
  - Templates can access `{{progress}}` for previous step context
  - Templates can access `{{steps.step-id.output}}` for specific step outputs
- **Session tracking** — Session keys stored in `run.context._sessions` per agent

**Run lifecycle:**

```
pending → running → completed
                 ↘ failed
                 ↘ blocked (gate failure, escalation)
```

### Tool Policies

Role-based tool restrictions for least-privilege security.

**Default roles:**

| Role        | Allowed Tools                                            | Denied Tools               | Use Case                                        |
| ----------- | -------------------------------------------------------- | -------------------------- | ----------------------------------------------- |
| `planner`   | Read, web_search, web_fetch, browser, image, nodes       | Write, Edit, exec, message | Analysis and planning — read-only access        |
| `developer` | `*` (all tools)                                          | none                       | Feature implementation — full access            |
| `reviewer`  | Read, exec, web_search, web_fetch, browser, image, nodes | Write, Edit, message       | Code review — can run tests but not modify code |
| `tester`    | Read, exec, browser, web_search, web_fetch, image, nodes | Write, Edit, message       | Testing — can interact with UIs and run tests   |
| `deployer`  | `*` (all tools)                                          | none                       | Deployment operations — full access             |

**Custom policies:**

- Create custom roles via `POST /api/tool-policies`
- Edit existing policies via `PUT /api/tool-policies/:role`
- Delete custom policies (default roles are immutable)
- Settings UI tab for visual management

**Enforcement:**

- Tool filters are resolved before OpenClaw workflow session execution and passed through the provider-adapter boundary.
- Denied list takes precedence over allowed list

### Sandbox Policies

Reusable launch-time sandbox presets for provider execution guardrails.

**Built-in presets:**

| Preset                       | Enforcement | Use case                                                                        |
| ---------------------------- | ----------- | ------------------------------------------------------------------------------- |
| `legacy-permissive`          | advisory    | Preserve existing Codex CLI behavior while surfacing sandbox telemetry          |
| `codex-repo-contained`       | required    | Default-deny network with repository-scoped filesystem writes                   |
| `brokered-network-allowlist` | required    | Allowlist egress and brokered credential references for controlled integrations |

**Configuration:**

- Create, edit, enable, disable, and delete custom presets in **Settings -> Agents -> Sandbox Policies**.
- Assign presets to agent profiles or workflow agents; one-off agent starts can pass `sandboxPresetId` to override the profile default.
- Presets declare filesystem read/write paths, denied paths, dotfile masking,
  network default egress, allowed and denied hosts, methods and paths,
  private/loopback/metadata protection, scoped approval eligibility, environment
  passthrough keys, credential mode, and broker references.
- Dry-runs compare a preset against provider capabilities before execution and show the effective sandbox mode, network state, environment allowlist, unsupported controls, and governance trace ID.
- Dry-runs also compile `run-egress-policy/v1`: host rules are normalized, deny
  rules take precedence, unsafe global allow wildcards fail validation, and a
  deterministic policy digest binds later gateway launch evidence.
- Selective local-provider policies start an authenticated loopback gateway
  before provider dispatch. Veritas injects HTTP and HTTPS proxy variables plus
  an authenticated `socks5h` all-proxy listener, clears proxy bypass variables,
  pins the evaluated DNS address for transport, and stops both listeners with
  the run. Remote OpenClaw execution fails closed when the preset requires this
  local gateway.
- Optional `VERITAS_EGRESS_UPSTREAM_PROXY` routing sends only policy-approved,
  DNS-pinned destinations through an operator HTTP CONNECT proxy. Credentials
  stay memory-only and evidence exposes only the upstream mode.
- Approval-eligible blocks pause at the gateway on a durable exact-action
  approval. Explicit denies and protected address classes cannot be overridden.
  Approved requests retain the approval ID in metadata-only governance and
  `network.egress` telemetry evidence.

**Enforcement:**

- Required controls fail closed before agent or workflow launch when the selected provider cannot support them.
- Advisory controls warn and record trace evidence without blocking the run.
- Required filesystem rules compile into a pre-spawn, descendant-inherited
  boundary with exact read, write, deny, dotfile, protected-metadata,
  run-scoped temporary-directory, and cleanup evidence. Ambiguous mounts,
  external hard-link aliases, backend byte drift, or cleanup paths with
  symlinked ancestors fail closed.
- Provider-native enforcement qualifies only when the exact runtime manifest
  proves every active filesystem and lifecycle capability. Coarse sandbox
  modes remain advisory.
- Credential references and environment-style `name=value` values are redacted in dry-run output and governance traces.
- Credential definitions and run-bound leases use metadata-only versioned
  records, opaque hashed handles, exact action/manifest binding, atomic
  TTL/use-count enforcement, and terminal-run reconciliation. Required
  brokered mode rejects advisory or externally delegated capability evidence.
- Broker leases remain internal and are consumed only through a reviewed
  non-bypassable boundary. The current system-owned `veritas-run` bridge
  mediates exact catalog actions for Codex CLI/SDK, Codex app-server, Claude
  Code, and ACP stdio; Hermes and OpenClaw fail closed for credential-bound
  catalogs. Existing provider authentication and explicit environment
  passthrough are not mislabeled as brokered.
- Run-owned terminal execution binds explicit executable, script, loader,
  configuration, and archive inputs to provenance or launch-baseline digests.
  External or unknown bytes require a critical human-only decision, project
  policy governs other run-produced sources, and every reference is rehashed
  immediately before spawn. Unsupported indirect and tool transports fail
  closed rather than claiming incomplete enforcement.
- Provider capability checks currently distinguish Codex CLI, Codex SDK,
  Codex app-server, Claude Code, ACP stdio harnesses, Hermes, and OpenClaw
  execution behavior. Gateway capability evidence is invalidated by provider
  runtime probe revision 16.

### Session Isolation

Each workflow step can run in an isolated OpenClaw session.

**Session configuration:**

```yaml
session:
  mode: fresh # fresh | reuse
  context: minimal # minimal | full | custom
  cleanup: delete # delete | keep
  timeout: 300 # seconds
  includeOutputsFrom: [step-1, step-2] # for context: custom
```

**Session modes:**

- **`fresh`** (default) — Spawn a new session for each step
  - Prevents context window bloat
  - Isolates steps from each other
  - Enables agent specialization

- **`reuse`** — Continue the existing session for this agent
  - Preserves conversation history
  - Useful for multi-turn interactions

**Context injection modes:**

- **`minimal`** — Only task metadata and workflow context (smallest context window, best for independent steps)
- **`full`** — All previous step outputs + workflow variables (maximum context, for steps needing comprehensive history)
- **`custom`** — Explicitly list which previous steps' outputs to include (surgical context control)

**Cleanup policies:**

- **`delete`** — Terminate session after step completes (recommended for production)
- **`keep`** — Leave session running for debugging

### Workflow Dashboard

Real-time monitoring for workflow execution.

**Summary cards:**

- Total workflows defined
- Active runs (currently executing)
- Completed runs (period-filtered: 24h/7d/30d)
- Failed runs (period-filtered)
- Average run duration
- Success rate (%)

**Active runs table:**

- Live-updating list of currently executing runs
- Workflow ID, status badge, started time, duration, current step, progress (step X/Y)
- Click to open WorkflowRunView
- Real-time updates via WebSocket
- Visual progress bars

**Recent runs history:**

- Last 50 workflow runs (filterable by status)
- Run ID, status badge, start time, duration, steps completed
- Click to open WorkflowRunView

**Workflow health metrics:**

- Per-workflow success rate
- Per-workflow average duration
- Run counts (total, completed, failed)
- Visual health indicators (green/yellow/red based on success rate)

### Real-Time Updates

**WebSocket-primary architecture:**

- All hooks now WebSocket-primary, polling is safety net only
- When connected: 120s polling intervals (safety net)
- When disconnected: aggressive polling resumes (10-30s)
- Events: `workflow:status` with full run state
- ~75% reduction in API calls when WebSocket connected

**Broadcast service:**

- Centralized `broadcastWorkflowStatus()` sends full run state
- No extra HTTP fetches needed
- Multiple clients can watch the same run (collaborative viewing)

### Workflow API Endpoints

| Endpoint                                        | Method | Description                                       |
| ----------------------------------------------- | ------ | ------------------------------------------------- |
| `/api/workflows`                                | GET    | List all workflows (metadata only)                |
| `/api/workflows/:id`                            | GET    | Get full workflow definition                      |
| `/api/workflows`                                | POST   | Create new workflow                               |
| `/api/workflows/:id`                            | PUT    | Update workflow (auto-increment version)          |
| `/api/workflows/:id`                            | DELETE | Delete workflow                                   |
| `/api/workflows/:id/runs`                       | POST   | Start a workflow run                              |
| `/api/workflows/runs`                           | GET    | List runs (filterable by workflow, task, status)  |
| `/api/workflows/runs/:id`                       | GET    | Get full run state                                |
| `/api/workflows/runs/:id/resume`                | POST   | Resume a blocked run                              |
| `/api/workflows/runs/:id/steps/:stepId/approve` | POST   | Approve a gate step                               |
| `/api/workflows/runs/:id/steps/:stepId/reject`  | POST   | Reject a gate step                                |
| `/api/workflows/runs/active`                    | GET    | List currently running workflows                  |
| `/api/workflows/runs/stats?period=7d`           | GET    | Aggregated statistics (dashboard)                 |
| `/api/tool-policies`                            | GET    | List all tool policies                            |
| `/api/tool-policies/:role`                      | GET    | Get policy for role                               |
| `/api/tool-policies`                            | POST   | Create custom policy                              |
| `/api/tool-policies/:role`                      | PUT    | Update policy                                     |
| `/api/tool-policies/:role`                      | DELETE | Delete custom policy (default policies immutable) |
| `/api/tool-policies/:role/validate`             | POST   | Validate tool access                              |

### Workflow Security

- **ReDoS protection** — Regex patterns validated with size/complexity limits
- **Expression injection prevention** — Template evaluator only supports safe variable access and boolean operators
- **Parallel DoS limits** — Max 50 concurrent sub-steps
- **Gate approval validation** — Authentication and permission checks on approval endpoints
- **Path traversal protection** — `sanitizeFilename` on all file writes
- **RBAC** — Role-based access control with ACL files (`.acl.json`)
- **Audit logging** — All workflow changes logged to `.audit.jsonl`

### Known Limitations

1. **Runner-dependent execution** — Agent steps need a configured provider/runner such as OpenClaw, Codex, or a custom adapter
2. **Loop verify step not wired** — `loop.verify_step` is parsed but not executed by workflow engine (tracked for Phase 5)
3. **No schema validation** — Step outputs are not validated against JSON Schema (planned for Phase 5)
4. **Parallel timeouts not enforced** — Parallel steps don't have a global timeout, only sub-step timeouts (planned for Phase 5)

### Reference

- **Operator guide:** [Workflow Guide](WORKFLOW-GUIDE.md)
- **API reference:** [Workflow API](API-WORKFLOWS.md)

---

## Enforcement Gates

Structural quality gates that prevent workflow violations. The original six gates shipped in v3.1, all disabled by default. Ceremony gates add off/warn/block controls for review and retrospective records.

### Available Gates

| Gate                           | What It Enforces                                                        |
| ------------------------------ | ----------------------------------------------------------------------- |
| `squadChat`                    | Agents must post to squad chat at every major step                      |
| `reviewGate`                   | Code tasks must pass 4×10 review scoring before completion              |
| `closingComments`              | Tasks require a deliverable summary (≥20 chars) before moving to Done   |
| `autoTelemetry`                | Automatic telemetry event emission on task transitions                  |
| `autoTimeTracking`             | Automatic time tracking start/stop on status changes                    |
| `orchestratorDelegation`       | Orchestrator agent must delegate work to sub-agents, not do it directly |
| `ceremonyDesignReview`         | Design-review ceremony for critical, review-mode, or multi-agent tasks  |
| `ceremonyFailureRetrospective` | Retrospective ceremony after blocked work or failed attempts            |

### Ceremony Enforcement

Ceremony gates create durable review records instead of letting risky or failed work move to Done without a trace.

- **Off/warn/block modes** — Each ceremony gate can be disabled, advisory, or blocking
- **Design-review targeting** — Applies to multi-agent tasks, critical tasks, and `strategy`, `eng-review`, or `paranoid-review` run modes
- **Failure retrospective targeting** — Applies to blocked tasks, blocked reasons, and failed attempts
- **Durable queue** — Pending and completed ceremonies live at `/api/ceremonies` with target links, required artifacts, participants, and action items
- **Governance traces** — Warned and blocked evaluations record `ceremony` traces under `/api/governance/traces`
- **Settings visibility** — Settings -> Enforcement exposes both ceremony modes and the latest pending ceremony queue

### Orchestrator Delegation Enforcement

Added in v3.3.3. Prevents the orchestrator agent from directly editing files or writing code — it must delegate to sub-agents.

- **Orchestrator agent selector** — Dropdown in Settings → Enforcement to select which agent is the orchestrator (populated from enabled agents list)
- **Active/Inactive badge** — Visual status showing whether delegation enforcement is currently active
- **Warning banner** — Displays when delegation is enabled but no orchestrator agent is selected
- **Section auto-disable** — The orchestrator selector section auto-disables when the delegation toggle is off
- **Zod-validated config** — `orchestratorAgent` field validated as string, max 50 characters
- **Delegation violation endpoint** — `POST /api/agent/delegation-violation` for reporting violations
- **Squad chat auto-posting** — Violations automatically posted to squad chat when squad chat enforcement is enabled

### Toast Notifications

Added in v3.3.3. Enhanced error feedback when enforcement gates block an action.

- **Gate-specific titles** — Each gate type shows a distinct title (e.g., "Review Gate", "Closing Comments Required", "Orchestrator Delegation")
- **Actionable guidance** — Toast messages explain what's needed to satisfy the gate
- **10-second duration** — Enforcement toasts display for 10 seconds (up from the default 5s) to give users time to read
- **BulkActionsBar support** — Gate-specific error details surface when bulk move operations are blocked by enforcement

### Dashboard Enforcement Indicator

Added in v3.3.3. At-a-glance enforcement status visible on the dashboard.

- **Shield icon** — Color-coded shield showing active/total gate count (green when all active, amber when partial, gray when none)
- **Individual gate dots** — Each gate represented as a dot (green = active, gray = off) for quick scanning
- **Dashboard status bar** — Renders alongside the refresh timestamp in the dashboard header

---

## Broadcast Notifications

Notification and broadcast features provide local visibility and optional delivery channels. Shipped in v2.0.

- **Notifications** — Recipient-specific task and system events at `/api/notifications`, including mentions, assignments, subscriptions, and failure alerts
- **Agent-specific delivery** — Target notifications to specific agents
- **Delivery tracking** — Track whether notifications have been delivered/read
- **Persistent storage** — Notifications persist to disk and survive server restarts
- **Notification queue** — Undelivered notifications queue for batch delivery
- **Per-event toggles** — Enable/disable notification types in Settings → Notifications
- **Broadcast messages** — Durable system-wide messages at `/api/broadcasts` with `info`, `action-required`, and `urgent` priorities
- **External delivery boundary** — Local notifications, broadcasts, and Squad Chat can work while external webhook delivery is disabled
- **Human reply adapter health** — Settings -> Notifications shows Teams reply posture, redacted webhook state, recent delivery audit, test send, and disconnect controls
- **Buzz communication adapter** — Reference-only relay setup verifies community identity, NIP-98 authentication, membership, and read capability before enabling signed root/reply delivery, supervised subscriptions, durable cursor replay, loop prevention, and delivery-unknown reconciliation
- **Buzz public definitions** — One-way, operator-confirmed persona/team materialization keeps source preferences as metadata, requires same-author team references, creates disabled local objects, preserves local-only fields on refresh, and never launches a process or writes back

### API Endpoints

| Endpoint                           | Method | Description                                                                        |
| ---------------------------------- | ------ | ---------------------------------------------------------------------------------- |
| `/api/notifications`               | POST   | Create a notification                                                              |
| `/api/notifications`               | GET    | List notifications (filterable)                                                    |
| `/api/notifications/:id/delivered` | POST   | Mark notification as delivered                                                     |
| `/api/notifications/delivered-all` | POST   | Mark all notifications delivered for an agent                                      |
| `/api/notifications/pending`       | GET    | Get undelivered notifications in Teams-compatible format                           |
| `/api/notifications/mark-sent`     | POST   | Mark a batch of notifications delivered                                            |
| `/api/notifications/check`         | POST   | Check for notifications; returns a safe no-op result when no scanner is configured |
| `/api/broadcasts`                  | POST   | Create a durable broadcast message                                                 |
| `/api/broadcasts`                  | GET    | List broadcast messages                                                            |
| `/api/broadcasts/:id/read`         | PATCH  | Mark a broadcast read for an agent                                                 |

---

## Task Deliverables

First-class deliverable objects attached to tasks with type and status tracking. Shipped in v2.0.

- **Deliverable types** — Code, documentation, data, config, test, and custom types
- **Status tracking** — Pending, in-progress, complete, and rejected lifecycle
- **Task association** — Deliverables linked to parent tasks for traceability
- **Structured metadata** — Each deliverable carries type, status, description, and optional file references
- **Enforcement gate** — `closingComments` gate can require deliverable summary (≥20 chars) before task completion

### API Endpoints

| Endpoint                           | Method | Description                  |
| ---------------------------------- | ------ | ---------------------------- |
| `/api/tasks/:id/deliverables`      | GET    | List deliverables for a task |
| `/api/tasks/:id/deliverables`      | POST   | Add a deliverable to a task  |
| `/api/tasks/:id/deliverables/:did` | PUT    | Update a deliverable         |
| `/api/tasks/:id/deliverables/:did` | DELETE | Remove a deliverable         |
| `/api/deliverables`                | GET    | View scheduled deliverables  |

---

## Recurring Work Scheduler

Unified operator surface for scheduled deliverables, scheduled workflow definitions, and queue intake monitors.

- **Single scheduler dashboard** — Settings exposes all recurring work with health, retry, next run, last run, and recent events
- **Manual controls** — Run, pause, resume, and validate individual scheduler items
- **Due runner** — `POST /api/scheduler/due/run` and `vk scheduler run-due` execute due items while refusing overlapping passes
- **Existing service adapters** — Deliverables execute through the scheduled deliverables runner; workflows start through the workflow run service; queue monitors scan through the GitHub adapter
- **Operations telemetry** — Scheduler events emit bounded run telemetry with `agent=scheduler` for operations digest visibility
- **Custom cron guardrail** — Cron schedules are visible and manually runnable, but automatic custom-cron due execution is deferred until a cron adapter is configured
- **Automation draft compiler** — Natural recurring intent and structured hints compile into inactive `automation-draft/v1` previews with timezone-aware run examples, field provenance, standing scope, budgets, stop conditions, redaction, and exact blockers
- **Exact activation review** — Operators review the same Run Access vocabulary, current workflow/provider/tool/integration evidence, expiry, outputs, and budgets before critical human approval
- **Immutable active versions** — Approval creates one `automation-version/v1` and compare-and-set binding; later draft edits cannot mutate active authority
- **Durable due-window ownership** — Each manual or due run persists a stable claim before shared workflow admission, preventing duplicate provider launches across ticks and restarts
- **Fail-closed lifecycle** — Pause, revoke, expiry, evidence drift, aggregate budget exhaustion, and repeated failure stop future claims without deleting history

→ [Full guide](features/recurring-work-scheduler.md) — API, CLI, execution model, and scheduler guardrails

### API Endpoints

| Endpoint                            | Method | Description                     |
| ----------------------------------- | ------ | ------------------------------- |
| `/api/scheduler`                    | GET    | List scheduler items and events |
| `/api/scheduler/items/:id`          | GET    | Read one scheduler item         |
| `/api/scheduler/items/:id/run`      | POST   | Run one scheduler item now      |
| `/api/scheduler/items/:id/pause`    | POST   | Pause one scheduler item        |
| `/api/scheduler/items/:id/resume`   | POST   | Resume one scheduler item       |
| `/api/scheduler/items/:id/validate` | POST   | Validate one scheduler item     |
| `/api/scheduler/due/run`            | POST   | Run due scheduler items         |
| `/api/scheduler/drafts/preview`     | POST   | Compile an inactive preview     |
| `/api/scheduler/drafts`             | GET    | List latest inactive drafts     |
| `/api/scheduler/drafts`             | POST   | Save an inactive draft          |
| `/api/scheduler/drafts/:id`         | GET    | Read a draft revision           |

---

## Queue Intake Monitors

Policy-gated monitors that scan GitHub issue and PR queues, build bounded candidate packets, and decide the next safe action.

- **GitHub queue packets** — Monitor definitions specify repo, labels, issue/PR inclusion, interval, candidate cap, runner, mode, budget, sandbox preset, and stop conditions
- **Deterministic selection** — Candidates are scored by priority, assignment state, issue/PR readiness, and CI state; blocked labels, draft PRs, and failed checks become skipped-work reasons
- **Fail-closed execution** — Dry-run is the default. Assign-only and execute modes require watcher policy, budget, sandbox, auth, stop-condition, and workflow validation gates to pass
- **Visible circuit state** — Repeated failures trip the monitor health state and expose an action item instead of retrying indefinitely
- **Shared operations surfaces** — Queue monitors appear in Settings -> Queues, in the recurring scheduler, in `vk queue-monitors`, and in operations digest output

→ [Full guide](features/queue-intake-monitor.md) — monitor model, API, CLI, execution gates, and digest behavior

### API Endpoints

| Endpoint                          | Method | Description                         |
| --------------------------------- | ------ | ----------------------------------- |
| `/api/queue-monitors`             | GET    | List monitors, health, and events   |
| `/api/queue-monitors/:id`         | GET    | Read one monitor                    |
| `/api/queue-monitors/:id`         | PUT    | Update monitor mode and filters     |
| `/api/queue-monitors/:id/health`  | GET    | Read health and action item state   |
| `/api/queue-monitors/:id/explain` | GET    | Build a fresh packet without mutate |
| `/api/queue-monitors/:id/run`     | POST   | Run one monitor now                 |
| `/api/queue-monitors/:id/pause`   | POST   | Pause one monitor                   |
| `/api/queue-monitors/:id/resume`  | POST   | Resume one monitor                  |

---

## Efficient Polling

Optimized change-detection endpoint for agents that poll instead of using WebSocket. Shipped in v2.0.

- **Change feed** — `GET /api/changes?since=<ISO timestamp>` returns only tasks modified after the given timestamp
- **ETag support** — Responses include `ETag` headers; clients send `If-None-Match` to receive `304 Not Modified` when nothing changed
- **Minimal payload** — Returns only changed task IDs and their new status, reducing bandwidth
- **Agent-friendly** — Designed for headless agents that cannot maintain WebSocket connections
- **Complements WebSocket** — Use WebSocket for real-time UI updates; use `/api/changes` for lightweight agent polling

### API Endpoints

| Endpoint                   | Method | Description                                    |
| -------------------------- | ------ | ---------------------------------------------- |
| `/api/changes?since=<ISO>` | GET    | Get tasks changed since timestamp (ETag aware) |

---

## Approval Delegation

Vacation mode with scoped approval delegation and automatic routing. Shipped in v2.0.

- **Delegation rules** — Delegate approval authority to another agent or user for a defined period
- **Scoped delegation** — Restrict delegation to specific projects, task types, or priority levels
- **Automatic routing** — Approval requests automatically routed to the delegate when the primary approver is unavailable
- **Vacation mode** — Mark yourself as unavailable; all approvals reroute to your configured delegate
- **Audit trail** — All delegated approvals logged with both original approver and delegate for accountability

---

## Task Lifecycle Hooks

Event-driven automation for task status changes. Shipped in v2.0.

- **7 built-in hooks** — subtask-gate, assignee-required, blocked-reason, done-checklist, auto-archive, time-tracking, notification
- **8 lifecycle events** — created, status-changed, assigned, commented, time-started, time-stopped, subtask-completed, archived
- **Custom hooks API** — Register custom hooks that fire on lifecycle events
- **Hook configuration** — Enable/disable hooks, set parameters, define conditions

| Endpoint            | Method | Description                     |
| ------------------- | ------ | ------------------------------- |
| `/api/hooks`        | GET    | List all hooks                  |
| `/api/hooks`        | POST   | Register custom hook            |
| `/api/hooks/:id`    | PUT    | Update hook configuration       |
| `/api/hooks/:id`    | DELETE | Remove hook                     |
| `/api/hooks/events` | GET    | List available lifecycle events |

---

## GitHub Issues Sync

Bidirectional sync between GitHub Issues and your Kanban board.

- **Inbound sync** — Issues with the `kanban` label are automatically imported as tasks
- **Outbound sync** — Status changes push back to GitHub: done → close issue, reopen on todo/in-progress/blocked
- **Comment sync** — Comments are synced between GitHub Issues and task comments
- **Label mapping** — GitHub labels map to task fields: `priority:high` → priority, `type:story` → type
- **Circuit breaker** — Automatic failure detection and backoff for GitHub API calls (18 unit tests covering open/half-open/closed transitions, timeout behaviour, and error thresholds — added in v3.3.2)
- **Polling** — Configurable polling interval for checking new/updated issues
- **Configuration** — Stored in `.veritas-kanban/integrations.json`; sync state in `.veritas-kanban/github-sync.json`
- **`TaskGitHub` interface** — Shared type with `{issueNumber, repo, syncedAt?}` fields on synced tasks
- **API endpoints:**
  - `POST /api/github/sync` — Trigger manual sync
  - `GET /api/github/sync/status` — Last sync info (timestamp, counts, errors)
  - `GET /api/github/sync/config` — Get sync configuration
  - `PUT /api/github/sync/config` — Update sync configuration
  - `GET /api/github/sync/mappings` — List issue↔task mappings
- **CLI commands:** `vk github sync`, `vk github status`, `vk github config`, `vk github mappings`

---

## External Tracker Introspection

Configurable external work item mapping for trackers with custom schemas. GitHub sync remains the default path and is unchanged.

- **Adapter schema contract** — Tracker adapters report work item types, required/optional fields, project/area/team/iteration paths, state/priority/tag/assignee constraints, and dry-run/create capabilities.
- **Mock adapter first pass** — Ships a deterministic mock tracker so mapping, validation, dry-run, and UI workflows can be verified before adding a concrete provider.
- **Settings UI** — Settings -> Trackers can run introspection, choose default type/path/iteration/team values, map Veritas fields to tracker fields, validate a profile, and dry-run create payloads.
- **Mapping profiles** — Profiles store normalized mapping metadata only. Connection posture records whether credentials exist, but credential values are not persisted or returned.
- **Preflight validation** — Required fields, invalid work item types, invalid planning paths, and disallowed picklist/priority values are caught before create/update calls.
- **Approval-gated writes** — External work item creation requires an explicit approver, records metadata-only audit/activity entries, and stores a Veritas backlink on the source task in `externalWorkItems`.
- **API endpoints:**
  - `GET /api/integrations/trackers/schema` — Return the latest normalized schema
  - `POST /api/integrations/trackers/introspect` — Run adapter introspection
  - `GET /api/integrations/trackers/profiles` — List mapping profiles
  - `PUT /api/integrations/trackers/profiles/:id` — Save a mapping profile
  - `POST /api/integrations/trackers/profiles/:id/validate` — Validate a saved profile
  - `POST /api/integrations/trackers/profiles/:id/dry-run-create` — Build and validate a create payload without writing externally
  - `POST /api/integrations/trackers/profiles/:id/create` — Create a work item after explicit approval

---

## Activity Feed

Streamlined activity page focused on status history with real-time updates.

### Activity Page

Redesigned in v1.6.

- **Full-width status history** — Redesigned layout removes activity feed column, status history spans full width
- **Clickable task navigation** — Click any status history entry to open the task detail panel
- **Color-coded status badges:**
  - Agent statuses: `working`/`thinking` (green), `sub-agent` (purple), `idle` (gray), `error` (red)
  - Task statuses: `todo` (slate), `in-progress` (amber), `blocked` (red), `done` (blue)
- **Task title colors** — Title text colored to match the new status
- **Unified timeline** — Shows both agent status changes AND task status changes
- **Daily summary panel** — Retained above status history with utilization metrics
- **Keyboard accessible** — Enter/Space to activate clickable entries

### Core Features

- **Dedicated page** — Accessible from header nav via `ViewContext` for board ↔ activity navigation
- **Day grouping** — Status changes grouped by day with clear date headers
- **Real-time updates** — New status changes appear live via WebSocket
- **Agent field** — Entries include the `agent` field for attribution
- **Capacity** — MAX_ACTIVITIES increased from 1,000 to 5,000

---

## Daily Standup

Generate daily standup summary reports via API or CLI.

- **Standup endpoint** — `GET /api/summary/standup?date=YYYY-MM-DD&format=json|markdown|text`
- **Report sections:** Completed (tasks done that day), In-Progress (active work), Blocked (with reasons), Upcoming (next priorities), Stats (counts and velocity)
- **Multiple formats:**
  - `json` — Structured data for programmatic consumption
  - `markdown` — Formatted markdown via `generateStandupMarkdown()`
  - `text` — Plain text via `generateStandupText()`
- **CLI:** `vk summary standup` with flags:
  - `--yesterday` — Generate for previous day
  - `--date YYYY-MM-DD` — Generate for a specific date
  - `--json` — JSON output
  - `--text` — Plain text output

---

## Dashboard & Analytics

Real-time project metrics and telemetry.

Current v6 visual references live in [v6 Visual Tour](V6-VISUAL-TOUR.md).

### Dashboard Widgets

Shipped in v2.0.

- **Widget toggles** — Show/hide individual widgets via settings gear; preferences persisted in localStorage
- **Where Time Went** — Time breakdown by project, sourced from task-cost telemetry with color-coded bars
- **Activity Clock** — 24-hour donut chart showing agent work distribution, sourced from status-history transitions
- **Hourly Activity Chart** — Bar chart with per-hour event counts from status-history
- **Wall Time Toggle** — Total Agent Time + Average Run Duration with explanatory info tooltips
- **Session Metrics** — Session count, success rate, completed/failed/abandoned tracking
- **Markdown rendering** — Rich markdown in task descriptions and comments via MarkdownText component
- **Cost prediction** — Multi-factor cost estimation model (tokens, compute, overhead) for task budgeting
- **Timezone-aware metrics** — Server reports timezone in response `meta`; clients send `?tz=<offset>` for cross-region display

### Dashboard Enforcement Indicator

Added in v3.3.3. At-a-glance enforcement gate status on the dashboard.

- **Shield icon with gate count** — Color-coded: green (all active), amber (partial), gray (none)
- **Individual gate dots** — Green = active, gray = off for each enforcement gate
- **Dashboard status bar** — Renders alongside refresh timestamp

### Filter Bar

- **Time preset pills** — Today, 3 Days, 1 Week, 1 Month, WTD, MTD, YTD, All
- **Custom date range** — From/To date picker for precise filtering
- **Project filter** — Dropdown to filter by project
- **Export button** — Quick access to data export

### Analytics API

New endpoints for advanced metrics and visualization (v1.6):

| Endpoint                      | Description                                                         |
| ----------------------------- | ------------------------------------------------------------------- |
| `GET /api/analytics/timeline` | Task execution timeline with parallelism snapshots                  |
| `GET /api/analytics/metrics`  | Aggregate metrics (parallelism, throughput, lead time, utilization) |

**Timeline endpoint returns:**

- Start/end times from time tracking
- Task assignments and status history
- Parallelism snapshots (concurrent tasks over time)

**Metrics endpoint returns:**

- Parallelism factor (average concurrent tasks)
- Throughput (tasks completed per period)
- Lead time (creation to completion)
- Agent utilization (working time per agent)
- Efficiency metrics (tracked vs total time)

### Core Features

- **Task status overview** — Counts for each column with color-coded metric cards
- **Trend indicators** — Up/down/flat trends with percentage change compared to previous period
- **Blocked task breakdown** — Blocked task counts by category (feedback, technical snag, prerequisite, other)
- **Sprint velocity** — Track task completion rate over time
- **Cost budget tracking** — Token usage and cost metrics with budget cards
- **Run budget policy traces** — Budget threshold decisions are recorded as `budget-policy` governance traces and appear in workflow run detail, task timelines, work products, and completion packets
- **Agent comparison** — Side-by-side performance metrics across different AI agents (uses `apiFetch()` to properly unwrap the API envelope)
- **Drill-down panels** — Click any metric card to drill into tasks, errors, tokens, or duration details; focus rings use `ring-inset` to prevent clipping
  - **Tasks drill-down** — List of tasks matching the selected metric; clicking a task opens its detail panel (with API fallback for deleted tasks via `open-task` event)
  - **Errors drill-down** — Failed agent runs with error details
  - **Tokens drill-down** — Token usage breakdown by agent and task
  - **Duration drill-down** — Time distribution analysis
- **Trends charts** — Time-series charts for key metrics; rolling average line in vibrant cyan-teal for contrast with the purple theme; bar chart hover uses subtle muted fill instead of white flash
- **Status timeline** — Daily Activity (75%) + Recent Status Changes (25%) side-by-side layout
- **Section collapsing** — Dashboard sections apply `overflow-hidden` only when collapsed
- **Daily digest** — Summary of the day's activity: tasks completed/created, agent runs, token usage, failures and issues
- **Reconciled Operations Digest** — Current active/blocked/stuck state is
  labeled separately from windowed completions, runs, tokens, and observed
  runtime; board inventory, exclusion reasons, source IDs, and unknown metadata
  findings make every headline count auditable
- **Task-level metrics** — Per-task panel showing attempt history, token counts, duration, cost, and status timeline
- **Export dialog** — Export dashboard data for external analysis

---

## Telemetry & Metrics

Event-based telemetry system powering dashboard analytics.

- **Event types** — `run.started`, `run.completed`, `run.tokens`, and metadata-only `network.egress` decisions for tracking execution and network policy outcomes
- **Token tracking** — Input tokens, output tokens, cache tokens, and cost per run
- **Duration tracking** — Millisecond-precision run duration with 7-day cap validation (604,800,000 ms)
- **Retention policy** — Configurable retention period (default: 30 days) with automatic cleanup of old events
- **Compression** — NDJSON event files gzip-compressed after configurable threshold (default: 7 days)
- **Streaming reads** — Large telemetry files streamed instead of loaded into memory
- **Per-task metrics** — `GET /api/metrics/:taskId` returns attempt history, token counts, duration, and cost for a specific task
- **Aggregate metrics** — `GET /api/metrics` returns dashboard-level metrics with time-range filtering

---

## CLI

The `vk` command-line tool for terminal-first workflows. Manage your entire task lifecycle from the terminal.

> 📖 **Full CLI guide:** [CLI-GUIDE.md](CLI-GUIDE.md) — installation, every command, scripting examples, and tips.

### Workflow Commands

Composite commands that orchestrate multiple API calls into a single action.

| Command                  | Description                                                        |
| ------------------------ | ------------------------------------------------------------------ |
| `vk begin <id>`          | Sets in-progress + starts timer + updates agent status to working  |
| `vk done <id> "summary"` | Stops timer + sets done + adds comment + sets agent status to idle |
| `vk block <id> "reason"` | Sets blocked + adds comment with the block reason                  |
| `vk unblock <id>`        | Sets in-progress + restarts timer                                  |

**Under the hood**, `vk begin` orchestrates three API calls (PATCH status, POST time/start, POST agent/status) and `vk done` orchestrates four (POST time/stop, PATCH status, POST comments, POST agent/status). What previously required 6+ curl commands now takes 2.

### Task Commands

| Command             | Alias | Description                                                        |
| ------------------- | ----- | ------------------------------------------------------------------ |
| `vk list`           | `ls`  | List tasks with optional `--status`, `--type`, `--project` filters |
| `vk show <id>`      |       | Show task details (supports partial ID matching)                   |
| `vk create <title>` |       | Create a new task with `--type`, `--priority`, `--project` options |
| `vk update <id>`    |       | Update task fields (`--status`, `--title`, `--priority`, etc.)     |

### Sprint Commands

Added in v3.3.2.

| Command                 | Description                                |
| ----------------------- | ------------------------------------------ |
| `vk sprint list`        | List sprints (`--hidden` / `--json` flags) |
| `vk sprint create`      | Create a sprint with optional description  |
| `vk sprint update`      | Update label, description, or visibility   |
| `vk sprint delete`      | Delete a sprint (`--force` for non-empty)  |
| `vk sprint close`       | Archive completed tasks in a sprint        |
| `vk sprint suggestions` | Show sprints ready to archive              |

### Time Tracking Commands

| Command                                      | Description                                                    |
| -------------------------------------------- | -------------------------------------------------------------- |
| `vk time start <id>`                         | Start the time tracker for a task                              |
| `vk time stop <id>`                          | Stop the time tracker                                          |
| `vk time entry <id> <seconds> "description"` | Add a manual time entry (duration in seconds)                  |
| `vk time show <id>`                          | Display time tracking summary (total, running status, entries) |

### Comment Commands

| Command                               | Description                                    |
| ------------------------------------- | ---------------------------------------------- |
| `vk comment <id> "text"`              | Add a comment to a task                        |
| `vk comment <id> "text" --author Bot` | Add a comment with a custom author attribution |

### Agent Status Commands

| Command                      | Description                                             |
| ---------------------------- | ------------------------------------------------------- |
| `vk agent status`            | Show current agent status (idle, working, sub-agent)    |
| `vk agent working <id>`      | Set to working on a task (auto-fetches task title)      |
| `vk agent idle`              | Set agent status to idle                                |
| `vk agent sub-agent <count>` | Set sub-agent mode with the number of active sub-agents |

### Project Commands

| Command                                                        | Description                                              |
| -------------------------------------------------------------- | -------------------------------------------------------- |
| `vk project list`                                              | List all projects                                        |
| `vk project create "name" --color "#hex" --description "desc"` | Create a new project with optional color and description |

### Agent Commands

| Command                                                                             | Description                                         |
| ----------------------------------------------------------------------------------- | --------------------------------------------------- |
| `vk start <id>`                                                                     | Start an agent on a code task (`--agent` to choose) |
| `vk launch-preview <id>`                                                            | Preview immutable launch evidence without dispatch  |
| `vk workspace-trust scan <id>`                                                      | Inventory repository-controlled launch inputs       |
| `vk workspace-trust decide <id> --mode <mode> --inventory <digest> --reason <text>` | Record an exact-inventory trust decision            |
| `vk workspace-trust revoke <id> --inventory <digest> --reason <text>`               | Revoke the current workspace authorization          |
| `vk stop <id>`                                                                      | Stop a running agent                                |
| `vk agent:resume <id> --source-attempt <id> -m <text>`                              | Resume an exact provider conversation               |
| `vk agent:follow-up <id> --source-attempt <id> -m <text>`                           | Start a native follow-up turn                       |
| `vk agent:fork <id> --source-attempt <id> -m <text>`                                | Fork native provider history                        |
| `vk agent:steer <id> --attempt <id> -m <text>`                                      | Steer the exact active provider turn                |
| `vk agent:interrupt <id> --attempt <id>`                                            | Interrupt the exact active attempt                  |
| `vk agent:compact <id> --attempt <id>`                                              | Compact a supported provider conversation           |
| `vk agent:archive <id> --attempt <id>`                                              | Archive a supported provider conversation           |
| `vk agent:close <id> --attempt <id>`                                                | Close a supported provider conversation             |
| `vk agents:pending`                                                                 | List pending agent requests                         |
| `vk agents:status <id>`                                                             | Check agent running status                          |
| `vk agents:complete <id> -s --attempt-id <id> --manifest-digest <sha256:...>`       | Mark the matching agent attempt complete (success)  |
| `vk agents:complete <id> -f --attempt-id <id> --manifest-digest <sha256:...>`       | Mark the matching agent attempt complete (failure)  |

### Automation Commands

| Command                       | Alias | Description                        |
| ----------------------------- | ----- | ---------------------------------- |
| `vk automation:pending`       | `ap`  | List pending automation tasks      |
| `vk automation:running`       | `ar`  | List running automation tasks      |
| `vk automation:start <id>`    | `as`  | Start an automation task           |
| `vk automation:complete <id>` | `ac`  | Mark automation complete or failed |

### Scheduler Commands

| Command                      | Description                    |
| ---------------------------- | ------------------------------ |
| `vk scheduler list`          | List recurring scheduler items |
| `vk scheduler run-due`       | Run all due recurring work     |
| `vk scheduler run <id>`      | Run one scheduler item now     |
| `vk scheduler pause <id>`    | Pause one scheduler item       |
| `vk scheduler resume <id>`   | Resume one scheduler item      |
| `vk scheduler validate <id>` | Validate one scheduler item    |

### Queue Monitor Commands

| Command                          | Description                                     |
| -------------------------------- | ----------------------------------------------- |
| `vk queue-monitors list`         | List queue intake monitors                      |
| `vk queue-monitors run <id>`     | Run one monitor now                             |
| `vk queue-monitors explain <id>` | Build a fresh candidate packet without mutation |
| `vk queue-monitors health <id>`  | Show monitor health and action item state       |
| `vk queue-monitors pause <id>`   | Pause one monitor                               |
| `vk queue-monitors resume <id>`  | Resume one monitor                              |

### GitHub Sync Commands

| Command              | Description                                       |
| -------------------- | ------------------------------------------------- |
| `vk github sync`     | Trigger a manual GitHub Issues sync               |
| `vk github status`   | Show last sync status (timestamp, counts, errors) |
| `vk github config`   | View or update GitHub sync configuration          |
| `vk github mappings` | List issue↔task mappings                          |

### Utility Commands

| Command               | Description                                                                    |
| --------------------- | ------------------------------------------------------------------------------ |
| `vk summary`          | Project stats: status counts, project progress, high-priority items            |
| `vk summary standup`  | Daily standup summary (`--yesterday`, `--date YYYY-MM-DD`, `--json`, `--text`) |
| `vk notify <message>` | Create a notification (`--type`, `--title`, `--task` options)                  |
| `vk notify:check`     | Compatibility check only                                                       |
| `vk notify:pending`   | Get pending notifications formatted for Teams                                  |

All commands support `--json` output for machine consumption.

### Workflow Example

A complete task lifecycle from the terminal:

```bash
# Create a new task
vk create "Implement OAuth" --type code --project my-app

# Start working — sets in-progress, starts timer, marks agent working
vk begin <id>

# Work happens...

# Complete with summary — stops timer, sets done, adds comment, marks agent idle
vk done <id> "Added OAuth2 with Google and GitHub providers"
```

---

## MCP Server

Model Context Protocol server for AI assistant integration (Claude Desktop, OpenClaw, Cursor, Codex, etc.). 42 tools across task management, agent orchestration, automation, notifications, summaries, sprint management, comments, projects, and run-scoped tool control.

### Tools

| Tool                        | Description                                                 |
| --------------------------- | ----------------------------------------------------------- |
| `list_tasks`                | List tasks with optional status/type/project/sprint filters |
| `get_task`                  | Get task by ID (supports partial matching)                  |
| `create_task`               | Create a new task (supports sprint field)                   |
| `update_task`               | Update task fields (supports sprint field)                  |
| `archive_task`              | Archive a task                                              |
| `delete_task`               | Permanently delete a task                                   |
| `start_agent`               | Start an AI agent on a code task                            |
| `stop_agent`                | Stop a running agent                                        |
| `cancel_agent_recovery`     | Cancel an exact pending retry or fallback                   |
| `list_pending_automation`   | List automation tasks awaiting execution                    |
| `list_running_automation`   | List currently running automation tasks                     |
| `start_automation`          | Start an automation task via sub-agent                      |
| `complete_automation`       | Mark automation complete or failed                          |
| `create_notification`       | Create a notification for Teams delivery                    |
| `get_pending_notifications` | Get unsent notifications formatted for Teams                |
| `check_notifications`       | Compatibility check only                                    |
| `get_summary`               | Overall kanban summary (status counts, projects)            |
| `get_memory_summary`        | Task summary formatted for AI memory files                  |
| `list_sprints`              | List all sprints                                            |
| `get_sprint`                | Get a sprint by ID                                          |
| `create_sprint`             | Create a new sprint                                         |
| `update_sprint`             | Update sprint properties                                    |
| `delete_sprint`             | Delete a sprint                                             |
| `can_delete_sprint`         | Check whether a sprint can be safely deleted                |
| `reorder_sprints`           | Reorder sprints                                             |
| `get_archive_suggestions`   | Get sprints ready to archive                                |
| `close_sprint`              | Archive completed tasks in a sprint                         |
| `list_projects`             | List all projects                                           |
| `get_project`               | Get a project by ID                                         |
| `create_project`            | Create a project                                            |
| `update_project`            | Update project fields                                       |
| `delete_project`            | Delete a project                                            |
| `get_project_stats`         | Get project task counts and status breakdown                |
| `reorder_projects`          | Reorder projects                                            |
| `add_comment`               | Add a task comment                                          |
| `list_comments`             | List task comments                                          |
| `delete_comment`            | Delete a task comment                                       |

### Resources

| URI                     | Description                  |
| ----------------------- | ---------------------------- |
| `kanban://tasks`        | All tasks                    |
| `kanban://tasks/active` | In-progress and review tasks |
| `kanban://task/{id}`    | Single task by ID            |

### Integration

```json
{
  "mcpServers": {
    "veritas-kanban": {
      "command": "node",
      "args": ["/path/to/veritas-kanban/mcp/dist/index.js"],
      "env": { "VK_API_URL": "http://localhost:3001" }
    }
  }
}
```

---

## Security

Defense-in-depth security model with multiple authentication methods and hardened defaults.

### Authentication

- **JWT authentication** — Password-based user login with JWT session tokens
- **JWT secret rotation** — Secrets can be rotated; previous secrets remain valid during a grace period for seamless session continuity
- **Environment-based JWT secret** — `VERITAS_JWT_SECRET` env var overrides on-disk storage (never written to security.json)
- **Admin key** — Full-access API key via `VERITAS_ADMIN_KEY` (minimum 32 characters enforced)
- **Named API keys** — Multiple API keys with role assignment via `VERITAS_API_KEYS` (format: `name:key:role`)
- **Role-based access control** — Three roles: `admin` (full access), `agent` (read/write tasks and agents), `read-only` (GET only)
- **Localhost bypass** — Configurable unauthenticated localhost access with role assignment (`VERITAS_AUTH_LOCALHOST_ROLE`)
- **Multiple auth methods** — `Authorization: Bearer`, `X-API-Key` header, or `?api_key=` query param (for WebSocket)
- **Weak key detection** — Startup warnings for known weak defaults or keys under 32 characters
- **Password strength indicator** — Visual strength meter in the Security settings tab (weak/fair/good/strong/very strong)
- **Password change** — Change password from the Security settings tab with current password verification

### Workspace Execution Trust

- **Pre-launch inventory** - Scans repository-controlled harness instructions,
  provider configuration, MCP servers, hooks, language-server settings,
  workflows, extensions, skills, and agent definitions before an executable
  provider launch.
- **Stable identity** - Binds decisions to the canonical worktree, repository,
  Git common directory, and credential-redacted remote identity instead of a
  reusable path string.
- **Exact authorization** - Trusted, restricted, denied, and revoked records
  are actor-attributed and inventory-bound. Content drift, expiry, or revocation
  fails closed.
- **Restricted mode** - Requires enforced read-only filesystem access, disabled
  network, no task credentials, no project tool servers, and no external
  mutation.
- **Immutable launch evidence** - Records only redacted identity, inventory,
  capability, project-policy, and decision evidence, then rescans immediately
  before provider creation.

See
[Workspace Execution Trust](architecture/WORKSPACE-EXECUTION-TRUST.md).

### Network & Headers

- **CSP headers** — Content Security Policy via [Helmet](https://helmetjs.github.io/) with nonce-based script/style allowlisting and a documented `style-src-attr` exception for runtime React style attributes
- **CSP nonce middleware** — Per-request nonce generation for inline scripts and style elements
- **Rate limiting** — 300 requests/minute per IP (configurable via `RATE_LIMIT_MAX`); sensitive endpoints (auth, settings) limited to 15/min; localhost exempt
- **CORS origin validation** — Configurable allowed origins via `CORS_ORIGINS` env var
- **WebSocket origin validation** — Origin checking on WebSocket upgrade requests

### SSRF Protection

Added in v3.3.3. Server-side request forgery safeguards for all outbound webhook destinations.

- **URL validation** — All webhook URLs validated before outbound requests
- **Private IP blocking** — Prevents webhooks from targeting internal/private IP ranges (10.x, 172.16-31.x, 192.168.x, localhost, link-local)
- **DNS rebinding protection** — Resolved hostnames checked against private IP ranges after DNS resolution
- **Protocol restriction** — Only `http://` and `https://` protocols allowed for webhook targets

### Data Protection

- **MIME type validation** — Server-side file type validation for uploads via [multer](https://github.com/expressjs/multer)
- **Markdown sanitization** — XSS prevention via `sanitizeText()` on all user-generated content
- **Timing-safe comparison** — Credential comparison uses `crypto.timingSafeEqual` to prevent timing attacks
- **Credential redaction** — Sensitive fields stripped from task data in API responses
- **Path traversal protection** — Input validation to prevent directory traversal in file operations
- **Prototype pollution protection** — Settings validation prevents `__proto__` and constructor injection
- **Zod schema validation** — All API inputs validated with [Zod](https://zod.dev/) schemas (fully migrated to Zod 4 in v3.3.3)

---

## Performance

Optimizations spanning server, frontend, and data lifecycle.

### Server

- **In-memory task caching** — Tasks cached in memory with file-system watchers for invalidation
- **Config caching** — Configuration cached with write-through invalidation
- **Gzip compression** — Response compression via [compression](https://github.com/expressjs/compression) middleware
- **Pagination** — Archive and list endpoints support paginated responses
- **Summary mode** — Lightweight task summaries (fewer fields) for list views
- **WebSocket-aware polling** — Frontend reduces polling frequency when WebSocket is connected
- **Telemetry retention** — Configurable retention period (default: 30 days) with automatic cleanup of old events
- **Telemetry compression** — NDJSON event files gzip-compressed after configurable threshold (default: 7 days)
- **Cache-control headers** — `Last-Modified` and conditional response support
- **WebSocket broadcast batching** — Batch broadcasts to prevent event loop blocking under high-frequency update load (added in v3.3.3)

### Frontend

- **Lazy-loaded dashboard** — Dashboard with recharts + d3 (~800KB) split into a separate chunk, loaded on demand
- **Vendor chunk splitting** — 69% bundle size reduction via Vite code splitting
- **Lazy-loaded settings tabs** — Each of the 8 settings tabs loaded on demand with skeleton placeholders
- **Memoized task cards** — Custom `React.memo` comparison function avoids unnecessary re-renders from React Query refetches
- **Debounced saves** — Task edits debounced to reduce API calls
- **Loading skeletons** — Board, settings tabs, and dashboard show shimmer placeholders during load
- **Safe dashboard motion** — Data bars update without animating layout dimensions, dashboard expansion is immediate, and interactive card feedback uses an explicit 150 ms shadow transition with a reduced-motion override

---

## Settings & Customization

Settings edits are batched across sections and continue saving when you switch tabs or close Settings. If a save fails, the changes remain available in the current authenticated session and Settings shows a Retry action. A failed save is never labelled Saved.

Modular settings system with focused, permission-aware sections.

![6.4.0 Maintenance Center settings surface](assets/v6.4.0/maintenance-center.png)

The Maintenance API and CLI include governed SQLite journal conversion:
non-mutating previews, admin scheduling, restart-time exclusive execution,
verified backup and rollback, crash recovery, and visibly degraded single-host
compatibility policy with expiry/revocation and ownership locking. Rollback is
in-place while SQLite exclusivity is held; ambiguous post-close recovery fails
closed instead of replacing newer data from an older backup.

| Tab               | What It Controls                                                                                               |
| ----------------- | -------------------------------------------------------------------------------------------------------------- |
| **General**       | Application-wide preferences, appearance (Follow System, Light, or Dark)                                       |
| **Board**         | Column visibility and board layout                                                                             |
| **Tasks**         | Default values, auto-complete behavior                                                                         |
| **Agents**        | Agent CRUD (add/edit/remove), default agent selection, custom agent types with any string slug                 |
| **Data**          | Storage, telemetry retention settings                                                                          |
| **Notifications** | Per-event notification toggles (task complete, agent failed, review ready, etc.)                               |
| **Security**      | Password change with strength indicator, API key display                                                       |
| **Manage**        | Managed lists: projects, sprints, and task types with drag-to-reorder, rename, archive, and reference counting |

### Architecture

- **Lazy-loaded tabs** — Each tab loaded on demand with Suspense fallback skeletons
- **Error boundaries per tab** — Crash in one tab doesn't take down the dialog; recovery button to retry
- **Debounced auto-save** — Settings changes saved automatically with visual save indicator
- **Import/Export** — Backup all settings to JSON; restore with validation
- **Reset to defaults** — Per-section reset with confirmation
- **Managed list manager** — Reusable sortable list component with drag-and-drop reordering (used for projects, sprints, task types)
- **Compact layout** — Mobile section navigation stays in the dialog content flow, controls use touch-sized targets, and dense General settings stack instead of compressing explanatory copy

---

## API

RESTful API designed for both human and AI agent consumption.

### Versioning

- **Versioned paths** — `/api/v1/tasks` (canonical) and `/api/tasks` (backwards-compatible alias)
- **Version header** — Every response includes `X-API-Version: v1`
- **Client version request** — Clients may send `X-API-Version` header
- **Deprecation policy** — Breaking changes introduce a new version; previous version remains available during deprecation

### Endpoints

| Route Prefix                         | Description                                                   |
| ------------------------------------ | ------------------------------------------------------------- |
| `/api/v1/tasks`                      | Task CRUD, listing, reordering                                |
| `/api/v1/tasks/archived`             | Archive listing, restore                                      |
| `/api/v1/tasks/:id/time`             | Time tracking (start, stop, entries)                          |
| `/api/v1/tasks/:id/comments`         | Comments (add, edit, delete)                                  |
| `/api/v1/tasks/:id/subtasks`         | Subtask management                                            |
| `/api/v1/tasks/:id/attachments`      | File attachments (upload, download, delete)                   |
| `/api/v1/tasks/:id/checkpoint`       | Crash-recovery checkpointing (save, resume, clear)            |
| `/api/v1/tasks/:id/dependencies`     | Dependency graph (add, remove, traverse)                      |
| `/api/v1/tasks/:id/observations`     | Observational memory (add, view, delete)                      |
| `/api/v1/config`                     | Board configuration                                           |
| `/api/v1/settings`                   | Feature settings                                              |
| `/api/v1/agents`                     | Agent start, stop, status, attempts, completion               |
| `/api/v1/agent/status`               | Global agent status indicator                                 |
| `/api/v1/agent/delegation-violation` | Orchestrator delegation violation reporting                   |
| `/api/v1/automation`                 | Automation task lifecycle                                     |
| `/api/v1/diff`                       | Diff summaries and file diffs                                 |
| `/api/v1/conflicts`                  | Merge conflict status and resolution                          |
| `/api/v1/github`                     | GitHub PR creation and Issues sync                            |
| `/api/v1/github/sync`                | GitHub Issues sync (trigger, status, config, mappings)        |
| `/api/v1/integrations/trackers`      | External tracker introspection, mapping profiles, and dry-run |
| `/api/v1/summary`                    | Project summary, memory-formatted summary, and standup        |
| `/api/v1/summary/standup`            | Daily standup summary (json, markdown, text)                  |
| `/api/v1/notifications`              | Notification CRUD and Teams-formatted pending                 |
| `/api/v1/templates`                  | Task template management                                      |
| `/api/v1/task-types`                 | Custom task type management                                   |
| `/api/v1/projects`                   | Project list management                                       |
| `/api/v1/sprints`                    | Sprint list management                                        |
| `/api/v1/observations`               | Observation search across all tasks                           |
| `/api/v1/activity`                   | Activity log with filtering (agent, type, taskId, date range) |
| `/api/v1/activity/filters`           | Distinct agents and types for activity filter dropdowns       |
| `/api/v1/status-history`             | Task status history and daily summary                         |
| `/api/v1/preview`                    | Markdown preview rendering                                    |
| `/api/v1/telemetry`                  | Telemetry event recording and querying                        |
| `/api/v1/metrics`                    | Dashboard metrics and task-level metrics                      |
| `/api/v1/traces`                     | Request traces                                                |
| `/api/v1/digest`                     | Daily digest generation                                       |
| `/api/v1/changes`                    | Efficient polling change feed                                 |
| `/api/v1/agents/register`            | Agent registry (register, list, heartbeat, stats, deregister) |
| `/api/v1/agents/permissions`         | Agent permission levels and approval workflows                |
| `/api/v1/run-terminals`              | Approved run commands, handles, output, waits, and control    |
| `/api/v1/hooks`                      | Task lifecycle hooks (list, create, update, delete, events)   |
| `/api/v1/errors`                     | Error learning (record, search, stats)                        |
| `/api/v1/docs`                       | Documentation freshness (list, staleness, verify)             |
| `/api/v1/reports`                    | PDF report generation                                         |
| `/api/v1/deliverables`               | Scheduled deliverables view                                   |
| `/api/v1/shared-resources`           | Shared resources CRUD and mount/unmount                       |
| `/api/v1/doc-freshness`              | Documentation freshness tracking                              |
| `/api/v1/workflows`                  | Workflow CRUD and run management                              |
| `/api/v1/workflow-runs`              | Workflow run state, stats, and approval                       |
| `/api/v1/tool-policies`              | Tool policy CRUD and validation                               |
| `/api/v1/analytics`                  | Timeline and aggregate metrics                                |
| `/api/v1/chat/squad`                 | Squad chat messages                                           |

### Authentication Methods

1. `Authorization: Bearer <token>` header (JWT or API key)
2. `X-API-Key: <key>` header
3. `?api_key=<key>` query parameter (for WebSocket connections)

### Real-Time Updates

- **WebSocket server** — Real-time task change broadcasts on `ws://localhost:3001`
- **WebSocket connection indicator** — UI shows connected/disconnected status
- **Agent output streaming** — Live agent output over WebSocket
- **Broadcast service** — Centralized WebSocket message dispatch for task changes
- **Broadcast batching** — Batched broadcasts prevent event loop blocking under high-frequency updates (v3.3.3)

### Response Format

All responses use a standardized envelope format:

**Success:**

```json
{
  "success": true,
  "data": { ... },
  "meta": {
    "timestamp": "2026-02-01T00:00:00.000Z",
    "requestId": "uuid-v4",
    "timezone": "UTC-06:00",
    "utcOffset": -6
  }
}
```

**Error:**

```json
{
  "success": false,
  "error": {
    "code": "NOT_FOUND",
    "message": "Task not found",
    "details": { ... }
  },
  "meta": {
    "timestamp": "2026-02-01T00:00:00.000Z",
    "requestId": "uuid-v4"
  }
}
```

**Pagination** (on paginated endpoints via `sendPaginated` helper):

```json
{
  "success": true,
  "data": [ ... ],
  "meta": {
    "timestamp": "...",
    "requestId": "...",
    "page": 1,
    "limit": 25,
    "total": 142,
    "totalPages": 6
  }
}
```

- 4 typed error classes: `UnauthorizedError`, `ForbiddenError`, `BadRequestError`, `InternalError`
- `X-API-Version` header on all responses
- `X-Request-Id` header for request tracing
- `Last-Modified` headers for cache validation

---

## Notifications

Event-driven notifications with Teams integration.

- **Microsoft Teams integration** — Notifications formatted for Teams delivery with type-specific emoji icons
- **Notification types** — Agent complete (✅), agent failed (❌), needs review (👀), task done (🎉), high priority (🔴), error (⚠️), milestone (🏆), info (ℹ️)
- **Pending notifications queue** — Unsent notifications queued for batch delivery
- **Mark-sent tracking** — Track which notifications have been delivered
- **Compatibility** — `notify:check` returns zero counts without scanning tasks or creating notifications.
- **Per-event toggles** — Enable/disable notifications per event type in the Notifications settings tab
- **Notification enrichment** — Task title and project automatically attached when task ID provided

---

## Reverse Proxy Ready

Deploy Veritas Kanban behind nginx, Caddy, Traefik, or any reverse proxy. Added in v2.1.1.

- **`TRUST_PROXY` environment variable** — Set to `true`, `1`, or a comma-separated list of trusted proxy IPs/CIDRs
- **Correct client IP resolution** — With `TRUST_PROXY` enabled, Express reads the real client IP from `X-Forwarded-For` headers
- **Secure cookies** — When behind a TLS-terminating proxy, session cookies respect `X-Forwarded-Proto`
- **Rate limiting accuracy** — Rate limits apply to the real client IP, not the proxy's IP
- **WebSocket passthrough** — WebSocket connections work through reverse proxies with standard `Upgrade` header forwarding

### Example Configurations

**nginx:**

```nginx
location / {
    proxy_pass http://localhost:3001;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

**Environment:**

```bash
TRUST_PROXY=true
```

---

## Storage & Architecture

Deep storage modules decouple business logic from filesystem and SQLite details.

- **Repository contracts** — Persisted activity, progress, status history, deliverables, workflows, broadcasts, conflicts, delegation, ceremony, error analysis, permissions, lifecycle configuration, schedules, reflection, chat, tasks, telemetry, and managed content use explicit interfaces.
- **File and SQLite parity** — Both backends preserve validated schemas, containment, locking, atomic mutation, pagination, and migration behavior appropriate to each domain.
- **Service boundary gate** — Production services cannot introduce direct filesystem imports; authoritative reads and writes flow through the storage layer.
- **Canonical runtime paths** — `DATA_DIR` and `VERITAS_DATA_DIR`, legacy discovery, backup, integrity, migration, health, and Docker mounts resolve through the same path contract.
- **Extensibility** — Business services depend on domain operations instead of storage layout, allowing backend changes without duplicating product rules.

---

## Infrastructure & DevOps

Production-ready deployment and development tooling.

### Docker

- **Multi-stage build** — 5-stage Dockerfile (deps → build-shared → build-web → build-server → production)
- **Non-root execution** — Production image runs as non-root user
- **Alpine-based** — Minimal `node:22-alpine` base image
- **Layer caching** — Workspace config and lockfile copied first for optimal Docker layer caching
- **Frozen lockfile** — `pnpm install --frozen-lockfile` for reproducible builds
- **Path standardization** — Shared `paths.ts` utility ensures correct path resolution in containerized environments (v2.1.3)
- **Runtime state persistence** — Auth/config state routed through `getRuntimeDir()` and migrated on startup (v3.2)

### CI/CD

- **GitHub Actions** — CI pipeline on push to `main` and pull requests
- **Concurrency control** — In-progress runs cancelled when new commits push
- **Fast pull-request jobs** — Source-policy selection, lint and warning budget, typecheck, production build, dependency audit, CodeQL, and gitleaks
- **Milestone jobs** — Workspace tests, critical-path coverage, Playwright, desktop artifacts, load checks, and Docker contracts run for `ci:full`, scheduled, or manual milestones
- **Scheduled QA** — Weekly and manually triggered Playwright and k6 gates run outside the fast PR path
- **Release validation** — `pnpm validate:release` requires `--native-evidence` and `--native-app` for the clean packaged macOS candidate and checks root/shared/server/web/CLI/MCP/desktop versions, the release-major document set, built artifacts, and optional GitHub tag/release state. `--source-only` reports source preflight, not release acceptance.
- **pnpm caching** — Dependency cache for faster CI runs

### Development

- **Pre-commit hooks** — [Husky](https://typicode.github.io/husky/) triggers lint-staged on commit
- **lint-staged** — Runs ESLint on staged files
- **Gitleaks** — Pre-commit secret scanning via [gitleaks](https://gitleaks.io/) (`.pre-commit-config.yaml`)
- **Concurrent dev servers** — `pnpm dev` starts both web and API servers simultaneously
- **ESLint** — Linting across all packages with a ratchetable warning budget
- **TypeScript strict mode** — Full strict checking across the monorepo

### Observability

- **Structured logging** — [Pino](https://getpino.io/) for JSON-structured server logs with pretty-printing in development
- **Request ID middleware** — Unique ID assigned to every request for distributed tracing
- **Request traces** — Full request trace service for debugging
- **Graceful shutdown** — Clean service disposal on SIGTERM/SIGINT
- **Unhandled error handlers** — Catches unhandled rejections and exceptions at the process level

---

## Testing

Multi-layer, milestone-scoped verification strategy. Exact release counts live
in `docs/V6-RC-EVIDENCE-PACKET.md`; historical counts are not treated as current
proof.

### Unit Tests (Vitest)

- **Workspace coverage** — Server, web, CLI, MCP, shared contracts, and desktop packages are included in the canonical release gate.
- **Server coverage includes:**
  - All middleware (auth, rate limiting, request ID, API versioning, cache control, validation, response envelope, request timeout)
  - Core services (task, template, telemetry, notification, activity, sprint, diff, conflict, summary, status history, digest, attachment, text extraction, migration, managed list, broadcast, automation, blocking, failure alert, metrics, settings, JWT rotation, MIME validation, preview, trace, circuit breaker)
  - Route handlers (tasks, task archive, task comments, task subtasks, task time, auth, agent status, automation, config, notifications, templates, health, misc routes)
  - Schema validation (common, task mutation, auth, config, telemetry, metrics, time, archive, agent, feature settings, conflict, diff, preview)
  - WebSocket origin validation
  - Prometheus metrics (counters, gauges, histograms, registry, collector middleware)
  - Environment variable validation
  - Circuit breaker transitions (18 tests covering open/half-open/closed states — added in v3.3.2)
- **Frontend coverage includes:**
  - API client helpers and task operations
  - Custom hooks: useWebSocket, useKeyboard (keyboard shortcuts)
  - Components: KanbanBoard, TaskCard, ErrorBoundary, AgentStatusIndicator, WebSocketIndicator
  - Shared test utilities with mock factories and providers
  - HTML/XSS sanitization (sanitizeHtml, sanitizeText)

### End-to-End Tests (Playwright)

- **Chromium and WebKit projects** cover critical user flows at declared QA and release milestones.
- **Test suites include:**
  - Health check
  - Settings management
  - Task creation
  - Task detail panel
  - Task list/board
  - Task status transitions
- **Helpers module** for shared test utilities

---

## Accessibility

Working toward WCAG 2.1 AA compliance.

- **ARIA labels** — Applied to interactive elements: buttons, dialogs, form controls, navigation
- **Keyboard navigation** — Navigate with j/k, open with Enter, move directly with number keys, or press Space on a board card to pick it up and use arrow keys to reorder or cross columns; Escape cancels and restores focus
- **Keyboard shortcuts dialog** — Discoverable via `?` key with grouped shortcut reference
- **Focus management** — Focus trapped in dialogs and sheets; restored on close
- **Display preferences** — Dialog, sheet, alert, and Task Detail overlays remove
  blur and use solid materials for reduced-transparency users; increased-contrast
  mode strengthens backdrops, surface boundaries, muted text, and focus rings in
  light and dark themes
- **Reduced motion** — Dashboard data and expand/collapse state avoid vestibular layout animation; remaining interaction feedback resolves immediately when reduced motion is requested
- **Screen reader support** — Semantic HTML, ARIA roles, and descriptive labels throughout
- **Color contrast** — Dark and light mode palettes designed for readability; purple primary (`270° 50% 40%`) buttons with white text in dark mode
- **Skip navigation** — Keyboard users can navigate efficiently between sections
- **Sortable list accessibility** — Drag-and-drop lists in settings include keyboard-accessible reordering
- **Interactive cards** — Enter opens a task card; Space opens it when drag-and-drop is unavailable or starts keyboard drag when board sorting is enabled
- **Error boundaries** — Crash recovery UI accessible via keyboard

---

---

## v4.0 Features

### Agent Policy & Guard Engine

Define what agents are allowed to do. The Policy Engine lets you create configurable tool/action policies with guard rules, evaluated at runtime before any agent executes a tool or action. Every evaluation decision is logged for audit.

**Key capabilities:**

- Define policies scoped to a specific agent, project, or globally
- Guard rule actions: `allow`, `deny`, `require-approval`
- Configurable precedence: `deny-first` (default) or `allow-first`
- Policy conditions: match by tool name, action type, agent, project, or arbitrary metadata
- Every policy evaluation is logged in the built-in audit log
- `POST /api/policies/:id/evaluate` for programmatic pre-flight checks

**API endpoints:**

| Method   | Path                         | Description                         |
| -------- | ---------------------------- | ----------------------------------- |
| `GET`    | `/api/policies`              | List all policies                   |
| `POST`   | `/api/policies`              | Create a policy                     |
| `GET`    | `/api/policies/:id`          | Get a single policy                 |
| `PUT`    | `/api/policies/:id`          | Update a policy                     |
| `DELETE` | `/api/policies/:id`          | Delete a policy                     |
| `POST`   | `/api/policies/:id/evaluate` | Evaluate a policy against an action |

**Related:** `server/src/routes/policies.ts` · `shared/src/types/policy.types.ts` · `docs/SOP-agent-policy-engine.md`

---

### Decision Audit Trail with Assumption Tracking

Log structured decision records for every significant agent choice. Each decision captures the rationale, confidence score, supporting evidence, and stated assumptions. After execution, record the outcome to see whether the decision was sound and whether assumptions held.

**Key capabilities:**

- Structured records: decision text, confidence (0–100), risk score (0–100), evidence context, assumptions array
- Multi-model decision review sessions: task-launched sessions capture independent participant responses, critique rounds, final synthesis packets, versioned work products, and linked decision records
- Outcome recording: what happened, whether assumptions held, a retrospective rating
- Full-text search and filtering by agent, task, confidence range, and date range
- Queryable from MCP for agent self-review
- Aggregate analysis: frequency, confidence trends, assumption hit rate

**API endpoints:**

| Method  | Path                                   | Description                                            |
| ------- | -------------------------------------- | ------------------------------------------------------ |
| `GET`   | `/api/decisions`                       | List decisions (filterable by agent, task, confidence) |
| `POST`  | `/api/decisions`                       | Log a new decision                                     |
| `GET`   | `/api/decisions/:id`                   | Get a single decision                                  |
| `PATCH` | `/api/decisions/:id/assumptions/:idx`  | Update an assumption by index                          |
| `POST`  | `/api/decisions/reviews`               | Start a decision review session                        |
| `POST`  | `/api/decisions/reviews/:id/responses` | Record an independent participant response             |
| `POST`  | `/api/decisions/reviews/:id/critiques` | Record a critique-round response                       |
| `POST`  | `/api/decisions/reviews/:id/finalize`  | Create the final packet, work product, and decision    |

**Related:** `server/src/routes/decisions.ts` · `shared/src/types/decision.types.ts` · `docs/SOP-decision-audit-trail.md`

---

### Agent Output Evaluation & Scoring Framework

Define scoring profiles with weighted criteria and evaluate agent outputs against them. Get a composite score, per-scorer breakdown, and per-dimension explanations that make quality regressions auditable.

**Key capabilities:**

- Four bounded scorer types: `RegexMatch`, `KeywordContains`, `NumericRange`, `OccurrenceRatio`
- Regex evaluation runs outside the server event loop with input, pattern, and time limits
- Occurrence ratios use literal values and optional numeric normalization; arbitrary code is never evaluated
- Weighted scorers with optional `target`: `action`, `output`, or `combined`
- Composite scoring methods: `weightedAvg`, `minimum`, `geometricMean`
- Per-evaluation history with scorer-level breakdowns
- Attach evaluations to a task (`taskId`) or agent (`agent`) for trend analysis
- Phone layouts use a touch-sized list/detail flow with selection restoration
  and unsaved-change protection; desktop layouts retain the split-pane editor

**API endpoints:**

| Method   | Path                        | Description                          |
| -------- | --------------------------- | ------------------------------------ |
| `GET`    | `/api/scoring/profiles`     | List scoring profiles                |
| `POST`   | `/api/scoring/profiles`     | Create a profile                     |
| `GET`    | `/api/scoring/profiles/:id` | Get a profile                        |
| `PUT`    | `/api/scoring/profiles/:id` | Update a profile                     |
| `DELETE` | `/api/scoring/profiles/:id` | Delete a profile                     |
| `POST`   | `/api/scoring/evaluate`     | Evaluate an output against a profile |
| `GET`    | `/api/scoring/history`      | Get evaluation history               |

**Related:** `server/src/routes/scoring.ts` · `docs/SOP-output-evaluation.md`

---

### Behavioral Drift Detection & Alerting

Define metric baselines for agents and get alerted when behavior deviates beyond configured thresholds. Drift records track status lifecycle (`ok` → `warning` → `alert` → `resolved`) and timestamps for detection and resolution events.

**Key capabilities:**

- Track any numeric metric with a name, baseline, current value, and threshold
- Alert types: `z-score`, `percentage-change`, `absolute-deviation`
- Drift status lifecycle with automatic timestamp tracking
- Manual or programmatic resolution with notes
- Queryable by agent, status, and date range

**API endpoints:**

| Method | Path                                | Description                         |
| ------ | ----------------------------------- | ----------------------------------- |
| `GET`  | `/api/drift/alerts`                 | List drift alerts                   |
| `POST` | `/api/drift/alerts/:id/acknowledge` | Acknowledge a drift alert           |
| `GET`  | `/api/drift/baselines`              | List agent metric baselines         |
| `POST` | `/api/drift/baselines/reset`        | Reset baselines for an agent/metric |
| `POST` | `/api/drift/analyze`                | Trigger drift analysis for an agent |

**Related:** `server/src/routes/drift.ts` · `shared/src/types/drift.types.ts` · `docs/SOP-behavioral-drift-detection.md`

---

### User Feedback Loop with Sentiment Analytics

Collect feedback on agent outputs from users, tag it with sentiment and categories, and query aggregate analytics to identify patterns and improvement areas.

**Key capabilities:**

- Feedback items: content text, sentiment (`positive`/`neutral`/`negative`), category tags
- Link feedback to a task (`taskId`) and/or agent (`agent`)
- Analytics endpoint: sentiment breakdowns, trends over time, top categories
- Filter by agent, task, sentiment, date range
- Soft-delete support (feedback can be removed without breaking analytics history)

**API endpoints:**

| Method   | Path                      | Description                       |
| -------- | ------------------------- | --------------------------------- |
| `GET`    | `/api/feedback`           | List feedback items               |
| `POST`   | `/api/feedback`           | Submit feedback                   |
| `GET`    | `/api/feedback/:id`       | Get a single item                 |
| `DELETE` | `/api/feedback/:id`       | Delete a feedback item            |
| `GET`    | `/api/feedback/analytics` | Get aggregate sentiment analytics |

**Related:** `server/src/routes/feedback.ts` · `shared/src/types/feedback.types.ts` · `docs/SOP-user-feedback.md`

---

### Draggable & Resizable Dashboard Widget Grid

The dashboard is now fully customizable. Widgets can be repositioned via drag-and-drop and resized to fit your workflow. Layouts persist to `settings.json` so your arrangement survives page reloads and server restarts.

**Key capabilities:**

- Drag widgets to any grid position; snap-to-grid keeps layouts clean
- Resize handles on every widget; minimum and maximum size constraints per widget type
- Layout persistence via the settings API — no extra config needed
- Widget library: add/remove widgets from a catalog panel
- All existing widgets (task metrics, agent status, recent activity, squad chat) supported

**Related:** `web/src/components/DraggableWidgetGrid` · `docs/FEATURES.md` (this file)

---

### Prompt Template Registry with Version Control

A centralized library for managing prompt templates used across your agent fleet. Templates are versioned, variable-extracted, and usage-tracked. Roll back to any previous version with a single API call.

**Key capabilities:**

- Template CRUD with variable extraction: `{{variable_name}}` syntax auto-detected
- Full version history — every save creates an immutable version entry with optional changelog
- Rollback: promote any historical version to current
- Preview rendering: POST sample variable values and get the rendered prompt back
- Usage tracking: log which model, how many tokens, and the rendered output (optional)
- Stats endpoint: total uses, average tokens, most recent use

**API endpoints:**

| Method   | Path                                       | Description                              |
| -------- | ------------------------------------------ | ---------------------------------------- |
| `GET`    | `/api/prompt-registry`                     | List all templates                       |
| `POST`   | `/api/prompt-registry`                     | Create a new template                    |
| `GET`    | `/api/prompt-registry/:id`                 | Get a template                           |
| `PATCH`  | `/api/prompt-registry/:id`                 | Update a template (auto-versions)        |
| `DELETE` | `/api/prompt-registry/:id`                 | Delete a template                        |
| `GET`    | `/api/prompt-registry/:id/versions`        | List all versions of a template          |
| `GET`    | `/api/prompt-registry/:id/usage`           | Get usage history                        |
| `GET`    | `/api/prompt-registry/:id/stats`           | Get usage statistics                     |
| `GET`    | `/api/prompt-registry/stats/all`           | Aggregate stats across all templates     |
| `POST`   | `/api/prompt-registry/:id/render-preview`  | Render a preview with variable injection |
| `POST`   | `/api/prompt-registry/:id/record-usage`    | Record a usage event                     |
| `POST`   | `/api/prompt-registry/templates/:id/usage` | Log a template usage                     |

**Related:** `server/src/routes/prompt-registry.ts` · `shared/src/types/prompt-registry.types.ts` · `docs/SOP-prompt-registry.md`

---

### Global System Health Status Bar

A persistent header status bar that gives you a real-time overview of system health across three signal categories: system resources, agent availability, and operation success rate. Five health levels from `stable` to `alert` tell you at a glance when something needs attention.

**Key capabilities:**

- Five health levels: `stable` · `reviewing` · `drifting` · `elevated` · `alert`
- Three signal categories:
  - **System:** storage usage, disk space, memory
  - **Agents:** online vs offline agent counts
  - **Operations:** success rate, recent run counts
- Expand/collapse detail panel inline in the header
- Configurable thresholds via settings
- REST API for programmatic polling or external monitoring

**API endpoints:**

| Method | Path                    | Description                        |
| ------ | ----------------------- | ---------------------------------- |
| `GET`  | `/api/v1/system/health` | Get current system health snapshot |

**Related:** `server/src/routes/system-health.ts` · `shared/src/types/system-health.types.ts` · `web/src/components/SystemHealthBar` · `docs/SOP-system-health-monitoring.md`

---

_Last updated: 2026-03-21 · [Back to README](../README.md)_

### Find and link to settings

Use **Search settings** to find a category or control by its label or common terms such as theme, backup, token, and default agent. Arrow keys select a result; Enter opens its existing section and moves focus to the target. Empty results leave focus in the search field. Results respect the section and control permissions. Board Only is a focus preset, not a permission boundary: optional agent and automation results remain available, are marked optional, and follow core results.

Support links can append a settings fragment to the app URL, for example `/#settings/general/general-appearance`, `/#settings/maintenance/maintenance-backup`, or `/#settings/multi-user/multi-user-api-access`. Selecting a search result updates this fragment so the current URL can be copied. Closing Settings clears it. Links never perform the setting's action, and a control target that is unknown or unavailable falls back to an allowed section.

Data configures telemetry, budgets, and archiving; Maintenance contains backup, restore, logs, and storage tools; Manage contains task-data management. The existing categories have not moved.
