import assert from "node:assert/strict";
import {
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { createLibraryCopyRevisionReturn } from "../packages/core/src/library-copy-revision-return.ts";

function belt(version = "1.0.0", description = "Original text") {
  return [
    "format_version: 1",
    "name: return-sample",
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "items:",
    "  - kind: skill",
    "    name: sample-skill",
    "    repo: github.com/example-org/sample-skills",
    "    path: skills/sample-skill",
    `    commit: ${"a".repeat(40)}`,
    "",
  ].join("\n");
}

async function fixture(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "copy-revision-return-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const openReader = () =>
    openBeltLibrary({
      root,
      read: (text, origin) =>
        readBelt(text, origin === "saved" ? "local" : "portable"),
      now: () => new Date("2026-12-30T12:00:00.000Z"),
    });
  return { root, first: openReader(), second: openReader() };
}

for (const origin of ["saved", "imported"]) {
  test(`${origin} selection retains identity through alternative, restoration, revision, and unreadable record`, async (t) => {
    const { root, first, second } = await fixture(t);
    const original = await first.put(belt(), origin);
    const otherOrigin = origin === "saved" ? "imported" : "saved";
    const alternative = await second.put(belt(), otherOrigin);
    assert.equal(original.status, "stored");
    assert.equal(alternative.status, "stored");
    const tracker = createLibraryCopyRevisionReturn(original.entry, first);
    const selectedPath = join(root, `${original.entry.id}.json`);
    const alternativePath = join(root, `${alternative.entry.id}.json`);

    await rm(selectedPath);
    const beforeReview = await Promise.all([
      readFile(alternativePath, "utf8"),
      readdir(root),
    ]);
    const missing = await tracker.observe();
    assert.equal(missing.selection.status, "alternative");
    assert.equal(missing.selection.alternative.id, alternative.entry.id);
    assert.equal(missing.comparison.status, "exact-match");
    assert.equal(missing.comparison.saved.status, "present");
    assert.equal(missing.comparison.imported.status, "present");
    assert.equal(tracker.selected.id, original.entry.id);
    assert.equal(tracker.selected.origin, origin);
    assert.deepEqual(await readFile(alternativePath, "utf8"), beforeReview[0]);
    assert.deepEqual(await readdir(root), beforeReview[1]);

    const returned = await second.put(belt(), origin);
    assert.equal(returned.status, "stored");
    const restored = await tracker.observe();
    assert.equal(restored.selection.status, "unchanged");
    assert.equal(restored.selection.entry.id, original.entry.id);

    const revised = await second.replaceIfUnchanged(
      original.entry.id,
      belt(),
      belt("1.0.0", "Revised at the same version"),
      origin,
    );
    assert.equal(revised.status, "stored");
    const revision = await tracker.observe();
    assert.equal(revision.selection.status, "revised");
    assert.deepEqual(revision.selection.differences, {
      text: true,
      version: false,
      origin: false,
    });

    await writeFile(selectedPath, "not valid JSON");
    const unreadable = await tracker.observe();
    assert.equal(unreadable.selection.status, "incomplete");
    assert.equal(unreadable.selection.reason, "unreadable-records");
    assert.equal(unreadable.comparison.status, "incomplete");
    assert.equal(unreadable.comparison[origin].status, "unreadable");
    assert.equal(unreadable.comparison[otherOrigin].status, "present");
    assert.equal(tracker.selected.id, original.entry.id);
    assert.equal(tracker.selected.origin, origin);
  });
}
