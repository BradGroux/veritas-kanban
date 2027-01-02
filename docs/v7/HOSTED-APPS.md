# Connect a hosted app

A hosted app runs on someone else's computer. Give it a lasting key so it can ask for one kind of change in one project. You still review each change. The app never gets your board, your sign-in or your settings.

This is off until you turn it on. Use the Rust server. An app on the same computer as VERITAS needs only a [local connection](CONNECTION-CALLER.md).

| | This computer | Hosted app |
| --- | --- | --- |
| Lasts | 15 minutes | 30 days, or 1 to 90 |
| Request limit | 1 to 100 | 1 to 1,000 |
| After you sign out or restart VERITAS | Ends | Keeps working |
| Address | The one you use for VERITAS | A separate HTTPS address |

## Turn on the address

Hosted apps reach VERITAS through a name on the public internet. Choose one that differs from your team's private name. You need control of its DNS and an HTTPS proxy on the VERITAS computer.

1. Set the name and a free local port, then restart VERITAS.

   ```sh
   VERITAS_APPS_HOST=apps.example.com VERITAS_APPS_PORT=7031 vk serve --data DIRECTORY
   ```

   The port defaults to 7031. VERITAS listens for the proxy on this computer only. It prints both addresses when it starts.

2. Point the proxy at that port. It must keep the original `Host`, replace `X-Forwarded-Proto` with `https` and leave out `Forwarded`. For example, with Caddy:

   ```text
   apps.example.com {
     reverse_proxy 127.0.0.1:7031
   }
   ```

   Add the port to `VERITAS_APPS_HOST` only if the public address uses one other than 443, such as `host.example.ts.net:8443`.

3. Check the address from another network. A browser should get `Not found.` for the main page.

Never point this proxy at port 7030. That port serves the whole app.

For a container, add the port and both settings in a second Compose file:

```yaml
services:
  veritas:
    ports:
      - "127.0.0.1:7031:7031"
    environment:
      VERITAS_APPS_HOST: apps.example.com
      VERITAS_APPS_PORT: "7031"
```

## Connect the app

1. On the VERITAS computer, sign in as the owner. Open **Settings → Access → View connections → Connect an app**.
2. Enter the app's name. Under **Where the app runs**, choose **Hosted app**.
3. Choose the days of access, project, action and request limit. Then choose **Create connection**.
4. Copy the address and connection key into the app. Some apps also ask for the workspace ID. VERITAS shows the key once and keeps only a fingerprint of it.
5. Choose **Done**, then **Resume connection**.

The app sends its key in the `X-Veritas-Caller` header. To test the address yourself, save the key in a private file and run:

```sh
curl --fail-with-body https://apps.example.com/api/connections/caller/v1/discover \
  -H "X-Veritas-Caller: $(cat KEY_FILE)" \
  -H 'Content-Type: application/json' \
  -d '{"workspace":"WORKSPACE"}'
```

