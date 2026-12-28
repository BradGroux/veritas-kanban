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
