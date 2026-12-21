# Work vocabulary v1

> Design history. Proposed behavior can differ from the shipped interface. See the [VERITAS 7 handbook](../README.md) for current instructions.

This glossary defines the shared language for the 7.0 work experience. It describes existing contracts and proposed extensions. It adds no required fields to a task. A title is enough to start. Use links to existing records when more context is useful.

The current task model stores helper assignments in `agent` and `agents` and a project name in `project`. The optional `assignment` field records human responsibility separately. #1957 tracks the optional project guide.

## People and work

| Term       | Meaning and identity                                                                                              | Relationship and lifecycle                                                                                                                                                   |
| ---------- | ----------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Person     | A human identity with a workspace membership and permissions. A display name is not an identity.                  | A person may belong to several workspaces. Membership can be active or removed. Recheck access on every action.                                                              |
| AI helper  | A configured agent or harness that can perform work. Registry name, provider and model describe different things. | A task can be assigned to a helper. Each attempt records the executing agent. Availability can change independently of assignment.                                           |
| Model      | The model identifier used by a provider for a run.                                                                | A helper can use different models over time. Record the actual model on the attempt when known. A model has no workspace authority.                                          |
| Assignment | The accountable owner of a task. Human responsibility and agent execution are separate.                           | A task has at most one primary assignee. Reviewers and watchers are optional. Reassignment does not transfer an active execution lease.                                      |
| Task       | A unit of work identified by its task ID. Title, status and optional checks describe the work.                    | A task may have zero or more attempts, checks, comments and deliverables. Built-in statuses are todo, in-progress, blocked, done and cancelled. Custom statuses may exist.   |
| Attempt    | One execution of work, identified by an attempt ID within its task.                                               | An attempt moves from pending or running to complete or failed in TaskAttempt. Recovery and cancellation have separate records. A retry has a distinct identity.             |
| Result     | The outcome reported for an attempt.                                                                              | CompletionResult records the reported outcome and evidence. One task may have many attempt results. A successful report does not itself grant approval.                      |
| Check      | A condition used to decide whether the result meets the goal.                                                     | A task may have zero or more VerificationStep entries. A durable goal can also name required completion requirements. A check can be evaluated again against a newer result. |
| Decision   | An authorized choice about a specific action or result.                                                           | RunApprovalRequest binds a decision to a workspace, task and attempt. A pending request can be resolved once. New content may require a new decision.                        |

## Context and reusable work

| Term      | Contract or extension                                                                                                         | Relationship and lifecycle                                                                                                                    |
| --------- | ----------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Project   | Task.project is an optional string today. Stable project identity and preferences are planned in #1886.                       | A task may belong to one project. Projects group tasks without requiring an organization hierarchy.                                           |
| Goal      | DurableGoalRoot identifies a task or workflow. A plain desired result can be written in a task description.                   | A durable goal has completion requirements and evidence. It can pause, block, complete, cancel or fail. Plain text never starts continuation. |
| Service   | A system a project depends on. No required service registry is introduced.                                                    | A project guide may link to several services as optional context in #1957.                                                                    |
| Component | A part of a service or project, such as a web form.                                                                           | A guide can link components to services and tasks. #1957 defines the optional guide representation.                                           |
| Playbook  | Reusable steps and checks for recurring work. WorkflowDefinition has an ID and version. Task templates supply initial values. | #1958 adds immutable playbook versions. Many tasks can use one version. Editing a version creates a new version.                              |
| Policy    | A rule governing an action or transition. Existing policy and approval contracts govern execution.                            | #1961 extends optional ready and done checks. #1962 records bounded exceptions for waivable checks. Hard controls remain enforced.            |
| Test      | A repeatable check of behavior. Task evidence and verification statuses can reference a test result.                          | A result may cite several tests. Record the test outcome and source. A test alone does not approve a release.                                 |
| Artifact  | A produced item such as a document, file or build. WorkProduct and deliverable contracts represent outputs.                   | A task may have many work products and versions. Evidence timeline links identify the source. Preserve provenance and access restrictions.    |

## Future records

These names describe extensions for later milestones. Use links to existing records until those contracts are implemented.

