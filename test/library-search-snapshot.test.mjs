import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

async function createTempRoot(t) {
  const dir = await realpath(await mkdtemp(join(tmpdir(), "lib-snapshot-")));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeOpenLibrary(
  root,
  now = () => new Date("2026-06-01T12:00:00.000Z"),
) {
  return openBeltLibrary({ root, read: readForLibrary, now });
}

function yamlBelt({
  name,
  version = "1.0.0",
  description,
  tasks,
  category,
  localToolOnly = false,
  eol = "\n",
}) {
  const lines = ["format_version: 1", `name: ${name}`, `version: ${version}`];
  if (description !== undefined) {
    lines.push(`description: ${JSON.stringify(description)}`);
  }
  if (category !== undefined) {
    lines.push(`category: ${category}`);
  }
  if (tasks !== undefined) {
    lines.push("tasks:");
    for (const task of tasks) {
      lines.push(`  - ${JSON.stringify(task)}`);
    }
  }
  lines.push("items:");
  if (localToolOnly) {
    lines.push(
      "  - kind: tool",
      "    server: local-tools",
      "    tools:",
      "      - name: run_check",
      `        fingerprint: ${FINGERPRINT}`,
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
  return `${lines.join(eol)}${eol}`;
}

test("two handles share saved and imported belts, find both by task, and reflect updates on reread", async (t) => {
  const root = await createTempRoot(t);
  const writer = makeOpenLibrary(root);
  const reader = makeOpenLibrary(root);

  const savedText = yamlBelt({
    name: "local-check",
    version: "1.0.0",
    description: "Run local checks",
    category: "testing-and-quality",
    tasks: ["check a website", "Review pull requests"],
    localToolOnly: true,
    eol: "\r\n",
  });
  const importedText = yamlBelt({
    name: "portable-check",
    version: "2.3.1",
    description: "Portable website checker",
    category: "testing-and-quality",
    tasks: ["check a website"],
  });

  const savedResult = await writer.put(savedText, "saved");
  const importedResult = await writer.put(importedText, "imported");
  assert.equal(savedResult.status, "stored");
  assert.equal(importedResult.status, "stored");

  const filesBefore = (await readdir(root)).sort();
  const snapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 2);

  // Reading the snapshot does not modify the library directory.
  assert.deepEqual((await readdir(root)).sort(), filesBefore);

  const search = await searchBelts({
    needs: ["check a website"],
    local: async () => snapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(search.next, "offer-belt");
  assert.equal(search.publicUnavailable, false);
  assert.deepEqual(
    search.matches.map((m) => [
      m.candidate.source,
      m.candidate.entry.id,
      m.candidate.entry.name,
      m.candidate.entry.version,
    ]),
    [
      ["saved", savedResult.entry.id, "local-check", "1.0.0"],
      ["imported", importedResult.entry.id, "portable-check", "2.3.1"],
    ],
  );

  for (const match of search.matches) {
    assert.equal(match.candidate.entry.private, true);
    assert.equal(match.candidate.entry.mayBeSaved, false);
    assert.deepEqual(match.candidate.entry.kind, {
      value: "belt",
      origin: "stated",
    });
    assert.deepEqual(match.candidate.entry.sources, {
      value: [match.candidate.source],
      origin: "stated",
    });
    assert.deepEqual(match.candidate.entry.category, {
      value: "testing-and-quality",
      origin: "stated",
    });
  }

  assert.deepEqual(search.matches[0].candidate.entry.tasks, {
    value: [
      { verb: "check", object: "a website" },
      { verb: "review", object: "pull requests" },
    ],
    origin: "stated",
  });

  // Update the saved belt through the first handle and reread through the second.
  const updatedText = yamlBelt({
    name: "local-check",
    version: "1.1.0",
    description: "Run local checks and audits",
    category: "security",
    tasks: ["audit dependencies"],
    localToolOnly: true,
  });
  const replaced = await writer.replaceIfUnchanged(
    savedResult.entry.id,
    savedText,
    updatedText,
    "saved",
  );
  assert.equal(replaced.status, "stored");

  const updatedSnapshot = await readLibrarySearchSnapshot(reader);
  const updatedSearch = await searchBelts({
    needs: ["audit dependencies"],
    local: async () => updatedSnapshot.candidates,
    publicBelts: async () => [],
  });
  assert.equal(updatedSearch.next, "offer-belt");
  assert.equal(updatedSearch.matches.length, 1);
  assert.equal(
    updatedSearch.matches[0].candidate.entry.id,
    savedResult.entry.id,
  );
  assert.equal(updatedSearch.matches[0].candidate.entry.version, "1.1.0");
  assert.deepEqual(updatedSearch.matches[0].candidate.entry.category, {
    value: "security",
    origin: "stated",
  });
  assert.deepEqual(updatedSearch.matches[0].candidate.entry.tasks, {
    value: [{ verb: "audit", object: "dependencies" }],
    origin: "stated",
  });
});

test("reports unreadable library files and invalid records without dropping valid neighbors", async (t) => {
  const root = await createTempRoot(t);
  const lib = makeOpenLibrary(root);
  const valid = await lib.put(
    yamlBelt({
      name: "valid-neighbor",
      version: "1.0.0",
      tasks: ["format code"],
    }),
    "saved",
  );
  assert.equal(valid.status, "stored");
  const badFile = `${"0".repeat(64)}.json`;
  await writeFile(join(root, badFile), "{not json");

  const fromDisk = await readLibrarySearchSnapshot(lib);
  assert.equal(fromDisk.candidates.length, 1);
  assert.equal(fromDisk.candidates[0].entry.id, valid.entry.id);
  assert.deepEqual(fromDisk.unreadable, [{ kind: "library", name: badFile }]);

  // Also test record-level failures reported by a library handle.
  const localOnlyText = yamlBelt({
    name: "not-portable",
    version: "1.0.0",
    tasks: ["build app"],
    localToolOnly: true,
  });
  const stub = {
    async list() {
      return {
        unreadable: ["corrupt.json"],
        entries: [
          valid.entry,
          {
            id: "1".repeat(64),
            origin: "imported",
            storedAt: "2026-06-01T12:00:00.000Z",
            name: "not-portable",
            version: "1.0.0",
            text: localOnlyText,
          },
          {
            id: "2".repeat(64),
            origin: "saved",
            storedAt: "2026-06-01T12:00:00.000Z",
            name: "wrong-name",
            version: "1.0.0",
            text: valid.entry.text,
          },
          {
            id: "3".repeat(64),
            origin: "saved",
            storedAt: "2026-06-01T12:00:00.000Z",
            name: "valid-neighbor",
            version: "9.9.9",
            text: valid.entry.text,
          },
          {
            id: "4".repeat(64),
            origin: "public",
            storedAt: "2026-06-01T12:00:00.000Z",
            name: "bad-origin",
            version: "1.0.0",
            text: valid.entry.text,
          },
          {
            id: "5".repeat(64),
            origin: "saved",
            storedAt: "2026-06-01T12:00:00.000Z",
            name: "unparseable",
            version: "1.0.0",
            text: ":::not a belt:::",
          },
        ],
      };
    },
  };

  const fromStub = await readLibrarySearchSnapshot(stub);
  assert.equal(fromStub.candidates.length, 1);
  assert.equal(fromStub.candidates[0].entry.id, valid.entry.id);
  assert.equal(fromStub.unreadable.length, 6);
  assert.deepEqual(fromStub.unreadable[0], {
    kind: "library",
    name: "corrupt.json",
  });
  assert.deepEqual(
    fromStub.unreadable.slice(1).map((u) => [u.kind, u.id]),
    [
      ["record", "1".repeat(64)],
      ["record", "2".repeat(64)],
      ["record", "3".repeat(64)],
      ["record", "4".repeat(64)],
      ["record", "5".repeat(64)],
    ],
  );
  assert.ok(
    Array.isArray(fromStub.unreadable[1].problems) &&
      fromStub.unreadable[1].problems.length > 0,
  );
  assert.ok(
    Array.isArray(fromStub.unreadable[5].problems) &&
      fromStub.unreadable[5].problems.length > 0,
  );
});

test("carries only representable stated tasks and known categories, and handles empty libraries", async (t) => {
  const emptyRoot = join(await createTempRoot(t), "does-not-exist");
  const emptyLib = makeOpenLibrary(emptyRoot);
  assert.deepEqual(await readLibrarySearchSnapshot(emptyLib), {
    candidates: [],
    unreadable: [],
  });

  const root = await createTempRoot(t);
  const lib = makeOpenLibrary(root);
  const mixedTasks = await lib.put(
    yamlBelt({
      name: "mixed-tasks",
      version: "0.2.0",
      description: "   ",
      category: "custom-category",
      tasks: ["singleword", "123 invalid", "build a static site"],
    }),
    "saved",
  );
  const noRepTasks = await lib.put(
    yamlBelt({
      name: "no-rep-tasks",
      version: "0.3.0",
      category: "documents-and-files",
      tasks: ["singleword", "ci-check run"],
    }),
    "imported",
  );
  assert.equal(mixedTasks.status, "stored");
  assert.equal(noRepTasks.status, "stored");

  const snapshot = await readLibrarySearchSnapshot(lib);
  assert.deepEqual(snapshot.unreadable, []);
  const byName = new Map(snapshot.candidates.map((c) => [c.entry.name, c]));

  const mixed = byName.get("mixed-tasks");
  assert.ok(mixed);
  assert.equal("description" in mixed.entry, false);
  assert.equal("category" in mixed.entry, false);
  assert.deepEqual(mixed.entry.tasks, {
    value: [{ verb: "build", object: "a static site" }],
    origin: "stated",
  });

  const none = byName.get("no-rep-tasks");
  assert.ok(none);
  assert.equal("tasks" in none.entry, false);
  assert.deepEqual(none.entry.category, {
    value: "documents-and-files",
    origin: "stated",
  });
});
