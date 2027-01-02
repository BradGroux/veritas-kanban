# VERITAS 7 handbook

For contributors and operators, the [7.0 release plan](v7/rust/README.md) explains the required Rust transition. Start the native preview from source with disposable data. The release remains on hold.

[VERITAS from Digital Meld](https://digitalmeld.io) was created by Brad Groux. VERITAS stands for Verifiable Execution, Reasoning, Intelligence, Task Automation & Strategy. *Veritas in actis.* Truth in action.

[Ask for support in GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a) · [Troubleshooting](TROUBLESHOOTING.md)

Start with [your first task](GETTING-STARTED.md) or [watch a workflow](v7/demos/README.md). If you already use 6.4, keep the old installation and a verified backup. Version 7 starts with separate storage. It cannot open a 6.4 database.

| I want to… | Follow this guide |
| --- | --- |
| Back up or restore a board | [Personal board](../standalone/README.md#recover-a-personal-board) · [Shared workspace](v7/rust/NATIVE.md#compare-an-existing-server-archive) · [Interrupted recording restore](v7/LOCAL-DEMO-STUDIO.md#resume-a-personal-board-restore) |
| Move from 6.4 | [Migration runbook](MIGRATION.md) · [Data dictionary and ERDs](v7/ENTITIES.md) |
| Choose Mac, browser or server | [Setup](GETTING-STARTED.md) · [Mac support](mac/README.md) · [Privacy](mac/PRIVACY.md) |
| Invite a teammate, sign in or recover access | [Private team setup](TEAM-BROWSER.md) · [Session controls](../standalone/README.md#access-in-settings) |
| Run a project from intake to review | [Journeys and recovery](v7/JOURNEYS.md) · [Workshop](../standalone/GUIDE.md#run-a-workshop) · [Keyboard](../standalone/README.md#keyboard-controls) |
| Check which work a plan covers | [Prepare a brief](v7/planning/apply.md) · [Practice a product launch](v7/planning/apply.md#practice-a-product-launch) |
| Collect separate opinions or recover a review | [Review rounds and decisions](v7/planning/rounds.md) · [Recover after an exception expires](v7/planning/rounds.md#recover-a-decision-after-an-exception-expires) |
| Preview a workflow or connect a local app | [Test both branches](v7/JOURNEYS.md#preview-a-workflow) · [Request a change and follow the receipt](v7/CONNECTION-CALLER.md) |
| Connect an app that runs elsewhere | [Turn on the address and give it a key](v7/HOSTED-APPS.md) |
| Draft a guide or record a demo in the local preview | [Project guides](v7/PROJECT-GUIDES.md) · [Local Demo Studio](v7/LOCAL-DEMO-STUDIO.md) |
| Use an agent for coding, chat or review | [Coding and chat setup](v7/PROVIDERS.md) · [Invite an agent to review a result](v7/PROVIDERS.md#invite-an-agent-to-review-a-result) · [Let an agent find, add and comment on tasks](v7/AGENT-TOOLS.md) |
| Find a procedure | [Browse all 19 procedures by task](#procedures-by-task) |
| Reuse procedures and teach an agent | [Worked examples](v7/examples/README.md) · [Skill standards](../standalone/docs/agent-skills.md) · [SOP versions](../standalone/README.md#versioned-procedures) |
| Resolve a collision or trace a decision | [Shared edits](../standalone/GUIDE.md#review-shared-changes) · [Audit log](../standalone/README.md#workspace-audit-log) · [Task history](../standalone/README.md#task-history) |
| Find a setting or change my avatar | [Settings](../standalone/GUIDE.md#find-settings) · [Profile](../standalone/GUIDE.md#update-your-profile) |
| Automate a shared workspace | [HTTP API](API-REFERENCE.md) · [Read workspace changes](v7/CONNECTION-READER.md) · [vk CLI](CLI-GUIDE.md) · [Port 6.4 scripts](API-WORKFLOWS.md) |
| Operate a server | [Rust configuration](v7/rust/NATIVE.md#build-and-start) · [Native recovery](v7/rust/NATIVE.md#rehearse-native-server-recovery) · [Node reference](../standalone/README.md) · [Node recovery](../standalone/README.md#scheduled-workspace-recovery) · [Capacity](../standalone/CAPACITY.md) |
| Fix a problem | [Troubleshooting](TROUBLESHOOTING.md) · [Private security reporting](../SECURITY.md) |
| Contribute to VERITAS | [Contribution guide](../CONTRIBUTING.md) · [Code of conduct](../CODE_OF_CONDUCT.md) · [Claude Code instructions](../CLAUDE.md) |
| Build, test or release | [AGENTS.md](../AGENTS.md) · [Engineering standards](v7/STANDARDS.md) · [Mac builds](../mac/README.md) · [Store](../mac/STORE.md) |
| Check terminology and scope | [Glossary](../standalone/TERMS.md) · [Roadmap](../standalone/ROADMAP.md) · [7.0 notes](releases/v7.0.0.md) |

## Procedures by task

In VERITAS, open **Library → SOPs → New SOP** and choose **Browse catalog or import**. Choose a starting point, adapt the steps to your project and check the result before you reuse it.

### Plan and assign work

- [Plan a backlog review](SOP-sprint-planning.md)
- [Delegate work](SOP-delegation.md)
- [Share reference material](SOP-shared-resources.md)
- [Turn feedback into a task](SOP-user-feedback.md)

### Coordinate the team

- [Team announcements](SOP-broadcasts.md)
- [Review agent conversations](SOP-squad-chat.md)
- [Review task transitions](SOP-lifecycle-hooks.md)
- [Prepare a task deliverable](SOP-deliverables.md)
- [Trace a decision](SOP-decision-audit-trail.md)

### Work with agents

- [Agent task workflow](SOP-agent-task-workflow.md)
- [Use Codex with a task](SOP-codex-integration.md)
- [Coordinate agent handoffs](SOP-multi-agent-orchestration.md)
- [Rebuild a staged workflow](SOP-orchestrator-pipelines.md)
- [Move prompt templates into skills](SOP-prompt-registry.md)

### Check quality and maintain the workspace

- [Evaluate agent output](SOP-output-evaluation.md)
- [Agent policy checks](SOP-agent-policy-engine.md)
- [Review changes in agent behavior](SOP-behavioral-drift-detection.md)
- [Check workspace health](SOP-system-health-monitoring.md)
- [Keep procedures current](SOP-documentation-freshness.md)

## Earlier versions

Use the [6.4 tree](https://github.com/BradGroux/veritas-kanban/tree/v6.4.0/docs) for the earlier Electron, React, CLI and MCP stack. The [design map](design/V7-JOURNEYS.md) records proposals. The journeys above describe the redesigned application. For [historical release notes](https://github.com/BradGroux/veritas-kanban/tree/v6.4.0/docs/releases), use the matching tag.

Two published notes link to files on `main` that changed after publication.

- For 6.0.1, use the [agent template from 6.0.1](https://github.com/BradGroux/veritas-kanban/blob/v6.0.1/docs/AGENTS-TEMPLATE.md).
- For 6.0.1 and 6.2.0, the [archived evidence packet](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/V6-RC-EVIDENCE-PACKET.md) records checks before publication. It still lists the 6.2.0 upload as pending. Check the [published 6.2.0 downloads](https://github.com/BradGroux/veritas-kanban/releases/tag/v6.2.0) for the final artifacts.

## Documentation maintenance

Brad Groux maintains the 7.0 planning and review guidance, including the in-app help, handbook, examples, release notes and recorded journeys. Recheck the affected steps whenever a label, permission or decision rule changes.

Keep public guides, versioned release sources, runtime templates, contributor policies and test fixtures in their respective directories. Keep earlier guide addresses and linked sections available as pointers to the original tag. Keep old screenshots and recordings in that tag. Keep private reports, credentials, raw audits and temporary handoffs outside the public tree. Run `node scripts/check-public-docs.mjs` after staging to verify categories, relative links and heading targets. It also checks GitHub file links to `main` and `v7.0.0` in Markdown and HTML against the local checkout. After publication, open those links on GitHub and verify the destination sections. Follow the [media contract](design/DOCUMENTATION-MEDIA-CONTRACT.md#veritas-7) for release captures.
