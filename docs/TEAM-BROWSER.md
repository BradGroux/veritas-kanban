# Join a private VERITAS 7 workspace

The [Rust release plan](v7/rust/README.md) retains private team access and revocation rules. Operators should use the setup commands that match the installed server.

## Choose where to sign in

On your own computer, choose **Open personal board** to work without an account. Anyone using that browser profile can open the board. To keep local work behind a password, create a workspace on the host instead. Its first account is the local owner. When remote sign-in is disabled, open the local address on the host computer.

A team uses its own server and accounts. A local owner needs a separate invitation to join someone else’s team. Connecting to Tailscale gives you a network route. You still need to sign in to VERITAS.

## Invite a person

An owner or admin verifies the recipient and chooses **Settings → People → New invitation** on the enrolled team server. For a new account, reserve a unique username and select Member, Reviewer or Read-only. For an existing account, use the current username and role. Owners and admins cannot receive these invitations. Select **I verified this recipient** and choose **Create invitation**. Choose **Copy link** and send it directly to the recipient. The link opens the join page with the username and code filled in. Someone using the Mac app needs the hostname, username and **Copy code** instead.

The page shows the address in the link. If it says the address only works on this computer, open VERITAS at the team’s private address and create the invitation there. A link works once and expires after 24 hours. Replace a lost link or revoke an unused invitation. The code is the part after `#`, which browsers don’t send to the server. Anyone holding the link can use it, so never include one in a support ticket.

Before confirming verification, contact the recipient through a channel you already trust and confirm the username and role. For a new member, the invitation reserves the username. They choose a password during acceptance, before their first sign-in. For an existing member, confirm their current username and have them enter their current password when accepting. This keeps their identity and role. If you remove a member, their outstanding invitation cannot restore access.

## Accept with the operator

1. Connect to the approved Tailscale network. Confirm the exact private hostname with the operator.
2. On Mac use **File → Connect to Team** (⇧⌘K) and enter the hostname alone. In a browser, open the invitation link. Check the host before entering anything.
3. In a browser, the username and code are filled in, so enter your display name. On Mac, choose **Join workspace** and enter all three. If the page says the invitation can’t be used, ask for a new link. For a new account, enter a password of at least 12 characters twice and save the recovery key offline. For an existing account, enter your current password twice. Your existing name and role stay the same. Sign in and verify the workspace name and role.
4. Ask a teammate to create a test task. Confirm both clients show the same task and appropriate controls. A personal board stays separate.

## End a browser session

Use **Settings → Access → Browser sessions** to end a selected session. Use **Sign out** for the current one. Closing a window can leave you signed in. Changing your password gives the current browser a new session and ends the old ones. It also invalidates agent tokens you issued. Signing out alone leaves those tokens active.

Browser sessions authorize live updates. An expired or revoked session stops receiving updates. After a role change the browser reconnects with its new permissions. Removing a member disables sign-in and ends access across browsers. There is no separate temporary suspension control. Agent API tokens can only read board totals over HTTP. They expire after 30 days and cannot subscribe to live updates.

## Know which access to revoke

| Access | How to end it |
| --- | --- |
| Browser session | In **Access**, match the browser, last activity and expiry. Choose **End session** and confirm. Other sessions stay signed in. |
| Agent API token | As an owner or admin, open **Settings → Personal → Find settings**, search for **API tokens** and choose **Members & API access**. Revoke the agent’s token there. Signing out of a browser leaves these tokens active. |
| Paired device from 6.4 | Revoke the pairing on the old host before retiring it. VERITAS 7 does not import pairings or issue device credentials. Sign in to the new workspace separately on each device. |

## Recover or disable access

Your recovery key appears once, after you create a workspace, join one or reset your password. Choose **Copy key** or **Download key**. The downloaded file names the workspace address and your username. Then choose **I saved my key** and type the last 4 characters from your copy. **Show my key again** takes you back until you finish. VERITAS doesn’t keep the key in the browser.

Use **Forgot password** with the recovery key and store its replacement. The owner can remove a member in **People**. Previous authorship remains. A removed identity cannot rejoin with the old credentials. For a lost owner key, see [native operator reset](v7/rust/CLI.md#move-an-existing-script).

## Remove old sign-in settings

Before starting a 7.0 server, remove `VERITAS_ADMIN_KEY`, `VERITAS_API_KEYS` and any enabled `VERITAS_AUTH_LOCALHOST_BYPASS` from its environment. Keep your original 6.4 configuration with the protected rollback copy. The new server stops before opening its database if it finds these settings. Use operator enrollment for the first owner and invitations for teammates.

## Set up one team server

```mermaid
flowchart LR
  A[Mac team window] --> C[Private HTTPS over Tailscale]
  B[Team browser] --> C
  C --> D[Proxy with WebSocket forwarding]
  D --> E[Team server on loopback]
  E --> F[(Team SQLite database)]
```

For a container, follow the [container team setup](v7/CONTAINERS.md#set-up-a-team). On a native host, follow the [native enrollment commands](v7/rust/NATIVE.md#exercise-team-access-on-loopback) with disposable data. Reserve a separate empty data directory and loopback port. Compare the planned hostname, workspace ID, name and owner before enrollment. Finish owner recovery on loopback and verify the workspace before exposing the team endpoint.

### Connect the proxy

Use a private HTTPS proxy only for the dedicated team port. Preserve Host, Origin and WebSocket upgrades. Set X-Forwarded-Proto to https. With the planned host, data path and port configured, run `vk operator check-tailnet`. Stop on a mismatch. Keep the personal port private. Verify login, updates and sign-out from another authorized device. If updates stall, check the WebSocket upgrade before retrying any edit.

Setup, joining, sign-in and recovery share a limit of 50 attempts per server and 12 per username, ignoring case. Each counter resets 60 seconds after its first attempt. If you see HTTP 429, wait a minute before retrying. Changing the forwarded address does not change the limit.

If the proxy fails, disable its route and return to the previous proxy configuration. Confirm local access before reopening the route. If you also need to restore data, follow [native workspace recovery](v7/rust/NATIVE.md#compare-an-existing-server-archive).

## Plan for a small team

Read the [capacity methodology](../standalone/CAPACITY.md). Rehearse backup and restore on an isolated directory before onboarding real users. Check permissions with a second account and use fictional work for any recording.
