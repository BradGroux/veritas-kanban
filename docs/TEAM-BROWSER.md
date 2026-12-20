# Sign in to a team board

In 7.0, use a web browser to work on a shared board. The packaged desktop app runs your personal board. Its remote validation step checks whether a server is reachable and leaves the desktop board on your Mac.

Open the HTTPS address supplied by your team operator in your browser. Enter the username and password they issued to you. You can create or update tasks when your role permits it. Open the session menu and choose **Security Settings** to change your password or sign out a browser. Changing your password ends all your browser sessions. Paired devices and API tokens have separate controls.

If the sign-in screen says browser passwords are unavailable, check the server address with the operator. The password for a personal installation works only on that installation. A personal board works offline without a team account.

## End a browser session

In **Security Settings**, find **Browser sessions**. Match the browser, sign-in time, last activity and expiry. The current browser is marked. After a server restart you may only see the times. Choose the session and confirm sign-out. All tabs sharing that session lose access. Other sessions stay signed in.

Owners can also use **Member browser sessions** for other members. Administrators can manage ordinary member, reviewer and read-only sessions. Only an owner can end another administrator or owner's session. Signing out one session still allows a fresh login. To withdraw access, remove membership or use the operator recovery procedure below.

## Plan for a small team

[Local capacity measurements](testing/team-capacity.md) verified 10 simultaneous users with 100 tasks and two synthetic agents on one Apple M5 host. With 25 users, ordinary edits and reviews exceeded four seconds at the 95th percentile. Test your own workload and network before inviting a larger group.

## Set up one team server

