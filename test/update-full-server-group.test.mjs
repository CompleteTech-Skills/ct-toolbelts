import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";

const fingerprint = (n) =>
  `sha256:${n.toString(16).padStart(2, "0").repeat(32)}`;
const skill = (n) => ({
  kind: "skill",
  name: `skill-${n}`,
  repo: "github.com/example-org/synthetic-skills",
  path: `skills/skill-${n}`,
  commit: "a".repeat(40),
});
const tool = (n) => ({ name: `tool_${n}`, fingerprint: fingerprint(n) });
const server = (tools) => ({
  kind: "tool",
  server: "synthetic-tools",
  package: "npm:@example-org/synthetic-tools@1.2.3",
  tools,
});

async function sandbox(t) {
  const folder = await mkdtemp(join(tmpdir(), "update-full-server-group-"));
  const root = await realpath(folder);
  t.after(() => rm(root, { recursive: true, force: true }));
  let tick = 0;
  const library = openBeltLibrary({
    root,
    read: (text, origin) =>
      readBelt(text, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.UTC(2026, 0, 2, 3, 4, tick++)),
  });
  return library;
}

function belt(items) {
  return {
    format_version: 1,
    name: "limit-boundary-belt",
    version: "4.2.7",
    description: "Synthetic collection limit coverage.",
    items,
  };
}

async function storeImported(library, value) {
  const text = JSON.stringify(value, null, 2);
  const result = await library.put(text, "imported");
  assert.equal(result.status, "stored");
  return { entry: result.entry, text };
}

test("updates merge a server at 50 top-level entries and reject collection overflow without writes", async (t) => {
  const library = await sandbox(t);
  const initial = belt([
    ...Array.from({ length: 49 }, (_, i) => skill(i)),
    server([tool(1)]),
  ]);
  assert.equal(initial.items.length, 50);
  const { entry, text } = await storeImported(library, initial);

  const differentServer = offerBeltUpdate(entry, initial, [
    { ...server([tool(3)]), server: "another-server" },
  ]);
  assert.ok(differentServer);
  const overflowUpdate = await answerBeltUpdate({
    offer: differentServer,
    belt: initial,
    answer: { choice: "update" },
    library,
  });
  assert.equal(overflowUpdate.status, "invalid");
  const overflowCopy = await answerBeltUpdate({
    offer: differentServer,
    belt: initial,
    answer: { choice: "save-as-new", name: "too-many-items" },
    library,
  });
  assert.equal(overflowCopy.status, "invalid");
  const unchanged = await library.get(entry.id);
  assert.ok(unchanged);
  assert.equal(unchanged.text, text);
  assert.equal(unchanged.version, "4.2.7");
  assert.equal(unchanged.origin, "imported");

  const sameServer = offerBeltUpdate(entry, initial, [
    server([tool(1), tool(2)]),
  ]);
  assert.ok(sameServer);
  assert.deepEqual(sameServer.gained, ["synthetic-tools/tool_2"]);
  assert.equal(sameServer.items.length, 50);
  const updated = await answerBeltUpdate({
    offer: sameServer,
    belt: initial,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updated.status, "updated");
  assert.equal(updated.entry.name, initial.name);
  assert.equal(updated.entry.version, "4.3.0");
  assert.equal(updated.entry.origin, "imported");
  const reopened = await library.get(entry.id);
  assert.ok(reopened);
  assert.equal(reopened.version, "4.3.0");
  assert.equal(reopened.origin, "imported");
  const reopenedBelt = JSON.parse(reopened.text);
  assert.equal(reopenedBelt.items.length, 50);
  assert.deepEqual(
    reopenedBelt.items.at(-1).tools.map(({ name }) => name),
    ["tool_1", "tool_2"],
  );
});

test("rejects the 51st nested tool and preserves the original on update and save-as-new", async (t) => {
  const library = await sandbox(t);
  const initial = belt([
    ...Array.from({ length: 49 }, (_, i) => skill(i)),
    server(Array.from({ length: 50 }, (_, i) => tool(i + 1))),
  ]);
  assert.equal(initial.items.length, 50);
  const { entry, text } = await storeImported(library, initial);
  const offer = offerBeltUpdate(entry, initial, [
    server([...initial.items.at(-1).tools, tool(51)]),
  ]);
  assert.ok(offer);

  for (const answer of [
    { choice: "update" },
    { choice: "save-as-new", name: "too-many-tools" },
  ]) {
    const result = await answerBeltUpdate({
      offer,
      belt: initial,
      answer,
      library,
    });
    assert.equal(result.status, "invalid");
  }
  const unchanged = await library.get(entry.id);
  assert.ok(unchanged);
  assert.equal(unchanged.text, text);
  assert.equal(unchanged.version, "4.2.7");
  assert.equal(unchanged.origin, "imported");

  const fittingLibrary = await sandbox(t);
  const fittingInitial = belt([
    ...Array.from({ length: 49 }, (_, i) => skill(i)),
    server(Array.from({ length: 49 }, (_, i) => tool(i + 1))),
  ]);
  const { entry: fittingEntry } = await storeImported(
    fittingLibrary,
    fittingInitial,
  );
  const fittingOffer = offerBeltUpdate(fittingEntry, fittingInitial, [
    server([...fittingInitial.items.at(-1).tools, tool(50)]),
  ]);
  assert.ok(fittingOffer);
  const fitting = await answerBeltUpdate({
    offer: fittingOffer,
    belt: fittingInitial,
    answer: { choice: "update" },
    library: fittingLibrary,
  });
  assert.equal(fitting.status, "updated");
  assert.equal(fitting.entry.version, "4.3.0");
  const reopened = await fittingLibrary.get(fittingEntry.id);
  assert.ok(reopened);
  const reopenedBelt = JSON.parse(reopened.text);
  assert.equal(reopenedBelt.items.length, 50);
  assert.equal(reopenedBelt.items.at(-1).tools.length, 50);
  assert.equal(reopenedBelt.items.at(-1).tools.at(-1).name, "tool_50");
});
