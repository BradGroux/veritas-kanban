# Optional provider contracts

The Rust worker starts without a model, SDK or provider connection. The host registers a route only after establishing its source, model, authority and readiness. The catalog preserves the personal web, team web and Mac personal Chat choices. Coding and review profiles are separate in `profiles.rs`. An entry in either list supplies a compatibility label. It gives no permission to execute a provider.

## How a host uses the worker

1. Resolve the actor, workspace, session, role and client surface from current access. Validate the thread and task against that same session.
2. Return the picker and preview to the authenticated caller. The preview binds the exact input, thread, task, actor, model, billing source, limits and configuration generation. Keep the conversation and its preview private.
3. Confirm consent, then reserve the attempt in one durable transaction. The transaction rechecks access, rejects conflicting retries, records the attempt and enforces quota across all workspace-billed models. The caller can return a prior identical receipt without starting another request.
4. Recheck the launch binding in the host before using an adapter. Keep credentials in the separately scoped host or native account store. Return the reply only to its authenticated conversation. Shared evidence records the attempt, adapter kind, purpose and outcome. Add a task change through the ordinary task or reviewed coding contract, with current authority and revision checks.

This crate supplies an in-process executor fixture for timing, cancellation and failure checks. It opens no connection and loads no SDK. The opt-in native Chat transport supports it and a separate host-selected loopback model endpoint. Both use private SQLite receipts and durable quotas. This crate does not select credentials, fall back to another billing source, repeat a prompt or write a task.

## Pi and Rex

Pi exposes the isolated readiness protocol and a one-turn state machine. The driver subscribes first, probes on the selected isolated runtime and checks the model against review. Pi 1.8.0 supports readiness only. The reference review versions are 1.10.0 and 1.12.0. Reserve before writing the prompt. If the turn is cancelled or reaches its deadline, send the single returned abort, close input and enforce a bounded cleanup deadline. Use `finish` after close to record interrupted transport. Resume reads the live turn's sanitized status for the same authorized workspace, task, session and attempt. It cannot create a command.

Rex binds an explicitly selected terminal pane to one local attempt. The host persists that association and checks the client, terminal pane, checkout and current task access every time it attaches or polls. Reconnect uses the same association and deduplicates active viewers. Disconnect removes only the viewer. Status uses fixed labels for working, blocked, permission needed, finished and failed. Permission decisions stay in VERITAS.

## Verification scope

The local tests cover the provider choices and account boundaries in #2568, exact preview, consent, quota and retry admission under #2569, the Pi protocol in #1913 and #1915–#1917, and the Rex viewer contract in #1918–#1920. Tests use fictional input and no external endpoints.

Host integrations still need to verify Chat actions and task mutations end to end, per-user and workspace account setup, admission against actual provider limits, isolated Pi process teardown and recovery, and Rex window creation and program resume. The Mac setup and consent flow and both signed distributions under #2205 and #2209 require their own qualification. The full 44-case provider trial under #2441, versioned side-by-side results under #2483, and mixed provider panels under #2487 need separately recorded outcomes. Local fixtures do not qualify a provider or prove an installed client path. Meta Muse and Grok Bot connect through the [hosted address](../../../../docs/v7/HOSTED-APPS.md). Their live checks remain open under #2537. The worker imports no Codex SDK, so this implementation does not require the proposed SDK update in #2368.