| Term     | Planned relationship                                                                                                                           |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| Release  | #1967 groups accepted deliverables into a shared release. A release may contain many deliverables. Record publication and recovery separately. |
| Incident | #1970 records a problem, its owner and recovery. Link affected releases and tasks. Track open through resolved.                                |
| Lesson   | #1983 captures a reviewed observation linked to the original work. #1984 can propose a playbook change. Keep approval and rollback explicit.   |
| Cost     | #1976 and #1977 aggregate usage and cost per accepted result. Link usage to attempts and record the currency and unknown amounts.              |

## Examples

A solo newsletter starts as “Send the June newsletter.” Add the goal “Readers can register” and a check to test the signup link. The author attaches the draft as a work product. A person checks the link and records the result. No model, project or workflow is required.

A team creates “Fix sign-in redirect” in the portal project. Alex owns the task and an AI helper runs an attempt using a recorded model. The attempt produces a patch and test evidence. Jo reviews the exact result. A failed test leads to a new attempt. The task retains its history and the prior decision.

## Contract references

- [Task, attempts, checks and review](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/types/task.types.ts)
- [Task envelope and completion evidence](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/types/task-envelope.types.ts)
- [Agent registry](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/types/agent-registry.types.ts)
- [Durable goals](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/types/durable-goal.types.ts)
- [Workflow definitions](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/types/workflow.ts)
- [Run approvals](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/types/run-approval.types.ts)
- [Work products](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/types/work-product.types.ts)
- [Evidence timeline](https://github.com/BradGroux/veritas-kanban/blob/4a72f7af945529eb6d6ea79640d2b9b99f5415e5/shared/src/types/evidence.types.ts)

## Task assignment in 7.0

Existing tasks stay unassigned. No data rewrite is required. SQLite stores assignment in task JSON and file storage uses the same object in frontmatter. CLI and MCP clients can continue sending partial changes. Omitting assignment preserves it. No helper, creator or current viewer becomes the owner automatically.

To set people on an active task, send a complete `assignment` with the current task revision in `If-Match`. Use the workspace ID and creation timestamp from the authorized profile and user IDs from that workspace. Send `assignment: null` to clear people. Omit unused roles.

```json
{
  "assignment": {
    "workspaceId": "local",
    "workspaceCreatedAt": "2026-09-07T12:00:00.000Z",
    "assigneeId": "user-1",
    "reviewerId": "user-2",
    "watcherIds": ["user-3"]
  }
}
```

Owners, admins and members can own, review or watch work. Reviewers can review and watch. Read-only people can watch. These references grant no access, transfer no session or attempt, and send no invitations. Reassignment checks active membership again. An old reference in an export stays bound to the original workspace record. A task-only import into a different workspace requires explicit reassignment even if both servers use the local ID. A full store restore retains the original identities. Treat exported IDs as private data.

## Work links v1

Use `GET /api/v1/tasks/:id/links`, `vk links <taskId>` or the MCP tool `task_links` with an exact task ID. The response contains a version, task ID and links. A dependency has one stable ID in both directions. Check, attempt and linked commit IDs are scoped to the task. Only active readable targets appear. A missing link does not establish that the work never existed.

To replay an exported dependency, send its task ID in the URL and the following fields to `POST /api/v1/tasks/:id/links` on the same server. Use the existing target's exact ID.

```json
{
  "version": 1,
  "workspaceId": "local",
  "action": "add",
  "kind": "depends_on",
  "targetId": "task_example"
}
```

The CLI equivalent is `vk links task_draft add depends_on task_example`. MCP accepts the source as `id` plus `action`, `kind` and `targetId`. Use `remove` to unlink. Repeating a successful edit preserves revisions. The reverse direction is `blocks`. Other kinds come from their original records and cannot be written here. Legacy blockers appear without a migration.

Each server exposes one store named `local`. IDs are meaningful only within that store. Never replay an export into another server based on matching IDs. No owner, access grant or task content travels with a link. SQLite commits both revisions together. File storage holds both locks and compensates a failed second write. A process crash between file writes can require recovery from backup.
