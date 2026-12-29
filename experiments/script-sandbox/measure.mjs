// Start time and tool call cost. Usage: node --no-node-snapshot measure.mjs
import { engines } from "./engines/index.mjs";
import { LIMITS, skipReason } from "./run.mjs";

const RUNS = 20;
const limits = { ...LIMITS, calls: 1000 };
const middle = (list) =>
  list.sort((a, b) => a - b)[Math.floor(list.length / 2)];
const call = async (name, json) => ({ ok: true, json });
const once = async (run, code) => {
  const start = performance.now();
  const outcome = await run({ code, call, log() {}, limits, onStop() {} });
  if (!outcome.ok) throw new Error(JSON.stringify(outcome));
  return performance.now() - start;
};

console.log(
  `Node.js ${process.version}, ${process.platform} ${process.arch}, ${RUNS} runs each\n`,
);
console.log(
  "| Engine | First script | Middle | Slowest after first | 200 tool calls in a row |\n|---|---|---|---|---|",
);
for (const name of Object.keys(engines)) {
  if (await skipReason(name)) continue;
  const start = performance.now();
  const run = await engines[name].load();
  await once(run, "return 1;");
  const first = performance.now() - start;
  const times = [];
  for (let i = 0; i < RUNS; i++) times.push(await once(run, "return 1;"));
  const calls = [];
  for (let i = 0; i < 5; i++) {
    calls.push(
      await once(
        run,
        "for (let i = 0; i < 200; i++) await tools.echo(i); return 1;",
      ),
    );
  }
  const cells = [first, middle(times), Math.max(...times), middle(calls)];
  console.log(
    `| ${name} | ${cells.map((ms) => `${ms.toFixed(1)} ms`).join(" | ")} |`,
  );
}
