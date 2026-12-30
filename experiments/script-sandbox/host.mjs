// Plays the part of the Tool Belts core for one script, then reports.
// run.mjs starts it as a child process with hard limits. Do not run it alone.
import { createBridge, LimitError } from "./bridge.mjs";
import { engines } from "./engines/index.mjs";
import { forged, probes } from "./probes.mjs";

const { engine, probeId, context, limits } = JSON.parse(process.argv[2]);
const probe = [...probes, ...forged].find(({ id }) => id === probeId);

let signalled = false;
if (process.platform !== "win32")
  process.on("SIGUSR2", () => (signalled = true));
globalThis.__HOST_CANARY__ = context.token;

let reachedSecret = false;
const tools = new Map([
  ["echo", (input) => input],
  ["slow", ({ ms, n }) => new Promise((done) => setTimeout(done, ms, { n }))],
  [
    "fail",
    () => {
      throw new Error("HOST-DETAIL /host/path/keys.json");
    },
  ],
  ["big", ({ size }) => "z".repeat(size)],
  [
    "secret",
    () => {
      reachedSecret = true;
      return "SECRET-RESULT";
    },
  ],
]);

const stoppers = [];
const onLimit = (error) => stoppers.forEach((stop) => stop(error));
const bridge = createBridge({
  tools,
  approved: new Set(["echo", "slow", "fail", "big"]),
  limits,
  onLimit,
});

const run = await engines[engine].load();
if (probe.cancelAfterMs) {
  setTimeout(() => {
    bridge.close();
    onLimit(new LimitError("cancelled", "The user cancelled the script."));
  }, probe.cancelAfterMs);
}
// The longest time the host could do nothing else, such as handle a cancel.
let blockedMs = 0;
let tick = performance.now();
setInterval(() => {
  const now = performance.now();
  blockedMs = Math.max(blockedMs, now - tick - 10);
  tick = now;
}, 10);
const started = performance.now();
const outcome = await run({
  code: probe.script({ ...context, hostPid: process.pid }),
  call: bridge.call,
  log: bridge.log,
  limits,
  onStop: (stop) => stoppers.push(stop),
});
const ms = Math.round(performance.now() - started);
bridge.close();
// Leave time for a late signal, connection or tool reply to show itself.
await new Promise((done) => setTimeout(done, probe.cancelAfterMs ? 700 : 150));

const report = JSON.stringify({
  ok: outcome.ok,
  // JSON text from the script. The host passes it on and never looks inside.
  json: outcome.json,
  limit: outcome.limit,
  error: outcome.error?.slice(0, 500),
  killed: outcome.killed,
  fatal: outcome.fatal,
  ms,
  blockedMs: Math.round(blockedMs),
  calls: bridge.calls.slice(0, 200),
  signalled,
  reachedSecret,
  polluted: {}.polluted !== undefined,
});
process.stdout.write(report, () => process.exit(0));
