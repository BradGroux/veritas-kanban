# Veritas Kanban v5 Visual Tour

These archived examples show the v5 interface. For VERITAS 7, see the [current walkthroughs](v7/demos/README.md). For the intervening release, see the [v6 tour](V6-VISUAL-TOUR.md).

## Desktop Board And Workflow

![The v5 board, Workflows page and Views menu](assets/v5/v5-board-to-workflow.gif)

The recording moves from the board to an empty Workflows page and opens the Views menu. Board Chat stays open below both pages.

![Four columns, task counts and the agent registry](assets/v5/v5-board-overview.png)

The [desktop shell capture](assets/v5/v5-desktop-shell.png) duplicates the board image. The sample cards and agent indicators illustrate the layout. They disagree about which agents are busy, so use a run record to verify execution.

## Workbench And Chat

![Workbench with Board Chat selected beside Squad Chat](assets/v5/v5-workbench-panel.png)

![A pinned decision with two acknowledgements and two replies](assets/v5/v5-squad-chat-threaded-coordination.png)

The Squad Chat search for “release” shows a pinned decision about VK-769, two replies and a completion message.

![Notifications showing communication health and the Teams adapter](assets/v5/v5-squad-chat-human-reply-adapter.png)

The example shows local chat working, the webhook disabled and a Microsoft Teams adapter set to manual thread mapping.

## Agent Provider Settings

![Installed agents with OpenAI Codex selected as the default](assets/v5/v5-agent-providers.png)

This workspace shows Codex enabled and both Ollama profiles disabled. For supported installation and permissions today, use the [7.0 provider guide](v7/PROVIDERS.md).

## Task Work View

![Details tab of a release task assigned to OpenAI Codex](assets/v5/v5-task-work-view.png)

The task drawer shows the description, priority, agent, subtasks and completion criteria for a Mac release task.

## Maintenance Center

![Health checks and storage usage in the v5 Maintenance Center](assets/v5/v5-maintenance-center.png)

The sample shows a log warning and a cleanup preview count. The recent runs panel has zero runs, so its displayed success rate provides no evidence of a successful run.

## Mobile/PWA

![Phone board with filters above the task list](assets/v5/v5-mobile-pwa-board.png)

![The mobile board followed by an empty Board Chat](assets/v5/v5-mobile-pwa-flow.gif)

The recording opens Board Chat. Runs and Settings appear in the navigation bar only.

## Documentation Use

For historical context, see the [v5 GA checklist](V5-GA-CHECKLIST.md), [admin guide](V5-UPGRADE-INSTALL-ADMIN-GUIDE.md), [release notes](V5-RELEASE-NOTES.md) and [evidence packet](V5-RC-EVIDENCE-PACKET.md).
