import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { once } from "node:events";
import { request as httpRequest } from "node:http";
import { createServer, request as httpsRequest } from "node:https";
import { createRequire } from "node:module";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { prepareTeam, storage } from "../../standalone/store.js";
import { readPrivateFixture } from "../../standalone/test/support.js";

const run = promisify(execFile);
const require = createRequire(new URL("../../standalone/package.json", import.meta.url));
const timeout = 10000;
const owner = { username: "network-owner", name: "Network Owner", password: "Fictional network owner 84" };
const member = { username: "network-editor", name: "Network Editor", password: "Fictional network editor 63" };

// Use only disposable loopback data and a locally trusted TLS certificate.
// Omit credential material, signature bytes, ports and paths. Verify signatures
// over the original bodies and compare generated IDs, cursor epochs and receipt
// IDs by equality. Retain event attempt numbers and the order of delivery.
// The clock-dependent retry delay is represented by its observed bound check.
function recordTrace(traces, source, surface, scenario) {
  const events = [];
  traces.push({ source: "issue:" + source, surface, scenario, events });
  return (step, { status, body }, fields) => {
    events.push({ step, status, ...(body?.error ? { error: body.error } : {}), ...fields });
  };
}

async function start(data, extra = {}) {
  const child = spawn(process.execPath, [fileURLToPath(new URL("../../standalone/server.js", import.meta.url))], {
    env: { PATH: process.env.PATH, PORT: "0", VERITAS_DATA: data, ...extra },
    stdio: ["ignore", "pipe", "ignore"],
  });
  const closed = once(child, "close");
  async function close() {
    if (child.exitCode === null && child.signalCode === null) child.kill();
    await closed;
  }
  const output = createInterface({ input: child.stdout });
  try {
    const signal = AbortSignal.timeout(timeout);
    const [line] = await once(output, "line", { signal });
    const bound = /^VERITAS listening at (http:\/\/127\.0\.0\.1:[1-9]\d*)$/.exec(line);
    assert.ok(bound, "Expected loopback server startup");
    return { url: bound[1], close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    output.close();
    child.stdout.resume();
  }
}

function connection(send) {
  let cookie, actor;
  return {
    get cookie() { return cookie; },
    get actor() { return actor; },
    async call(path, input, headers) {
      const reply = await send(path, input, { cookie, "x-veritas-user": actor, ...headers });
      if (reply.cookie) {
        cookie = reply.cookie.split(";")[0];
        if (reply.body.actor) actor = reply.body.actor;
      }
      return reply;
    },
  };
}

function compactHeaders(headers) {
  return Object.fromEntries(Object.entries(headers).filter(([, value]) => value !== undefined));
}

async function certificate(dir, host) {
  const key = join(dir, "key.pem"), cert = join(dir, "cert.pem");
  await run("openssl", [
    "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key,
    "-out", cert, "-days", "1", "-subj", "/CN=" + host,
  ], { timeout });
  return { key: await readFile(key), cert: await readFile(cert) };
}

async function proxy(server, tls, host) {
  const sockets = new Set();
  const forward = (req, onError) => httpRequest(server.url + req.url, {
    agent: false, method: req.method,
    headers: { ...req.headers, "x-forwarded-proto": "https" },
  }).on("error", onError);
  const listener = createServer(tls, (req, res) => {
    const upstream = forward(req, () => res.destroy());
    upstream.on("response", (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    req.pipe(upstream);
  });
  listener.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  listener.on("upgrade", (req, inbound, head) => {
    const upstream = forward(req, () => inbound.destroy());
    upstream.on("upgrade", (reply, outbound, payload) => {
      inbound.write("HTTP/1.1 101 Switching Protocols\r\n" +
        Object.entries(reply.headers).map(([key, value]) => key + ": " + value + "\r\n").join("") + "\r\n");
      if (payload.length) inbound.write(payload);
      if (head.length) outbound.write(head);
      inbound.on("error", () => outbound.destroy());
      outbound.on("error", () => inbound.destroy());
      inbound.on("close", () => outbound.destroy());
      outbound.on("close", () => inbound.destroy());
      inbound.pipe(outbound).pipe(inbound);
    });
    upstream.on("response", (reply) => {
      reply.resume();
      inbound.end("HTTP/1.1 " + reply.statusCode + " " + reply.statusMessage + "\r\nConnection: close\r\n\r\n");
    });
    upstream.end();
  });
  listener.listen(0, "127.0.0.1");
  await once(listener, "listening", { signal: AbortSignal.timeout(timeout) });
  const port = listener.address().port;
  return {
    base: `127.0.0.1:${port}`,
    options: { servername: host, ca: tls.cert, rejectUnauthorized: true },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => listener.close(resolve));
    },
  };
}

function transport(request, base, headers, options = {}) {
  return async (path, input, overrides = {}) => {
    const body = input === undefined ? undefined : JSON.stringify(input);
    const req = request(base + "/api/" + path, {
      ...options, agent: false, method: input === undefined ? "GET" : "POST",
      headers: compactHeaders({
        "content-type": "application/json",
        ...(body === undefined ? {} : { "content-length": Buffer.byteLength(body) }),
        ...headers, ...overrides,
      }),
      signal: AbortSignal.timeout(timeout),
    });
    const incoming = once(req, "response");
    req.end(body);
    const [res] = await incoming;
    const authorized = res.socket.authorized;
    let raw = "";
    for await (const chunk of res.setEncoding("utf8")) raw += chunk;
    return {
      status: res.statusCode, cookie: res.headers["set-cookie"]?.[0],
      authorized,
      body: JSON.parse(raw),
    };
  };
}

function subscribe(edge, session, host, workspace) {
  const WebSocket = require("ws");
  const ws = new WebSocket("wss://" + edge.base + "/live/" + workspace, {
    ...edge.options, origin: "https://" + host,
    headers: { host, cookie: session.cookie },
    handshakeTimeout: timeout,
  });
  const next = name => once(ws, name, { signal: AbortSignal.timeout(timeout) });
  const upgraded = new Promise((resolve, reject) => {
    ws.once("upgrade", (reply) => resolve(reply.statusCode));
    ws.once("unexpected-response", (req, reply) => {
      reply.resume();
      resolve(reply.statusCode);
      req.destroy();
    });
    ws.once("error", reject);
  });
  ws.on("error", () => {});
  return {
    upgraded, next,
    terminate: () => ws.terminate(),
  };
}

async function captureTeam(traces, dir) {
  const host = "network.test.ts.net", origin = "https://" + host;
  const data = join(dir, "team");
  const enrollment = prepareTeam(data, host, "Network fixture", owner.username);
  const { workspace, keyFile } = prepareTeam(data, host, "Network fixture", owner.username, enrollment.workspace);
  const other = prepareTeam(join(dir, "other"), "other.test.ts.net", "Second fixture", owner.username);
  assert.notEqual(workspace, other.workspace);
  const db = storage(data);
  try {
    const admin = await db.auth("recover", { ...owner, code: readPrivateFixture(keyFile).trim() });
    const { code } = db.admin(db.session(admin.key), "invite", {
      label: "Network editor", username: member.username, role: "member", verified: true,
    });
    await db.auth("join", { ...member, code });
  } finally {
    db.close();
  }
  const tls = await certificate(dir, host);
  const server = await start(data, { VERITAS_TEAM_HOST: host });
  let edge;
  try {
    edge = await proxy(server, tls, host);
    const send = transport(httpsRequest, "https://" + edge.base, { host, origin }, edge.options);
    const direct = transport(httpRequest, server.url, { host, origin });
    const record = recordTrace(traces, 1864, "http", "private-https-proxy-and-workspace-scope");
    record("reject-plaintext-proxy", await direct("login", owner, { "x-forwarded-proto": "http" }));
    record("reject-missing-proxy-scheme", await direct("login", owner));
    record("reject-foreign-origin", await send("login", owner, { origin: "https://other.test.ts.net" }));
    record("reject-missing-origin", await send("login", owner, { origin: undefined }));
    record("reject-wrong-host", await send("login", owner, { host: "other.test.ts.net" }));
    record("reject-forwarded-header", await send("login", owner, { forwarded: "proto=https" }));
    const forwarded = await send("state", undefined, {
      "x-forwarded-for": "192.0.2.4", "tailscale-user-login": "fixture@example.invalid",
    });
    record("forwarded-identity-does-not-sign-in", forwarded, { state: forwarded.body });
    const a = connection(send), b = connection(send);
    const signedIn = await a.call("login", owner);
    assert.ok(signedIn.cookie && a.actor);
    record("owner-login-through-tls", signedIn, {
      tlsVerified: signedIn.authorized,
      secure: /; Secure\b/.test(signedIn.cookie),
      httpOnly: /; HttpOnly\b/.test(signedIn.cookie),
      sameSiteLax: /; SameSite=Lax\b/.test(signedIn.cookie),
    });
    const initial = await a.call("state");
    record("scoped-owner-state", initial, {
      workspaceMatches: initial.body.workspace === workspace,
      local: initial.body.local, remoteLogin: initial.body.remoteLogin, role: initial.body.accounts[0].role,
    });
    const initialize = await a.call("workspace", {
      workspace, action: "initialize", project: "Network fixture",
      mutation: randomUUID(), revision: initial.body.revision, version: initial.body.version,
    });
    record("write-through-private-proxy", initialize, initialize.status === 200 ? initialize.body : {});
    assert.equal(initialize.status, 200);
    record("deny-other-installation-read", await a.call("state", undefined, { "x-veritas-workspace": other.workspace }));
    record("deny-other-installation-write", await a.call("save", { workspace: other.workspace }));
    record("deny-local-only-agent", await a.call("agent", {}));
    record("deny-local-only-connection-owner", await a.call("connections/owner", { workspace, version: 1, command: "list" }));

    const live = recordTrace(traces, 1866, "websocket", "private-wss-role-and-session-revocation");
    const login = await b.call("login", member);
    live("member-login-through-tls", login, { issuedSession: !!b.cookie });
    const unknown = subscribe(edge, b, host, other.workspace);
    try {
      live("reject-wrong-workspace-upgrade", { status: await unknown.upgraded });
    } finally {
      unknown.terminate();
    }
    let ws = subscribe(edge, b, host, workspace);
    try {
      const first = ws.next("message");
      live("upgrade-private-wss", { status: await ws.upgraded });
      const [frame] = await first;
      live("read-revision-through-wss", { status: "message" }, { frame: JSON.parse(frame.toString()) });
      const denied = ws.next("close");
      live("demote-to-viewer", await a.call("role", { id: b.actor, role: "viewer", previous: "member" }));
      const [code, reason] = await denied;
      live("role-change-closes-wss", { status: code }, { reason: reason.toString() });
      ws.terminate();

      const view = await b.call("state");
      live("viewer-still-reads-board", view, { role: view.body.accounts[view.body.slot].role });
      ws = subscribe(edge, b, host, workspace);
      live("viewer-reopens-wss", { status: await ws.upgraded });
      const revoked = ws.next("close");
      live("owner-removes-viewer", await a.call("remove", { id: b.actor, previous: "viewer" }));
      const [close, explanation] = await revoked;
      live("removal-closes-wss", { status: close }, { reason: explanation.toString() });
      const ended = await b.call("state");
      live("removed-account-loses-board", ended, { state: ended.body });
      live("removed-account-cannot-read-history", await b.call("history", { workspace, task: 1 }));
    } finally {
      ws.terminate();
    }
  } finally {
    try {
      await edge?.close();
    } finally {
      await server.close();
    }
  }
}

async function captureWebhooks(traces, data) {
  const server = await start(data);
  try {
    const send = transport(httpRequest, server.url, { origin: server.url });
    const account = connection(send);
    assert.equal((await account.call("setup", owner)).status, 200);
    const { body: initial } = await account.call("state");
    const { workspace, revision, version } = initial;
    const initialized = await account.call("workspace", {
      workspace, revision, version, action: "initialize", mutation: randomUUID(), project: "Intake",
    });
    assert.equal(initialized.status, 200);
    const manage = (command, params) => account.call("connections/owner", { workspace, version: 1, command, ...params });
    const caller = (code, command, params) => send(
      "connections/caller", { workspace, version: 1, command, ...params }, { "x-veritas-caller": code },
    );
    const policy = {
      project: "0", edition: "1", approval: true, expires: Date.now() + 120000,
      maxRequests: 10, maxConcurrent: 1, maxMillis: 15000, maxCents: 0,
    };
    const route = recordTrace(traces, 2469, "http", "registered-webhook-validates-maps-and-deduplicates");
    const delivery = recordTrace(traces, 2470, "http", "paired-loopback-notification-delivery-and-retry");
    const registered = await manage("create", {
      policy: {
        ...policy, caller: "Incoming reference", action: "task.create", fields: ["title", "revision"],
        source: { type: "order.changed", map: { title: "subject", revision: "rev" } },
      },
    });
    assert.ok(registered.body.grantId && registered.body.code);
    const { grantId, code } = registered.body;
    route("create-paused-webhook-policy", registered);
    route("resume-webhook-policy", await manage("resume", { grantId }));

    const listening = await manage("create", {
      policy: { ...policy, caller: "Receiving reference", action: "events.read", fields: ["task"] },
      events: ["task.created"],
    });
    assert.ok(listening.body.grantId && listening.body.code);
    const receiver = listening.body;
    delivery("create-paused-subscriber", listening);
    delivery("resume-subscriber", await manage("resume", { grantId: receiver.grantId }));
    const poll = (command, input) => caller(receiver.code, command, input);
    const pairing = await poll("discover");
    assert.ok(pairing.body.cursor && pairing.body.pairing);
    delivery("discover-confirmation-required", pairing, {
      fields: pairing.body.fields, subscriber: pairing.body.subscriber, version: pairing.body.version,
      asksForPairing: !!pairing.body.pairing,
    });
    delivery("unconfirmed-poll-denied", await poll("next", { cursor: pairing.body.cursor }));
    delivery("wrong-pairing-denied", await manage("confirmSubscriber", { grantId: receiver.grantId, pairing: "incorrect" }));
    const confirmation = await manage("confirmSubscriber", { grantId: receiver.grantId, pairing: pairing.body.pairing });
    delivery("owner-confirms-receiver", confirmation, { confirmed: confirmation.body.confirmed });

    const capable = await caller(code, "discover");
    const event = {
      id: "reference-order", at: Date.now(), type: "order.changed",
      fields: { subject: "Verify fictional order", rev: String(capable.body.revision) },
    };
    const receive = (value, credential = code) => caller(credential, "event", { event: value });
    route("reject-unsupported-event-type", await receive({ ...event, type: "unregistered.changed" }));
    route("reject-stale-event", await receive({ ...event, at: event.at - 301000 }));
    route("reject-unregistered-field", await receive({ ...event, fields: { ...event.fields, arbitrary: "extra" } }));
    route("reject-over-limit-event", await receive({ ...event, fields: { ...event.fields, subject: "a".repeat(66000) } }));
    route("deny-unregistered-credential", await receive(event, "not-a-grant"));
    const first = await receive(event);
    assert.ok(first.body.id);
    route("propose-registered-event", first, { receiptStatus: first.body.status });
    const repeated = await receive({ ...event, id: "relayed-order", originalId: event.id });
    route("retry-original-event-through-relay", repeated, {
      receiptStatus: repeated.body.status, sameReceipt: repeated.body.id === first.body.id,
    });
    const before = await account.call("state");
    route("wait-for-owner-before-creating-task", before, { tasks: before.body.shared.tasks.length });
    const preview = await manage("preview", { grantId, job: first.body.id });
    route("preview-explicit-field-mapping", preview, { title: preview.body.title, revision: preview.body.revision });
    const accepted = await manage("accept", {
      grantId, job: first.body.id, revision: preview.body.revision, reason: "Checked fictional order",
    });
    route("approve-and-create-task", accepted, { receiptStatus: accepted.body.status });
    const final = await receive(event);
    route("retry-returns-completed-receipt", final, { receiptStatus: final.body.status, sameReceipt: final.body.id === first.body.id });
    const after = await account.call("state");
    route("read-created-task-once", after, { tasks: after.body.shared.tasks.map(({ id, title }) => ({ id, title })) });

    function notice(step, response, previous) {
      const envelope = JSON.parse(response.body.body);
      const { id, receipt, at, ...body } = envelope;
      assert.ok(id && receipt && Number.isSafeInteger(at));
      delivery(step, response, {
        envelope: body,
        signatureVerified: response.body.signature === createHmac("sha256", receiver.code).update(response.body.body).digest("hex"),
        cursorRetained: response.body.cursor === pairing.body.cursor,
        ...(previous ? { sameEvent: id === previous.id, sameReceipt: receipt === previous.receipt } : {}),
      });
      return envelope;
    }
    delivery("deny-extra-read-fields", await poll("next", { cursor: pairing.body.cursor, fields: ["title"] }));
    const event1 = notice("read-signed-notification", await poll("next", { cursor: pairing.body.cursor }));
    route("deny-reflected-notification", await receive({ ...event, id: "reflected-order", originalId: event1.receipt }));
    const ack = (attempt, params) => poll("ack", { event: event1.id, attempt, ...params });
    delivery("reject-wrong-attempt", await ack(event1.attempt + 1));
    const delay = 2000;
    const defer = await ack(event1.attempt, { retryAfterMs: delay });
    delivery("defer-receiver-attempt", defer, { deliveryStatus: defer.body.status });
    const throttled = await poll("next", { cursor: pairing.body.cursor });
    delivery("enforce-backoff", throttled, { retryDelayWithinBound: throttled.body.retryAfterMs > 0 && throttled.body.retryAfterMs <= delay });
    assert.ok(throttled.body.retryAfterMs > 0);
    await pause(throttled.body.retryAfterMs + 50);
    const event2 = notice("redeliver-same-event", await poll("next", { cursor: pairing.body.cursor }), event1);
    const done = await ack(event2.attempt);
    delivery("acknowledge-and-advance", done, { deliveryStatus: done.body.status, cursorAdvanced: done.body.cursor !== pairing.body.cursor });
    const repeatAck = await ack(event2.attempt);
    delivery("repeat-ack-idempotent", repeatAck, { deliveryStatus: repeatAck.body.status, cursorRetained: repeatAck.body.cursor === done.body.cursor });
    delivery("reject-stale-cursor", await poll("next", { cursor: pairing.body.cursor }));
    const exhausted = await poll("next", { cursor: done.body.cursor });
    delivery("no-duplicate-delivery", exhausted, { more: exhausted.body.more });
    delivery("owner-revokes-receiver", await manage("revoke", { grantId: receiver.grantId }));
    delivery("revoked-receiver-denied", await poll("next", { cursor: done.body.cursor }));
  } finally {
    await server.close();
  }
}

export async function capture() {
  const dir = await mkdtemp(join(tmpdir(), "veritas-rust-network-"));
  try {
    const traces = [];
    await captureTeam(traces, dir);
    await captureWebhooks(traces, join(dir, "webhooks"));
    return traces;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export { certificate, connection, proxy, transport };
