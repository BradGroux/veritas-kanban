# Join a private VERITAS 7 workspace

## Invite a person

An owner or admin verifies the recipient and chooses **Settings → People → New invitation** on the enrolled team server. Reserve a unique username and select Member, Reviewer or Read-only. Send the private address, username and single-use code directly to the recipient. The invitation expires after 24 hours. Replace a lost code or revoke an unused invitation. Never include codes in a support ticket.

## Accept with the operator

1. Connect to the approved Tailscale network. Confirm the exact private hostname with the operator.
2. On Mac use **File → Connect to Team** (⇧⌘K) and enter the hostname alone. In a browser open the supplied HTTPS URL. Check the host before entering anything.
3. Choose **Join workspace**. Enter the reserved username, code, display name and a new password. Save the recovery key offline. Existing members use their current login. Sign in and verify the workspace name and role.
4. Ask a teammate to create a test task. Confirm both clients show the same task and appropriate controls. A personal board stays separate.

## End a browser session

Use **Settings → Access → Browser sessions** to end a selected session. Use **Sign out** for the current one. Closing a window can leave you signed in. Changing your password keeps this session and ends the others. Revoke API tokens separately.

## Recover or disable access

Use **Forgot password** with the recovery key and store its replacement. The owner can remove a member in **People**. Previous authorship remains. A removed identity cannot rejoin with the old credentials. For a lost owner key, see [operator recovery](../standalone/README.md#small-teams).

## Set up one team server

```mermaid
flowchart LR
  A[Mac team window] --> C[Private HTTPS over Tailscale]
  B[Team browser] --> C
  C --> D[Proxy with WebSocket forwarding]
  D --> E[Team server on loopback]
  E --> F[(Team SQLite database)]
```

Follow the [enrollment commands](../standalone/README.md#separate-team-installation) on the host. Reserve a separate empty data directory and loopback port. Compare the planned hostname, workspace ID, name and owner before enrollment. Finish owner recovery on loopback and verify the workspace before exposing the team endpoint.

### Connect the proxy

Use a private HTTPS proxy only for the dedicated team port. Preserve Host, Origin and WebSocket upgrades. Set X-Forwarded-Proto to https. With the planned host, data path and port configured, run `node server.js check-tailnet` in standalone. Stop on a mismatch. Keep the personal port private. Verify login, updates and sign-out from another authorized device. If updates stall, check the WebSocket upgrade before retrying any edit.

## Plan for a small team

Read the [capacity methodology](../standalone/CAPACITY.md). Rehearse backup and restore on an isolated directory before onboarding real users. Check permissions with a second account and use fictional work for any recording.
