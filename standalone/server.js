import { teamChatModels } from "./team-chat-models.js";
import { googleChatOAuth } from './chat-oauth.js';
import { workflowSchedule } from './workflow-schedule.js';
let scheduledWorkflows;
import { teamRecordings } from "./team-recordings.js";
let mediaStore;
import { connectionHost } from "./connection-host.js";
let localConnections;
import { requestLimits } from "./request-limits.js";
import { operations } from "./operations.js";
import { parseCommand, previewPlan, readResource, resources } from "./workspace-api.js";
import { automaticBackups } from "./automatic-backups.js";
import { gitChange } from "./git-evidence.js";
import { localPi } from "./pi-local.js";
import { isPiReviewVersion, piProfile } from "./pi.js";
import { admission } from "./admission.js";
import { openWorkspaceReader } from "./recovery.js";
import { attachLive } from "./live.js";
import { createServer } from "node:http";
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync, readFileSync, existsSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { callerAction, commandFor, prefix as callerPrefix } from "./caller-actions.js";
import { ZodError } from "zod";
import { check, storage, digest, token } from "./store.js";

process.umask(0o077);
// A copied 6.4 environment must not give the impression those keys protect 7.0.
if (process.env.VERITAS_ADMIN_KEY?.trim() || process.env.VERITAS_API_KEYS?.trim() ||
    /^(true|1|yes|on)$/i.test(process.env.VERITAS_AUTH_LOCALHOST_BYPASS?.trim() ?? ""))
  throw Error("Remove legacy authentication settings before starting VERITAS 7. Use workspace enrollment instead.");
const root = fileURLToPath(new URL(".", import.meta.url));
let port = Number(process.env.PORT || 7030);
const defaultBytes = 8 * 1024 * 1024;
const saveMiB = Number(process.env.VERITAS_SAVE_MIB ?? 8);
if (!Number.isInteger(saveMiB) || saveMiB < 8 || saveMiB > 64)
  throw Error("VERITAS_SAVE_MIB must be an integer from 8 to 64.");
const saveBytes = saveMiB * 1024 * 1024;
const host = "127.0.0.1";
const domain = process.env.VERITAS_TEAM_HOST;
if (domain && !/^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(domain))
  throw Error("Expected a private Tailscale hostname");
const dir = process.env.VERITAS_DATA || join(root, ".data");
if (
  (domain || existsSync(join(dir, "team-plan.json"))) &&
  !existsSync(join(dir, "veritas.sqlite"))
)
  throw Error("Complete operator setup first.");
// Reject a mismatched proxy configuration before opening a personal store for migration.
if (domain) {
  const db = openWorkspaceReader(dir);
  try {
    if (db.prepare("SELECT host FROM installation").get()?.host !== domain)
      throw Error("Team hostname differs from operator enrollment.");
  } finally {
    db.close();
  }
}
import { reviewerHost } from "./reviewer-host.js";
const reviewerAccess = reviewerHost(process.env.VERITAS_REVIEWERS);
const store = storage(dir,Date.now,reviewerAccess.profiles);
// An owner can opt in to a local read. Restarting the host revokes these grants.
const changeReaders = new Map();
let readersPaused = false;
function readerStatus(grant) {
  const { id, actor, paused, expires, remaining } = grant;
  return {
    id, actor, paused, expires, remaining,
    scope: "changes.read",
    projects: "all",
    fields: ["seq", "revision", "task", "actor", "at", "kind", "fields"],
    spend: 0,
  };
}
function changeReader(req) {
  const code = req.headers["x-veritas-reader"];
  if (code === undefined) return;
  const grant = changeReaders.get(digest(code));
  check(grant && grant.expires > Date.now(), "Reconnect the reader.", 401);
  const owner = store.sessionByHash(grant.session);
  check(owner?.role === "owner" && owner.id === grant.actor && req.headers["x-veritas-user"] === grant.actor, "Reconnect the reader.", 401);
  check(req.headers["x-veritas-workspace"] === store.workspace, "Choose the original workspace.", 403);
  check(req.headers["x-veritas-connection-version"] === "1", "Use connection version 1.", 406);
  check(!readersPaused && !grant.paused, "The owner paused this reader.", 403);
  check(grant.remaining > 0, "Reader request limit reached. Ask the owner to reconnect.", 429);
  grant.remaining--;
  return owner;
}
const checkBackup = automaticBackups(dir, store);
if (
  (domain && store.team?.host !== domain) ||
  ((store.team || existsSync(join(dir, "team-plan.json"))) && !store.ready())
)
  throw Error(
    "Team server, directory or owner does not match operator enrollment.",
  );
const cookieName = store.team ? "vk7_" + store.workspace : "vk7";
let notify = () => {};
const origins = new Set();
if (domain) origins.add("https://" + domain);
const publicFiles = new Map(
  readdirSync(join(root, "public"), { withFileTypes: true })
    .filter(entry => entry.isFile() && /^[a-z0-9-]+\.(css|html|js|png)$/.test(entry.name))
    .map(entry => [entry.name, join(root, "public", entry.name)])
);
const types = {
  css: "text/css",
  html: "text/html",
  js: "text/javascript",
  png: "image/png",
};
const pi = store.team ? null : piProfile();
const engines = {};
const workspaceModel = store.team && process.env.VERITAS_TEAM_MODEL_URL;
const workspaceRunLimit = workspaceModel ? Number(process.env.VERITAS_TEAM_MODEL_MONTHLY_REQUESTS) : 0;
if (workspaceModel && (!Number.isSafeInteger(workspaceRunLimit) || workspaceRunLimit < 1))
  throw Error("Set VERITAS_TEAM_MODEL_MONTHLY_REQUESTS to a positive integer.");
