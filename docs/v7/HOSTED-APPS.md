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
4. Copy the address, workspace ID and connection key into the app. VERITAS shows the key once and keeps only a fingerprint of it.
5. Choose **Done**, then **Resume connection**.

The app sends its key in the `X-Veritas-Caller` header. To test the address yourself, save the key in a private file and run:

```sh
curl --fail-with-body https://apps.example.com/api/connections/caller/v1/discover \
  -H "X-Veritas-Caller: $(cat KEY_FILE)" \
  -H 'Content-Type: application/json' \
  -d '{"workspace":"WORKSPACE"}'
```

The reply lists the one action, its fields, the project and the board revision. The [named actions](CONNECTION-CALLER.md#use-named-actions-locally) work the same way here, with the same receipts. Send a new `key` for each new request. Send the same one again after a lost reply to get the same receipt.

You can keep 32 hosted connections at a time. Revoke one you no longer need to make room.

To share events instead, choose **Add subscriber**. A hosted subscriber needs no verification number, because you gave it the key yourself. Demo recordings and mapped webhooks need an app on this computer.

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

The separate address, keys, limits, recovery and settings have been tested on one computer, with a local request standing in for the proxy. Meta Muse, Grok Bot and Power Automate [haven't been checked live](https://github.com/BradGroux/veritas-kanban/issues/2537) yet.
