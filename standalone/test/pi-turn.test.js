import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { piTurn } from "../pi-turn.js";
import { randomUUID } from "node:crypto";
const fixture = `
const send=o=>console.log(JSON.stringify(o));
const input=require("node:readline").createInterface({input:process.stdin});
const model={provider:"fixture",id:"review"};
const values={get_state:{model,isStreaming:false,messageCount:0,pendingMessageCount:0},
 get_session_stats:{totalMessages:0,toolCalls:0},get_available_models:{models:[model]}};
input.on("line",buf=>{
const command=JSON.parse(buf);
if(command.type!=="prompt"){
 if(command.type in values)send({type:"response",id:command.id,command:command.type,success:true,data:values[command.type]});
 return;
}
const {id,message}=JSON.parse(buf);
const emit=type=>send({type});
const response={type:"response",id,command:"prompt",success:true,data:{disposition:"started"}};
const result=(text,stopReason="stop")=>send({type:"message_end",message:{role:"assistant",content:[{type:"text",text}],usage:{input:8,output:3},stopReason}});
if(message==="bad-usage")return send({type:"compaction_end",result:{usage:{input:1,output:-2}}});
if(message==="bad")return console.log("{");
if(message==="wrong")return send({...response,id:"unrelated"});
if(message==="handled")return send({...response,data:{disposition:"handled"}});
if(message==="error")return send({...response,success:false,error:"sensitive"});
if(message==="queued")return send({...response,data:{disposition:"queued"}});
emit("agent_start");
send(response);
if(message==="tool")return send({type:"tool_execution_start",args:"sensitive"});
if(message==="tool-delta")return send({type:"message_update",assistantMessageEvent:{type:"toolcall_start",args:"sensitive"}});
if(message==="tool-final")return send({type:"message_end",message:{role:"assistant",stopReason:"stop",content:[{type:"toolCall",args:"sensitive"}]}});
if(message==="bad-delta")return send({type:"message_update",assistantMessageEvent:{type:"text_delta",delta:4}});
if(message==="hang"){setInterval(()=>{},100);return}
if(message==="interrupt")process.exit(1);
if(message==="late"){
 process.stdin.once("data",command=>{
  if(JSON.parse(command).type!=="abort")process.exit(2);
  result("late completion");
  send({type:"agent_settled",aborted:false});
 });
 return;
}
result("sensitive","error");
emit("agent_end");
if(message!=="failed"){
 emit("auto_retry_start");emit("compaction_start");emit("compaction_end");
 emit("agent_start");result(message);emit("agent_end");send({type:"auto_retry_end",success:true});
}
send({type:"agent_settled",aborted:false});
});
`;
function attempt(t, message, options) {
  const identity = {
    workspace: "workspace",
    task: "task",
    session: "session",
    attempt: randomUUID(),
  };
  const proc = spawn(process.execPath, ["-e", fixture], {
    env: {},
    stdio: "pipe",
  });
  t.after(() => {
    if (proc.exitCode === null && !proc.signalCode) proc.kill("SIGKILL");
  });
  const active = piTurn(proc, identity, message, { selection: ["fixture", "review"], ...options });
  return { proc, identity, ...active };
}
test("One Pi response per command and final text only after settlement", async (t) => {
  for (const selection of [undefined, ["different", "review"], ["fixture", "changed"]]) {
    const refused = await attempt(t, "never send", { selection }).done;
    assert.equal(refused.status, "changed");
    assert.deepEqual(refused.events, []);
    assert.equal(refused.reply, "");
  }
  const turn = attempt(t, "notes");
  const result = await turn.done;
  assert.deepEqual(result, {
    status: "review",
    reply: "notes",
    usage: { input: 16, output: 6 },
    events: [
      "agent_start",
      "accepted",
      "incomplete",
      "agent_end",
      "auto_retry_start",
      "compaction_start",
      "compaction_end",
      "agent_start",
      "assistant",
      "agent_end",
      "auto_retry_end",
      "settled",
    ],
  });
  assert.throws(() => turn.attach(turn.identity), /unavailable/);
});
test("Pi turns with no valid settled answer expose no private details", async (t) => {
  for (const [mode, status] of Object.entries({
    error: "rejected",
    failed: "failed",
    handled: "handled",
    wrong: "invalid",
    queued: "invalid",
    bad: "invalid",
    "bad-usage": "invalid",
    tool: "denied",
    "tool-delta": "denied",
    "tool-final": "denied",
    "bad-delta": "invalid",
    interrupt: "interrupted",
  })) {
    const result = await attempt(t, mode).done;
    assert.equal(result.status, status, mode);
    assert.equal(result.reply, "");
    assert.ok(!JSON.stringify(result).includes("sensitive"));
  }
});
test("Active Pi cancellation fences concurrent sessions and bounds shutdown", async (t) => {
  let ready;
  const started = new Promise((r) => (ready = r));
  const one = attempt(t, "hang", {
    grace: 150,
    onStatus: (type) => {
      if (type === "accepted") ready();
    },
  });
  const two = attempt(t, "independent");
  await Promise.race([
    started,
    one.done.then(() => {
      throw Error("No active attempt");
    }),
  ]);
  for (const key of Object.keys(one.identity))
    assert.throws(
      () => one.attach({ ...one.identity, [key]: randomUUID() }),
      /unavailable/,
    );
  const handle = one.attach(one.identity);
  handle.cancel();
  handle.cancel();
  assert.equal((await handle.done).status, "cancelled");
  assert.equal(one.proc.signalCode, "SIGKILL");
  assert.equal((await two.done).reply, "independent");
  const timed = attempt(t, "hang", { timeout: 450, grace: 150 });
  assert.equal((await timed.done).status, "timeout");
});

test("Pi restart rejects stale completion and interrupted transports settle once", async (t) => {
  const interrupted = attempt(t, "interrupt");
  const result = await interrupted.done;
  assert.equal(result.status, "interrupted");
  assert.equal(result.reply, "");
  assert.equal(interrupted.proc.exitCode, 1);
  assert.ok(interrupted.proc.stdout.destroyed);
  assert.throws(() => interrupted.attach(interrupted.identity), /Refresh/);

  let signal;
  const ready = new Promise(resolve => { signal = resolve; });
  const prior = attempt(t, "late", {
    grace: 3000,
    onStatus: event => { if (event === "accepted") signal(); },
  });
  await Promise.race([ready, prior.done.then(() => assert.fail("Premature exit"))]);
  const handle = prior.attach({ ...prior.identity });
  const frames = [];
  prior.proc.stdout.on("data", chunk => frames.push(chunk));
  handle.cancel();
  const next = attempt(t, "replacement");
  assert.throws(() => next.attach(prior.identity), /Refresh/);
  for (const key of Object.keys(next.identity))
    assert.throws(() => next.attach({ ...next.identity, [key]: randomUUID() }), /Refresh/);
  const resumed = next.attach({ ...next.identity });
  assert.equal(resumed.done, next.done);
  const [cancelled, current] = await Promise.all([handle.done, resumed.done]);
  assert.match(frames.join(""), /late completion/);
  assert.equal(prior.proc.exitCode, 0);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.reply, "");
  assert.equal(current.status, "review");
  assert.equal(current.reply, "replacement");
  assert.throws(() => prior.attach(prior.identity), /Refresh/);
  assert.throws(() => next.attach(next.identity), /Refresh/);
});
