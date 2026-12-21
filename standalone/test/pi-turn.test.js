import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { piTurn } from "../pi-turn.js";
import { randomUUID } from "node:crypto";
const fixture = `
const send=o=>console.log(JSON.stringify(o));
process.stdin.once("data",buf=>{
const {id,message}=JSON.parse(buf);
const emit=type=>send({type});
const response={type:"response",id,command:"prompt",success:true,data:{disposition:"started"}};
const result=(text,stopReason="stop")=>send({type:"message_end",message:{role:"assistant",content:[{type:"text",text}],usage:{input:8,output:3},stopReason}});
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
  const active = piTurn(proc, identity, message, options);
  return { proc, identity, ...active };
}
test("One Pi response per command and final text only after settlement", async (t) => {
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
