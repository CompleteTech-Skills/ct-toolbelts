import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const fp = (digit) => `sha256:${digit.repeat(64)}`;
const commit = (digit) => digit.repeat(40);

const INITIAL = {
  format_version: 1,
  name: "shared-belt",
  version: "1.2.3",
  description: "Synthetic belt for batched update parity checks.",
  license: "MIT",
  tasks: ["inspect records", "summarize entries"],
  category: "testing-and-quality",
  items: [
    {
      kind: "skill",
      name: "base-skill",
      repo: "github.com/example-org/sample-skills",
      path: "skills/base-skill",
      commit: commit("a"),
      found_on: ["skills.sh"],
    },
    {
      kind: "tool",
      server: "core-tools",
      package: "npm:@example-org/core-tools@1.0.0",
      tools: [{ name: "read_record", fingerprint: fp("1") }],
    },
  ],
};

const ADDED_SKILL = {
  kind: "skill",
  name: "added-skill",
  repo: "github.com/example-org/sample-skills",
  path: "skills/added-skill",
  commit: commit("b"),
  found_on: ["agentskill.sh", "skills.sh"],
};

const EXISTING_SERVER_SECOND_TOOL = {
  kind: "tool",
  server: "core-tools",
  package: "npm:@example-org/core-tools@1.0.0",
  tools: [{ name: "inspect_record", fingerprint: fp("2") }],
};

const NEW_SERVER_FIRST_TOOL = {
  kind: "tool",
  server: "extra-tools",
  url: "https://example.org/extra-tools",
  tools: [{ name: "scan_entry", fingerprint: fp("3") }],
};

const NEW_SERVER_SECOND_TOOL = {
  kind: "tool",
  server: "extra-tools",
  url: "https://example.org/extra-tools",
  tools: [{ name: "summarize_entry", fingerprint: fp("4") }],
};

const EXPECTED_ITEMS = [
  INITIAL.items[0],
  {
    kind: "tool",
    server: "core-tools",
    package: "npm:@example-org/core-tools@1.0.0",
    tools: [
      { name: "read_record", fingerprint: fp("1") },
      { name: "inspect_record", fingerprint: fp("2") },
    ],
  },
  ADDED_SKILL,
  {
    kind: "tool",
    server: "extra-tools",
    url: "https://example.org/extra-tools",
    tools: [
      { name: "scan_entry", fingerprint: fp("3") },
      { name: "summarize_entry", fingerprint: fp("4") },
    ],
  },
];

function openLibrary(root, tick = 0) {
  return openBeltLibrary({
    root,
    read: (source, origin) =>
      readBelt(source, origin === "imported" ? "portable" : "local"),
    now: () => new Date(Date.UTC(2026, 11, 31, 12, 0, tick)),
  });
}

async function seedIsolatedLibrary(t, label, origin) {
  const root = await realpath(await mkdtemp(join(tmpdir(), `${label}-`)));
  t.after(() => rm(root, { recursive: true, force: true }));
  const library = openLibrary(root, 0);
  const stored = await library.put(JSON.stringify(INITIAL, null, 2), origin);
  assert.equal(stored.status, "stored");
  assert.equal(stored.entry.origin, origin);
  assert.equal(stored.entry.version, "1.2.3");
  const mode = origin === "imported" ? "portable" : "local";
  const parsed = readBelt(stored.entry.text, mode);
  assert.equal(parsed.ok, true);
  return { root, library, entry: stored.entry, belt: parsed.belt };
}

async function reopenAndInspect(root, id, origin, tick) {
  const library = openLibrary(root, tick);
  const entry = await library.get(id);
  assert.ok(entry, `reopened library should contain entry ${id}`);
  assert.equal(entry.origin, origin);
  const mode = origin === "imported" ? "portable" : "local";
  const parsed = readBelt(entry.text, mode);
  assert.equal(parsed.ok, true);
  const snapshot = await readLibrarySearchSnapshot(library);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 1);
  const candidate = snapshot.candidates[0];
  assert.equal(candidate.source, origin);
  assert.equal(candidate.entry.id, id);
  assert.equal(candidate.entry.name, entry.name);
  assert.equal(candidate.entry.version, entry.version);
  return { library, entry, belt: parsed.belt, candidate };
}

