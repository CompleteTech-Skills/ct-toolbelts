// Runs the script with all of Node available. Only the process walls hold it.
import { createRequire } from "node:module";
import { call, serve, write } from "./worker-io.mjs";

const AsyncFunction = (async () => {}).constructor;

serve(async ({ code }) => {
  const tools = new Proxy(
    {},
    {
      get: (_, name) =>
        typeof name !== "string" || name === "then"
          ? undefined
          : async (input) => {
              const reply = await call(name, JSON.stringify(input ?? null));
              if (!reply.ok) throw new Error(JSON.parse(reply.json));
              return JSON.parse(reply.json);
            },
    },
  );
  const log = (...items) => write({ type: "log", text: items.join(" ") });
  try {
    const run = new AsyncFunction("tools", "console", "require", code);
    const value = await run(tools, { log }, createRequire(import.meta.url));
    return { ok: true, json: JSON.stringify(value ?? null) };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
});
