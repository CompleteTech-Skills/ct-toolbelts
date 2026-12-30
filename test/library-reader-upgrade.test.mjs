import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeLocalBelt({
  name,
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
  name,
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

async function createTempRoot(t) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, "library-reader-upgrade-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function byId(entries) {
  return new Map(entries.map((entry) => [entry.id, entry]));
}

test("a later reader rejecting one stored version isolates it without rewriting or breaking unrelated belts", async (t) => {
  const root = await createTempRoot(t);
  const t1 = new Date("2026-08-01T09:00:00.000Z");
  const t2 = new Date("2026-08-01T10:00:00.000Z");
  const t3 = new Date("2026-08-01T11:00:00.000Z");

  const affectedText = makeLocalBelt({
    name: "legacy-local-belt",
    version: "1.0.0",
    description: "Stored before the reader tightened validation",
    category: "testing-and-quality",
    tasks: ["check local configuration"],
    server: "legacy-ops",
    toolName: "read_config",
    fingerprint: FINGERPRINT_A,
    eol: "\r\n",
  });
  const affectedUpdateText = makeLocalBelt({
    name: "legacy-local-belt",
    version: "1.1.0",
    description: "Newer version accepted by the later reader",
    category: "testing-and-quality",
    tasks: ["check local configuration"],
    server: "legacy-ops",
    toolName: "read_config",
    fingerprint: FINGERPRINT_A,
    eol: "\r\n",
  });
  const unrelatedSavedText = makeLocalBelt({
    name: "unrelated-saved-belt",
    version: "1.2.0",
    description: "Unrelated local belt that stays readable",
    category: "security",
    tasks: ["audit local settings"],
    server: "local-audit",
    toolName: "scan_settings",
    fingerprint: FINGERPRINT_B,
    eol: "\r\n",
  });
  const unrelatedImportedText = makePortableBelt({
    name: "unrelated-imported-belt",
    version: "1.3.0",
    description: "Unrelated portable belt that stays readable",
    category: "documents-and-files",
    tasks: ["summarize project notes"],
    skillName: "note-summary",
    skillPath: "skills/note-summary",
    commit: COMMIT_A,
    eol: "\n",
  });
  const addedDuringUpgradeText = makeLocalBelt({
    name: "saved-during-upgrade",
    version: "2.0.0",
    description: "New belt saved while the later reader is active",
    category: "testing-and-quality",
    tasks: ["run smoke checks"],
    server: "smoke-tools",
    toolName: "run_smoke",
    fingerprint: FINGERPRINT_C,
    eol: "\n",
  });

  // Confirm all fixtures are valid real belts for their respective origins.
  assert.equal(readBelt(affectedText, "local").ok, true);
  assert.equal(readBelt(affectedUpdateText, "local").ok, true);
  assert.equal(readBelt(unrelatedSavedText, "local").ok, true);
  assert.equal(readBelt(unrelatedImportedText, "portable").ok, true);
  assert.equal(readBelt(addedDuringUpgradeText, "local").ok, true);

  const initial = openBeltLibrary({
    root,
    read: readByOrigin,
    now: () => t1,
  });

  const affected = await initial.put(affectedText, "saved");
  const unrelatedSaved = await initial.put(unrelatedSavedText, "saved");
  const unrelatedImported = await initial.put(
    unrelatedImportedText,
    "imported",
  );

  assert.equal(affected.status, "stored");
  assert.equal(unrelatedSaved.status, "stored");
  assert.equal(unrelatedImported.status, "stored");

  const affectedFileName = `${affected.entry.id}.json`;
  const affectedFilePath = join(root, affectedFileName);
  const rawAffectedBefore = await readFile(affectedFilePath, "utf8");

  // Reopen with a later reader that rejects only version 1.0.0 with a validation failure.
  const rejectedCalls = [];
  const laterReader = (text, origin) => {
    const result = readByOrigin(text, origin);
    if (result.ok && result.belt.version === "1.0.0") {
      rejectedCalls.push({
        name: result.belt.name,
        version: result.belt.version,
        origin,
      });
      return {
        ok: false,
        problems: [
          {
            line: 3,
            field: "version",
            message: "Version 1.0.0 is rejected by this reader",
            fix: "Use a version supported by the installed reader.",
          },
        ],
      };
    }
    return result;
  };

  const laterSavedHandle = openBeltLibrary({
    root,
    read: laterReader,
    now: () => t2,
  });
  const laterImportedHandle = openBeltLibrary({
    root,
    read: laterReader,
    now: () => t2,
  });

  // List reports the affected record as unreadable while keeping unrelated entries usable.
  const listedDuringUpgrade = await laterSavedHandle.list();
  assert.deepEqual(listedDuringUpgrade.unreadable, [affectedFileName]);
  const mapDuringUpgrade = byId(listedDuringUpgrade.entries);
  assert.equal(mapDuringUpgrade.size, 2);
  assert.equal(mapDuringUpgrade.has(affected.entry.id), false);
  assert.deepEqual(
    mapDuringUpgrade.get(unrelatedSaved.entry.id),
    unrelatedSaved.entry,
  );
  assert.deepEqual(
    mapDuringUpgrade.get(unrelatedImported.entry.id),
    unrelatedImported.entry,
  );
  assert.ok(rejectedCalls.length > 0);
  assert.equal(rejectedCalls[0].name, "legacy-local-belt");
  assert.equal(rejectedCalls[0].version, "1.0.0");
  assert.equal(rejectedCalls[0].origin, "saved");

  // Individual lookup hides the unreadable entry without touching it.
  assert.equal(await laterSavedHandle.get(affected.entry.id), undefined);
  assert.equal(await laterImportedHandle.get(affected.entry.id), undefined);

  // Unrelated saved and imported belts remain usable from separate handles.
  assert.deepEqual(
    await laterSavedHandle.get(unrelatedSaved.entry.id),
    unrelatedSaved.entry,
  );
  assert.deepEqual(
    await laterImportedHandle.get(unrelatedImported.entry.id),
    unrelatedImported.entry,
  );
  const importedHandleList = await laterImportedHandle.list();
  assert.deepEqual(importedHandleList.unreadable, [affectedFileName]);
  assert.deepEqual(importedHandleList.entries, listedDuringUpgrade.entries);

  // Attempting to overwrite the unreadable record fails safely without modifying it.
  await assert.rejects(
    () => laterSavedHandle.put(affectedUpdateText, "saved"),
    /Existing library entry is unreadable/,
  );
  assert.deepEqual(
    await laterSavedHandle.replaceIfUnchanged(
      affected.entry.id,
      affectedText,
      affectedUpdateText,
      "saved",
    ),
    { status: "changed" },
  );
  assert.equal(await readFile(affectedFilePath, "utf8"), rawAffectedBefore);

  // Save a different belt while the later reader is active.
  const addedDuringUpgrade = await laterImportedHandle.put(
    addedDuringUpgradeText,
    "saved",
  );
  assert.equal(addedDuringUpgrade.status, "stored");
  assert.equal(addedDuringUpgrade.entry.origin, "saved");
  assert.equal(addedDuringUpgrade.entry.version, "2.0.0");
  assert.equal(addedDuringUpgrade.entry.text, addedDuringUpgradeText);

  const afterSaveList = await laterSavedHandle.list();
  assert.deepEqual(afterSaveList.unreadable, [affectedFileName]);
  assert.equal(afterSaveList.entries.length, 3);
  assert.deepEqual(
    await laterSavedHandle.get(addedDuringUpgrade.entry.id),
    addedDuringUpgrade.entry,
  );
  assert.equal(await readFile(affectedFilePath, "utf8"), rawAffectedBefore);

  // Reopen with the original reader and verify full recovery without rewriting the record.
  const recovered = openBeltLibrary({
    root,
    read: readByOrigin,
    now: () => t3,
  });

  const recoveredList = await recovered.list();
  assert.deepEqual(recoveredList.unreadable, []);
  const recoveredMap = byId(recoveredList.entries);
  assert.equal(recoveredMap.size, 4);

  const recoveredAffected = await recovered.get(affected.entry.id);
  assert.deepEqual(recoveredAffected, affected.entry);
  assert.equal(recoveredAffected?.id, affected.entry.id);
  assert.equal(recoveredAffected?.origin, "saved");
  assert.equal(recoveredAffected?.version, "1.0.0");
  assert.equal(recoveredAffected?.text, affectedText);
  assert.equal(recoveredAffected?.storedAt, t1.toISOString());

  assert.deepEqual(
    recoveredMap.get(unrelatedSaved.entry.id),
    unrelatedSaved.entry,
  );
  assert.deepEqual(
    recoveredMap.get(unrelatedImported.entry.id),
    unrelatedImported.entry,
  );
  assert.deepEqual(
    recoveredMap.get(addedDuringUpgrade.entry.id),
    addedDuringUpgrade.entry,
  );

  assert.equal(await readFile(affectedFilePath, "utf8"), rawAffectedBefore);
  const files = (await readdir(root)).sort();
  assert.deepEqual(
    files,
    [
      affectedFileName,
      `${unrelatedSaved.entry.id}.json`,
      `${unrelatedImported.entry.id}.json`,
      `${addedDuringUpgrade.entry.id}.json`,
    ].sort(),
  );
});

test("an imported belt rejected by a later reader recovers cleanly with origin preserved", async (t) => {
  const root = await createTempRoot(t);
  const t1 = new Date("2026-08-02T09:00:00.000Z");
  const t2 = new Date("2026-08-02T10:00:00.000Z");

  const importedAffectedText = makePortableBelt({
    name: "legacy-imported-belt",
    version: "1.0.0",
    description: "Imported belt rejected by a later reader version check",
    category: "documents-and-files",
    tasks: ["draft release notes"],
    skillName: "release-notes",
    skillPath: "skills/release-notes",
    commit: COMMIT_B,
    eol: "\n",
  });
  const savedUnrelatedText = makeLocalBelt({
    name: "active-saved-belt",
    version: "2.1.0",
    description: "Saved belt unaffected by the imported version rejection",
    category: "testing-and-quality",
    tasks: ["verify local build"],
    server: "build-tools",
    toolName: "check_build",
    fingerprint: FINGERPRINT_B,
    eol: "\r\n",
  });

  assert.equal(readBelt(importedAffectedText, "portable").ok, true);
  assert.equal(readBelt(savedUnrelatedText, "local").ok, true);

  const initial = openBeltLibrary({
    root,
    read: readByOrigin,
    now: () => t1,
  });
  const affected = await initial.put(importedAffectedText, "imported");
  const unrelated = await initial.put(savedUnrelatedText, "saved");
  assert.equal(affected.status, "stored");
  assert.equal(unrelated.status, "stored");

  const affectedFileName = `${affected.entry.id}.json`;
  const affectedFilePath = join(root, affectedFileName);
  const rawAffectedBefore = await readFile(affectedFilePath, "utf8");

  const later = openBeltLibrary({
    root,
    read: (text, origin) => {
      const result = readByOrigin(text, origin);
      if (result.ok && result.belt.version === "1.0.0") {
        return {
          ok: false,
          problems: [
            {
              line: 3,
              field: "version",
              message: "Version 1.0.0 is unsupported by this reader",
              fix: "Upgrade the belt or use the previous reader.",
            },
          ],
        };
      }
      return result;
    },
    now: () => t2,
  });

  const listed = await later.list();
  assert.deepEqual(listed.unreadable, [affectedFileName]);
  assert.deepEqual(listed.entries, [unrelated.entry]);
  assert.equal(await later.get(affected.entry.id), undefined);
  assert.deepEqual(await later.get(unrelated.entry.id), unrelated.entry);
  assert.equal(await readFile(affectedFilePath, "utf8"), rawAffectedBefore);

  const recovered = openBeltLibrary({
    root,
    read: readByOrigin,
    now: () => t2,
  });
  const recoveredList = await recovered.list();
  assert.deepEqual(recoveredList.unreadable, []);
  assert.deepEqual(await recovered.get(affected.entry.id), affected.entry);
  assert.equal(await readFile(affectedFilePath, "utf8"), rawAffectedBefore);
});
