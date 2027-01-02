# Request a task change from a local app

Run the client on the same computer as the VERITAS server. For an app that runs elsewhere, [connect a hosted app](HOSTED-APPS.md). Use the local owner account to approve task requests. Personal boards stay offline. A [change reader](CONNECTION-READER.md) needs a different grant.

## Set up the connection

1. As the local owner, open **Settings → Access → View connections → Connect an app**.
2. Enter the app name. Choose the project, action, fields and request limit. For this example choose **Create tasks**, then **Create connection**. Each change requires your approval. There are no paid calls.
3. Give the workspace ID and temporary code only to the intended local app. Choose **Done**, then **Resume connection**. The code expires after 15 minutes, at sign-out or when the server restarts.
4. Run the [Python client](examples/task-caller.py) from this directory. Replace 7030 and WORKSPACE with your port and workspace ID. Enter the code at the prompt. Keep it out of command arguments and logs.

```sh
python3 examples/task-caller.py 7030 WORKSPACE discover
```

## Who decides

The owner who issued the connection code reviews each proposed change. A separate task counter can read totals after the owner enables it. Replacing
the code does not transfer pending decisions. If the original owner loses
access or a request predates assignment, cancel it and submit a new request
with a new key. Check the original receipt first. For proposed task changes, use **decision** to read the outcome and reason. For brief checks and task counts, use **status**. The caller cannot vote.

