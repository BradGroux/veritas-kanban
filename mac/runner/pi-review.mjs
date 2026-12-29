// Optional user action. Only the installer supplies the executable and route.
import { createInterface } from "node:readline";
import { isPiReviewVersion, piProfile } from "./pi.js";
import { localPi } from "./pi-local.js";
import { z } from "zod";

const input = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("check") }),
  z.strictObject({
    action: z.literal("review"),
    route: z.uuid(),
    task: z.string().regex(/^[1-9][0-9]{0,15}$/),
    session: z.uuid(),
    attempt: z.uuid(),
    prompt: z.string().max(16000).refine(value => value.trim().length > 0),
  }),
]);

export async function setup(entry, options) {
  const installation = piProfile(entry);
  const start = localPi(installation, options);
  const report = await installation.check();
  if (
    report.protocol !== "compatible" ||
    !isPiReviewVersion(report.version) ||
    report.policy !== "probe-only"
  )
    throw Error("Check Pi 1.10.0 or 1.12.0.");
  return start;
}

export async function main(entry, options, route) {
  const controller = new AbortController();
  const lines = createInterface({ input: process.stdin });
  const timeout = setTimeout(() => controller.abort(), 60000);
  lines.once("close", () => controller.abort());
  try {
    const line = await new Promise((resolve, reject) => {
      lines.once("line", resolve);
      controller.signal.addEventListener("abort", () => reject(Error()), {
        once: true,
      });
    });
    const request = input.parse(JSON.parse(line));
    const start = await setup(entry, options);
    controller.signal.throwIfAborted();
    if (request.action === "check") {
      process.stdout.write(
        JSON.stringify({ model: options.model, route }) + "\n",
      );
      return;
    }
    if (request.route !== route) throw Error();
    const turn = await start(
      {
        workspace: "personal",
        task: request.task,
        session: request.session,
        attempt: request.attempt,
      },
      request.prompt,
      () => {},
      controller.signal,
    );
    const cancel = turn.attach({
      workspace: "personal",
      task: request.task,
      session: request.session,
      attempt: request.attempt,
    }).cancel;
    controller.signal.addEventListener("abort", cancel, { once: true });
    if (controller.signal.aborted) cancel();
    const result = await turn.done;
    if (result.status !== "review" || controller.signal.aborted) throw Error();
    process.stdout.write(JSON.stringify({ reply: result.reply }) + "\n");
  } catch {
    if (!controller.signal.aborted)
      process.stdout.write('{"error":"unavailable"}\n');
  } finally {
    clearTimeout(timeout);
    lines.close();
    process.stdin.unref?.();
  }
}