Use a dedicated machine account on a POSIX host with local SQLite storage. Keep the personal server separate. Stop any existing team process and follow [Create an isolated team workspace](architecture/REMOTE-BROWSER-PASSWORD-SESSIONS.md#create-an-isolated-team-workspace). The dry run and confirmed setup use the same HTTPS origin. Keep the returned data root private.

Build the shared package, server and web client from the same checkout. Use a clean environment for this service. Set these values for the server process, replacing the sample address, data root and stable host identifier.

```dotenv
NODE_ENV=production
HOST=127.0.0.1
PORT=3001
TRUST_PROXY=loopback
DATA_DIR=/private/teams/team-REPLACE_WITH_RETURNED_DIRECTORY
VERITAS_STORAGE=sqlite
VERITAS_SQLITE_TOPOLOGY=single-host
VERITAS_SQLITE_HOST_ID=team-host-01
VERITAS_REMOTE_MODE=true
VERITAS_AUTH_ENABLED=true
VERITAS_AUTH_LOCALHOST_BYPASS=false
VERITAS_PUBLIC_ORIGIN=https://team.example.org
VERITAS_BROWSER_WORKSPACE_ID=local
VERITAS_BROWSER_PASSWORD_ENABLED=true
```

Supply independent, randomly generated values for `VERITAS_ADMIN_KEY` and `VERITAS_JWT_SECRET` through your service's protected environment. Generate each with `openssl rand -hex 32`. Keep them stable across restarts. Leave `VERITAS_DATA_DIR`, `VERITAS_SQLITE_PATH`, and OpenAI sign-in unset. The ID `local` identifies the single workspace inside this isolated store. Run one process with `pnpm --filter @veritas-kanban/server start`. Check `/api/health` before allowing traffic.

### Connect the proxy

Terminate TLS at the proxy. Serve the app, API and WebSocket on the same origin. With the loopback settings above, run the proxy on the same host. This example belongs inside an existing nginx TLS server block for the exact public name. Reject other host names at the edge.

```nginx
location / {
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Host team.example.org;
    proxy_set_header X-Forwarded-Host team.example.org;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header Forwarded "";
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
}
```

For a separate proxy on a protected network, set `HOST` to the backend's private address, for example `10.20.0.5`. Change the upstream address to match. Set `TRUST_PROXY` to the proxy's exact peer address, for example `10.20.0.4`. Permit only that proxy to reach the backend port. Keep the network private and protect traffic in transit. The proxy must overwrite forwarded values, including the single client address. Wildcard trust, numeric hop counts and forwarded address lists are unsupported. Preserve the port in both host headers when the public origin uses a nonstandard port.

Verify sign-in, reload and a live task update in two browser windows. Sign out and verify both windows sharing the cookie return to sign-in. The default idle limit is 24 hours and the absolute limit is 14 days. Set `VERITAS_BROWSER_IDLE_SECONDS` and `VERITAS_BROWSER_ABSOLUTE_SECONDS` to positive whole seconds to change them. The idle limit cannot exceed the absolute limit, which is capped at 30 days. Status checks and socket traffic do not renew access. Protect the browser profile like a credential. The service does not provide MFA or email recovery.

## Invite a person

1. An owner or administrator opens **Members & Permissions** from the session menu. Enter the recipient's email, choose a role and create an invitation. The default expiry is seven days. Only an owner can invite another owner.
2. Send the one-time code privately to that person. VERITAS sends no email. **Resend** creates a new code and invalidates the old one. Revoke an invitation to cancel it. Accepted and revoked invitations stay in the history.
3. The recipient contacts the operator and supplies the code privately. The operator checks the person and the exact email through a separately trusted channel, such as an established voice call. A code or an email match alone is insufficient. Confirm the intended workspace, manager and role with the recipient before continuing.

### Accept with the operator

Stop the server and all writers. Keep a private backup. Choose a new stable user ID for a first-time recipient. For a previously verified identity without a membership, use its existing ID and matching email. The operator command refuses removed or disabled users, existing memberships and previously enrolled credentials. Check the account history before resolving any conflict.

Use a private file or secret manager for the code. Keep the code out of command arguments, shell history, URLs and chat. Example commands assume the operator has set `TEAM_DB` to the full path of the team's `.veritas-kanban/veritas.db` and `CODE_FILE` to a private file containing only the code.

```sh
pnpm --filter @veritas-kanban/server team-invitation --database "$TEAM_DB" --user sam --email sam@example.org --dry-run < "$CODE_FILE"
```

Check the preview with Sam. Replace `--dry-run` with `--confirm` followed by its digest and supply the same code on standard input. Confirmation retains a private database backup, creates the identity if necessary and accepts membership once. It grants no session and sets no password.

Next, preview enrollment with the same user ID.

```sh
pnpm --filter @veritas-kanban/server browser-account --database "$TEAM_DB" --action enroll --user sam --login sam --dry-run
```

Repeat with the new review digest and the recipient's initial password on protected standard input. Use a unique password of at least 15 characters and at most 72 UTF-8 bytes. Restart the team server. Sam signs in at the team's HTTPS address and changes the initial password in **Security Settings**. A person with an active membership and forgotten password needs an operator reset instead of another invitation.

## Recover or disable access

Remove the upstream from the proxy and stop the team process. Preserve a private stopped-writer backup, including attachments. Use [offline account administration](architecture/REMOTE-BROWSER-PASSWORD-SESSIONS.md#offline-account-administration) to preview and confirm a reset or revocation. Restart in isolation and confirm audit delivery, sign-in and rejection of the old session. If startup reports unresolved audit entries, repair storage before retrying. Never delete pending entries to start the server.

For rollback, leave the proxy route and team process stopped. Remove the opt-in setting. A shared root deliberately refuses to start as a personal server. Resume a personal installation only with its own original data and environment. Follow [offline recovery](MIGRATION-RECOVERY.md) for data loss. Recovered team copies are for offline review and cannot resume old credentials.

## Check a build locally

With the production builds, Playwright Chromium and OpenSSL available, run `node scripts/smoke-team-browser.cjs` and `node scripts/smoke-team-browser.cjs 127.0.0.1 --expire` from the repository root. Both tests use a temporary TLS certificate and loopback sockets. The second uses explicit proxy trust and exercises idle expiry. Check the actual proxy address and firewall separately on the deployment host.

Run `node scripts/smoke-team-browser.cjs loopback --invite` to check invitation replacement, stopped-writer acceptance, enrollment and two independent accounts on disposable data.