Each role needs separate access. In a [result review](planning/rounds.md#start-a-round), an agent can answer only for its own seat. Both people still need to respond, and the assigned reviewer makes the decision.

```mermaid
flowchart LR
  C["Caller proposes a change"] --> O["Connection owner decides"]
  S["Subscriber reads an event"] --> A["Confirms receipt"]
  W["Worker checks a brief"] --> M["Reports missing fields"]
  R["Agents answer checks"] --> Q["Result review"]
  H["Both people respond"] --> Q
  Q --> D["Assigned reviewer decides"]
```

## Let an app select a task agent

When you create a connection, **Allowed task agent** appears for **Create tasks** if the host offers **Veritas** or **My harness** and **Board only** is off. Choose one agent or leave **None** selected. This option applies only to new tasks. For a webhook, map the agent field and use the exact name shown in the picker. Test the mapping. Check the destination project, action and any procedure version before saving. The sender cannot change the destination or procedure.

If discovery returns `"executor":"My harness"`, a direct creation request can include `"executor":"My harness"` in `fields` or omit it. A webhook mapped to that field must supply the agent name. Check the agent name before approving. Approval saves the selection. Sending a message is a separate step. If the agent is busy, wait and review the same request again.

## Send one request

Check the project, allowed fields and revision. Replace the example project and revision below with the values you received. Use a unique key for each new request.

```sh
python3 examples/task-caller.py 7030 WORKSPACE submit --request '{"action":"task.create","edition":"1","project":"0","key":"pricing-1","fields":{"revision":"5","title":"Review launch pricing"}}'
```

The receipt means the host saved the request. Open **View requests → Review request** to inspect it. Enter a reason and choose **Create task** to add the task. For an update grant use `task.update` and include the existing task number as a string in `fields.task`. Supply `title`, `desc` or both. Choose **Update task** after review. Omitted fields keep their previous values.

For an edit, the host saves the original value of each requested field with the private receipt. If someone changes the field before you decide, compare **When requested**, **Current** and **Proposed** in Inbox. Older receipts may lack an original value. Use **Return for changes** to request a new proposal. The caller sees the reason you type. Keep private task details out of the reason.

## Check or cancel

When VERITAS accepts a submission or webhook, it returns this header.

```http
Link: </api/connections/caller/v1/status>; rel="monitor"
```

Send a POST to that path on the same server with the same caller headers. Include the workspace and pass the receipt’s `id` as `job`. Keep the connection code out of the URL. Checking the receipt does not repeat the request.

You can also use the Python client.

```sh
python3 examples/task-caller.py 7030 WORKSPACE history
python3 examples/task-caller.py 7030 WORKSPACE status --job RECEIPT_ID
python3 examples/task-caller.py 7030 WORKSPACE cancel --job RECEIPT_ID
```

Only waiting requests can be cancelled. After a lost reply, look up the receipt or repeat the same key and exact input. For an uncertain result, ask the owner to check the workspace receipt before sending anything else. If the revision changed, compare the current task, cancel the old request and use a fresh key and revision.

See the [version 1 contract](task-caller.openapi.json) for request and response fields. Discovery lists only the allowed action. A task grant cannot start a workflow, subscribe to events, run an agent or submit a review.

## Keep a creation request offline

The [offline client](examples/offline_tasks.py) runs on Python 3 with SQLite. It stores task titles in a private file for the current system account at `~/.veritas-requests.sqlite`. It stores no code or media. Use a separate computer account for each person. Replace the uppercase placeholders below. Use the grant ID and project from discovery. Replace both occurrences of revision 5 with the same current revision. Use your host’s local port in place of 7030. Use the key returned by the draft command for every later step.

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

If a reply is lost, use **check** on the original connection. It searches receipts without sending your draft. A successful result such as `VK-12@42` means task 12 at workspace revision 42. If no receipt is visible and the original grant, revision and consent are still current, repeat **send** with the same key. If consent expired, review the original request with **list**. Use **confirm KEY** to renew consent for that exact request. The next **send** checks for a receipt first. If the board revision changed or the grant expired, check with the owner before making a replacement. A new connection has its own request keys.

Return to the parent directory before running commands that start with `examples/`.

## Receive a local webhook

In Settings → Access → Local task requests, choose **View connections → Connect an app**. Choose a project and action. Set **Input** to **Local webhook**. Give each field a distinct name and choose one event type. For the example below, use **Create tasks**, select only **Title**, leave the agent unset, use `order.changed` as the event type and map the title to `subject` and the board revision to `revision`. Use **Test mapping** with fictional values. The preview runs in your browser and creates no request. Create the connection, give the code to the local sender and resume it.

Send a POST to `/api/connections/caller` with the local `Origin`, `Content-Type: application/json` and the caller code in `X-Veritas-Caller`. Run **discover** for the current board revision and source mapping. For a title-only example, replace the workspace, revision and timestamp below. Send time in Unix milliseconds. The server checks the connection code and accepts events within five minutes of its clock. Preserve the original event ID across retries and relays. A notification
sent back to its own workspace with its event ID or delivery receipt as the incoming ID or request key
returns 409. Acknowledge that notification instead. If a relay assigns a new delivery ID, put it in
`event.id` and keep the first sender’s ID in `event.originalId`. VERITAS checks
both IDs for loops and uses the original ID to recognize retries on that
connection. If a relay discards both identifiers, VERITAS cannot distinguish
a forwarded change from a new one.

Keep the JSON request within 64 KiB. Keep fields flat and use text values.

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

Correct missing or unexpected fields before retrying. If the reply went missing, reuse the same ID and field values with a fresh timestamp. The same connection returns the existing receipt. An accepted request still needs owner approval. If you intend a different change, check the first receipt before using a new ID. A webhook grant cannot send ordinary task submissions. A webhook can propose a task, an edit or a task based on a saved workflow. It does not expose a public endpoint or start an agent.

## After a workspace restore

Treat operator backups as private. They include mapped fields and request receipts. They exclude live connection codes. Restored connections stay paused or revoked. A request that was running becomes uncertain. Check the workspace receipt before taking further action. Replace the code on an unexpired grant only after reviewing its scope. Resume deliberately. An expired grant needs a new connection.

## Receive local task and review notifications

From Settings → Access, open **View connections → Add subscriber**. Choose the app and project. Choose which events to share. Task number and board revision are optional. Review the subscriber, give the one-time code only to the intended app, then resume access. The receiving app connects to the local host. VERITAS does not open a public callback or contact a third party.

Choose **Work blocked in project** to hear when an open task gains a blocker. Editing the reason does not send a second alert. Gallery notifications cover approved text and demo guides. If the owner withdraws or replaces an entry before delivery, the subscriber cannot fetch the old notification. A demo notification confirms the gallery entry. It does not include the recording or verify playback.

The subscriber uses the same local POST endpoint and headers as a caller. Keep the workspace and version on every request. A subscription grants no task changes. Use these commands in order.

1. Use `discover` to get the permitted events and last confirmed cursor. If the response includes `pairing`, show that value to the owner. In **Settings → Access → View connections**, enter the ten characters under the correct subscriber and choose **Verify subscriber**. Run the receiver again. Until then, the host refuses both delivery and acknowledgement. Repeat after replacing a code. This checks possession of the current code. Anyone with a copy can use it after confirmation. Give each receiving app its own code.
2. Send `next` with that cursor. If the host returns `more`, save the returned cursor and continue while it is true. If it returns `retryAfterMs`, wait that long. When there is no work, wait before polling again.
3. Check the lowercase hex HMAC-SHA256 signature over the exact UTF-8 string in `body` using the connection code as a UTF-8 key. Compare in constant time before parsing the event. The 4 KiB limit applies to this string. Check the version and event types. Record the event ID before responding and handle a repeated ID only once.
4. Send `ack` with `event` set to the ID and `attempt` set to the attempt number. Save the returned cursor. For a temporary failure, include `retryAfterMs` from 0 to 900000. For a lost reply, repeat the acknowledgement or rediscover the cursor.

One event is outstanding per subscription. Missed acknowledgements wait 15, 30, 60 and 120 seconds. On the next poll after four failures, delivery stops for that event. The owner can open **Delivery history**, inspect the receipt and preview up to three additional attempts. Filter by outcome, time or receipt within that connection. The count and oldest event age cover all requests still awaiting confirmation, including any hidden by a filter. **Export shown history** saves only the filtered delivery metadata. The retry preview identifies the destination, receipt and allowed fields. Retrying a notification leaves the original task untouched. To request new work, use a new request key and obtain fresh approval. History covers up to 100 requested events per subscription. A connection expires within 15 minutes. Replacing a code pauses access and keeps its position. After a workspace restore, compare the current records before starting a new subscription. Events before a new subscription are excluded.

## Start a saved procedure

Under **Connect an app**, choose **Start a saved workflow**. Select a published procedure with at least one step, no agent or tool permissions and no text, date or number placeholders. Review the edition and authorize one project. Discovery returns the selected name and version. Use the current board revision, a fresh request key and the project number from discovery.

```sh
python3 examples/task-caller.py 7030 WORKSPACE testReceipt
```

Run this check while the new workflow connection is paused. Compare the ten characters in `testReceipt` with **Test receipt** on the owner's screen. The check reads no task data, creates no work and uses no request quota. If the values differ, revoke access and start again.

Choose **Done** and **Resume connection** to allow requests. This ends the test. Pausing again blocks all requests. To repeat setup, use **Replace code**. Run `discover` and use the returned project and revision below.

```sh
python3 examples/task-caller.py 7030 WORKSPACE submit --request '{"key":"quote-41","action":"workflow.start","edition":"1","project":"0","fields":{"title":"Review quote 41","revision":"8"}}'
```

The owner sees the exact steps before choosing **Start workflow**. The new task keeps that edition and its checklist. A receipt marked `succeeded` confirms task creation. It does not certify that anyone finished the steps. No agent runs automatically.

If the procedure changes while a request waits, choose **Refresh connections**. Look for **blocked** beside the connection name. Open **View requests** and choose **Review request**. Check the original name and version, then choose **Return for changes** or **Reject**. While its code remains active, the app can read the decision and the cancelled receipt. To use a new version, create a new connection and submit a fresh request.

## Review a request

As the workspace owner, open **Inbox → View requests**. Filter by project or choose **Due within five minutes**. Open **Review request** to check the work and revision. Write a reason the requesting app can read. Keep private details out of it.

Open **Request details** in the preview or under **Settings → Access → View connections → View requests**. Match **Source** to the app you connected and **Request attempt** to the receipt’s `id`. This identifies a request from the app. It cannot identify the person who sent it or prove that an agent completed the work.

Approve only the action shown. Creating a task or starting a saved workflow adds the task without running an agent. **Return for changes** and **Reject** both end this request without changing the project. To correct a returned request, submit a new one with a fresh key and the current revision.

For `brief.review` and `project.summary`, use `status`. Neither connection allows a decision lookup. The owner authorizes project counts when setting up the connection.

For requests that share decisions, run `python3 examples/task-caller.py 7030 WORKSPACE decision --job RECEIPT_ID` with the same active connection. The reply contains `decision: null` until an owner decides. A decision includes the choice, time in Unix milliseconds and reason. Use **status** to check the actual result. Approval alone does not guarantee success.

## Check an app before you connect it

In **Settings → Access → View connections**, choose **Browse connections**. Search by role or open the [example description](examples/local-connection.json). The file lists the actions an app wants. It contains no addresses, account details or codes. Opening it cannot grant access.

Choose **Check local access** for one action. This checks the host without contacting an external app. It cannot prove that the app works. Choose **Preview access**, review the project, fields and limits, then create the paused connection. Follow the setup steps above to activate it. Repeat for each action you approve. Worker and reviewer roles remain unavailable here.

When an app changes its requests, pause the existing connection first. Review the new description and grant only what you need. Replacing a code pauses access and invalidates the old code. Revoking a grant keeps its request history.

## Receive a signed notification

Save [receive-event.py](examples/receive-event.py) and [task-caller.py](examples/task-caller.py) together. Use Python 3. On the local host choose **Add subscriber**, select **Task created** and allow the task number. Save the subscriber code, resume the subscription, then create a task in the selected project.

Run the following from a private folder. Substitute your port and workspace ID. Use the subscriber code when prompted.

```sh
python3 receive-event.py 7030 WORKSPACE ./received.sqlite
```

On the first run, enter the pairing value under **Settings → Access → View connections** for this subscriber. Choose **Verify subscriber**, then run the command again.

The receiver discovers the current cursor and asks for one event. It verifies the HMAC-SHA256 signature over the exact UTF-8 body using the subscriber code. It checks the stream, receipt, event types and fields. It saves the event locally before acknowledging the attempt. The file contains project data. Delete it when you finish testing.

After a timeout, use the same file. The combination of workspace and receipt prevents duplicate inserts. Respect any returned `retryAfterMs`. If `more` is true, run again to examine the next page. A delivery confirms that the event reached the receiver. It does not approve or complete a task.

Select **Brief submitted for approval** to receive `approval.requested` while the edition still awaits a decision. VERITAS checks the current edition again before retrying. The notice omits the brief and review notes. The decision owner must open the task to decide.

For agent updates, select **Agent completion shared** or **Agent failure shared**. In the local workspace, the owner opens the task, selects a finished attempt under **Private sessions** and chooses **Share agent status → Share status**. That adds the status and a session reference to the task. Subscribers receive `agent.completed` or `agent.failed` and their permitted fields. They receive no prompt, reply or session reference. A completed run still needs review. Private runs send no notification by default.

## Share a file for one completed request

The owner who issued the current code can open **View requests → Manage file access** for a successful task request. Check the app, task number, file name and size. Choose **Share file** or **Replace shared file**. You can share one attachment per receipt. Each request starts with no access.

Use the receipt ID to retrieve the file.

```sh
python3 examples/task-caller.py 7030 WORKSPACE attachment --job RECEIPT_ID
```

The response contains the file name and Base64 bytes. Choose a safe local filename before saving. The app cannot list other files. If access changes while you choose a replacement, open the request again and check the current selection.

Choose **Stop sharing** to prevent another download. A new code, restart or sign-out also ends access. Previously downloaded copies stay with the app. If an attachment changes, review it again before sharing.

For a separate client that checks work, see [Connect a local reviewer](examples/README.md#connect-a-local-reviewer). Caller codes cannot answer reviews.

### Download with an expiring link

If you want a separate download step, use the same receipt and connection code. The original `attachment` command still works. This example requests a link and downloads the shared file in two local calls.

```sh
python3 examples/task-caller.py 7030 WORKSPACE download --job RECEIPT_ID
```

1. Send `POST /api/connections/caller/v1/attachment.link` with the workspace ID in `workspace` and the receipt ID in `job`. Include the same `Origin`, `Content-Type: application/json` and `X-Veritas-Caller` headers as the other named actions.
2. Read `url` and `expires` from the response. The path starts with `/api/connections/caller/v1/attachment.download/`. The expiry is Unix time in milliseconds. The link lasts up to 60 seconds or until the grant expires, whichever comes first. Asking again while it is valid gives you the same link.
3. Send a second POST to that path on the same local server with the same headers and JSON body. The response contains `attachment.name` and `attachment.bytes` in Base64. The URL alone grants no access. Keep the caller code in the header.

If the server returns 410, ask for a new link. If sharing stopped or the file changed, ask the owner to review it again. Pausing one connection or all connections invalidates existing links even after resuming. Disconnecting, replacing the code, signing out or restarting the server ends the grant or its current code.

## Use named actions locally

The [OpenAPI 2 draft](examples/local-actions.swagger.json) lists the local actions. Each uses POST under `/api/connections/caller/v1/`. Send the exact server origin in `Origin`, your temporary code in `X-Veritas-Caller` and a JSON body with `workspace`. Leave out cookies. The path selects the action.

For a new workflow or task count connection, call `testReceipt` with only `workspace` in the body while the connection is paused. Compare the ten characters with **Test receipt** on the owner’s screen. If they differ, revoke the connection. If they match, choose **Done** and **Resume connection**. Pausing again does not reopen the setup check.

1. Call `discover` to read the project, revision and permissions.
2. For `task.create`, `task.update` or `workflow.start`, send the same key, project and fields as the client above. Omit action and edition. A procedure request proposes a task with the saved checklist. It does not run an agent.
3. Use the returned ID as `job` for `status`, `decision`, `attachment` or `cancel`. Use `history` to list receipts. If a response is lost, repeat the identical request with the same key. If access ends, ask the owner to check the receipt before starting again.
4. Only the authorized person in VERITAS can approve. A flow owner cannot approve through these routes.
5. With a separate event subscription, use `next` to poll for the events below. Verify the signature before use. Keep the event ID to prevent duplicates. Send its ID and attempt as `event` and `attempt` to `ack` after processing. Save the returned cursor. Respect retry delays.

### Read task counts

In **Connect an app**, choose **Read task counts**. Choose one project and set a request limit. The connection starts paused. Check the [test receipt](#start-a-saved-procedure) before you resume. Resuming lets the app request totals without asking again. Access ends 15 minutes after you create the connection, even if you wait to resume. Signing out or restarting the server ends access sooner.

Call `discover` and check that the only caller action is `project.summary`. Use the project and revision from that reply. Send this example to `POST /api/connections/caller/v1/project.summary` with the [named action headers](#use-named-actions-locally).

```json
{
  "workspace": "WORKSPACE",
  "project": "0",
  "key": "morning-1",
  "fields": { "revision": "5" }
}
```

The receipt includes the counts, for example **Open 4 · Done 2**. Backlog and deleted tasks are excluded. This permission cannot read task titles, comments or files, run an agent or change tasks. The owner can check the totals under **View requests**.

For a scheduled check, have the caller discover the current revision and use a new key each time. Retry a lost response with the original key and revision to recover the same counts. If the first request fails because the revision changed, discover it again. Stop when the limit or expiry is reached. A new connection needs the owner’s permission.

### Request a quorum review

Use this action for an active task with an owner, a result, one to 200 checks and no earlier round. In **Connect an app**, choose **Request a quorum review** for its project. The person who issues the connection must also be the assigned reviewer. A task owner or brief author cannot start the round.

Call `discover` and check for `quorum.request`. Send the following body to `POST /api/connections/caller/v1/quorum.request` with the [named action headers](#use-named-actions-locally). Replace the workspace, project, task number and revision. Use a new key for each request.

```json
{
  "workspace": "WORKSPACE",
  "project": "0",
  "key": "pricing-1",
  "fields": {
    "task": "1",
    "revision": "5",
    "question": "Is the monthly price clear?"
  }
}
```

Open **View requests → Review request**. Check **Result and checks**, choose two different people, set **Reply by** and enter a reason safe to share with the app. Choose **Start round**. Reviewers answer in VERITAS. The assigned reviewer makes the final decision separately.

A successful receipt means the round opened. It gives the caller no votes, answers or authority to approve the result. If the task changed, return the request and ask for a fresh revision. If a round already exists, continue it in **Results → Review rounds**. For an interrupted request, check the original receipt before retrying. Use **Check workspace receipt** to reconcile an uncertain opening.

### Draft product requirements

In **Connect an app**, choose **Draft product requirements**. Select the project, save the connection code and resume the connection.

Call `discover` and check that `caller` includes `prd.generate`. Send this example to `POST /api/connections/caller/v1/prd.generate` with the [named action headers](#use-named-actions-locally). Replace the workspace, project and revision with your own values. Use a new key for each draft.

```json
{
  "workspace": "WORKSPACE",
  "project": "0",
  "key": "renewal-1",
  "fields": {
    "title": "Show subscription renewal dates",
    "revision": "5",
    "audience": "Account owners",
    "problem": "Buyers cannot see the next charge date.",
    "promise": "Show the next renewal date.",
    "exclusions": "No billing changes.",
    "failure": "The order page and receipt disagree.",
    "outcome": "The buyer can find the renewal date.",
    "proof": "Compare the order page with the receipt.",
    "verifier": "Billing lead",
    "rollback": "Restore the earlier order page."
  }
}
```

In this example, only `rollback` is optional. See the [request schema](task-caller.openapi.json) for other optional fields.

The owner opens **View requests → Review request**, checks the destination and draft, and enters a reason. Choose **Return for changes** to send it back or **Create task with brief** to save the first draft. This creates one task with one outcome. The requirements still need review.

Open **Plan → Edit brief** to revise the draft and add outcomes. Choose **Save edition** to keep both versions. Follow the [planning guide](planning/apply.md) to link tasks and preview the work. Creating the draft does not apply the plan or run an agent.

### Check a brief

Use this local exercise for the Meta Muse and Grok Bot cases. Give each case its own connection. Both products remain unverified. No external account is needed.

1. Save a draft in the task’s Plan. Note the task number and brief edition. In [connection setup](#set-up-the-connection), choose **Check a brief**. Resume the connection and run `discover` with the caller code. Check that it lists `brief.review`.
2. From the folder containing `examples`, use the project and revision from discovery. Replace the port, workspace, task and edition below. Keep the outer edition at `1` for this version of the action.

   ```sh
   python3 examples/task-caller.py 7030 WORKSPACE submit --request '{"key":"check-1","action":"brief.review","edition":"1","project":"0","fields":{"task":"12","revision":"8","edition":"1"}}'
   ```

   For a [named action](#use-named-actions-locally), post the key, project, fields and workspace to `/api/connections/caller/v1/brief.review`. Save the receipt ID. Repeat the same request. Check that the ID stays the same and the status is pending approval.
3. As owner, open **View requests → Review request**. Check the source, task, edition and each field. The worker gets the edition, audience, problem, promise, exclusions and each outcome’s label, proof and verifier. The caller gets a status and the names of missing fields. Return the request if any text should stay private.
4. Enter a reason and choose **Approve brief check**. In the folder containing [brief-worker.py](examples/brief-worker.py) on the server, run the command shown. Enter the separate worker code at the prompt. Only the owner sees it, once. Keep the owner signed in. The code expires by the deadline shown.
5. Choose **Done**, then open **View requests**. If the check is running, choose **Check status**. Compare the caller’s [receipt](#check-or-cancel) with the preview. The example flags blank fields and “TBD”. It does not judge the writing. Choose **Revoke access** and confirm the caller can no longer read the receipt.

**If the check stops** — A worker can claim the job once. If you lose the code or restart the server, check the receipt. After the deadline, choose **Check workspace receipt** to close an unanswered check. If the draft changed, review the latest edition. Use a new key for a new request.

**Worker protocol** — Send JSON to `POST /api/connections/worker` on the local server with its origin and the worker code in `X-Veritas-Worker`. Omit cookies. Send `version` 1, `workspace` and `command` set to `pull`. For `complete`, include the returned job and attempt IDs plus a `missing` array of distinct field names. An identical completion can be retried before the deadline. The worker cannot approve requests, attach files or change tasks through this route.

### Record a demo

Use a local shared server. For native recording, install Google Chrome and FFmpeg with libx264 on the server host. The minimal container has neither dependency. For the standalone reference, also install Playwright and ffprobe. Set `VERITAS_DEMO_RUNNER=1` when starting the server. In **Connect an app**, choose **Record a demo**, select the project and resume the connection. Give the caller only this connection code.

Check that `discover` lists `demo.record`. Send a request to `POST /api/connections/caller/v1/demo.record` with the [named action headers](#use-named-actions-locally). Replace the workspace, project, task number and current revision.

```json
{
  "workspace": "WORKSPACE",
  "project": "0",
  "key": "review-1",
  "fields": {
    "task": "1",
    "revision": "5",
    "scene": "review",
    "theme": "light"
  }
}
```

Choose `review` to send a sample task to review or `skills` to open Skills in the Library. Use `light` or `dark`. The owner checks the destination, enters a reason and selects **Record demo**. VERITAS rehearses in a sample workspace, records the scene and attaches the MP4 and its chapter to the selected task. The native preview shows two captioned views of the example before and after the action. It never records the owner’s desktop. This connection cannot download the video.

Check the receipt with `status`. If the connection drops, reuse the same key and fields. For an uncertain result, check the saved recording from the owner’s review before requesting another run. If the task changed, check the new revision and send a new request for approval.

### Generate a tutorial

In **Connect an app**, choose **Generate a tutorial**. Choose the project, save the connection code and resume the connection. This permission lets the app propose a new task with an editable guide in **Results**. It cannot edit an existing task or run an agent.

Call `discover` first. Check that `caller` contains `guide.generate`. Send the following body to `POST /api/connections/caller/v1/guide.generate` with the [named action headers](#use-named-actions-locally). Replace the workspace, project and revision with your own values. Use a new key for each tutorial.

```json
{
  "workspace": "WORKSPACE",
  "project": "0",
  "key": "address-1",
  "fields": {
    "revision": "5",
    "title": "Update a billing address",
    "audience": "Billing owners",
    "setup": "Open the account settings.",
    "step": "Edit the address and choose Save.",
    "check": "The invoice preview shows the new address.",
    "failure": "The preview still shows the previous address.",
    "recovery": "Reopen the account and check the billing profile."
  }
}
```

The owner opens **View requests → Review request**. Check the full tutorial and destination, enter a reason and choose **Create task with guide**. If a step is wrong, choose **Return for changes**. Use the current revision and a new key for the corrected request.

VERITAS builds the draft locally from the supplied facts. A receipt marked `succeeded` confirms creation of the task. It does not certify the instructions or share the guide with the app. [Sharing the finished work](#share-an-approved-result) requires a separate decision.

### Poll for events from a flow

Use a separate subscriber code for each receiver. Follow the [pairing and cursor steps](#receive-local-task-and-review-notifications). In a scheduled flow, keep one poll active at a time. Send `workspace` and the last confirmed `cursor` to `next`. Use the [signature check](#receive-a-signed-notification) before reading the body. If the environment cannot verify the signature, leave the flow off.

Match each entry in the verified `types` list. One notification can include several entries. Process them together and acknowledge the notification once. Keep the receipt and event ID so a retry cannot repeat the work.

| Event | When to use it |
| --- | --- |
| `task.created` | Track a new task. |
| `task.completed` | Track a task that reached completion. |
| `project.blocked` | Flag a newly blocked task in the project. |
| `agent.completed` | Check a shared agent completion. |
| `agent.failed` | Check a shared agent failure before retrying work. |
| `review.requested` | Look for a task entering review. |
| `review.changed` | Recheck the decision or a task leaving review. |
| `approval.requested` | Ask the decision owner to check the pending brief in VERITAS. |
| `document.ready` | Find the approved document in the gallery. |
| `demo.ready` | Find the approved demo guide in the gallery. Verify playback separately. |

An acknowledgement only confirms receipt. Neither the flow owner nor the subscriber can approve on someone else’s behalf. For a proposed task change, the [original owner](#who-decides) must still have access. Read the outcome with `decision`. For a brief, check **Decision owner** in [the current preview](planning/apply.md#review-the-proposal). The assigned reviewer decides. If no reviewer is assigned, the task owner can decide with review access. The author cannot accept their own edition. Stop if the decision owner, edition or access changes.

### Connect local action outputs

The draft names the fields returned by each action. Match the action ID in the draft to its path. For example, `projectSummary` sends a request to `project.summary`. A caller can only use actions allowed by its current connection.

| Action ID | Output to use |
| --- | --- |
| `testReceipt` | Compare `testReceipt` while `status` is `paused`. This check uses no request quota. |
| `discover` | Use `project` and convert the current `revision` to text for task requests. Event subscriptions instead return a `cursor`. |
| `projectSummary` | Read `result` after `status` is `succeeded`. The result contains counts only. |
| Task, workflow, brief, guide, recording and quorum requests | Keep `id` and pass it as `job` to `status`. The result can be empty while work is pending. |
| `attachmentLink` | Check the returned `url` starts with `/api/connections/caller/v1/attachment.download/`. Use only the final segment as `linkId` for `attachmentDownload`. Keep the same workspace, job and caller headers. |
| `attachmentDownload` or `attachment` | Read `attachment.name` and decode `attachment.bytes` from Base64. Only a file shared with this receipt is available. |

### Before trying Power Automate

The example targets this computer, so a hosted flow can't use it. [Turn on the separate address and download a connector](HOSTED-APPS.md#power-automate) instead. Leave the main host private. No Power Automate import or live connection has been verified. Check the [Microsoft import requirements](https://learn.microsoft.com/en-us/connectors/custom-connectors/define-openapi-definition), your environment's connector policies and [licensing](https://learn.microsoft.com/en-us/power-platform/admin/power-automate-licensing/types) with your administrator before planning a trial.

### Can I use Meta Muse or Grok Bot?

Both can use the [assistant address](HOSTED-APPS.md#meta-muse-grok-bot-and-other-assistants), which is off until you turn it on. Neither product has been checked live. Keep the main host private. Do not paste a connection key into chat.

| Service | What the service documents | What still needs verification |
| --- | --- | --- |
| Meta Muse | [Connector guidelines](https://platform.muse.ai/docs) describe Muse calling tools through OpenAPI or MCP. | Access for your account, a scoped request and a receipt that still works after a retry. |
| Grok Bot | [MCP support](https://docs.grok.com/grok-bot/mcp) includes HTTP and commands on the bot’s cloud computer. | A connection to the assistant address, a scoped request and a receipt that still works after a retry. |

For a future trial, use a disposable shared project. An example request is “Review the launch brief and list the decisions that still need my input.” Check the project, selected material, agent and cost before confirming. Stop if the service cannot reach the approved destination. After a lost reply, look up the original receipt. After disconnecting, verify that the caller can no longer read it. The local procedure example only proposes a checklist.

#### Rehearse on your computer

Use the [local Python client](#set-up-the-connection) with fictional data. This exercise checks VERITAS only. Leave Muse and Grok Bot disconnected.

1. Publish a procedure called **Review the launch brief** with two steps. List the decisions that need an owner. Check the launch date. Give it no tool or agent permissions. [Connect this procedure](#start-a-saved-procedure) to a disposable shared project. Compare test receipts before resuming.
2. Run the command below with the project and revision from `discover`. Keep the returned receipt ID. Repeat the same command and check that the ID stays the same.

   ```sh
   python3 examples/task-caller.py 7030 WORKSPACE submit --request '{"key":"brief-1","action":"workflow.start","edition":"1","project":"0","fields":{"title":"Review the launch brief","revision":"8"}}'
   ```

3. [Review the request](#review-a-request). Match the source, receipt ID, project, title and both steps before choosing **Start workflow**. [Check status](#check-or-cancel). A successful receipt points to one task. Someone still needs to complete the review.
4. Once a reviewer approves the result, [share only the approved text](#share-an-approved-result). [Download it](#download-with-an-expiring-link) using that receipt ID. Choose **Stop sharing**. Another download must fail. Choose **Revoke access** and check that the old code can no longer read the receipt.
5. For a separate morning update, [connect a task counter](#read-task-counts). Use a fresh key at each scheduled time. Compare the returned totals with the project. The owner allows these reads in advance. The caller controls the schedule.

For a timed local check, allow at least two reads. Use a separate project with one open task and no completed tasks. Run this command with the counter code.

```sh
python3 examples/task-caller.py 7030 WORKSPACE countTwice --interval 30
```

The client prints the first receipt and waits 30 seconds. Add a second open task during the wait. The client checks access again, reads the current revision and requests fresh counts. Expect **Open 1 · Done 0** then **Open 2 · Done 0**, with different receipt IDs and no task titles. You can choose 1 to 600 seconds. The client exits after two reads or the first error. It saves no code or schedule. If a reply is lost, check `history` before starting another pair.

If a request is waiting, check the owner’s Inbox before retrying. If access has expired or the connection has been revoked, stop and ask the owner to check the original receipt. If a download is blocked, check that the approved result is still shared with that receipt.

**Can VERITAS send work to Muse?** No. [Muse connectors](https://www.meta.com/en-gb/help/superintelligence/1687253048996149/) let Muse call other services. VERITAS cannot assign a job to your personal Muse agent, cancel the job or verify its reply. Treat imported comments as advice. A receipt does not count as a review vote.

## Share an approved result

Open **View requests → Manage file access** for the receipt. Select **Share file** beside **Approved result**, or **Replace shared file** if the receipt already shares another file. The local app can read the current approved text as a UTF-8 file with the same `attachment` command it uses for other files. Only one file can be shared per receipt. This replaces any earlier selection.

Approval alone gives the caller no access to the result. People who can read the task can still see it. Reopening the task blocks access to the result. After a new approval, share the new revision separately. **Stop sharing** ends access immediately. The app keeps any copies it already downloaded.
