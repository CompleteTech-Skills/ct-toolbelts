import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function deferred() {
  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });
  return { promise, resolve: resolvePromise };
}

function makeBelt({ name, version, task, local = false }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "items:",
  ];
  if (local) {
    lines.push(
      "  - kind: tool",
      "    server: local-tools",
      "    tools:",
      "      - name: run_check",
      `        fingerprint: sha256:${"a".repeat(64)}`,
    );
  } else {
    lines.push(
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      `    commit: ${COMMIT}`,
    );
  }
  return `${lines.join("\n")}\n`;
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function openLibrary(root, extra = {}) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...extra,
  });
}

function taskNames(candidate) {
  return (candidate.entry.tasks?.value ?? []).map(
    (task) => `${task.verb} ${task.object}`,
  );
}

test("cross-handle discovery returns a complete file across replacement and finds the published tasks", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "library-race-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  const targetName = "shared-workflow";
  const oldText = makeBelt({
    name: targetName,
    version: "1.0.0",
    task: "review old workflow",
    local: true,
  });
  const newText = makeBelt({
    name: targetName,
    version: "2.0.0",
    task: "audit replacement workflow",
    local: true,
  });
  const importedText = makeBelt({
    name: targetName,
    version: "4.0.0",
    task: "review imported workflow",
  });
  const unrelatedText = makeBelt({
    name: "release-notes",
    version: "3.0.0",
    task: "format release notes",
  });

  const writer = openLibrary(root);
  const initial = await writer.put(oldText, "saved");
  const imported = await writer.put(importedText, "imported");
  const unrelated = await writer.put(unrelatedText, "imported");
  assert.equal(initial.status, "stored");
  assert.equal(imported.status, "stored");
  assert.equal(unrelated.status, "stored");
  assert.notEqual(initial.entry.id, imported.entry.id);

  const targetPath = resolve(root, `${initial.entry.id}.json`);
  const readCaptured = deferred();
  const continueRead = deferred();
  const reader = openLibrary(root, {
    fs: {
      async readFile(path, encoding) {
        const captured = await readFile(path, encoding);
        if (resolve(path) === targetPath) {
          readCaptured.resolve();
          await continueRead.promise;
        }
        return captured;
      },
    },
  });

  const overlappingListPromise = reader.list();
  await readCaptured.promise;

  const replacement = await writer.put(newText, "saved", { replace: true });
  assert.equal(replacement.status, "stored");
  assert.equal(replacement.entry.id, initial.entry.id);
  assert.equal(replacement.entry.version, "2.0.0");
  assert.equal(replacement.entry.text, newText);
  continueRead.resolve();

  const overlappingList = await overlappingListPromise;
  assert.deepEqual(overlappingList.unreadable, []);
  assert.equal(overlappingList.entries.length, 3);
  assert.equal(
    new Set(overlappingList.entries.map((entry) => entry.id)).size,
    3,
  );
  const overlapById = new Map(
    overlappingList.entries.map((entry) => [entry.id, entry]),
  );
  assert.deepEqual(overlapById.get(initial.entry.id), {
    ...initial.entry,
  });
  assert.deepEqual(overlapById.get(imported.entry.id), imported.entry);
  assert.deepEqual(overlapById.get(unrelated.entry.id), unrelated.entry);
  for (const entry of overlappingList.entries) {
    assert.ok(
      [initial.entry.id, imported.entry.id, unrelated.entry.id].includes(
        entry.id,
      ),
    );
    assert.equal(typeof entry.origin, "string");
    assert.equal(typeof entry.version, "string");
    assert.equal(typeof entry.text, "string");
    const parsed = readBelt(
      entry.text,
      entry.origin === "saved" ? "local" : "portable",
    );
    assert.equal(parsed.ok, true);
    assert.equal(parsed.belt.name, entry.name);
    assert.equal(parsed.belt.version, entry.version);
  }
  assert.equal(
    (await readdir(root)).some((name) => name.startsWith(".belt-")),
    false,
  );

  for (const handle of [reader, writer]) {
    const snapshot = await readLibrarySearchSnapshot(handle);
    assert.deepEqual(snapshot.unreadable, []);
    assert.equal(snapshot.candidates.length, 3);
    assert.equal(
      new Set(snapshot.candidates.map((item) => item.entry.id)).size,
      3,
    );
    const byId = new Map(
      snapshot.candidates.map((candidate) => [candidate.entry.id, candidate]),
    );
    const saved = byId.get(initial.entry.id);
    assert.ok(saved);
    assert.equal(saved.source, "saved");
    assert.equal(saved.entry.name, targetName);
    assert.equal(saved.entry.version, "2.0.0");
    assert.deepEqual(taskNames(saved), ["audit replacement workflow"]);
    assert.equal(byId.get(imported.entry.id)?.source, "imported");
    assert.deepEqual(taskNames(byId.get(imported.entry.id)), [
      "review imported workflow",
    ]);
    assert.equal(byId.get(unrelated.entry.id)?.entry.name, "release-notes");

    const search = await searchBelts({
      needs: ["audit replacement workflow"],
      local: async () => snapshot.candidates,
      publicBelts: async () => [],
    });
    assert.equal(search.matches.length, 1);
    assert.equal(search.matches[0].candidate.entry.id, initial.entry.id);
    assert.equal(search.matches[0].candidate.entry.version, "2.0.0");
  }

  assert.deepEqual(
    (await readdir(root)).filter((name) => name.endsWith(".json")).sort(),
    [
      `${initial.entry.id}.json`,
      `${imported.entry.id}.json`,
      `${unrelated.entry.id}.json`,
    ].sort(),
  );
});
