import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMITS = [
  "0123456789abcdef0123456789abcdef01234567",
  "123456789abcdef0123456789abcdef012345678",
  "23456789abcdef0123456789abcdef0123456789",
  "3456789abcdef0123456789abcdef0123456789a",
  "456789abcdef0123456789abcdef0123456789ab",
];
const FINGERPRINTS = [
  `sha256:${"a".repeat(64)}`,
  `sha256:${"b".repeat(64)}`,
  `sha256:${"c".repeat(64)}`,
  `sha256:${"d".repeat(64)}`,
  `sha256:${"e".repeat(64)}`,
];

const SAVED_NAME = "local-editor-belt";
const IMPORTED_NAME = "portable-editor-belt";

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempRoot(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "lib-multi-editor-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeSavedBelt({
  version,
  description,
  category,
  tasks,
  toolName,
  fingerprint,
}) {
  const lines = [
    "format_version: 1",
    `name: ${SAVED_NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: tool",
    "    server: local-tools",
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
  return `${lines.join("\r\n")}\r\n`;
}

function makeImportedBelt({
  version,
  description,
  category,
  tasks,
  skillName,
  commit,
}) {
  const lines = [
    "format_version: 1",
    `name: ${IMPORTED_NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: skills/${skillName}`,
    `    commit: ${commit}`,
  ];
  return `${lines.join("\n")}\n`;
}

function makeClock(startIso) {
  let ms = Date.parse(startIso);
  return () => {
    const current = new Date(ms);
    ms += 1000;
    return current;
  };
}

function expectedSnapshotFields(spec, entry) {
  return {
    source: entry.origin,
    id: entry.id,
    name: entry.name,
    version: entry.version,
    description: spec.description,
    category: spec.category,
    tasks: spec.tasks.map((raw) => {
      const [verb, ...rest] = raw.split(" ");
      return { verb: verb.toLowerCase(), object: rest.join(" ") };
    }),
  };
}

async function assertAllFourAgree(clients, expected, label) {
  const expectedById = new Map([
    [expected.saved.entry.id, expected.saved],
    [expected.imported.entry.id, expected.imported],
  ]);

  for (let i = 0; i < clients.length; i += 1) {
    const client = clients[i];
    const ctx = `${label} / client ${i}`;

    const listing = await client.list();
    assert.deepEqual(listing.unreadable, [], `${ctx}: list unreadable`);
    assert.equal(listing.entries.length, 2, `${ctx}: list count`);

    const listById = new Map(listing.entries.map((entry) => [entry.id, entry]));
    assert.deepEqual(
      [...listById.keys()].sort(),
      [...expectedById.keys()].sort(),
      `${ctx}: list ids`,
    );

    const snapshot = await readLibrarySearchSnapshot(client);
    assert.deepEqual(snapshot.unreadable, [], `${ctx}: snapshot unreadable`);
    assert.equal(snapshot.candidates.length, 2, `${ctx}: snapshot count`);
    const snapById = new Map(
      snapshot.candidates.map((candidate) => [candidate.entry.id, candidate]),
    );

    for (const [id, target] of expectedById) {
      const fromList = listById.get(id);
      const fromGet = await client.get(id);
      const fromSnap = snapById.get(id);

      assert.ok(fromList, `${ctx}: list entry for ${id}`);
      assert.ok(fromGet, `${ctx}: get entry for ${id}`);
      assert.ok(fromSnap, `${ctx}: snapshot candidate for ${id}`);

      // Exact agreement across expected record, list, and direct lookup.
      assert.deepEqual(fromList, target.entry, `${ctx}: list entry ${id}`);
      assert.deepEqual(fromGet, target.entry, `${ctx}: get entry ${id}`);
      assert.equal(fromGet.text, target.entry.text, `${ctx}: text ${id}`);
      assert.equal(
        fromGet.version,
        target.entry.version,
        `${ctx}: version ${id}`,
      );
      assert.equal(fromGet.origin, target.entry.origin, `${ctx}: origin ${id}`);

      // Search snapshot agreement on latest version, origin, and stated metadata.
      const snapFields = expectedSnapshotFields(target.spec, target.entry);
      assert.equal(
        fromSnap.source,
        snapFields.source,
        `${ctx}: snapshot source ${id}`,
      );
      assert.equal(
        fromSnap.entry.id,
        snapFields.id,
        `${ctx}: snapshot id ${id}`,
      );
      assert.equal(
        fromSnap.entry.name,
        snapFields.name,
        `${ctx}: snapshot name ${id}`,
      );
      assert.equal(
        fromSnap.entry.version,
        snapFields.version,
        `${ctx}: snapshot version ${id}`,
      );
      assert.equal(
        fromSnap.entry.description,
        snapFields.description,
        `${ctx}: snapshot description ${id}`,
      );
      assert.equal(fromSnap.entry.private, true, `${ctx}: snapshot private`);
      assert.equal(
        fromSnap.entry.mayBeSaved,
        false,
        `${ctx}: snapshot mayBeSaved`,
      );
      assert.deepEqual(
        fromSnap.entry.kind,
        { value: "belt", origin: "stated" },
        `${ctx}: snapshot kind`,
      );
      assert.deepEqual(
        fromSnap.entry.sources,
        { value: [snapFields.source], origin: "stated" },
        `${ctx}: snapshot sources`,
      );
      assert.deepEqual(
        fromSnap.entry.category,
        { value: snapFields.category, origin: "stated" },
        `${ctx}: snapshot category`,
      );
      assert.deepEqual(
        fromSnap.entry.tasks,
        { value: snapFields.tasks, origin: "stated" },
        `${ctx}: snapshot tasks`,
      );
    }
  }
}

test("four long-lived clients alternate conditional edits on saved and imported belts with stale retries and full reader agreement", async (t) => {
  const root = await createTempRoot(t);
  const now = makeClock("2026-08-01T09:00:00.000Z");

  const clients = Array.from({ length: 4 }, () =>
    openBeltLibrary({
      root,
      read: readForLibrary,
      now,
    }),
  );

  const savedSpecs = [
    {
      version: "1.0.0",
      description: "Saved belt rev 0",
      category: "testing-and-quality",
      tasks: ["check local logs"],
      toolName: "read_logs_v0",
      fingerprint: FINGERPRINTS[0],
    },
    {
      version: "1.1.0",
      description: "Saved belt rev 1",
      category: "testing-and-quality",
      tasks: ["check local logs", "verify local ports"],
      toolName: "read_logs_v1",
      fingerprint: FINGERPRINTS[1],
    },
    {
      version: "1.2.0",
      description: "Saved belt rev 2",
      category: "security",
      tasks: ["audit local keys"],
      toolName: "scan_keys_v2",
      fingerprint: FINGERPRINTS[2],
    },
    {
      version: "1.3.0",
      description: "Saved belt rev 3 corrected",
      category: "security",
      tasks: ["audit local keys", "inspect local env"],
      toolName: "scan_keys_v3",
      fingerprint: FINGERPRINTS[3],
    },
    {
      version: "2.0.0",
      description: "Saved belt rev 4 final",
      category: "testing-and-quality",
      tasks: ["validate release artifacts"],
      toolName: "validate_release_v4",
      fingerprint: FINGERPRINTS[4],
    },
  ].map((spec) => ({ ...spec, text: makeSavedBelt(spec) }));

  const importedSpecs = [
    {
      version: "1.0.0",
      description: "Imported belt rev 0",
      category: "documents-and-files",
      tasks: ["summarize design notes"],
      skillName: "notes-v0",
      commit: COMMITS[0],
    },
    {
      version: "1.1.0",
      description: "Imported belt rev 1",
      category: "documents-and-files",
      tasks: ["summarize design notes", "draft release notes"],
      skillName: "notes-v1",
      commit: COMMITS[1],
    },
    {
      version: "1.2.0",
      description: "Imported belt rev 2",
      category: "testing-and-quality",
      tasks: ["review pull requests"],
      skillName: "review-v2",
      commit: COMMITS[2],
    },
    {
      version: "1.3.0",
      description: "Imported belt rev 3 corrected",
      category: "testing-and-quality",
      tasks: ["review pull requests", "check doc links"],
      skillName: "review-v3",
      commit: COMMITS[3],
    },
    {
      version: "2.0.0",
      description: "Imported belt rev 4 final",
      category: "documents-and-files",
      tasks: ["publish changelog summary"],
      skillName: "changelog-v4",
      commit: COMMITS[4],
    },
  ].map((spec) => ({ ...spec, text: makeImportedBelt(spec) }));

  // Confirm real belt parsing enforces origin mode for both fixture families.
  assert.equal(readBelt(savedSpecs[0].text, "local").ok, true);
  assert.equal(readBelt(savedSpecs[0].text, "portable").ok, false);
  assert.equal(readBelt(importedSpecs[0].text, "portable").ok, true);

  // Seed saved (client 0) and imported (client 1) entries.
  const seedSaved = await clients[0].put(savedSpecs[0].text, "saved");
  assert.equal(seedSaved.status, "stored");
  const seedImported = await clients[1].put(importedSpecs[0].text, "imported");
  assert.equal(seedImported.status, "stored");

  const savedId = seedSaved.entry.id;
  const importedId = seedImported.entry.id;
  assert.notEqual(savedId, importedId);

  let latest = {
    saved: { spec: savedSpecs[0], entry: seedSaved.entry },
    imported: { spec: importedSpecs[0], entry: seedImported.entry },
  };

  // Each client retains its own local view of the last revision it read or wrote.
  const retained = clients.map(() => ({
    saved: seedSaved.entry,
    imported: seedImported.entry,
  }));

  await assertAllFourAgree(clients, latest, "initial seed");

  // Turn 1: Client 0 replaces saved rev 0 -> rev 1. Clients 1, 2, 3 still retain rev 0.
  const savedTurn1 = await clients[0].replaceIfUnchanged(
    savedId,
    retained[0].saved.text,
    savedSpecs[1].text,
    "saved",
  );
  assert.equal(savedTurn1.status, "stored");
  retained[0].saved = savedTurn1.entry;
  latest = {
    ...latest,
    saved: { spec: savedSpecs[1], entry: savedTurn1.entry },
  };
  await assertAllFourAgree(clients, latest, "turn 1 saved by client 0");

  // Turn 2: Client 1 replaces imported rev 0 -> rev 1. Clients 0, 2, 3 still retain rev 0.
  const importedTurn2 = await clients[1].replaceIfUnchanged(
    importedId,
    retained[1].imported.text,
    importedSpecs[1].text,
    "imported",
  );
  assert.equal(importedTurn2.status, "stored");
  retained[1].imported = importedTurn2.entry;
  latest = {
    ...latest,
    imported: { spec: importedSpecs[1], entry: importedTurn2.entry },
  };
  await assertAllFourAgree(clients, latest, "turn 2 imported by client 1");

  // Turn 3: Client 2 tries stale saved rev 0 -> changed, refreshes to rev 1, replaces -> rev 2.
  const staleSavedTurn3 = await clients[2].replaceIfUnchanged(
    savedId,
    retained[2].saved.text,
    savedSpecs[2].text,
    "saved",
  );
  assert.equal(staleSavedTurn3.status, "changed");
  await assertAllFourAgree(clients, latest, "turn 3 stale saved rejected");

  const refreshedSaved2 = await clients[2].get(savedId);
  assert.deepEqual(refreshedSaved2, savedTurn1.entry);
  retained[2].saved = refreshedSaved2;

  const savedTurn3 = await clients[2].replaceIfUnchanged(
    savedId,
    retained[2].saved.text,
    savedSpecs[2].text,
    "saved",
  );
  assert.equal(savedTurn3.status, "stored");
  retained[2].saved = savedTurn3.entry;
  latest = {
    ...latest,
    saved: { spec: savedSpecs[2], entry: savedTurn3.entry },
  };
  await assertAllFourAgree(clients, latest, "turn 3 saved by client 2");

  // Confirm clients retain different saved revisions:
  // client 2 -> rev 2 (1.2.0), client 0 -> rev 1 (1.1.0), clients 1 & 3 -> rev 0 (1.0.0).
  assert.deepEqual(
    retained.map((r) => r.saved.version),
    ["1.1.0", "1.0.0", "1.2.0", "1.0.0"],
  );

  // Turn 4: Client 3 tries stale imported rev 0 -> changed, refreshes to rev 1, replaces -> rev 2.
  const staleImportedTurn4 = await clients[3].replaceIfUnchanged(
    importedId,
    retained[3].imported.text,
    importedSpecs[2].text,
    "imported",
  );
  assert.equal(staleImportedTurn4.status, "changed");
  await assertAllFourAgree(clients, latest, "turn 4 stale imported rejected");

  const refreshedImported3 = await clients[3].get(importedId);
  assert.deepEqual(refreshedImported3, importedTurn2.entry);
  retained[3].imported = refreshedImported3;

  const importedTurn4 = await clients[3].replaceIfUnchanged(
    importedId,
    retained[3].imported.text,
    importedSpecs[2].text,
    "imported",
  );
  assert.equal(importedTurn4.status, "stored");
  retained[3].imported = importedTurn4.entry;
  latest = {
    ...latest,
    imported: { spec: importedSpecs[2], entry: importedTurn4.entry },
  };
  await assertAllFourAgree(clients, latest, "turn 4 imported by client 3");

  // Confirm clients retain different imported revisions:
  // client 3 -> rev 2 (1.2.0), client 1 -> rev 1 (1.1.0), clients 0 & 2 -> rev 0 (1.0.0).
  assert.deepEqual(
    retained.map((r) => r.imported.version),
    ["1.0.0", "1.1.0", "1.0.0", "1.2.0"],
  );

  // Turn 5: Stale edit from two generations earlier (client 1 still retains saved 1.0.0 while 1.2.0 is stored).
  assert.equal(retained[1].saved.version, "1.0.0");
  assert.equal(latest.saved.entry.version, "1.2.0");
  const twoGenStaleSaved = await clients[1].replaceIfUnchanged(
    savedId,
    retained[1].saved.text,
    savedSpecs[3].text,
    "saved",
  );
  assert.equal(twoGenStaleSaved.status, "changed");
  await assertAllFourAgree(
    clients,
    latest,
    "turn 5 two-generation stale saved rejected",
  );

  // Client 1 refreshes and applies a successful correction (rev 2 -> rev 3).
  const refreshedSaved1 = await clients[1].get(savedId);
  assert.deepEqual(refreshedSaved1, savedTurn3.entry);
  retained[1].saved = refreshedSaved1;

  const savedTurn5 = await clients[1].replaceIfUnchanged(
    savedId,
    retained[1].saved.text,
    savedSpecs[3].text,
    "saved",
  );
  assert.equal(savedTurn5.status, "stored");
  retained[1].saved = savedTurn5.entry;
  latest = {
    ...latest,
    saved: { spec: savedSpecs[3], entry: savedTurn5.entry },
  };
  await assertAllFourAgree(
    clients,
    latest,
    "turn 5 saved correction by client 1",
  );

  // Turn 6: Stale edit from two generations earlier (client 0 still retains imported 1.0.0 while 1.2.0 is stored).
  assert.equal(retained[0].imported.version, "1.0.0");
  assert.equal(latest.imported.entry.version, "1.2.0");
  const twoGenStaleImported = await clients[0].replaceIfUnchanged(
    importedId,
    retained[0].imported.text,
    importedSpecs[3].text,
    "imported",
  );
  assert.equal(twoGenStaleImported.status, "changed");
  await assertAllFourAgree(
    clients,
    latest,
    "turn 6 two-generation stale imported rejected",
  );

  // Client 0 refreshes and applies a successful correction (rev 2 -> rev 3).
  const refreshedImported0 = await clients[0].get(importedId);
  assert.deepEqual(refreshedImported0, importedTurn4.entry);
  retained[0].imported = refreshedImported0;

  const importedTurn6 = await clients[0].replaceIfUnchanged(
    importedId,
    retained[0].imported.text,
    importedSpecs[3].text,
    "imported",
  );
  assert.equal(importedTurn6.status, "stored");
  retained[0].imported = importedTurn6.entry;
  latest = {
    ...latest,
    imported: { spec: importedSpecs[3], entry: importedTurn6.entry },
  };
  await assertAllFourAgree(
    clients,
    latest,
    "turn 6 imported correction by client 0",
  );

  // Turn 7: Invalid portable replacement and mismatched origin are refused with no side effects.
  const invalidImported = await clients[3].replaceIfUnchanged(
    importedId,
    retained[3].imported.text,
    savedSpecs[4].text,
    "imported",
  );
  assert.equal(invalidImported.status, "invalid");

  const wrongOrigin = await clients[3].replaceIfUnchanged(
    savedId,
    latest.saved.entry.text,
    importedSpecs[4].text,
    "imported",
  );
  assert.equal(wrongOrigin.status, "changed");
  await assertAllFourAgree(clients, latest, "turn 7 refused edits no-op");

  // Turn 8: Final rotating edits by client 2 (saved rev 3 -> rev 4) and client 3 (imported rev 3 -> rev 4).
  const refreshedSavedForC2 = await clients[2].get(savedId);
  assert.deepEqual(refreshedSavedForC2, savedTurn5.entry);
  retained[2].saved = refreshedSavedForC2;

  const savedTurn8 = await clients[2].replaceIfUnchanged(
    savedId,
    retained[2].saved.text,
    savedSpecs[4].text,
    "saved",
  );
  assert.equal(savedTurn8.status, "stored");
  retained[2].saved = savedTurn8.entry;
  latest = {
    ...latest,
    saved: { spec: savedSpecs[4], entry: savedTurn8.entry },
  };
  await assertAllFourAgree(clients, latest, "turn 8 saved by client 2");

  const refreshedImportedForC3 = await clients[3].get(importedId);
  assert.deepEqual(refreshedImportedForC3, importedTurn6.entry);
  retained[3].imported = refreshedImportedForC3;

  const importedTurn8 = await clients[3].replaceIfUnchanged(
    importedId,
    retained[3].imported.text,
    importedSpecs[4].text,
    "imported",
  );
  assert.equal(importedTurn8.status, "stored");
  retained[3].imported = importedTurn8.entry;
  latest = {
    ...latest,
    imported: { spec: importedSpecs[4], entry: importedTurn8.entry },
  };
  await assertAllFourAgree(clients, latest, "turn 8 imported by client 3");

  // Verify on-disk state contains only the two belt records with origin stored outside belt text.
  const files = (await readdir(root)).sort();
  assert.deepEqual(files, [`${importedId}.json`, `${savedId}.json`].sort());

  const savedDisk = JSON.parse(
    await readFile(join(root, `${savedId}.json`), "utf8"),
  );
  const importedDisk = JSON.parse(
    await readFile(join(root, `${importedId}.json`), "utf8"),
  );
  assert.equal(savedDisk.origin, "saved");
  assert.equal(savedDisk.text, savedSpecs[4].text);
  assert.equal(importedDisk.origin, "imported");
  assert.equal(importedDisk.text, importedSpecs[4].text);
});
