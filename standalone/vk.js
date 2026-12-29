#!/usr/bin/env node
import { main, request, load, startSession } from "./link-client.js";
import { downloadId } from "./caller-actions.js";
import { operations } from "./operations.js";
import { resources } from "./workspace-api.js";
import pkg from "./package.json" with { type: "json" };
import { z } from "zod";

const help = `VERITAS 7 · vk
  rehearse FILE [--confirm KEY]  preview or confirm one offline browser step
  compare-agents FILE            compare recorded results offline without assigning work
  extract FILE                   preview local evidence as JSON on stdout
  login USER                     pipe password on stdin
  logout                         revoke and remove session
  list | show ID | read RESOURCE
  preview-plan ID | apply-plan | undo-plan   pipe versioned JSON for writes
  update ID REVISION VERSION [UUID]   pipe task patch on stdin
  initialize | create | archive | restore | backlog | board | replace
                                 pipe versioned JSON on stdin
  links ID | add/remove ID KIND TARGET REVISION VERSION [UUID]
  assignments ID | assign ID REVISION VERSION PATCH [UUID]
  api                            list routes and resource fields as JSON
  api NAME [key=value ...]       GET, changes accepts since or cursor and optional limit
  api NAME --stdin               POST a JSON object
  api agent/summary --stdin      GET board totals with a raw token on stdin
  operator backup FILE | verify FILE | restore FILE NEW_DIRECTORY
  operator plan-team DIR HOST NAME USER | enroll-team DIR HOST NAME USER ID
  operator reset USER | check-tailnet
  mcp [--tasks] [--assignments]
For login, set VERITAS_LINK_SESSION to a new private path outside the checkout.
Use PORT for loopback or VERITAS_TEAM_HOST for a private team hostname.`;
const print = (value) => console.log(JSON.stringify(value));
function requireArgs(condition) {
  if (!condition) throw Error("Invalid arguments. Run vk --help.");
}
async function input(token = false) {
  if (process.stdin.isTTY) throw Error("Pipe input on stdin.");
  const raw = (await Array.fromAsync(process.stdin.setEncoding("utf8")))
    .join("")
    .trim();
  if (token)
    return z
      .string()
      .regex(/^[a-zA-Z0-9_-]{43}$/)
      .parse(raw);
  try {
    return z.record(z.string(), z.unknown()).parse(JSON.parse(raw));
  } catch {
    throw Error("Expected a JSON object on stdin.");
  }
}
async function api([name, ...args]) {
  if (!name) return print({ operations, resources });
  const piped = args.length === 1 && args[0] === "--stdin";
  if (name === "agent/summary") {
    requireArgs(piped);
    return print(
      (await request(name, undefined, undefined, await input(true))).data,
    );
  }
  if (Object.hasOwn(operations.GET, name)) {
    const query = new URLSearchParams();
    for (const arg of args) {
      const match = /^(since|cursor|limit)=(.+)$/.exec(arg);
      requireArgs(name === "changes" && match && !query.has(match[1]));
      query.set(match[1], match[2]);
    }
    const auth = name === "personal" ? undefined : await load();
    const result = (
      await request(name + (query.size ? "?" + query : ""), undefined, auth)
    ).data;
    if (auth && result.login) throw Error("Sign in again.");
    return print(result);
  }
  if (["login", "logout"].includes(name))
    throw Error("Use vk login USER or vk logout.");
  requireArgs((Object.hasOwn(operations.POST, name) || downloadId("/api/" + name)) && piped);
  const body = await input();
  if (name === "connections/caller" || name.startsWith("connections/caller/v1/") || name === "connections/reviewer" || name === "connections/worker") {
    const { code, request: payload } = z.strictObject({
      code: z.string().regex(/^[a-zA-Z0-9_-]{43}$/),
      request: z.record(z.string(), z.unknown()),
    }).parse(body);
    return print((await request(name, payload, undefined, code)).data);
  }
  if (["setup", "join", "recover"].includes(name))
    return print(await startSession(name, body));
  const auth = await load();
  if (name === "password") return print(await startSession(name, body, auth));
  const result = await request(name, body, auth);
  print(result.data);
}
async function run([command, ...args]) {
  if (command === "automation:complete")
    throw Error("VERITAS 7 retired task-only completion. Finish 6.4 jobs on the original host. For 7.0 jobs use vk api agent/status --stdin with the launch ticket.");
  if (!command || ["--help", "help", "-h"].includes(command))
    return console.log(help);
  if (command === "--version") return console.log(pkg.version);
  if (command === "rehearse") {
    requireArgs(args.length === 1 || (args.length === 3 && args[1] === "--confirm" && /^[a-f0-9]{64}$/.test(args[2])));
    const { rehearse } = await import("./browser-rehearsal.js");
    return print(await rehearse(args[0], args[2]));
  }
  if (command === "compare-agents") {
    requireArgs(args.length === 1 && !!args[0]);
    const {readFileSync,statSync} = await import("node:fs");
    const file = statSync(args[0]);
    if (!file.isFile() || file.size > 1024*1024) throw Error("Choose a JSON file up to 1 MB.");
    const {compareAgents} = await import("./agent-comparison.js");
    try { print(compareAgents(JSON.parse(readFileSync(args[0],"utf8")))); }
    catch (error) { throw Error(error.name==="Error"?error.message:"Check the comparison file against the example."); }
    return;
  }
  if (command === "extract") {
    requireArgs(args.length === 1 && !!args[0]);
    const {spawnSync} = await import("node:child_process");
    const {fileURLToPath} = await import("node:url");
    const result = spawnSync("python3",["-I",fileURLToPath(new URL("./extract-document.py",import.meta.url)),args[0]],{
      timeout:12000,encoding:"utf8",maxBuffer:2*1024*1024,
    });
    if(result.status!==0) throw Error(result.stderr?.trim()||"Extraction stopped. Check Python 3 and try a smaller file.");
    process.stdout.write(result.stdout);
    return;
  }
  if (command === "operator") {
    const [action, ...rest] = args;
    const counts = {
      backup: 1,
      verify: 1,
      restore: 2,
      "plan-team": 4,
      "enroll-team": 5,
      reset: 1,
      "check-tailnet": 0,
    };
    requireArgs(
      Object.hasOwn(counts, action) &&
        rest.length === counts[action] &&
        rest.every(Boolean),
    );
    process.argv.splice(2, 1);
    if (["reset", "check-tailnet"].includes(action))
      await import("./server.js");
    else await import("./workspace.js");
    return;
  }
  if (command === "api") return api(args);
  if (command === "preview-plan") {
    requireArgs(args.length === 1 && /^(?:0|[1-9]\d*)$/.test(args[0]) && Number.isSafeInteger(Number(args[0])));
    const auth = await load();
    return print((await request("workspace", {action:command,workspace:auth.workspace,task:Number(args[0])},auth)).data);
  }
  if (
    [
      "read",
      "list",
      "apply-plan",
      "undo-plan",
      "initialize",
      "create",
      "replace",
      "archive",
      "restore",
      "backlog",
      "board",
    ].includes(command)
  ) {
    requireArgs(
      command === "read"
        ? args.length === 1 && Object.hasOwn(resources, args[0])
        : !args.length,
    );
    const auth = await load();
    const body =
      command === "read" || command === "list"
        ? { action: "read", resource: args[0] ?? "tasks" }
        : { ...(await input()), action: command };
    requireArgs(
      !Object.hasOwn(body, "workspace") || body.workspace === auth.workspace,
    );
    print(
      (await request("workspace", { ...body, workspace: auth.workspace }, auth))
        .data,
    );
    return;
  }
  const aliases = { links: "list", show: "task", update: "edit" };
  if (command === "mcp")
    requireArgs(args.every((a) => ["--tasks", "--assignments"].includes(a)));
  else if (["add", "remove"].includes(command))
    requireArgs([5, 6].includes(args.length));
  else if (command === "logout") requireArgs(!args.length);
  else if (["login", "links"].includes(command)) requireArgs(args.length === 1);
  else
    requireArgs(
      ["show", "update", "task", "edit", "assign", "assignments"].includes(
        command,
      ),
    );
  return main([
    Object.hasOwn(aliases, command) ? aliases[command] : command,
    ...args,
  ]);
}
run(process.argv.slice(2)).catch((error) => {
  console.error(
    error instanceof z.ZodError
      ? "Invalid arguments or session."
      : error.message,
  );
  process.exitCode = error.status === 409 ? 3 : 1;
});