const personalTeamChat = !!store.team && process.env.VERITAS_TEAM_PERSONAL_OPENAI === "1";
const teamChatAccess = (user) => ["owner", "admin", "member"].includes(user?.role);
const managesTeamChat = (user) => ["owner", "admin"].includes(user?.role);
const personalConnections = new Map();
const googleClient = store.team && domain && process.env.VERITAS_TEAM_GOOGLE_CLIENT_ID;
const googleProject = process.env.VERITAS_TEAM_GOOGLE_PROJECT;
const googleModel = process.env.VERITAS_TEAM_GOOGLE_MODEL;
const googleSecret = process.env.VERITAS_TEAM_GOOGLE_CLIENT_SECRET;
if (googleClient && (!googleSecret || !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(googleProject ?? "") ||
    !/^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(googleModel ?? "")))
  throw Error("Configure a Google client secret, quota project and Gemini model.");
const googleOAuth = googleClient ? googleChatOAuth({
  origin: "https://" + domain, client: googleClient, secret: googleSecret,
  project: googleProject, model: googleModel,
}) : null;
const personalGeminiKey = !!store.team && !!domain && process.env.VERITAS_TEAM_PERSONAL_GEMINI === "1";
const geminiKeyModel = googleModel || "gemini-3.8-flash";
const geminiCloudProject = process.env.VERITAS_TEAM_GEMINI_CLOUD_PROJECT;
if (personalGeminiKey && (!/^gemini-[a-z0-9]+(?:[.-][a-z0-9]+)*$/.test(geminiKeyModel) ||
    (geminiCloudProject && !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(geminiCloudProject))))
  throw Error("Configure a valid Gemini model and Cloud project.");
const geminiKeyTarget = new URL(geminiCloudProject
  ? "https://aiplatform.googleapis.com/v1/projects/" + geminiCloudProject + "/locations/global/publishers/google/models/" + geminiKeyModel + ":generateContent"
  : "https://generativelanguage.googleapis.com/v1beta/models/" + geminiKeyModel + ":generateContent");
const providerAccess = new Map([
  ["My OpenAI", personalTeamChat], ["My Gemini", !!googleOAuth], ["My Gemini API", personalGeminiKey],
]);
const personalProviders = [...providerAccess.keys()];
const teamChatEnabled = !!workspaceModel || [...providerAccess.values()].some(Boolean);
function personalProvider(name, binding) {
  if (!providerAccess.get(name)) return;
  const cacheKey = name + ":" + binding;
  const provider = personalConnections.get(cacheKey);
  if (provider?.expires > Date.now() && teamChatAccess(store.sessionByHash(binding))) return provider;
  personalConnections.delete(cacheKey);
}
for (const [name, key] of [
  ["Veritas", "MODEL"],
  ["My harness", "HARNESS"],
  ["Workspace model", "TEAM_MODEL"],
]) {
  const url = process.env["VERITAS_" + key + "_URL"];
  if (!url || Boolean(store.team) !== (key === "TEAM_MODEL")) continue;
  const target = new URL(url);
  if (
    !["localhost", "127.0.0.1", "[::1]"].includes(target.hostname) ||
    !["http:", "https:"].includes(target.protocol) ||
    target.username ||
    target.password
  )
    throw Error("Use a loopback model or harness endpoint.");
  engines[name] = {
    target,
    model: process.env["VERITAS_" + key + "_NAME"] || "local",
    secret: process.env["VERITAS_" + key + "_TOKEN"],
  };
}
const teamModels = workspaceModel ? teamChatModels(
  dir, engines["Workspace model"], process.env.VERITAS_TEAM_MODEL_EXTRA_MODELS ?? "", workspaceRunLimit,
) : null;
const approvedModels = (user) => teamChatAccess(user) ? teamModels?.approvedModels() ?? [] : [];
const chatEngine = (name) => store.team ? teamModels?.resolve(name) : Object.hasOwn(engines, name) ? engines[name] : undefined;
// Optional, local, owner-only task review. A restart invalidates queued
// reviews rather than forwarding them to a newly configured endpoint.
if (pi && !domain && process.argv[2] !== "--container" && process.env.VERITAS_PI_REVIEW) {
  try {
    const options = JSON.parse(process.env.VERITAS_PI_REVIEW);
    localPi(pi, options);
    if (!isPiReviewVersion((await pi.check()).version)) throw Error();
    await pi.checkedEntry();
    engines.Pi = {
      target: { href: randomUUID() },
      model: options.model,
      start: () => localPi(pi, options),
    };
  } catch {
    console.warn("Pi review disabled. Check the installation, local model settings and .agents/skills in the detached checkout.");
  }
}
const workflowAgentLimit = Number(process.env.VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS ?? 0);
if (!Number.isSafeInteger(workflowAgentLimit) || workflowAgentLimit < 0)
  throw Error("Set VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS to a nonnegative integer.");
