# Request a task change from a local app

This preview works on the same computer as a shared VERITAS host. It supports task requests. Personal boards stay offline. A [change reader](CONNECTION-READER.md) needs a different grant.

## Set up the connection

1. As the local owner, open **Settings → Access → View connections → Connect an app**.
2. Choose the project, action, fields and request limit. For this example choose **Create tasks**. Each change requires your approval. There are no paid calls.
3. Give the workspace ID and temporary code only to the intended local app. Choose **Done**, then **Resume connection**. The code expires after 15 minutes, at sign-out or when the server restarts.
4. Run the [Python client](examples/task-caller.py) from this directory. Replace 7030 and WORKSPACE with your port and workspace ID. Enter the code at the prompt. Keep it out of command arguments and logs.

```sh
python3 examples/task-caller.py 7030 WORKSPACE discover
```

## Send one request

Check the project, allowed fields and revision. Replace the example project and revision below with the values you received. Use a unique key for each new request.

```sh
python3 examples/task-caller.py 7030 WORKSPACE submit --request '{"action":"task.create","edition":"1","project":"0","key":"pricing-1","fields":{"revision":"5","title":"Review launch pricing"}}'
```

The receipt means the host saved the request. Open **View requests → Review request** to inspect it. Only **Create task** changes the project. For an update grant use `task.update` and include the existing task number as a string in `fields.task`. Omitted fields keep their previous values.

## Check or cancel

```sh
python3 examples/task-caller.py 7030 WORKSPACE history
python3 examples/task-caller.py 7030 WORKSPACE status --job RECEIPT_ID
python3 examples/task-caller.py 7030 WORKSPACE cancel --job RECEIPT_ID
```

Only waiting requests can be cancelled. After a lost reply, look up the receipt or repeat the same key and exact input. For an uncertain result, ask the owner to check the workspace receipt before sending anything else. If the revision changed, compare the current task, cancel the old request and use a fresh key and revision.

See the [version 1 contract](task-caller.openapi.json) for request and response fields. Discovery lists only the allowed action. No workflow, subscriber, agent or reviewer permission comes with this grant.

## Keep a creation request offline

The [offline client](examples/offline_tasks.py) runs on Python 3 with SQLite. It stores task titles in a private file for the current system account at `~/.veritas-requests.sqlite`. It stores no code or media. Use a separate computer account for each person. Keep the host grant ID, project and revision from discovery. Replace the uppercase placeholders below.

```sh
cd examples
python3 offline_tasks.py draft --workspace WORKSPACE --grant GRANT_ID --project 0 --revision 5 --title "Check the annual price"
python3 offline_tasks.py list
python3 offline_tasks.py correct KEY --revision 5 --title "Check the annual price and tax"
python3 offline_tasks.py confirm KEY
python3 offline_tasks.py send KEY --port 7030
python3 offline_tasks.py check KEY --port 7030
```

Review the list before confirming. Correcting a draft clears confirmation. Confirmation lasts 15 minutes at most. The host grant can expire sooner. Nothing runs in the background. Use **delete KEY** for an unsent request or **cancel KEY --port 7030** to withdraw a waiting one. Cancelling does not undo a completed task.

If a reply is lost, use **check** on the original connection. It searches receipts without sending your draft. A successful result such as `VK-12@42` means task 12 at workspace revision 42. If no receipt is visible and the original grant, revision and consent are still current, repeat **send** with the same key. For an expired or uncertain request, check with the owner before making a replacement. A new connection has its own request keys.

## Receive a local webhook

In Settings → Access → Local task requests, choose **Connect an app**. Choose a project and action. Set **Input** to **Local webhook**. Give each field a distinct name and choose one event type. Use **Test mapping** with fictional values. The preview runs in your browser and creates no request. Create the connection, give the code to the local sender and resume it.

Use the same local endpoint and caller header as above. Run **discover** for the current board revision and source mapping. For a title-only example, replace the workspace, revision and timestamp below. Send time in Unix milliseconds. The server checks the connection code and accepts events within five minutes of its clock. Each event can use up to 64 KiB. Keep fields flat and use text values.

```json
{
  "workspace": "YOUR_WORKSPACE",
  "version": 1,
  "command": "event",
  "event": {
    "id": "order-17-change-1",
    "type": "order.changed",
    "at": 1798761600000,
    "fields": {"subject": "Check annual pricing", "revision": "4"}
  }
}
```

Correct missing or unexpected fields before retrying. If the reply went missing, reuse the same ID and field values with a fresh timestamp. The same connection returns the existing receipt. An accepted request still needs owner approval. If you intend a different change, check the first receipt before using a new ID. A webhook grant cannot send ordinary task submissions. This preview accepts task changes only. It does not expose a public endpoint or start an agent.

## After a workspace restore

Treat operator backups as private. They include mapped fields and request receipts. They exclude live connection codes. Restored connections stay paused or revoked. A request that was running becomes uncertain. Check the workspace receipt before taking further action. Replace the code on an unexpired grant only after reviewing its scope. Resume deliberately. An expired grant needs a new connection.
