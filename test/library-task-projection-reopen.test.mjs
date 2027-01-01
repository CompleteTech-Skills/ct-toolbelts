import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const SHARED_NAME = "task-projection-check";

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeBelt(tasks, { version = "1.0.0", eol = "\n" } = {}) {
  return [
    "format_version: 1",
    `name: ${SHARED_NAME}`,
    `version: ${version}`,
    'description: "Task projection fixture"',
    "category: testing-and-quality",
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${COMMIT}`,
    "",
  ].join(eol);
}

async function openTemporaryLibrary(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "task-projection-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const open = () =>
    openBeltLibrary({
      root,
      read: readForLibrary,
      now: () => new Date("2026-06-01T12:00:00.000Z"),
    });
  return { root, open };
}

test("copy comparison keeps source task differences while reopened search snapshots project per copy", async (t) => {
  const { open } = await openTemporaryLibrary(t);
  const writer = open();
  const reader = open();
  const savedTasks = [
    "Review   pull requests",
    "build release notes",
    "C++ build artifacts",
  ];
  const importedTasks = [
    "review pull requests",
    "Build release notes",
    "C++ build artifacts",
  ];
  const savedText = makeBelt(savedTasks, { eol: "\r\n" });
  const importedText = makeBelt(importedTasks);

  const saved = await writer.put(savedText, "saved");
  const imported = await writer.put(importedText, "imported");
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");
  assert.notEqual(saved.entry.id, imported.entry.id);

  const comparison = await compareLibraryOriginCopies(reader, SHARED_NAME);
  assert.equal(comparison.status, "different");
  assert.equal(comparison.sameVersion, true);
  assert.equal(comparison.saved.status, "present");
  assert.equal(comparison.imported.status, "present");
  assert.equal(comparison.saved.text, savedText);
  assert.equal(comparison.imported.text, importedText);
  assert.ok(
    comparison.differences.some((difference) => difference.field === "tasks"),
  );

  const snapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 2);
  const byOrigin = new Map(
    snapshot.candidates.map((candidate) => [candidate.source, candidate]),
  );
  assert.deepEqual(byOrigin.get("saved").entry.tasks, {
    value: [
      { verb: "review", object: "pull requests" },
      { verb: "build", object: "release notes" },
    ],
    origin: "stated",
  });
  assert.deepEqual(byOrigin.get("imported").entry.tasks, {
    value: [
      { verb: "review", object: "pull requests" },
      { verb: "build", object: "release notes" },
    ],
    origin: "stated",
  });
  assert.equal(byOrigin.get("saved").entry.id, saved.entry.id);
  assert.equal(byOrigin.get("imported").entry.id, imported.entry.id);

  const correctedTasks = [
    "review pull requests",
    "build release notes",
    "compile C++ build artifacts",
  ];
  const correctedText = makeBelt(correctedTasks);
  const replaced = await writer.replaceIfUnchanged(
    saved.entry.id,
    savedText,
    correctedText,
    "saved",
  );
  assert.equal(replaced.status, "stored");

  const reopenedWriter = open();
  const reopenedReader = open();
  const [savedAgain, importedAgain] = await Promise.all([
    reopenedWriter.get(saved.entry.id),
    reopenedWriter.get(imported.entry.id),
  ]);
  assert.equal(savedAgain.text, correctedText);
  assert.equal(importedAgain.text, importedText);
  assert.equal(savedAgain.id, saved.entry.id);
  assert.equal(importedAgain.id, imported.entry.id);
  assert.equal(savedAgain.origin, "saved");
  assert.equal(importedAgain.origin, "imported");

  const reopenedComparison = await compareLibraryOriginCopies(
    reopenedReader,
    SHARED_NAME,
  );
  assert.equal(reopenedComparison.status, "different");
  assert.equal(reopenedComparison.saved.text, correctedText);
  assert.equal(reopenedComparison.imported.text, importedText);
  assert.ok(
    reopenedComparison.differences.some(
      (difference) => difference.field === "tasks",
    ),
  );

  const reopenedSnapshot = await readLibrarySearchSnapshot(reopenedReader);
  assert.deepEqual(reopenedSnapshot.unreadable, []);
  const reopenedByOrigin = new Map(
    reopenedSnapshot.candidates.map((candidate) => [
      candidate.source,
      candidate,
    ]),
  );
  assert.equal(reopenedByOrigin.get("saved").entry.id, saved.entry.id);
  assert.equal(reopenedByOrigin.get("imported").entry.id, imported.entry.id);
  assert.deepEqual(reopenedByOrigin.get("saved").entry.tasks, {
    value: [
      { verb: "review", object: "pull requests" },
      { verb: "build", object: "release notes" },
      { verb: "compile", object: "C++ build artifacts" },
    ],
    origin: "stated",
  });
  assert.deepEqual(reopenedByOrigin.get("imported").entry.tasks, {
    value: [
      { verb: "review", object: "pull requests" },
      { verb: "build", object: "release notes" },
    ],
    origin: "stated",
  });
  for (const candidate of reopenedSnapshot.candidates) {
    assert.deepEqual(candidate.entry.category, {
      value: "testing-and-quality",
      origin: "stated",
    });
    assert.equal(candidate.entry.description, "Task projection fixture");
    assert.deepEqual(candidate.entry.sources, {
      value: [candidate.source],
      origin: "stated",
    });
  }
});
