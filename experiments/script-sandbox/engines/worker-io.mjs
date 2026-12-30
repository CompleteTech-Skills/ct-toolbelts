// JSON lines over standard input and output, shared by both workers.
import { createInterface } from "node:readline";

const waiting = new Map();
let next = 0;

export const write = (message) =>
  process.stdout.write(`${JSON.stringify(message)}\n`);

export function call(name, json) {
  return new Promise((resolve) => {
    waiting.set(++next, resolve);
    write({ type: "call", id: next, name, json });
  });
}

export function serve(run) {
  createInterface({ input: process.stdin }).on("line", async (line) => {
    const message = JSON.parse(line);
    if (message.type === "reply") {
      waiting.get(message.id)?.({ ok: message.ok, json: message.json });
      waiting.delete(message.id);
    } else if (message.type === "run") {
      const { ok, json, limit, error } = await run(message);
      write({ type: "done", ok, json, limit, error });
    }
  });
}
