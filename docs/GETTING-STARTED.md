# Your first task in VERITAS 7

The [7.0 release plan](v7/rust/README.md) requires a native server. Until it is verified, use the current source instructions below and keep your existing installation.

[VERITAS from Digital Meld](https://digitalmeld.io) was created by Brad Groux. VERITAS stands for Verifiable Execution, Reasoning, Intelligence, Task Automation & Strategy. *Veritas in actis.* Truth in action.

[Install on Mac with Homebrew, a GitHub download or the App Store](../README.md#install-veritas) · [Run from source](../README.md#quick-start)

## Manual setup

```mermaid
flowchart TD
  A{Sharing across devices?} -->|Yes| B[Join the same team server]
  A -->|No| C{Where will you work?}
  C -->|Mac app| D[Personal Board in the app]
  C -->|Browser without a login| E[Bookmark the personal address]
  C -->|Local login| F[Create an owner and save the recovery key]
```

For Mac, open VERITAS and choose **Personal Board**. No server is required. Use [Mac support](mac/README.md) for keyboard shortcuts and data removal.

For the browser, install Node.js 24 or newer. From a copy of the 7.0 source tree, run these commands in a terminal.

```sh
cd standalone
npm ci
npm start
```

Leave the terminal running. Open [Personal board](http://127.0.0.1:7030/?personal). On the first visit, open **Settings → Access** and wait for **Ready to reopen offline** before disconnecting. Bookmark the exact address. Switching profiles, changing the port or replacing 127.0.0.1 with localhost can open a different board. Clearing site data can erase the original.

For a local account, open [the root address](http://127.0.0.1:7030/) instead and create the first owner privately. Store the recovery key offline. A password-protected workspace uses the server database. Protect the data directory and [back it up](../standalone/README.md#back-up-and-recover-a-used-workspace). For a team, [join your operator’s installation](TEAM-BROWSER.md).

## Finish a task

1. Press **N** or choose **New task**. Enter **Verify checkout on Safari**. Keep the defaults and choose **Create task**.
2. Check that the title opens in the task. Test checkout in Safari, then complete the task.
3. Refresh. Open the same project or search for the title. Verify the completed state. If the task disappears, check the workspace and filters before recreating it.

## Import issues in 7.0

**Issue imports go one way.** You choose a GitHub JSON, Jira CSV or Linear CSV export. VERITAS reads the file locally and saves the new tasks to the destination workspace when you apply the preview. It copies the reference and title. It never polls the tracker or sends edits back. Importing a file requires no tracker token or GitHub Actions workflow. Check any separate automation before retiring your old server.

Try the [sample exports](v7/examples/README.md) in a disposable project. Choose **Projects → Import issues**, select a destination, then preview the file. Check the identifiers, titles and skipped rows before applying. Confirm the new tasks are unassigned in To do. Importing again should skip the same references. **Review batch** explains which unchanged tasks Undo can archive. Edited or linked tasks need individual review.

[Continue with the journeys](v7/JOURNEYS.md) · [Troubleshooting](TROUBLESHOOTING.md)

## Bookmarks from 6.4

Each link opens the original 6.4 instructions. For 7.0, see the [migration guide](MIGRATION.md) and [script migration examples](API-WORKFLOWS.md#port-an-existing-64-script).

<a name="prerequisites-30-seconds"></a>
<a name="installation--setup-wizard"></a>
<a name="sanity-checks--quick-fixes"></a>

**Setup in 6.4** · [Prerequisites (30 seconds)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#prerequisites-30-seconds) · [Installation & Setup Wizard](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#installation--setup-wizard) · [Sanity Checks & Quick Fixes](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#sanity-checks--quick-fixes)

<a name="create-your-first-task-ui-path"></a>
<a name="create-your-first-task-apicli-path"></a>
<a name="whats-next"></a>
<a name="documentation-freshness--repo-rules"></a>

**First task in 6.4** · [Create Your First Task (UI path)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#create-your-first-task-ui-path) · [Create Your First Task (API/CLI path)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#create-your-first-task-apicli-path) · [What's Next?](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#whats-next) · [Documentation Freshness & Repo Rules](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#documentation-freshness--repo-rules)

<a name="connect-an-agent--agent-pickup-checklist"></a>
<a name="multi-repo--multi-agent-notes"></a>
<a name="openclaw-browser-relay-optional"></a>
<a name="shared-resources--prompt-registry"></a>

**Agents in 6.4** · [Connect an Agent + Agent Pickup Checklist](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#connect-an-agent--agent-pickup-checklist) · [Multi-Repo / Multi-Agent Notes](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#multi-repo--multi-agent-notes) · [OpenClaw Browser Relay (Optional)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#openclaw-browser-relay-optional) · [Shared Resources & Prompt Registry](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/GETTING-STARTED.md#shared-resources--prompt-registry)
