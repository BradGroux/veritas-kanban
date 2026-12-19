# Team workspaces in VERITAS 7.0

[7.0 milestone](https://github.com/BradGroux/veritas-kanban/milestone/24) · [Remote browser sessions #1765](https://github.com/BradGroux/veritas-kanban/issues/1765) · [Gallery](README.md#team-workspaces-and-remote-sign-in) · [Prototype](Veritas-7.html)

The goal is a self-hosted workspace where several people can share a board, assign work to people and agents, and review results. Personal use stays local by default. The first target is a single authoritative server with SQLite and teams of 2–25 people. This is a sizing target pending load tests.

## Try the design

Open **Team workspaces** in the sidebar. The personal and team boards have separate sample data. Reload to clear the sample team session. Use Reset preview to clear saved personal board preferences as well.

1. As Alex, open **People**. Change Taylor’s invitation role, review the invitation and accept it. The next screen asks Taylor to sign in separately.
2. In **Remote sign-in**, choose Sam Rivera. Open **TM-42**. Compare the human assignee, executing agent, reviewer and watcher. Mention Jo in a reply, then open **Inbox**.
3. Edit the team note and simulate a simultaneous edit. Compare the two values before choosing one.
4. Switch to Jo Park and review TM-42. Try Eli Chen to see the read-only version. An approval in this example completes the sample task.
5. Return to Alex Morgan. In **Sessions**, revoke another browser session or simulate your own expiring. Disable remote login and preview the message before sign-in. Reset the sign-in example to continue.

All identities, invitation states, presence, role checks, sessions and live updates are simulated in memory in one tab. The disabled password field accepts no input. No email is sent, no user is authenticated, and no shared server is created. The released [remote access guidance](../docs/V6-UPGRADE-INSTALL-ADMIN-GUIDE.md#remote-and-multi-user-administration) still applies.

## Delivery sequence

| Scope                      | Required behavior                                                                                                                                                           | Acceptance evidence                                                                                                                                          |
| -------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Remote sign-in             | Support a single self-hosted owner and invited users on the configured HTTPS origin. Keep local-owner access separate.                                                      | Complete the #1765 checks below before enabling the feature.                                                                                                 |
| Team membership            | Reuse the [identity model](../docs/IDENTITY-RBAC.md) and [membership routes](../server/src/routes/identity.ts). Bind invitations to their intended recipient and workspace. | Two browsers accept, switch and leave workspaces. Expired, reused and revoked invitations fail. Protect the last owner.                                      |
| Shared task responsibility | Distinguish assignee, executor, reviewer and watchers. Keep agent credentials independent.                                                                                  | Test reassignment and revocation during an active run. Bind each approval to the authorized reviewer, exact action and revision. Invalidate stale approvals. |
| Collaboration              | Deliver mentions, subscriptions, comments, presence and activity to authorized users. Reuse task revisions to detect concurrent writes.                                     | Two independent clients edit the same field. Preserve the losing draft and offer an explicit resolution. Test disconnect, reconnect and membership removal.  |
| Personal compatibility     | Keep setup optional and isolate workspace data, cached searches, notifications and preferences.                                                                             | Upgrade and restore a personal workspace without opening a network listener or enabling remote login. Verify paired devices and scoped tokens still work.    |

## Release checks for #1765

- Require explicit server enablement and a configured same-origin HTTPS reverse proxy for the browser, API and WebSocket. Default to disabled. Explain an unsupported configuration before collecting a password. Document proxy setup, bounded trust, recovery and rollback.
- Use persisted user and session IDs. Rotate session IDs at login and privilege changes. Use Secure, HttpOnly cookies with an appropriate SameSite policy. Enforce origin and CSRF checks, rate limits and bounded session lifetime. Keep credentials out of URLs and logs.
- Revalidate active identity, session, workspace membership and permission for REST requests, WebSocket establishment, protected messages and outgoing subscriptions. Never expand the legacy loopback password session into remote administrator access.
- Test logout, expiry, explicit revocation, password change, account disablement, membership removal and permission downgrades. Exercise existing live connections and fresh connections for every case. Stop unauthorized events immediately and clear inaccessible views.
- Verify a real browser can load and refresh the board, read tasks, receive changes and reconnect through HTTPS without a desktop client or a pasted API token. Test rejected requests, wrong origins, untrusted forwarding headers and isolation across workspaces.
- Run concurrency and recovery tests under representative team load. Record measured latency, contention, restart behavior and backup restoration. Keep #1765 open until the production implementation passes.

Security references include the OWASP guidance on [session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html), [CSRF protection](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html) and [WebSocket security](https://cheatsheetseries.owasp.org/cheatsheets/WebSocket_Security_Cheat_Sheet.html).
