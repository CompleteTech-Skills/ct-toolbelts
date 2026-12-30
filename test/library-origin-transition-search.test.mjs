import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const COMMIT_C = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;
const SHARED_NAME = "shared-task-belt";

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempRoot(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "lib-origin-trans-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function openHandle(root, clock) {
  return openBeltLibrary({
    root,
    read: readByOrigin,
    now: clock,
  });
}

function makeLocalBelt({
  name = SHARED_NAME,
  version,
  description,
  category,
  tasks,
  server,
  toolName,
  fingerprint,
  eol = "\r\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: tool",
    `    server: ${server}`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function makePortableBelt({
  name = SHARED_NAME,
  version,
  description,
  category,
  tasks,
  skillName,
  skillPath,
  commit,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${skillPath}`,
    `    commit: ${commit}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function parseExpectedTasks(taskStrings) {
  return taskStrings.map((raw) => {
    const match = /^([A-Za-z]+)\s+(.+)$/.exec(raw.trim());
    assert.ok(match, `expected representable task: ${raw}`);
    return { verb: match[1].toLowerCase(), object: match[2].trim() };
  });
}

function taskKeys(candidate) {
  return (candidate.entry.tasks?.value ?? []).map(
    (task) => `${task.verb} ${task.object}`,
  );
}

async function assertStateMatches({ root, reader, reopened, expectedEntries }) {
  const listing = await reopened.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, expectedEntries.length);

  const snapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, expectedEntries.length);

  const byId = new Map(snapshot.candidates.map((c) => [c.entry.id, c]));
  const diskFiles = (await readdir(root)).filter((f) => f.endsWith(".json"));
  assert.equal(diskFiles.length, expectedEntries.length);

  for (const expected of expectedEntries) {
    const stored = await reopened.get(expected.id);
    assert.ok(stored, `expected stored record for ${expected.id}`);
    assert.equal(stored.id, expected.id);
    assert.equal(stored.origin, expected.origin);
    assert.equal(stored.name, SHARED_NAME);
    assert.equal(stored.version, expected.version);
    assert.equal(stored.text, expected.text);
    assert.equal(stored.storedAt, expected.storedAt);

    const mode = expected.origin === "saved" ? "local" : "portable";
    const parsed = readBelt(stored.text, mode);
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.name, SHARED_NAME);
    assert.equal(parsed.belt.version, expected.version);
    assert.equal(parsed.belt.description, expected.description);
    assert.equal(parsed.belt.category, expected.category);
    assert.deepEqual(parsed.belt.tasks, expected.taskStrings);

    // Keep origin metadata outside portable and saved belt YAML text.
    assert.equal(/\borigin\s*:/.test(stored.text), false);
    const diskRecord = JSON.parse(
      await readFile(join(root, `${expected.id}.json`), "utf8"),
    );
    assert.equal(diskRecord.origin, expected.origin);
    assert.equal(diskRecord.text, expected.text);

    const candidate = byId.get(expected.id);
    assert.ok(candidate, `expected search candidate for ${expected.id}`);
    assert.equal(candidate.source, expected.origin);
    assert.equal(candidate.entry.id, expected.id);
    assert.equal(candidate.entry.name, SHARED_NAME);
    assert.equal(candidate.entry.version, expected.version);
    assert.equal(candidate.entry.description, expected.description);
    assert.equal(candidate.entry.private, true);
    assert.equal(candidate.entry.mayBeSaved, false);
    assert.deepEqual(candidate.entry.kind, { value: "belt", origin: "stated" });
    assert.deepEqual(candidate.entry.sources, {
      value: [expected.origin],
      origin: "stated",
    });
    assert.deepEqual(candidate.entry.category, {
      value: expected.category,
      origin: "stated",
    });
    assert.deepEqual(candidate.entry.tasks, {
      value: parseExpectedTasks(expected.taskStrings),
      origin: "stated",
    });
  }

  return byId;
}

test("cross-agent search snapshots stay aligned as saved and imported belts sharing a name exchange tasks across revisions", async (t) => {
  const root = await createTempRoot(t);
  const t1 = new Date("2026-08-01T09:00:00.000Z");
  const t2 = new Date("2026-08-01T10:00:00.000Z");
  const t3 = new Date("2026-08-01T11:00:00.000Z");
  const t4 = new Date("2026-08-01T12:00:00.000Z");
  const t5 = new Date("2026-08-01T13:00:00.000Z");
  const t6 = new Date("2026-08-01T14:00:00.000Z");

  const savedV1Tasks = ["audit local logs", "review release notes"];
  const savedV2Tasks = ["audit local logs"];
  const savedV3Tasks = ["audit local logs", "verify build artifacts"];

  const importedV1Tasks = ["verify build artifacts"];
  const importedV2Tasks = ["verify build artifacts", "review release notes"];
  const importedV3Tasks = ["review release notes"];

  const savedV1Text = makeLocalBelt({
    version: "1.0.0",
    description: "Saved revision 1",
    category: "security",
    tasks: savedV1Tasks,
    server: "local-audit",
    toolName: "scan_logs",
    fingerprint: FINGERPRINT_A,
  });
  const savedV2Text = makeLocalBelt({
    version: "1.1.0",
    description: "Saved revision 2",
    category: "security",
    tasks: savedV2Tasks,
    server: "local-audit",
    toolName: "scan_logs",
    fingerprint: FINGERPRINT_B,
  });
  const savedV3Text = makeLocalBelt({
    version: "1.2.0",
    description: "Saved revision 3",
    category: "testing-and-quality",
    tasks: savedV3Tasks,
    server: "local-audit",
    toolName: "verify_artifacts",
    fingerprint: FINGERPRINT_C,
  });

  const importedV1Text = makePortableBelt({
    version: "1.0.0",
    description: "Imported revision 1",
    category: "documents-and-files",
    tasks: importedV1Tasks,
    skillName: "artifact-verifier",
    skillPath: "skills/artifact-verifier",
    commit: COMMIT_A,
  });
  const importedV2Text = makePortableBelt({
    version: "1.1.0",
    description: "Imported revision 2",
    category: "documents-and-files",
    tasks: importedV2Tasks,
    skillName: "release-reviewer",
    skillPath: "skills/release-reviewer",
    commit: COMMIT_B,
  });
  const importedV3Text = makePortableBelt({
    version: "1.2.0",
    description: "Imported revision 3",
    category: "documents-and-files",
    tasks: importedV3Tasks,
    skillName: "notes-reviewer",
    skillPath: "skills/notes-reviewer",
    commit: COMMIT_C,
  });

  // Confirm mode validation and that origin is rejected if placed inside portable YAML.
  assert.equal(readBelt(savedV1Text, "local").ok, true);
  assert.equal(readBelt(savedV1Text, "portable").ok, false);
  assert.equal(readBelt(importedV1Text, "portable").ok, true);
  assert.equal(
    readBelt(`${importedV1Text}origin: imported\n`, "portable").ok,
    false,
  );

  // Writer handle (agent 1) and independent search reader handle (agent 2).
  const writer1 = openHandle(root, () => t1);
  const reader = openHandle(root, () => t1);

  const savedInitial = await writer1.put(savedV1Text, "saved");
  const importedInitial = await writer1.put(importedV1Text, "imported");
  assert.equal(savedInitial.status, "stored");
  assert.equal(importedInitial.status, "stored");
  assert.notEqual(savedInitial.entry.id, importedInitial.entry.id);

  const savedId = savedInitial.entry.id;
  const importedId = importedInitial.entry.id;

  // Step 1: initial snapshot seen by the second agent agrees with both reopened records.
  const initialMap = await assertStateMatches({
    root,
    reader,
    reopened: openHandle(root, () => t1),
    expectedEntries: [
      {
        id: savedId,
        origin: "saved",
        version: "1.0.0",
        description: "Saved revision 1",
        category: "security",
        taskStrings: savedV1Tasks,
        text: savedV1Text,
        storedAt: t1.toISOString(),
      },
      {
        id: importedId,
        origin: "imported",
        version: "1.0.0",
        description: "Imported revision 1",
        category: "documents-and-files",
        taskStrings: importedV1Tasks,
        text: importedV1Text,
        storedAt: t1.toISOString(),
      },
    ],
  });
  assert.ok(taskKeys(initialMap.get(savedId)).includes("review release notes"));
  assert.equal(
    taskKeys(initialMap.get(importedId)).includes("review release notes"),
    false,
  );

  // Step 2: replace saved belt to hand off "review release notes".
  const writer2 = openHandle(root, () => t2);
  const savedStep2 = await writer2.replaceIfUnchanged(
    savedId,
    savedV1Text,
    savedV2Text,
    "saved",
  );
  assert.equal(savedStep2.status, "stored");
  assert.equal(savedStep2.entry.id, savedId);

  const afterSavedDrop = await assertStateMatches({
    root,
    reader,
    reopened: openHandle(root, () => t2),
    expectedEntries: [
      {
        id: savedId,
        origin: "saved",
        version: "1.1.0",
        description: "Saved revision 2",
        category: "security",
        taskStrings: savedV2Tasks,
        text: savedV2Text,
        storedAt: t2.toISOString(),
      },
      {
        id: importedId,
        origin: "imported",
        version: "1.0.0",
        description: "Imported revision 1",
        category: "documents-and-files",
        taskStrings: importedV1Tasks,
        text: importedV1Text,
        storedAt: t1.toISOString(),
      },
    ],
  });
  assert.equal(
    taskKeys(afterSavedDrop.get(savedId)).includes("review release notes"),
    false,
  );
  assert.equal(
    taskKeys(afterSavedDrop.get(importedId)).includes("review release notes"),
    false,
  );

  // Step 3: replace imported belt to pick up "review release notes".
  const writer3 = openHandle(root, () => t3);
  const importedStep3 = await writer3.replaceIfUnchanged(
    importedId,
    importedV1Text,
    importedV2Text,
    "imported",
  );
  assert.equal(importedStep3.status, "stored");
  assert.equal(importedStep3.entry.id, importedId);

  const afterImportedGain = await assertStateMatches({
    root,
    reader,
    reopened: openHandle(root, () => t3),
    expectedEntries: [
      {
        id: savedId,
        origin: "saved",
        version: "1.1.0",
        description: "Saved revision 2",
        category: "security",
        taskStrings: savedV2Tasks,
        text: savedV2Text,
        storedAt: t2.toISOString(),
      },
      {
        id: importedId,
        origin: "imported",
        version: "1.1.0",
        description: "Imported revision 2",
        category: "documents-and-files",
        taskStrings: importedV2Tasks,
        text: importedV2Text,
        storedAt: t3.toISOString(),
      },
    ],
  });
  assert.equal(
    taskKeys(afterImportedGain.get(savedId)).includes("review release notes"),
    false,
  );
  assert.ok(
    taskKeys(afterImportedGain.get(importedId)).includes(
      "review release notes",
    ),
  );

  // Step 4: rejected replacements leave both candidates and files unchanged.
  const filesBeforeReject = (await readdir(root)).sort();
  const writerReject = openHandle(root, () => t4);

  const rejectedInvalidPortable = await writerReject.replaceIfUnchanged(
    importedId,
    importedV2Text,
    savedV3Text,
    "imported",
  );
  assert.equal(rejectedInvalidPortable.status, "invalid");

  const rejectedEmbeddedOrigin = await writerReject.replaceIfUnchanged(
    importedId,
    importedV2Text,
    `${importedV3Text}origin: saved\n`,
    "imported",
  );
  assert.equal(rejectedEmbeddedOrigin.status, "invalid");

  const rejectedStaleSaved = await writerReject.replaceIfUnchanged(
    savedId,
    savedV1Text,
    savedV3Text,
    "saved",
  );
  assert.equal(rejectedStaleSaved.status, "changed");

  const rejectedCrossOriginId = await writerReject.replaceIfUnchanged(
    importedId,
    importedV2Text,
    savedV3Text,
    "saved",
  );
  assert.equal(rejectedCrossOriginId.status, "changed");

  assert.deepEqual((await readdir(root)).sort(), filesBeforeReject);
  await assertStateMatches({
    root,
    reader,
    reopened: openHandle(root, () => t4),
    expectedEntries: [
      {
        id: savedId,
        origin: "saved",
        version: "1.1.0",
        description: "Saved revision 2",
        category: "security",
        taskStrings: savedV2Tasks,
        text: savedV2Text,
        storedAt: t2.toISOString(),
      },
      {
        id: importedId,
        origin: "imported",
        version: "1.1.0",
        description: "Imported revision 2",
        category: "documents-and-files",
        taskStrings: importedV2Tasks,
        text: importedV2Text,
        storedAt: t3.toISOString(),
      },
    ],
  });

  // Step 5: transfer "verify build artifacts" in reverse (imported -> saved).
  const writer5 = openHandle(root, () => t5);
  const importedStep5 = await writer5.replaceIfUnchanged(
    importedId,
    importedV2Text,
    importedV3Text,
    "imported",
  );
  assert.equal(importedStep5.status, "stored");
  assert.equal(importedStep5.entry.id, importedId);

  await assertStateMatches({
    root,
    reader,
    reopened: openHandle(root, () => t5),
    expectedEntries: [
      {
        id: savedId,
        origin: "saved",
        version: "1.1.0",
        description: "Saved revision 2",
        category: "security",
        taskStrings: savedV2Tasks,
        text: savedV2Text,
        storedAt: t2.toISOString(),
      },
      {
        id: importedId,
        origin: "imported",
        version: "1.2.0",
        description: "Imported revision 3",
        category: "documents-and-files",
        taskStrings: importedV3Tasks,
        text: importedV3Text,
        storedAt: t5.toISOString(),
      },
    ],
  });

  const writer6 = openHandle(root, () => t6);
  const savedStep6 = await writer6.put(savedV3Text, "saved", { replace: true });
  assert.equal(savedStep6.status, "stored");
  assert.equal(savedStep6.entry.id, savedId);

  const finalMap = await assertStateMatches({
    root,
    reader,
    reopened: openHandle(root, () => t6),
    expectedEntries: [
      {
        id: savedId,
        origin: "saved",
        version: "1.2.0",
        description: "Saved revision 3",
        category: "testing-and-quality",
        taskStrings: savedV3Tasks,
        text: savedV3Text,
        storedAt: t6.toISOString(),
      },
      {
        id: importedId,
        origin: "imported",
        version: "1.2.0",
        description: "Imported revision 3",
        category: "documents-and-files",
        taskStrings: importedV3Tasks,
        text: importedV3Text,
        storedAt: t5.toISOString(),
      },
    ],
  });
  assert.ok(taskKeys(finalMap.get(savedId)).includes("verify build artifacts"));
  assert.equal(
    taskKeys(finalMap.get(importedId)).includes("verify build artifacts"),
    false,
  );
  assert.equal(
    taskKeys(finalMap.get(savedId)).includes("review release notes"),
    false,
  );
  assert.ok(
    taskKeys(finalMap.get(importedId)).includes("review release notes"),
  );
});
