# Troubleshoot VERITAS 7

```mermaid
flowchart TD
  A[Missing work] --> B{Did you see Saved?}
  B -->|Draft saved| C[Open My work and check Drafts on the original device]
  B -->|Saved| D[Check workspace, profile and address]
  D --> E[Clear filters and search by title]
  E --> F[Check Backlog and Archive]
  B -->|Unsure| G[Keep the editor open and download a copy before retrying]
```

| Symptom | First check | Safe recovery |
| --- | --- | --- |
| Empty board after an upgrade | Verify app version, profile, port and selected workspace. | Reopen 6.4 for earlier work. Use the original browser address for browser data. Avoid clearing storage. |
| Team connection fails | Check the private hostname and Tailscale connection. | Ask the operator to check enrollment, HTTPS and WebSocket forwarding. Never bypass a certificate error. |
| Invitation fails | Compare the reserved username and server address. | Have an admin replace the expired or used code privately. |
| Password lost | Locate the latest offline recovery key. | Use Forgot password. Save the new key and sign in again. [Operator recovery](TEAM-BROWSER.md#recover-or-disable-access) covers a lost owner key. |
| A save stalls | Check connectivity and whether the server acknowledged the edit. | Keep the tab open. Download your copy before refreshing. Compare the current revision before retrying. |
| Two edits conflict | Inspect Changed by both. | Choose fields separately, apply and reopen. [Reconciliation](../standalone/GUIDE.md#review-shared-changes) covers another intervening edit. |
| A task cannot finish | Check prerequisites, unfinished subtasks, required proof and reviewer. | Resolve blockers or request review from the assigned person. |
| A setting is missing | Check the current role, workspace and Board only mode. | Use Find settings. Team accounts cannot launch local host agents. |
| A model request appears stuck | Check Queue, approval, pause state and run budget. | Inspect the last confirmed attempt before repeating the request. |
| A previous result is missing | Expand the corresponding decision in History. | Reopen the previous result as a draft and review before saving. |
| An archived item is missing | Check the original project and Library category. | Use Undo promptly. For server recovery, restore a verified backup separately. |

[Ask for support in GitHub Q&A](https://github.com/BradGroux/veritas-kanban/discussions/categories/q-a). Include the version, platform, workspace type and repeatable steps in a report. Remove private task content, keys, cookies and hostnames. [Security reporting](../SECURITY.md) covers confidential issues.
