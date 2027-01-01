import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";

const NAME = "dual-copy-format-recovery";
const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const FIXED_TIME = "2026-12-31T10:00:00.000Z";

function document(commit = COMMIT_A) {
  return {
    format_version: 1,
    name: NAME,
    version: "1.4.0",
    description: "Review release changes",
    license: "CC-BY-4.0",
    category: "testing-and-quality",
    tasks: ["review release changes"],
    items: [
      {
        kind: "skill",
        name: "release-review",
        repo: "github.com/example-org/sample-skills",
        path: "skills/release-review",
        commit,
      },
    ],
  };
}

function yamlBelt(commit = COMMIT_A, { comment = "", indent = 2 } = {}) {
  const pad = " ".repeat(indent);
  const prefix = comment ? `# ${comment}\n` : "";
  return `${prefix}format_version: 1\nname: ${NAME}\nversion: 1.4.0\ndescription: Review release changes\nlicense: CC-BY-4.0\ncategory: testing-and-quality\ntasks:\n${pad}- review release changes\nitems:\n${pad}- kind: skill\n${pad}  name: release-review\n${pad}  repo: github.com/example-org/sample-skills\n${pad}  path: skills/release-review\n${pad}  commit: ${commit}\n`;
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function openHandle(root, extra = {}) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date(FIXED_TIME),
    ...extra,
  });
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function assertPair(library, expectedSaved, expectedImported) {
  const detailed = await library.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
  assert.equal(detailed.entries.length, 2);
  const byOrigin = new Map(
    detailed.entries.map((entry) => [entry.origin, entry]),
  );
  for (const [origin, expected] of [
    ["saved", expectedSaved],
    ["imported", expectedImported],
  ]) {
    const summary = byOrigin.get(origin);
    assert.ok(summary);
    assert.equal(summary.id, expected.id);
    assert.equal(summary.name, NAME);
    assert.equal(summary.version, "1.4.0");
    assert.equal("text" in summary, false);
    assert.deepEqual(await library.get(expected.id), expected);
  }
}

test("recovers same-name copies without confusing formatting and pin changes", async (t) => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "belt-dual-copy-")));
  t.after(() => rm(root, { recursive: true, force: true }));

  const savedText = JSON.stringify(document(), null, 2) + "\n";
  const importedText = yamlBelt(COMMIT_A, { comment: "portable copy" });
  assert.deepEqual(readForLibrary(savedText, "saved").belt, document());
  assert.deepEqual(readForLibrary(importedText, "imported").belt, document());

  const initialWriter = openHandle(root);
  const savedResult = await initialWriter.put(savedText, "saved");
  const importedResult = await initialWriter.put(importedText, "imported");
  assert.equal(savedResult.status, "stored");
  assert.equal(importedResult.status, "stored");
  const saved = savedResult.entry;
  const imported = importedResult.entry;
  assert.notEqual(saved.id, imported.id);

  const reader = openHandle(root);
  await assertPair(reader, saved, imported);
  const initialComparison = await compareLibraryOriginCopies(reader, NAME);
  assert.equal(initialComparison.status, "formatting-only");
  assert.equal(initialComparison.sameVersion, true);
  assert.equal(initialComparison.formattingOnly, true);
  assert.deepEqual(initialComparison.differences, []);

  const replacementText = yamlBelt(COMMIT_B, {
    comment: "new pinned revision",
  });
  const atRename = deferred();
  const releaseRename = deferred();
  const interruptedWriter = openHandle(root, {
    fs: {
      async rename(...args) {
        atRename.resolve();
        await releaseRename.promise;
        throw new Error("injected replacement interruption");
      },
    },
  });
  const interrupted = interruptedWriter.replaceIfUnchanged(
    imported.id,
    imported.text,
    replacementText,
    "imported",
  );
  await atRename.promise;

  // The second handle must see the complete prior version while publication is held.
  await assertPair(reader, saved, imported);
  const duringReplacement = await compareLibraryOriginCopies(reader, NAME);
  assert.equal(duringReplacement.status, "formatting-only");
  releaseRename.resolve();
  await assert.rejects(interrupted, /injected replacement interruption/);

  await assertPair(reader, saved, imported);
  const afterFailure = await compareLibraryOriginCopies(reader, NAME);
  assert.equal(afterFailure.status, "formatting-only");
  assert.equal(afterFailure.imported.text, importedText);

  const retryWriter = openHandle(root);
  const retried = await retryWriter.replaceIfUnchanged(
    imported.id,
    imported.text,
    replacementText,
    "imported",
  );
  assert.equal(retried.status, "stored");
  assert.equal(retried.entry.id, imported.id);
  assert.equal(retried.entry.origin, "imported");
  assert.equal(retried.entry.version, imported.version);
  assert.equal(retried.entry.text, replacementText);

  const changedImported = retried.entry;
  await assertPair(reader, saved, changedImported);
  const pinComparison = await compareLibraryOriginCopies(reader, NAME);
  assert.equal(pinComparison.status, "different");
  assert.equal(pinComparison.sameVersion, true);
  assert.equal(pinComparison.formattingOnly, false);
  assert.deepEqual(
    pinComparison.differences.map(({ field, kind }) => ({ field, kind })),
    [
      {
        field:
          'items[["skill","github.com/example-org/sample-skills","skills/release-review"]].commit',
        kind: "version-pin-changed",
      },
    ],
  );
  assert.equal(pinComparison.saved.origin, "saved");
  assert.equal(pinComparison.imported.origin, "imported");

  // Restore equivalent contents in a distinct YAML layout; only presentation differs.
  const restoredText = yamlBelt(COMMIT_A, {
    comment: "restored with another layout",
    indent: 4,
  });
  const restored = await retryWriter.replaceIfUnchanged(
    changedImported.id,
    changedImported.text,
    restoredText,
    changedImported.origin,
  );
  assert.equal(restored.status, "stored");
  await assertPair(reader, saved, restored.entry);
  const restoredComparison = await compareLibraryOriginCopies(reader, NAME);
  assert.equal(restoredComparison.status, "formatting-only");
  assert.equal(restoredComparison.sameVersion, true);
  assert.equal(restoredComparison.formattingOnly, true);
  assert.deepEqual(restoredComparison.differences, []);
  assert.equal(restoredComparison.saved.text, savedText);
  assert.equal(restoredComparison.imported.text, restoredText);

  const names = await readdir(root);
  assert.deepEqual(
    names.filter((name) => name.endsWith(".tmp")),
    [],
  );
});
