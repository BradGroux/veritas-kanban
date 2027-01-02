# Troubleshoot VERITAS 7

```mermaid
flowchart TD
  A[Missing work] --> B{Did you see Saved?}
  B -->|Draft saved| C[Open My work and check Drafts on the original device]
  B -->|Saved| D[Check workspace, profile and address]
  D --> E[Clear filters and search by title]
  E --> F[Check Backlog and Archive]
  B -->|Unsure| G[Keep the editor open]
  G --> H{Is Download my copy available?}
  H -->|Yes| I[Choose Download my copy]
  H -->|No| J[Copy the unsaved text somewhere private]
  I --> K[Compare the current revision before retrying]
  J --> K
```

| Symptom | First check | Safe recovery |
| --- | --- | --- |
| VERITAS rejects a personal backup | Check whether you chose **Download my copy**. That file contains only part of the board. | Keep the original profile intact. Use **Settings → Personal → Backups → Download personal backup**, then **Check a backup**. [Restore on a fresh board](../standalone/README.md#recover-a-personal-board). |
| A restore stopped while copying recordings | Reopen the same profile and check whether your tasks are there. | If they are, play a recording before you retry. If the board is empty, [check the file and resume safely](v7/LOCAL-DEMO-STUDIO.md#resume-a-personal-board-restore). |
| Empty board after an upgrade | Verify app version, profile, port and selected workspace. | Reopen 6.4 for earlier work. Use the original browser address for browser data. Avoid clearing storage. |
| A Mac coding client is missing or fails setup | Check that the client is signed in and visible to the installed action. | [Update the coding action](v7/PROVIDERS.md#updating-and-checking-the-installed-action) and run Check setup again. For Claude Code check `claude auth status`. For Pi choose Pi (ChatGPT) in Run to edit code. |
| ChatGPT via Codex needs a login | Check `codex login status` for a ChatGPT session. | Run `codex login`, choose ChatGPT and review the request again. OpenAI uses separate API billing. |
| Grok reports an exhausted balance | Review the usage limit on the connected plan. | Wait for available usage before trying again. Check Results before repeating an assignment. |
| Team connection fails | Check the private hostname and Tailscale connection. | Ask the operator to check enrollment, HTTPS and WebSocket forwarding. Never bypass a certificate error. |
| Invitation fails | Compare the reserved username and server address. | Have an admin replace the expired or used code privately. |
| Password lost | Locate the latest offline recovery key. | Choose **Forgot password?** and reset your password. Copy or download the replacement key, choose **I saved my key** and type its last 4 characters. Other sessions end. [Operator recovery](TEAM-BROWSER.md#recover-or-disable-access) covers a lost owner key. |
| A save stalls | Check connectivity and whether the server acknowledged the edit. | Keep the tab open. If offered, choose **Download my copy** before refreshing. Otherwise copy your unsaved text somewhere private. Compare the current revision before retrying. |
| Two edits conflict | Inspect Changed by both. | Choose fields separately, apply and reopen. [Reconciliation](../standalone/GUIDE.md#review-shared-changes) covers another intervening edit. |
| A task cannot finish | Check prerequisites, unfinished subtasks, required proof and reviewer. | Resolve blockers or request review from the assigned person. |
| A setting is missing | Check the current role, workspace and Board only mode. | Use Find settings. Team accounts cannot launch local host agents. |
| A model request appears stuck | Check Queue, approval, pause state and run budget. | Inspect the last confirmed attempt before repeating the request. |
| A previous result is missing | Check **Results → Previous versions**. For a review decision, open its evidence in History. | If you can edit the unfinished task, choose **Restore as draft** on the previous version and review it before saving. |
| An archived item is missing | Check the original project and Library category. | Use Undo promptly. For server recovery, restore a verified backup separately. |

[Ask for support in GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a). Include the version, platform, workspace type and repeatable steps in a report. Remove private task content, keys, cookies and hostnames. [Security reporting](../SECURITY.md) covers confidential issues.

## Bookmarks from 6.4

Each link opens the original 6.4 instructions. For 7.0, see the [migration guide](MIGRATION.md) and [script migration examples](API-WORKFLOWS.md#port-an-existing-64-script).

<a name="installation--build"></a>
<a name="macos-desktop-upgrade"></a>
<a name="docker"></a>
<a name="data--storage"></a>

**Installation in 6.4** · [Installation & Build](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#installation--build) · [macOS Desktop Upgrade](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#macos-desktop-upgrade) · [Docker](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#docker) · [Data & Storage](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#data--storage)

<a name="networking--proxies"></a>
<a name="ssh-tunnel--proxy-requests-not-recognized-as-localhost"></a>
<a name="websocket-issues"></a>
<a name="authentication--rate-limiting"></a>

**Connections in 6.4** · [Networking & Proxies](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#networking--proxies) · [SSH tunnel / proxy requests not recognized as localhost](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#ssh-tunnel--proxy-requests-not-recognized-as-localhost) · [WebSocket Issues](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#websocket-issues) · [Authentication & Rate Limiting](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#authentication--rate-limiting)

<a name="agent-integration"></a>
<a name="mcp-server-connection-issues"></a>
<a name="ui--frontend"></a>
<a name="dev-reliability-ports-hangs-and-restarts"></a>
<a name="useful-commands"></a>

**Tools in 6.4** · [Agent Integration](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#agent-integration) · [MCP server connection issues](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#mcp-server-connection-issues) · [UI & Frontend](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#ui--frontend) · [Dev Reliability (ports, hangs, and restarts)](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#dev-reliability-ports-hangs-and-restarts) · [Useful Commands](https://github.com/BradGroux/veritas-kanban/blob/v6.4.0/docs/TROUBLESHOOTING.md#useful-commands)
