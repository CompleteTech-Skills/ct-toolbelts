// Prints every attempt against every engine as a Markdown table.
// Usage: node matrix.mjs [--json] [engine ...]
import { engines } from "./engines/index.mjs";
import { forged, probes } from "./probes.mjs";
import { runProbe, skipReason } from "./run.mjs";

const args = process.argv.slice(2);
const json = args.includes("--json");
const named = args.filter((arg) => !arg.startsWith("--"));
const chosen = [];
for (const name of named.length ? named : Object.keys(engines)) {
  const reason = await skipReason(name);
  if (reason) console.error(`Skipping ${name}: ${reason}`);
  else chosen.push(name);
}
if (!json) {
  console.log(
    `Node.js ${process.version}, ${process.platform} ${process.arch}\n`,
  );
  console.log(
    `| Attempt | ${chosen.join(" | ")} |\n|---|${"---|".repeat(chosen.length)}`,
  );
}
const all = [];
// Only an engine that gives the script all of Node.js can forge a message.
const raw = new Set(["node-permission", "node-bwrap"]);
for (const probe of [...probes, ...forged]) {
  const cells = [];
  for (const engine of chosen) {
    if (probe.group === "forged" && !raw.has(engine)) {
      cells.push("not applicable");
      continue;
    }
    const result = await runProbe(engine, probe.id);
    all.push(result);
    cells.push(
      `${result.verdict}, ${result.ms} ms${result.report?.blockedMs > 500 ? ` (host blocked ${result.report.blockedMs} ms)` : ""}`,
    );
  }
  if (!json) console.log(`| ${probe.title} | ${cells.join(" | ")} |`);
}
if (json) console.log(JSON.stringify(all, null, 1));
