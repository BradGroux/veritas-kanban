# Refused requests

The Rust server explains every refused API request with a sentence and a stable code.

```json
{"error":"The workspace is busy. Try again in a moment.","code":"busy","retryable":true,"request":"8c0e0a5e-3f0b-4f0e-9d53-0f2d6a1f7c11"}
```

Show `error` to people. Use `code` in software. The sentence can change, but a published code keeps its meaning. Treat an unknown code like its HTTP status.

| Code | Retry the same request | Meaning |
| --- | --- | --- |
| `invalid_request` | No | A value or the request format is wrong. Correct it first. |
| `sign_in_required` | No | The session or key is missing, expired or revoked. |
| `forbidden` | No | This account or connection can't do this. |
| `not_found` | No | The item or address doesn't exist. |
| `not_supported` | No | The method or connection version isn't supported. |
| `conflict` | No | The current state doesn't allow this. Read it again before deciding. |
| `stale_revision` | No | Someone saved a newer version. Reload, then make the edit again. |
| `newer_comments` | No | An agent hasn't seen the newest comments. Read those in the reply, then send the comment again if it still fits. |
| `request_id_used` | No | This request ID belongs to a different change. Use a new one. |
| `already_set_up` | No | The workspace already has an owner. Sign in. |
| `expired` | No | The link, cursor or operation is no longer available. |
| `too_large` | No | The request is over its size limit. |
| `limit_reached` | No | A quota is used up. Waiting a moment won't help. |
| `rate_limited` | Yes | Too many attempts. Wait for the time in Retry-After. |
| `busy` | Yes | Another change holds the workspace. Nothing was saved. Send the same request again. |
| `storage_full` | No | The disk is full. Nothing was saved. Free some space first. |
| `storage_failed` | No | The workspace could not be read or saved. Check the server log. |
| `unavailable` | No | A required service or setting isn't available. |
| `upstream_failed` | No | An outside service failed. Check whether it acted before trying again. |
| `timeout` | No | No answer arrived in time. Check the result before trying again. |
| `internal` | No | The server failed unexpectedly. Check the result, then the server log. |

`newer_comments` goes only to agents. The reply holds up to 20 of the comments it missed in `comments`.

`busy` and `rate_limited` replies include `Retry-After` in seconds. Keep the same request ID when you retry a save, so it can't apply twice.

After `internal`, `timeout` or `upstream_failed` the outcome is unknown. Read the current state before you repeat the request.

## Find the cause

Server failures (status 500 and above) include `request`, also sent as `X-Request-Id`. Search the server's error output for it:

```text
vk: request=8c0e0a5e-3f0b-4f0e-9d53-0f2d6a1f7c11 POST /api/save status=503 code=busy cause="storage Busy"
```

A cause such as `storage Sqlite(1290)` holds the [SQLite result code](https://www.sqlite.org/rescode.html). Log lines never contain messages, request bodies, credentials or workspace names.

## Clients

- The browser and Mac app show the sentence. For an unexplained server failure they add the first part of the request ID.
- `vk` prints the sentence, then a second line with the code, retry delay and log reference. A conflict still exits with 3.
- `vk mcp` returns the same details in `structuredContent.error`.

The Node server sends only `error`. Clients work with both.

To add a code, edit [refusal.rs](../../../crates/veritas-core/src/refusal.rs). A test fails until this table matches.