The reply lists the one action, its fields, the project and the board revision. The [named actions](CONNECTION-CALLER.md#use-named-actions-locally) work the same way here, with the same receipts. Send a new `key` for each new request. Send the same one again after a lost reply to get the same receipt.

If you [turned on demo recording](CONNECTION-CALLER.md), a hosted app can ask for one. After you approve, VERITAS records one of its own example screens, never your board. The recording stays in VERITAS.

You can keep 32 hosted connections at a time. Revoke one you no longer need to make room.

To share events instead, choose **Add subscriber**. A hosted subscriber needs no verification number, because you gave it the key yourself. Mapped webhooks need an app on this computer.

## Power Automate

Power Automate imports a connector file. VERITAS makes one for each hosted connection. It lists only what that connection allows, fills in the workspace and project, and leaves out the key.

1. Connect the app as above, then choose **Download connector** beside it.
2. In Power Automate, add a custom connector and choose to import an OpenAPI file. Select the downloaded file. Keep the key as a header named `X-Veritas-Caller`.
3. Create a connection from it and enter the key. Check your plan first. Custom connectors can need a paid license.
4. Start a flow with **Read granted access**. Use the `revision` it returns in the next step, as text.
5. Send the request with a `key` that stays the same when the flow retries, such as the ID of the item that started it.
6. Repeat **Read a receipt** until the owner decides. Wait between checks.

To start work from a VERITAS event, connect with **Add subscriber** and download its connector. Run the flow on a schedule:

1. Run **Poll for an event** with the last cursor. Save the new cursor and repeat while `more` is true.
2. If there is a `body`, parse it as JSON and do the work.
3. Run **Confirm or defer delivery** with the event's `id` and `attempt`. VERITAS offers the event again if this doesn't arrive, so skip an `id` you have already handled.

`signature` proves that the body came from VERITAS and wasn't changed. A flow that can't check it still has the HTTPS connection to the address you chose.

If you change the connection's action or project, create a new connection and import its file. Replacing the key needs only the new key.

## Meta Muse, Grok Bot and other assistants

An assistant that supports remote MCP servers can connect to `https://apps.example.com/mcp`. It gets a few named tools for the one action you chose. VERITAS fills in the workspace and project.

1. Connect the assistant as above. Copy **Address for AI assistants (MCP)** and the connection key.
2. In the assistant, add a custom MCP server with that address. Choose API key or bearer token sign-in and enter the key. It goes in the `Authorization` header as `Bearer KEY`, or alone in `X-Veritas-Caller`. Send only one of them.
3. Choose **Resume connection** in VERITAS. The assistant can list its tools before this, but can't use them.
4. Ask the assistant to run `get_access`. Check that the project and action are the ones you chose.
5. Ask for a small request, then review it in **Inbox → View requests**.

Meta can require a verified organization before Muse accepts a custom server. Each assistant also has its own rules about approving tools.

| Tool | What it does |
| --- | --- |
| `get_access` | Shows the project, the fields and the current revision |
| `propose_task`, or the tool for your action | Sends a request for you to review |
| `get_request`, `get_decision`, `list_requests` | Show the assistant's own requests |
| `cancel_request` | Cancels a request that is still waiting |
| `get_file` | Reads a file you shared for a request |
| `next_event`, `confirm_event` | Receive events, for a subscriber |

An assistant can't approve a request, open another project or see your board. What it reads here goes to the company that runs it. Treat what it sends you as untrusted until you have read it.

VERITAS supports MCP versions 2026-07-28, 2025-11-25 and 2025-06-18 over HTTPS. It doesn't offer OAuth. If a service accepts only OAuth, you can't connect it yet.

## Invite a hosted reviewer

A hosted assistant can also answer a [review round](planning/rounds.md). It uses its own key, separate from any key that sends requests. Its answer is advice. A person still decides.

1. On the VERITAS computer, make a private key and its fingerprint:

   ```sh
   (umask 077; openssl rand -base64 32 | tr -d '\n' > REVIEWER_KEY)
   shasum -a 256 REVIEWER_KEY
   ```

2. Add the reviewer to the [reviewer file](examples/README.md#connect-a-local-reviewer). Use the fingerprint as `keyHash`. Set `path` to `hosted`, an expiry, and `qualified` to `false`. Start VERITAS with `VERITAS_REVIEWERS` set to that file.
3. Add `https://apps.example.com/mcp` to the assistant, with the key as its bearer token. It should list two tools, `get_review` and `answer_review`.
4. Check who runs the assistant and record your evidence. Then set `qualified` to `true`.
5. Start a round and choose the reviewer. The invitation shows **Via hosted**, so you know the work leaves this computer. Give the assistant the task number and round ID from **Reviewer connection details**.

`path` decides where a key works. A `hosted` key works only at the hosted address, and any other key only on the VERITAS computer. The reviewer sees the question, checks and work in its own invitation, and can answer once. Turn off sharing the work product if it shouldn't leave. To end access, remove the reviewer from the file. This takes effect at the next request.

Restoring a backup doesn't bring back the reviewer file. Check each entry before you use it with a restored workspace.

## Review its requests

Open **Inbox → View requests**. Read the details, give a reason and approve or reject. The app can't approve its own work. It can read the status, decision and history of its own requests.

To let it download a result, open the request and choose **Manage file access → Share file**. Restarting VERITAS clears shared files. Share the file again if the app still needs it.

## Stop or recover access

| To do this | Choose | What happens to the key |
| --- | --- | --- |
| Stop for now | **Pause connection** | Refused until you resume |
| Stop every app | **Pause all requests** | Refused until you resume |
| Change a key you may have lost | **Replace key** | The old key ends at once. The end date stays the same |
| End access | **Revoke access** | Ends for good |
| Turn off the address | Remove `VERITAS_APPS_HOST` and restart | Can't connect |

A new password, or a password reset, ends every hosted key. The connection and its history stay. Settings tells you which connections need a new key.

Backups never include keys. After a restore, every connection is paused. Choose **Replace key** for each app you still trust.

## What the app sees when something is wrong

| Status | Meaning | What to do |
| --- | --- | --- |
| 401 | The key is wrong, replaced, expired or ended | Get a new key from the owner |
| 403 `Caller paused or revoked.` | The owner paused the connection | Ask the owner to resume it |
| 403 `Unrecognized origin.` | The proxy changed the name or left out HTTPS | Check the proxy settings |
| 403 `Send only the connection key.` | The request has a cookie, origin or other sign-in | Send the key header alone |
| 404 | The path isn't one a hosted app can use | Check the path |
| 408 or 413 | The request was too slow or over 128 KiB | Send a smaller request |
| 503 | VERITAS is busy. Nothing was saved | Send the same request again |

## What has been checked

The separate address, keys, limits, recovery, settings, connector file, assistant tools and hosted reviews have been tested on one computer, with a local request standing in for the proxy. Meta Muse, Grok Bot and Power Automate [haven't been checked live](https://github.com/BradGroux/veritas-kanban/issues/2537) yet.
