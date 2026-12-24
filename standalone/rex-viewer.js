// Runs inside the selected Rex block. This client has no workspace credential
// or command channel. Only a fixed state and a local task link are printable.
import { connect } from "node:net";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { reportStatus, resumeReport } from "./rex-monitor.js";
const [, script, flag, id] = process.argv;
const block = process.env.REX_BLOCK;
if (
  script !== fileURLToPath(import.meta.url) ||
  flag !== "--monitor" ||
  process.argv.length !== 4 ||
  !z.uuid().safeParse(id).success ||
  !/^block:[a-f0-9-]{36}$/.test(block)
)
  process.exit(1);
const socket = connect("/tmp/vk7-" + id + ".sock");
const rich = !!process.stdout.isTTY && process.env.TERM !== "dumb";
let last = "",
  buffer = "";
socket.on("connect", () => socket.write(block + "\n"));
socket.setTimeout(12000, () => socket.destroy());
socket.on("error", () => socket.destroy());
socket.on("close", () => {
  if (rich) process.stdout.write(reportStatus("clear", true));
  process.stdout.write(reportStatus("clear") + "\n");
});
socket.on("data", (chunk) => {
  buffer += chunk.toString();
  if (buffer.length > 1024) return socket.destroy();
  while (buffer.includes("\n")) {
    const line = buffer.slice(0, buffer.indexOf("\n"));
    buffer = buffer.slice(line.length + 1);
    const match =
      /^(working|blocked|failed|finished|permission) (http:\/\/127\.0\.0\.1:[0-9]{1,5}\/#task\/VK-[1-9][0-9]{0,15})$/.exec(
        line,
      );
    if (!match) return socket.destroy();
    if (!last)
      process.stdout.write(
        (rich ? resumeReport(script, id) : "") + match[2] + "\n",
      );
    if (last !== match[1]) {
      last = match[1];
      process.stdout.write(
        (rich ? reportStatus(last, true) : "") + reportStatus(last) + "\n",
      );
    }
  }
});