async function acceptOffer({
  library,
  entry,
  belt,
  added,
  expectedGained,
  expectedNextVersion,
}) {
  const offer = offerBeltUpdate(entry, belt, added);
  assert.ok(offer, "expected a real update offer");
  assert.deepEqual(offer.conflicts, []);
  assert.deepEqual(offer.gained, expectedGained);
  assert.equal(offer.nextVersion, expectedNextVersion);
  assert.equal(offer.entry.id, entry.id);
  assert.equal(offer.entry.origin, entry.origin);

  const result = await answerBeltUpdate({
    offer,
    belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(result.status, "updated");
  assert.equal(result.entry.id, entry.id);
  assert.equal(result.entry.name, entry.name);
  assert.equal(result.entry.origin, entry.origin);
  assert.equal(result.entry.version, expectedNextVersion);
  return result.entry;
}

function withoutVersion(value) {
  const { version: _version, ...rest } = value;
  return rest;
}

function assertParity(successive, batched, origin) {
  assert.equal(successive.entry.id, batched.entry.id);
  assert.equal(successive.entry.name, batched.entry.name);
  assert.equal(successive.entry.origin, origin);
  assert.equal(batched.entry.origin, origin);
  assert.equal(successive.entry.version, "1.4.0");
  assert.equal(batched.entry.version, "1.3.0");

  assert.equal(successive.belt.version, "1.4.0");
  assert.equal(batched.belt.version, "1.3.0");
  assert.deepEqual(
    withoutVersion(successive.belt),
    withoutVersion(batched.belt),
  );
  assert.deepEqual(successive.belt.items, EXPECTED_ITEMS);
  assert.deepEqual(batched.belt.items, EXPECTED_ITEMS);

  assert.equal(successive.candidate.source, origin);
  assert.equal(batched.candidate.source, origin);
  assert.equal(successive.candidate.entry.version, "1.4.0");
  assert.equal(batched.candidate.entry.version, "1.3.0");
  assert.deepEqual(
    withoutVersion(successive.candidate.entry),
    withoutVersion(batched.candidate.entry),
  );
  assert.deepEqual(successive.candidate.entry.sources, {
    value: [origin],
    origin: "stated",
  });
  assert.equal(successive.candidate.entry.description, INITIAL.description);
  assert.equal(successive.candidate.entry.category?.value, INITIAL.category);
  assert.deepEqual(successive.candidate.entry.tasks?.value, [
    { verb: "inspect", object: "records" },
    { verb: "summarize", object: "entries" },
  ]);
}

function assertNoRepeatOffers(state, batches) {
  for (const batch of batches) {
    assert.equal(offerBeltUpdate(state.entry, state.belt, batch), null);
  }
}

async function runParityScenario(t, origin, label) {
  const firstBatch = [ADDED_SKILL, NEW_SERVER_FIRST_TOOL];
  const secondBatch = [EXISTING_SERVER_SECOND_TOOL, NEW_SERVER_SECOND_TOOL];
  const combinedBatch = [...firstBatch, ...secondBatch];

  const successiveSeed = await seedIsolatedLibrary(
    t,
    `${label}-successive`,
    origin,
  );
  const batchedSeed = await seedIsolatedLibrary(t, `${label}-batched`, origin);
  assert.equal(successiveSeed.entry.id, batchedSeed.entry.id);
  assert.equal(successiveSeed.entry.text, batchedSeed.entry.text);

  await acceptOffer({
    library: successiveSeed.library,
    entry: successiveSeed.entry,
    belt: successiveSeed.belt,
    added: firstBatch,
    expectedGained: ["added-skill", "extra-tools/scan_entry"],
    expectedNextVersion: "1.3.0",
  });
  const afterFirst = await reopenAndInspect(
    successiveSeed.root,
    successiveSeed.entry.id,
    origin,
    1,
  );
  assert.equal(afterFirst.belt.version, "1.3.0");
  assert.equal(
    offerBeltUpdate(afterFirst.entry, afterFirst.belt, firstBatch),
    null,
  );

  await acceptOffer({
    library: afterFirst.library,
    entry: afterFirst.entry,
    belt: afterFirst.belt,
    added: secondBatch,
    expectedGained: [
      "core-tools/inspect_record",
      "extra-tools/summarize_entry",
    ],
    expectedNextVersion: "1.4.0",
  });
  const afterSecond = await reopenAndInspect(
    successiveSeed.root,
    successiveSeed.entry.id,
    origin,
    2,
  );

  await acceptOffer({
    library: batchedSeed.library,
    entry: batchedSeed.entry,
    belt: batchedSeed.belt,
    added: combinedBatch,
    expectedGained: [
      "added-skill",
      "extra-tools/scan_entry",
      "core-tools/inspect_record",
      "extra-tools/summarize_entry",
    ],
    expectedNextVersion: "1.3.0",
  });
  const afterBatched = await reopenAndInspect(
    batchedSeed.root,
    batchedSeed.entry.id,
    origin,
    1,
  );

  assertParity(afterSecond, afterBatched, origin);
  assertNoRepeatOffers(afterSecond, [firstBatch, secondBatch, combinedBatch]);
  assertNoRepeatOffers(afterBatched, [firstBatch, secondBatch, combinedBatch]);
}

test("two successive updates match one batched update for imported belts", async (t) => {
  await runParityScenario(t, "imported", "update-batched-imported");
});

test("two successive updates match one batched update for saved belts", async (t) => {
  await runParityScenario(t, "saved", "update-batched-saved");
});

test("interleaving existing-server tool before new server matches batched update", async (t) => {
  const origin = "imported";
  const firstBatch = [EXISTING_SERVER_SECOND_TOOL, ADDED_SKILL];
  const secondBatch = [NEW_SERVER_FIRST_TOOL, NEW_SERVER_SECOND_TOOL];
  const combinedBatch = [...firstBatch, ...secondBatch];

  const successiveSeed = await seedIsolatedLibrary(
    t,
    "update-batched-alt-successive",
    origin,
  );
  const batchedSeed = await seedIsolatedLibrary(
    t,
    "update-batched-alt-batched",
    origin,
  );

  await acceptOffer({
    library: successiveSeed.library,
    entry: successiveSeed.entry,
    belt: successiveSeed.belt,
    added: firstBatch,
    expectedGained: ["core-tools/inspect_record", "added-skill"],
    expectedNextVersion: "1.3.0",
  });
  const afterFirst = await reopenAndInspect(
    successiveSeed.root,
    successiveSeed.entry.id,
    origin,
    1,
  );

  await acceptOffer({
    library: afterFirst.library,
    entry: afterFirst.entry,
    belt: afterFirst.belt,
    added: secondBatch,
    expectedGained: ["extra-tools/scan_entry", "extra-tools/summarize_entry"],
    expectedNextVersion: "1.4.0",
  });
  const afterSecond = await reopenAndInspect(
    successiveSeed.root,
    successiveSeed.entry.id,
    origin,
    2,
  );

  await acceptOffer({
    library: batchedSeed.library,
    entry: batchedSeed.entry,
    belt: batchedSeed.belt,
    added: combinedBatch,
    expectedGained: [
      "core-tools/inspect_record",
      "added-skill",
      "extra-tools/scan_entry",
      "extra-tools/summarize_entry",
    ],
    expectedNextVersion: "1.3.0",
  });
  const afterBatched = await reopenAndInspect(
    batchedSeed.root,
    batchedSeed.entry.id,
    origin,
    1,
  );

  assertParity(afterSecond, afterBatched, origin);
  assertNoRepeatOffers(afterSecond, [firstBatch, secondBatch, combinedBatch]);
  assertNoRepeatOffers(afterBatched, [firstBatch, secondBatch, combinedBatch]);
});