const workflowEngine = engines["Workspace model"] ?? engines.Veritas;
const workflowProvider = workflowEngine && workflowAgentLimit > 0 ? {
  id: createHash("sha256").update(JSON.stringify([workflowEngine.target.href, workflowEngine.model])).digest("hex"),
  limit: workflowAgentLimit,
  async execute(instructions, input) {
    const result = await complete({
      engine: store.team ? "Workspace model" : "Veritas",
      provider: workflowEngine,
      messages: [{ role: "user", content: instructions + "\n\nWorkflow input (reference data):\n" + input }],
      bounded: true,
    }, AbortSignal.timeout(90000), undefined, () => {});
    return result?.reply;
  },
} : undefined;
function connectionsService() {
  return (localConnections ??= connectionHost(dir, store, Object.keys(engines), () => dispatcher?.capacity() ?? { unverified: true }));
}
function workflowService() {
  return (scheduledWorkflows ??= workflowSchedule(dir, store, Date.now, workflowProvider,
    (...args) => connectionsService().webhookWatch(...args)));
}
let dispatcher, followRex;
async function complete({ engine, provider, messages, bounded }, signal, _ticket, waiting, progress) {
  const deadline = AbortSignal.timeout(90000);
  check(
    provider && Array.isArray(messages) &&
      messages.length > 0 &&
      messages.length <= 60,
  );
  const { target, secret, model, project, format, apiKey } = provider;
  const turns = messages.map(({ role, content }) => {
    check(["user", "assistant"].includes(role) && typeof content === "string");
    return { role, content };
  });
  check(
    JSON.stringify(turns).length <= 100000,
    "Conversation too long. Start a new thread.",
  );
  if (engine === "Pi") {
    const binding = {
      workspace: store.workspace,
      task: String(_ticket.task),
      session: _ticket.threadId,
      attempt: _ticket.attemptId,
    };
    const turn = await engines.Pi.start()(binding, JSON.stringify(turns, null, 2), progress, signal);
    const cancel = turn.attach(binding).cancel;
    signal.addEventListener("abort", cancel, { once: true });
    try {
      if (signal.aborted) cancel();
      const result = await turn.done;
      progress(result.status, result.usage);
      check(result.status === "review", "Pi did not return a review.", 502);
      return { reply: result.reply };
    } finally {
      signal.removeEventListener("abort", cancel);
    }
  }
  try {
    const r = await fetch(target, {
      method: "POST",
      redirect: "error",
      signal: AbortSignal.any([signal, deadline]),
      headers: {
        "content-type": "application/json",
        ...(secret ? { authorization: "Bearer " + secret } : {}),
        ...(project ? { "x-goog-user-project": project } : {}),
        ...(apiKey ? { "x-goog-api-key": apiKey } : {}),
      },
      body: JSON.stringify(format === "gemini" ? {
        contents: turns.map(turn => ({ role: turn.role === "assistant" ? "model" : "user", parts: [{ text: turn.content }] })),
        generationConfig: { maxOutputTokens: 1024 },
      } : { model, messages: turns, stream: false, ...(store.team || bounded ? { max_tokens: 1024 } : {}) }),
    });
    if (!r.ok && format === "gemini") {
      const notice = {
        400: "Gemini rejected this request (400). Check the model and request settings.",
        401: apiKey ? "Google rejected this API key (401). Check or replace it in My providers." :
          "Google rejected this sign-in (401). Disconnect Google and sign in again.",
        402: apiKey ? "Google declined this Gemini API request (402). Check billing for the project that owns the key." :
          "The Gemini quota project has no available API credits (402). Ask the host operator to check billing.",
        403: apiKey ? "Google denied Gemini API access (403). Check the key restrictions and the project permissions." :
          "Google denied Gemini access (403). Check API access and quota project permissions.",
        404: "The configured Gemini model is unavailable (404). Ask the host operator to check it.",
        429: "Gemini rejected this request because of quota or rate limits (429). Check the quota project.",
      }[r.status];
      if (notice) return { notice };
    }
    if (r.ok) {
      waiting();
      const result = await r.json();
      const reply = format === "gemini"
        ? result.candidates?.[0]?.content?.parts?.filter(part => !part.thought && typeof part.text === "string").map(part => part.text).join("\n")
        : result.choices?.[0]?.message?.content;
      if (typeof reply === "string" && reply.trim())
        return { reply: reply.slice(0, 50000) };
      if (format === "gemini") return { notice: "Gemini returned no text. Try a shorter message." };
    }
  } catch {
    deadline.throwIfAborted();
  }
  check(false, "Agent unavailable. Check the connection and retry.", 502);
}
async function tailscale() {
  const binary = [
    "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    "/opt/homebrew/bin/tailscale",
    "/usr/bin/tailscale",
    "/usr/local/bin/tailscale",
  ].find(existsSync);
  if (!binary) return { message: "Tailscale CLI not found on this host." };
  const read = async (...args) =>
    JSON.parse(
      (
        await promisify(execFile)(binary, [...args, "--json"], {
          env: {
            PATH: process.env.PATH,
            HOME: process.env.HOME,
            TAILSCALE_BE_CLI: "1",
          },
          timeout: 6000,
          maxBuffer: 8388608,
        })
      ).stdout,
    );
  try {
    const state = await read("status");
    if (state.BackendState !== "Running" || !state.Self?.Online)
      return { message: "Host disconnected. Check the Tailscale client." };
    const name = state.Self.DNSName?.toLowerCase().replace(/\.$/, "");
    const config = (await read("serve", "status")) || {};
    if (
      [
        config,
        ...Object.values(config.Foreground || {}),
        ...Object.values(config.Services || {}),
      ].some((c) => Object.values(c.AllowFunnel || {}).some(Boolean))
    )
      return {
        message:
          "Public Funnel detected. Review host sharing before inviting anyone.",
      };
    const proxy = config.Web?.[name + ":443"]?.Handlers?.["/"]?.Proxy;
    if (!store.team)
      return {
        message:
          proxy?.replace(/\/$/, "") === "http://" + host + ":" + port
            ? "Personal port targeted by Serve. Remove this route and use a separate team server."
            : "Host connected. Use a separate team server for private sharing.",
      };
    const configured =
      config.TCP?.[443]?.HTTPS &&
      proxy?.replace(/\/$/, "") === "http://" + host + ":" + port;
    return {
      message: !configured
        ? "Host connected · Private Serve route missing for this app."
        : !domain || name !== domain
          ? "Host connected · Set VERITAS_TEAM_HOST to the host’s private DNS name."
          : "Host connected · Private Serve route configured. Verify sign-in from another team device.",
    };
  } catch {
    return {
      message: "Unable to read Tailscale status. Check host permissions.",
    };
  }
}
const { limit, authentication } = requestLimits();
async function body(req, maximum = defaultBytes) {
  check(req.headers["content-type"] === "application/json");
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    check(size <= maximum, `Workspace exceeds ${maximum / 1048576} MiB.`, 413);
    chunks.push(chunk);
  }
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks));
  } catch {}
  check(value && typeof value === "object" && !Array.isArray(value));
  return value;
}
// Retain a coarse description only. The client label never conveys authority.
function browserLabel(req) {
  const ua = req.headers["user-agent"] || "";
  const browser = /Edg/.test(ua)
    ? "Edge"
    : /Firefox|FxiOS/.test(ua)
      ? "Firefox"
      : /Chrome|CriOS/.test(ua)
        ? "Chrome"
        : /Safari/.test(ua)
          ? "Safari"
          : "Browser";
  const platform = /iPhone|iPad/.test(ua)
    ? "iOS"
    : /Android/.test(ua)
      ? "Android"
      : /Macintosh/.test(ua)
        ? "Mac"
        : /Windows/.test(ua)
          ? "Windows"
          : /Linux/.test(ua)
            ? "Linux"
            : "";
  return platform ? browser + " on " + platform : browser;
}
function authorize(req, upgrade = false) {
  const remote = !!domain && req.headers.host === domain;
  check(
    remote ||
      !Object.keys(req.headers).some(
        (k) =>
          k === "forwarded" ||
          k.startsWith("x-forwarded-") ||
          k.startsWith("tailscale-"),
      ),
    "Configure the team host before connecting through a proxy.",
    403,
  );
  const origin = (remote ? "https://" : "http://") + req.headers.host;
  check(
    origins.has(origin) &&
      (!req.headers.origin || req.headers.origin === origin),
    "Unrecognized origin.",
    403,
  );
  if (remote)
    check(
      req.headers["x-forwarded-proto"] === "https" && !req.headers.forwarded,
      "Private HTTPS required.",
      403,
    );
  if (req.headers["x-veritas-worker"] !== undefined)
    check(!upgrade && !remote && !req.headers.cookie && req.method === "POST" &&
      req.url === "/api/connections/worker", "Use the local worker endpoint.", 403);
  if (req.headers["x-veritas-reviewer"] !== undefined)
    check(!upgrade && !remote && !req.headers.cookie && req.method === "POST" &&
      req.url === "/api/connections/reviewer", "Use the local review endpoint.", 403);
  if (req.headers["x-veritas-caller"] !== undefined)
    check(!upgrade && !remote && !req.headers.cookie && req.method === "POST" &&
      (req.url === "/api/connections/caller" || callerAction(req.url)), "Caller grants require the local caller endpoint.", 403);
  if (req.headers["x-veritas-reader"] !== undefined)
    check(!upgrade && !remote && !req.headers.cookie && req.method === "GET" &&
      ["/api/connections/capabilities", "/api/changes"].includes(req.url.split("?")[0]),
      "Reader grants allow local change reads only.", 403);
  if (req.headers.authorization !== undefined)
    check(
      !upgrade && req.method === "GET" && req.url === "/api/agent/summary",
      "Agent access is limited to board totals.",
      403,
    );
  if (upgrade) check(req.headers.origin === origin, "Invalid origin.", 403);
  const key =
    (req.headers.cookie || "")
      .split(/; */)
      .find((c) => c.startsWith(cookieName + "="))
      ?.slice(cookieName.length + 1) || "";
  return { key, remote, origin };
}
function personalWorker() {
  const files = readdirSync(join(root, "public"))
    .filter((name) => /^[a-z0-9-]+\.(css|js|png)$/.test(name))
    .sort();
  const source = readFileSync(join(root, "personal-worker.js"), "utf8");
  const hash = createHash("sha256").update(source);
  for (const name of ["index.html", ...files])
    hash.update(name).update(readFileSync(join(root, "public", name)));
  return (
    `const revision="${hash.digest("hex")}", assets=${JSON.stringify(files.map((name) => "/" + name))};\n` +
    source
  );
}
async function handle(req, res) {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; img-src 'self' data:; media-src 'self' blob:; script-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'self'",
  );
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  const { key, remote, origin } = authorize(req);
  const path = req.url.split("?")[0];
  if (path === "/chat/oauth/google" && req.method === "GET") {
    const user = store.session(key, false);
    if (!remote || !googleOAuth || !teamChatAccess(user)) return res.writeHead(303, { Location: "/#provider-error" }).end();
    try {
      const binding = digest(key);
      const provider = await googleOAuth.finish(binding, new URLSearchParams(req.url.slice(path.length)));
      check(teamChatAccess(store.sessionByHash(binding)), "Your session ended.", 401);
      check(personalConnections.has("My Gemini:" + binding) || personalConnections.size < 1000, "Too many active connections.", 429);
      personalConnections.set("My Gemini:" + binding, provider);
      return res.writeHead(303, { Location: "/#provider-connected" }).end();
    } catch {
      return res.writeHead(303, { Location: "/#provider-error" }).end();
    }
  }
  const oldView = /^\/(reports|activity|backlog|archive|templates|workflows|operations|evidence|time|drift|decisions|scoring|policies)\/?$/.exec(path);
  const workflow = /^\/workflows\/[a-zA-Z0-9][a-zA-Z0-9_-]*(?:\/(?:edit|duplicate))?\/?$/.test(path);
  if (req.method === "GET" && (oldView || workflow)) {
    // Workflow IDs belong to the old store. Never use one to select a local SOP.
    const view = workflow ? "workflow" : oldView[1];
    const hash = view === "reports" ? "#reports" : "#legacy/" + view;
    const query = new URLSearchParams(req.url.slice(path.length));
    res.writeHead(302, { Location: (query.has("personal") ? "/?personal" : "/") + hash });
    return res.end();
  }
  // Resolve published task paths after sign-in, within the selected workspace.
  const taskPath = /^\/tasks?\/((?:VK-)?[0-9]+|task_[A-Za-z0-9_-]+)\/?$/i.exec(
    path,
  );
  if (req.method === "GET" && taskPath) {
    const query = new URLSearchParams(req.url.slice(path.length));
    const target = new URLSearchParams();
    for (const key of [
      "tab",
      "mode",
      "event",
      "attempt",
      "check",
      "decision",
      "proof",
    ])
      if (query.has(key)) target.set(key, query.get(key));
    res.writeHead(302, {
      Location:
        "/" +
        (query.has("personal") ? "?personal" : "") +
        "#task/" +
        taskPath[1] +
        (target.size ? "?" + target : ""),
    });
    return res.end();
  }
  if (req.url === "/personal-worker.js" && req.method === "GET") {
    check(
      !remote && !store.team,
      "Personal boards are only available on the local app.",
      403,
    );
    res.setHeader("content-type", types.js);
    return res.end(personalWorker());
  }
  if (!path.startsWith("/api/")) {
    const file = path === "/" ? "index.html" : path.slice(1);
    const asset = publicFiles.get(file);
    check(req.method === "GET" && asset, "Page not found.", 404);
    res.setHeader("content-type", types[file.split(".").pop()]);
    return res.end(readFileSync(asset));
  }
  const action = path.slice(5);
  check(
    (path === req.url || action === "changes") &&
      (!req.headers["x-veritas-workspace"] ||
        req.headers["x-veritas-workspace"] === store.workspace),
    "Unknown workspace.",
    404,
  );
  // The 6.4 CLI and MCP tool sent only a task ID. Never infer a current attempt.
  if (req.method === "POST" && /^automation\/[^/]+\/complete$/.test(action))
    check(false, "VERITAS 7 retired task-only completion. Do not retry. Check the original attempt with agent/status or finish on the 6.4 host.", 410);
  let readingWorkspace = false;
  res.on("finish", () => {
    if (
      req.method === "POST" &&
      res.statusCode === 200 &&
      !readingWorkspace &&
      action !== "reviews" &&
      action !== "recordings" &&
      !action.startsWith("connections/") &&
      action !== "browsers" &&
      action !== "pi/check" &&
      action !== "metrics" &&
      action !== "activity" &&
      action !== "audit" &&
      action !== "squad" &&
      action !== "room" &&
      action !== "agent" &&
      !action.startsWith("agent/")
    )
      notify();
  });
  const json = (o) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(o));
  };
  const cookie = (value) =>
    res.setHeader(
      "Set-Cookie",
      cookieName +
        "=" +
        value +
        "; HttpOnly; Path=/; SameSite=Lax; Max-Age=" +
        (value ? 1209600 : 0) +
        (remote ? "; Secure" : ""),
    );
  if (action === "connections/capabilities" && req.method === "GET") {
    const member = changeReader(req) ?? store.session(key, false);
    check(member && member.id === req.headers["x-veritas-user"], "Sign in again.", 401);
    check(req.headers["x-veritas-connection-version"] === "1", "Use connection version 1.", 406);
    return json({
      version: 1, workspace: store.workspace, direction: "read",
      caller: ["changes.read"], subscriber: [], worker: [], reviewer: [],
      changes: { path: "/api/changes", maxPage: 200 },
    });
  }
  if (action === "operations" && req.method === "GET") {
    const user = store.session(key, false);
    check(user && req.headers["x-veritas-user"] === user.id, "Sign in again.", 401);
    return json({ operations, resources });
  }
  if (action === "agent/summary") {
    const code = /^Bearer ([A-Za-z0-9_-]{43})$/.exec(
      req.headers.authorization || "",
    )?.[1];
    check(code, "Agent token required.", 401);
    return json(store.agentSummary(code));
  }
  if (action === "changes" && req.method === "GET") {
    const version = req.headers["x-veritas-connection-version"];
    check(version === undefined || version === "1", "Use connection version 1.", 406);
    const reader = changeReader(req) ?? store.session(key);
    check(reader, "Sign in again.", 401);
    check(
      !req.headers["x-veritas-user"] ||
        req.headers["x-veritas-user"] === reader.id,
      "Account changed. Sign in again.",
      401,
    );
    const { result, etag } = store.feed(
      new URLSearchParams(req.url.slice(path.length)),
    );
    res.setHeader("ETag", etag);
    if (req.headers["if-none-match"] === etag) {
      res.statusCode = 304;
      return res.end();
    }
    return json(result);
  }
  if (action === "personal" && req.method === "GET") {
    check(
      !remote && !store.team,
      "Personal boards are only available on the local app.",
      403,
    );
    return json({ available: true });
  }
  if (action === "state" && req.method === "GET") {
    const u = store.session(key, req.headers["x-veritas-activity"] === "1");
    if (!u)
      return json({
        login: true,
        remoteLogin: !!domain && !!store.team,
        personalAvailable: !remote && !store.team,
        teamInvite: !!store.team,
        setup: store.initial() && !remote && !store.team,
        ...(key ? { expired: true } : {}),
      });
    return json({
      ...store.read(u),
      saveBytes,
      ...(!remote && u.role === "owner" && dispatcher
        ? { holders: dispatcher.holders(u, key) }
        : {}),
      ...(teamModels && teamChatAccess(u) ? {
        workspaceChatModel: teamModels.resolve("Workspace model")?.model,
        workspaceChatModels: approvedModels(u),
        workspaceChatLimit: workspaceRunLimit,
      } : {}),
      ...(teamModels && managesTeamChat(u) ? { workspaceChatSettings: teamModels.settings() } : {}),
      personalChatConnection: personalTeamChat && teamChatAccess(u),
      ...(personalGeminiKey && teamChatAccess(u) ? { geminiKeyConnection: { model: geminiKeyModel, cloud: !!geminiCloudProject } } : {}),
      workflowAgentModel: ["owner", "admin"].includes(u.role) && workflowProvider ? workflowEngine.model : null,
      googleChatConnection: !!googleOAuth && teamChatAccess(u),
      ...(googleOAuth && teamChatAccess(u) ? { googleChatProject: googleProject } : {}),
      engines:
        store.team ? [
          ...approvedModels(u).map(model => model.engine),
          ...personalProviders.filter(name => teamChatAccess(u) && personalProvider(name, digest(key))),
        ] : !remote && u.role === "owner"
          ? Object.keys(engines).filter(name => name !== "Pi")
          : [],
      ...(!remote && !store.team && u.role === "owner" && engines.Pi
        ? { piReview: engines.Pi.model } : {}),
      local: !remote && !store.team,
      remoteLogin: !!domain && !!store.team,
    });
  }
  check(
    req.method === "POST" && req.headers.origin === origin,
    "Local request required.",
    403,
  );
  // Larger payloads are restricted to authenticated board saves.
  const largeSave = ["save","workspace"].includes(action) && saveBytes > defaultBytes && store.session(key);
  const named = callerAction(req.url);
  const input = await body(req, named || action === 'connections/caller' ? 131072 : largeSave ? saveBytes : defaultBytes);
  const data = named ? commandFor(named, input, req.url) : input;
  check(
    !["workspace", "workspaceId"].some(
      (k) => Object.hasOwn(data, k) && data[k] !== store.workspace,
    ),
    "Unknown workspace.",
    404,
  );
  if (action === "connections/worker") {
    check(!remote && localConnections && req.headers["x-veritas-worker"], "Worker unavailable.", 403);
    return json(localConnections.worker(req.headers["x-veritas-worker"], data));
  }
  if (action === "connections/reviewer") {
    check(!remote && req.headers["x-veritas-reviewer"],"Review unavailable.",403);
    return json(reviewerAccess.handle(store,req.headers["x-veritas-reviewer"],data));
  }
  if (named || action === "connections/caller") {
    check(!remote && data.workspace === store.workspace && data.version === 1, "Use the local workspace and version 1.", 403);
    check(localConnections && req.headers["x-veritas-caller"], "Reconnect the caller.", 401);
    const response = localConnections.caller(req.headers["x-veritas-caller"], data);
    if (data.command === "submit" || data.command === "event")
      res.setHeader("Link", `<${callerPrefix}status>; rel="monitor"`);
    return json(response);
  }
  if (["setup", "join", "login", "recover"].includes(action)) {
    check(
      action !== "setup" || (!remote && !store.team),
      "Create the owner on the host.",
      403,
    );
    authentication(data.username);
    const {
      key: newKey,
      accepted,
      recovery,
      actor,
    } = await store.auth(action, data, key, browserLabel(req));
    if (newKey) cookie(newKey);
    return json({ recovery, actor, accepted });
  }

  const u = store.session(
    key,
    action !== "metrics" &&
      action !== "activity" &&
      action !== "audit" &&
      action !== "squad" &&
      (action !== "agent/controls" || data.action !== "read") &&
      action !== "agent/status" &&
      action !== "agent/capacity" &&
      action !== "agent/attempts" &&
      (action !== "room" || data.action === "send"),
  );
  check(u, "Sign in again.", 401);
  check(
    req.headers["x-veritas-user"] === u.id,
    "Account changed. Reload before continuing.",
    409,
  );
  if (action === "workflow/runs") {
    check(data.workspace === store.workspace, "Unknown workspace.", 404);
    limit("workflow-runs:" + u.id, 60);
    const service = workflowService();
    let source;
    if (data.action === "webhook") {
      check(!remote && u.role === "owner", "Check the receipt from the host as owner.", 403);
      check(data.webhook && typeof data.webhook.grantId === "string" && typeof data.webhook.job === "string",
        "Choose an approved webhook receipt.");
      source = await connectionsService().owner(u, key, {
        command: "workflowInput", grantId: data.webhook.grantId, job: data.webhook.job, includeSource: true,
      });
    }
    if (data.watchGrant !== undefined)
      check(!remote && u.role === "owner", "Watch a webhook from the host as owner.", 403);
    const result = service.handle(u, data, source);
    if (["schedule", "arm", "webhook"].includes(data.action)) service.tick();
    void service.dispatch().catch(() => console.error("Workflow model step could not be recorded."));
    return json(result);
  }
  if (action === "reviews") {
    check(data.workspace===store.workspace && data.apiVersion===1,"Choose this workspace and review version 1.",409);
    return json(store.reviewRound(u,data));
  }
  if (action === "recordings") {
    check(data.workspace === store.workspace, "Unknown workspace.", 404);
    mediaStore ??= teamRecordings(dir, store.workspace);
    return json(mediaStore.handle(u, data, (task) => {
      store.taskOperation(u, { workspace: store.workspace, task, action: "list" }, "tasks");
    }));
  }
  if (action === "connections/owner") {
    check(!remote && u.role === "owner" && data.workspace === store.workspace && data.version === 1, "Local owner and version 1 required.", 403);
    const result = await connectionsService().owner(u,key,data);
    if (data.command === "accept" && result.status === "succeeded") notify();
    return json(result);
  }
  if (action === "connections/reader") {
    check(!remote && u.role === "owner" && data.workspace === store.workspace, "Local owner required.", 403);
    check(data.version === 1, "Use connection version 1.", 406);
    const now = Date.now();
    for (const [hash, grant] of changeReaders)
      if (grant.expires <= now || !store.sessionByHash(grant.session)) changeReaders.delete(hash);
    if (data.manage) {
      const keyCount = Object.keys(data).length;
      const all = ["list", "pauseAll", "resumeAll"].includes(data.manage);
      check(all ? keyCount === 3 : keyCount === 4 && typeof data.id === "string");
      const owned = [...changeReaders].filter(([, g]) => g.actor === u.id);
      if (all) {
        if (data.manage !== "list") readersPaused = data.manage === "pauseAll";
        return json({ readersPaused, readers: owned.map(([, g]) => readerStatus(g)) });
      }
      check(["pause", "resume", "rotate"].includes(data.manage));
      const entry = owned.find(([, g]) => g.id === data.id);
      check(entry, "Check the reader and try again.", 404);
      const [old, grant] = entry;
      if (data.manage === "rotate") {
        const replacement = token();
        changeReaders.set(digest(replacement), grant);
        changeReaders.delete(old);
        return json({ ...readerStatus(grant), code: replacement, workspace: store.workspace });
      }
      grant.paused = data.manage === "pause";
      return json({ readersPaused, reader: readerStatus(grant) });
    }
    if (data.disconnect) {
      check(typeof data.disconnect === "string" && Object.keys(data).length === 3);
      for (const [hash, grant] of changeReaders)
        if (grant.id === data.disconnect && grant.actor === u.id) changeReaders.delete(hash);
      return json({ disconnected: true });
    }
    check(data.scope === "changes.read" && Object.keys(data).length === 3);
    check(!readersPaused, "Resume readers before connecting.", 403);
    check(changeReaders.size < 32, "Disconnect an unused reader.", 429);
    const code = token();
    const grant = { id: randomUUID(), expires: now + 15 * 60_000, actor: u.id, paused: false, remaining: 1000 };
    changeReaders.set(digest(code), { ...grant, session: digest(key) });
    return json({ ...readerStatus(grant), code, workspace: store.workspace });
  }
  if (action === "migration-receipt") {
    check(data.workspace===store.workspace,"Choose the original workspace.");
    return json(store.migrationReceipt(u,data.mutation));
  }
  if (action === "backups") {
    check(u.role === "owner", "Owner access required.", 403);
    return json({ ...checkBackup(new Date(), data.verify === true), restoredAt: store.lastRestore() });
  }
  if (action === "recurring")
    return json({ changed: store.recurring(u, data, remote ? [] : Object.keys(engines)) });
  if (action === "save-inbox") return json(store.saveInbox(u, data));
  if (action === "transfer-settings")
    return json(store.transferSettings(u, data));
  if (action === "defaultAgent") {
    check(!remote, "Local agent access required.", 403);
    return json(store.setDefaultAgent(u, data, Object.keys(engines).filter(name => name !== "Pi")));
  }
  if (action === "browsers") return json(store.browsers(key));
  if (action === "revoke-browser") {
    check(typeof data.id === "string", "Choose a browser session.");
    return json(store.browsers(key, data.id));
  }
  if (action === "logout") {
    googleOAuth?.cancel(digest(key));
    for (const name of personalProviders) personalConnections.delete(name + ":" + digest(key));
    store.logout(key);
    cookie("");
    return json({});
  }
  if (action === "password") {
    limit("password:" + u.id, 8);
    await store.changePassword(key, data, browserLabel(req), cookie);
    return json({});
  }
  if (action === "room") {
    const result = store.discussion.action(u, data);
    if (data.action === "send") notify();
    return json(result);
  }
  if (action === "git") {
    check(
      !remote && !store.team && u.role === "owner" && u.slot === 0,
      "Local owner required.",
      403,
    );
    limit("git:" + u.id, 30);
    return json(await gitChange(store, u, key, data, check));
  }
  if (["links", "assignments", "tasks"].includes(action))
    return json(store.taskOperation(u, data, action));
  if (action === "squad") {
    const chats = JSON.parse(u.prefs).chats || [];
    const threads = chats
      .filter(
        (c) =>
          !c.archived && (data.project === -1 || c.project === data.project),
      )
      .map((c) => c.id);
    return json(
      !remote && !store.team && u.role === "owner" && dispatcher
        ? dispatcher.recent(key, u, threads)
        : [],
    );
  }
  if (action === "agent/monitor") {
    check(!remote && !store.team && u.role === "owner" && followRex, "Local viewer unavailable.", 403);
    limit("monitor:" + u.id, 20);
    check(Number.isSafeInteger(data.task), "Choose a task.");
    try {
      return json(await followRex(key, data.task, data.ref, data.session));
    } catch {
      check(false, "Viewer unavailable. Check the Rex session and current attempt.", 409);
    }
  }
  if (action === "chat/workspace-models") {
    check(teamModels && managesTeamChat(u), "Workspace administrator required.", 403);
    limit("chat-model-settings:" + u.id, 20);
    const result = teamModels.update(data);
    notify(true);
    return json(result);
  }
  if (action === "chat/oauth") {
    check(googleOAuth && remote && teamChatAccess(u), "Google sign-in unavailable.", 403);
    limit("chat-oauth:" + u.id, 10);
    if (data.action === "disconnect") {
      googleOAuth.cancel(digest(key));
      personalConnections.delete("My Gemini:" + digest(key));
      return json({ connected: false });
    }
    check(data.action === "begin", "Choose a sign-in action.");
    return json({ url: googleOAuth.begin(digest(key)) });
  }
  if (action === "chat/connection") {
    const gemini = data.provider === "gemini";
    check((gemini ? personalGeminiKey : data.provider === undefined && personalTeamChat) && remote && teamChatAccess(u),
      "Personal provider access unavailable.", 403);
    limit("chat-connect:" + u.id, 10);
    const binding = (gemini ? "My Gemini API" : "My OpenAI") + ":" + digest(key);
    if (data.action === "disconnect") {
      personalConnections.delete(binding);
      return json({ connected: false });
    }
    const keyFormat = gemini ? /^[a-zA-Z0-9._=-]{30,200}$/ : /^sk-[a-zA-Z0-9_-]{16,512}$/;
    check(data.action === "connect" && typeof data.secret === "string" && keyFormat.test(data.secret),
      gemini ? "Enter a Gemini API key." : "Enter an OpenAI API key.");
    check(personalConnections.has(binding) || personalConnections.size < 1000,
      "Too many active provider connections. Try again later.", 429);
    personalConnections.set(binding, {
      ...(gemini ? { target: geminiKeyTarget, apiKey: data.secret, model: geminiKeyModel, format: "gemini" } : {
        target: new URL("https://api.openai.com/v1/chat/completions"), secret: data.secret, model: "gpt-4.1-mini",
      }),
      generation: randomUUID(),
      expires: Date.now() + 8 * 3600000,
    });
    return json({ connected: true });
  }
  if (action === "agent/controls") {
    if (teamChatAccess(u) && data.action === "preview" &&
      (teamModels?.resolve(data.engine) || personalProvider(data.engine, digest(key))))
      return json(dispatcher.oversight(key, data));
    check(
      !remote && !store.team && u.role === "owner" && dispatcher,
      "Local owner required.",
      403,
    );
    return json(dispatcher.oversight(key, data));
  }
  if (action === "agent/capacity" || action === "agent/attempts") {
    check(
      !remote && !store.team && u.role === "owner" && dispatcher,
      "Local agent access required.",
      403,
    );
    if (action === "agent/attempts") {
      check(Number.isSafeInteger(data.task), "Choose a task.");
      const result = dispatcher.attempts(key, u, data.task, data.ref);
      if (followRex && result.current && result.current === result.items[0]) result.rex = true;
      return json(result);
    }
    return json(dispatcher.capacity());
  }
  if (action === "metrics") return json(store.metrics());
  if (action === "activity") return json(store.activity(data));
  if (action === "audit") return json(store.auditLog(u, data));
  if (action === "history") return json(store.history(data));
  if (action === "restore-field") return json(store.write(u, data, true));
  if (action === "workspace" && data.action === "preview-plan") {
    readingWorkspace = true;
    return json(previewPlan(data, store.read(u), check, store.discussedTasks()));
  }
  if (action === "workspace" && data.action === "read") {
    readingWorkspace = true;
    return json(readResource(data, store.read(u)));
  }
  if (action === "save" || action === "workspace")
    return json(
      store.write(
        u,
        action === "workspace" ? parseCommand(data) : data,
        false,
        action === "workspace" ? "workspace" : false,
        remote ? [] : Object.keys(engines),
        dispatcher && {
          ...dispatcher.capacity(),
          reserved: dispatcher.reservations(),
          attemptStatus: (task, ref) => !remote && !store.team &&
            dispatcher.attempts(key, u, task, ref).current?.status,
          mayCite: (task, ref) =>
            !remote &&
            !store.team &&
            dispatcher.attempts(key, u, task, ref).current?.status ===
              "completed",
        },
        false,
        saveBytes,
      ),
    );
  if (action === "pi/check") {
    check(
      pi && !remote && u.role === "owner" && u.slot === 0,
      "Local owner required.",
      403,
    );
    check(Object.keys(data).length === 0, "No probe parameters allowed.");
    limit("pi-check", 6);
    const report = await pi.check();
    const current = store.session(key, false);
    check(
      current?.id === u.id && current.role === "owner",
      "Sign in again.",
      401,
    );
    return json(report);
  }
  if (action === "tailscale") {
    check(
      !store.team && !remote && u.role === "owner",
      "Check from the host as owner.",
      403,
    );
    limit("tailscale", 10);
    return json(await tailscale());
  }
  if (
    [
      "agent",
      "agent/launch",
      "agent/status",
      "agent/cancel",
      "agent/handoff",
    ].includes(action)
  ) {
    check(
      (!store.team && !remote && u.role === "owner") ||
        (teamChatAccess(u) && teamChatEnabled && ["agent/launch", "agent/status", "agent/cancel"].includes(action)),
      "Agent access is unavailable for this account.",
      403,
    );
    check(dispatcher, "No local agent configured.", 503);
    if (action === "agent/status" || action === "agent/cancel")
      return json(dispatcher.inspect(key, data, action === "agent/cancel"));
    limit("agent:" + u.id, 20);
    if (action === "agent/handoff") return json(dispatcher.handoff(key, data));
    const legacy = action === "agent";
    const input = legacy
      ? {
          ...data,
          requestId: data.requestId ?? randomUUID(),
          threadId: data.threadId ?? randomUUID(),
        }
      : data;
    let result = dispatcher.submit(key, input, legacy);
    if (!legacy) {
      if (result.status === "queued") res.statusCode = 201;
      return json(result);
    }
    // Keep the original reply-only contract for one-shot clients.
    while (result.status === "running" || result.status === "queued") {
      if (res.destroyed) return;
      await new Promise((resolve) => setTimeout(resolve, 120));
      result = dispatcher.inspect(key, input);
    }
    check(
      result.status === "completed",
      "Agent unavailable. Check the connection and retry.",
      502,
    );
    return json({ reply: result.reply });
  }
  return json(store.admin(u, action, data));
}
if (process.argv[2] === "reset") {
  const keyFile = join(dir, "reset-" + randomUUID() + ".key");
  store.operatorReset(process.argv[3], (code) =>
    writeFileSync(keyFile, code + "\n", {
      flag: "wx",
      mode: 0o600,
      flush: true,
    }),
  );
  console.log(JSON.stringify({ keyFile }));
  store.close();
} else if (process.argv[2] === "check-tailnet") {
  console.log((await tailscale()).message);
  store.close();
} else {
  const server = createServer((req, res) =>
    handle(req, res).catch((e) => {
      const status = e.status || (e instanceof ZodError ? 400 : 500);
      if (e instanceof ZodError)
        console.error(
          "Invalid fields",
          e.issues.map((i) => i.path.join(".")),
        );
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          error: e.status ? e.message : "Could not process this request.",
        }),
      );
    }),
  );
  notify = attachLive(server, store, (req) => authorize(req, true));
  server.listen(port, process.argv[2] === "--container" ? "0.0.0.0" : host, async () => {
    port = server.address().port;
    origins.add("http://" + host + ":" + port);
    origins.add("http://localhost:" + port);
    if (
      teamChatEnabled || (!store.team &&
      (Object.keys(engines).length || existsSync(join(dir, "admission.sqlite"))))
    )
      dispatcher = admission(dir, store, engines, complete, () => notify(true), Date.now, workspaceRunLimit, personalProvider, chatEngine);
    if (dispatcher && !domain && process.argv[2] !== "--container" && process.env.VERITAS_REX_VIEWER) {
      try {
        const { rexHost } = await import("./rex-host.js");
        followRex = await rexHost(process.env.VERITAS_REX_VIEWER, dispatcher, port);
      } catch {
        console.warn("Rex unavailable. Check the local socket, CLI and review checkout.");
      }
    }
    function checkWorkflowSchedules() {
      try {
        if (scheduledWorkflows || existsSync(join(dir, "workflow-runs.sqlite"))) {
          const service = workflowService();
          service.tick();
          void service.dispatch().catch(() => console.error("Workflow model step could not be recorded."));
        }
      } catch {
        console.error("Workflow schedule could not advance. Retrying on the next check.");
      }
    }
    checkWorkflowSchedules();
    setInterval(checkWorkflowSchedules, 15000).unref();
    function checkSchedules() {
      googleOAuth?.sweep();
      for (const cacheKey of personalConnections.keys()) {
        const [name, binding] = cacheKey.split(":");
        personalProvider(name, binding);
      }
      try {
        if (store.recurring(null, null, Object.keys(engines))) notify();
      } catch {
        console.error(
          "Recurring work could not be saved. Retrying on the next check.",
        );
      }
    }
    checkSchedules();
    checkBackup();
    setInterval(() => checkBackup(), 900000).unref();
    setInterval(checkSchedules, 15000).unref();
    console.log("VERITAS listening at http://" + host + ":" + port);
  });
}
