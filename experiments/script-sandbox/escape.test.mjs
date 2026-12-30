// The escape attempts as build tests.
// SANDBOX_ENGINES picks other engines, for example "isolated-vm,quickjs".
import assert from "node:assert/strict";
import { test } from "node:test";
import { forged, mustEscapeControl, probes } from "./probes.mjs";
import { runProbe, skipReason } from "./run.mjs";

const names = process.env.SANDBOX_ENGINES?.split(",") ?? [
  "quickjs-process",
  "quickjs-bwrap",
];

// SIGUSR2 does not exist on Windows.
const control = mustEscapeControl.filter(
  (id) => process.platform !== "win32" || id !== "signal-process",
);

for (const id of control) {
  test(`control: ${id} gets out of node:vm`, async () => {
    const result = await runProbe("node-vm", id);
    assert.match(result.verdict, /^ESCAPED/, JSON.stringify(result, null, 1));
  });
}

// These need a script that has all of Node.js, so they run against the raw
// worker. The host code they test is the same for the recommended engine.
for (const probe of forged) {
  test(`forged message: ${probe.title}`, async () => {
    const result = await runProbe("node-permission", probe.id);
    assert.ok(result.pass, JSON.stringify(result, null, 1).slice(0, 4000));
  });
}

for (const engine of names) {
  const reason = await skipReason(engine);
  for (const probe of probes) {
    test(`${engine}: ${probe.title}`, { skip: reason ?? false }, async () => {
      const result = await runProbe(engine, probe.id);
      assert.ok(result.pass, JSON.stringify(result, null, 1).slice(0, 4000));
    });
  }
}
