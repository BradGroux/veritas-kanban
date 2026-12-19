# Sign in to a team board

Open the HTTPS address supplied by your team operator. Enter the username and password they issued to you. You can create or update tasks when your role permits it. Open the session menu and choose **Security Settings** to change your password or sign out a browser. Changing your password ends all your browser sessions. Paired devices and API tokens have separate controls.

If the sign-in screen says browser passwords are unavailable, check the server address with the operator. The password for a personal installation works only on that installation. A personal board works offline without a team account.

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

## Recover or disable access

Remove the upstream from the proxy and stop the team process. Preserve a private stopped-writer backup, including attachments. Use [offline account administration](architecture/REMOTE-BROWSER-PASSWORD-SESSIONS.md#offline-account-administration) to preview and confirm a reset or revocation. Restart in isolation and confirm audit delivery, sign-in and rejection of the old session. If startup reports unresolved audit entries, repair storage before retrying. Never delete pending entries to start the server.

For rollback, leave the proxy route and team process stopped. Remove the opt-in setting. A shared root deliberately refuses to start as a personal server. Resume a personal installation only with its own original data and environment. Follow [offline recovery](MIGRATION-RECOVERY.md) for data loss. Recovered team copies are for offline review and cannot resume old credentials.

## Check a build locally

With the production builds, Playwright Chromium and OpenSSL available, run `node scripts/smoke-team-browser.cjs` and `node scripts/smoke-team-browser.cjs 127.0.0.1 --expire` from the repository root. Both tests use a temporary TLS certificate and loopback sockets. The second uses explicit proxy trust and exercises idle expiry. Check the actual proxy address and firewall separately on the deployment host.
