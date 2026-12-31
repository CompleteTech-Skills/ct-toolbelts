import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const INITIAL = {
  format_version: 1,
  name: "shared-tools",
  version: "1.2.3",
  description: "A shared set of inert tools.",
  license: "MIT",
  tasks: ["inspect records"],
  category: "testing-and-quality",
  items: [
    {
      kind: "tool",
      server: "example-tools",
      package: "npm:@example-org/example-tools@1.0.0",
      tools: [
        {
          name: "read_record",
          fingerprint: `sha256:${"a".repeat(64)}`,
        },
      ],
    },
  ],
};

const GAINED_TOOL = {
  kind: "tool",
  server: "example-tools",
  package: "npm:@example-org/example-tools@1.0.0",
  tools: [
    {
      name: "inspect_record",
      fingerprint: `sha256:${"b".repeat(64)}`,
    },
  ],
};

function text(belt) {
  return JSON.stringify(belt, null, 2);
}

function openLibrary(root) {
  return openBeltLibrary({
    root,
    read: (source, origin) =>
      readBelt(source, origin === "imported" ? "portable" : "local"),
    now: () => new Date("2026-12-31T12:00:00.000Z"),
  });
}

async function setupTwins(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "belt-origin-twins-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openLibrary(root);
  const originalText = text(INITIAL);
  const saved = await library.put(originalText, "saved");
  const imported = await library.put(originalText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);
  assert.equal(saved.entry.text, imported.entry.text);
  assert.equal(saved.entry.name, imported.entry.name);
  assert.equal(saved.entry.version, imported.entry.version);

  const snapshot = await readLibrarySearchSnapshot(library);
  assert.deepEqual(snapshot.unreadable, []);
  assert.deepEqual(
    new Set(snapshot.candidates.map((candidate) => candidate.entry.id)),
    new Set([saved.entry.id, imported.entry.id]),
  );
  assert.deepEqual(
    new Map(
      snapshot.candidates.map((candidate) => [
        candidate.entry.id,
        candidate.entry.sources.value[0],
      ]),
    ),
    new Map([
      [saved.entry.id, "saved"],
      [imported.entry.id, "imported"],
    ]),
  );
  return { root, library, saved: saved.entry, imported: imported.entry };
}

async function makeOffer(library, entry) {
  const parsed = readBelt(
    entry.text,
    entry.origin === "imported" ? "portable" : "local",
  );
  assert.equal(parsed.ok, true);
  const offer = offerBeltUpdate(entry, parsed.belt, [GAINED_TOOL]);
  assert.ok(
    offer,
    "a real update offer should be produced for the gained tool",
  );
  assert.equal(offer.entry.id, entry.id);
  assert.equal(offer.nextVersion, "1.3.0");
  assert.deepEqual(offer.gained, ["example-tools/inspect_record"]);
  assert.equal(library.get instanceof Function, true);
  return { offer, belt: parsed.belt };
}

async function assertUpdatedTarget({ root, target, peer, result }) {
  assert.equal(result.status, "updated");
  assert.equal(result.entry.id, target.id);
  assert.equal(result.entry.origin, target.origin);
  assert.equal(result.entry.version, "1.3.0");
  const reopened = openLibrary(root);
  const [targetAfter, peerAfter, snapshot] = await Promise.all([
    reopened.get(target.id),
    reopened.get(peer.id),
    readLibrarySearchSnapshot(reopened),
  ]);
  assert.ok(targetAfter, `updated search snapshot ID ${target.id} reopens`);
  assert.ok(peerAfter, `unchanged search snapshot ID ${peer.id} reopens`);
  assert.deepEqual(snapshot.unreadable, []);
  assert.deepEqual(
    new Set(snapshot.candidates.map((candidate) => candidate.entry.id)),
    new Set([target.id, peer.id]),
  );
  assert.equal(peerAfter.text, peer.text);
  assert.equal(peerAfter.origin, peer.origin);
  assert.equal(peerAfter.version, peer.version);
  const parsedTarget = readBelt(
    targetAfter.text,
    target.origin === "imported" ? "portable" : "local",
  );
  assert.equal(parsedTarget.ok, true);
  assert.equal(parsedTarget.belt.version, "1.3.0");
  assert.deepEqual(parsedTarget.belt.items, [
    {
      ...INITIAL.items[0],
      tools: [...INITIAL.items[0].tools, ...GAINED_TOOL.tools],
    },
  ]);
}

test("updates only the imported twin and retains both snapshot identities", async (t) => {
  const state = await setupTwins(t);
  const { offer, belt } = await makeOffer(state.library, state.imported);
  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library: state.library,
  });
  await assertUpdatedTarget({
    root: state.root,
    target: state.imported,
    peer: state.saved,
    result,
  });
});

test("updates only the saved twin when the origin order is reversed", async (t) => {
  const state = await setupTwins(t);
  const { offer, belt } = await makeOffer(state.library, state.saved);
  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library: state.library,
  });
  await assertUpdatedTarget({
    root: state.root,
    target: state.saved,
    peer: state.imported,
    result,
  });
});

test("save as new keeps both source twins and records the new snapshot ID", async (t) => {
  const state = await setupTwins(t);
  const { offer, belt } = await makeOffer(state.library, state.imported);
  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "save-as-new", name: "shared-tools-plus" },
    library: state.library,
  });
  assert.equal(result.status, "saved");
  assert.notEqual(result.entry.id, state.saved.id);
  assert.notEqual(result.entry.id, state.imported.id);
  assert.equal(result.entry.name, "shared-tools-plus");
  assert.equal(result.entry.origin, "saved");
  assert.equal(result.entry.version, "1.0.0");

  const reopened = openLibrary(state.root);
  const [savedAfter, importedAfter, newAfter, snapshot] = await Promise.all([
    reopened.get(state.saved.id),
    reopened.get(state.imported.id),
    reopened.get(result.entry.id),
    readLibrarySearchSnapshot(reopened),
  ]);
  assert.ok(savedAfter, `saved source snapshot ID ${state.saved.id} survives`);
  assert.ok(
    importedAfter,
    `imported source snapshot ID ${state.imported.id} survives`,
  );
  assert.ok(newAfter, `new snapshot ID ${result.entry.id} is stored`);
  assert.deepEqual(snapshot.unreadable, []);
  assert.deepEqual(
    new Set(snapshot.candidates.map((candidate) => candidate.entry.id)),
    new Set([state.saved.id, state.imported.id, result.entry.id]),
  );
  assert.equal(savedAfter.text, state.saved.text);
  assert.equal(importedAfter.text, state.imported.text);
  const parsedNew = readBelt(newAfter.text, "local");
  assert.equal(parsedNew.ok, true);
  assert.equal(parsedNew.belt.version, "1.0.0");
  assert.deepEqual(parsedNew.belt.items, [
    {
      ...INITIAL.items[0],
      tools: [...INITIAL.items[0].tools, ...GAINED_TOOL.tools],
    },
  ]);
});
