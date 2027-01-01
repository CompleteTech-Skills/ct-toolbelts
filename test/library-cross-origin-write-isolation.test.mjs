import assert from "node:assert/strict";
import { mkdtemp, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const NAME = "cross-origin-write-isolation";
const COMMIT = "0123456789abcdef0123456789abcdef01234567";

function beltText({ version, description, task }) {
  return `${[
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: skill",
    "    name: synthetic-inspector",
    "    repo: github.com/example-org/synthetic-skills",
    "    path: skills/synthetic-inspector",
    `    commit: ${COMMIT}`,
  ].join("\n")}\n`;
}

const readForLibrary = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function failFirstPublication(id) {
  const reached = deferred();
  const release = deferred();
  let failed = false;
  return {
    reached: reached.promise,
    release: () => release.resolve(),
    fs: {
      async rename(source, target) {
        if (basename(target) === `${id}.json` && !failed) {
          failed = true;
          reached.resolve();
          await release.promise;
          throw new Error("synthetic conditional publication failure");
        }
        return rename(source, target);
      },
    },
  };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-cross-origin-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function open(root, fs) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
    ...(fs ? { fs } : {}),
  });
}

async function assertOriginEntries(reader, expectedByOrigin) {
  const listing = await reader.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, 2);

  for (const origin of ["saved", "imported"]) {
    const expected = expectedByOrigin[origin];
    const entry = await reader.get(expected.id);
    assert.deepEqual(entry, expected);
    const listed = listing.entries.find(
      (candidate) => candidate.id === expected.id,
    );
    assert.ok(listed);
    assert.equal(listed.origin, origin);
    assert.equal(listed.text, expected.text);
    assert.equal(listed.version, expected.version);
  }

  const snapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 2);
  for (const origin of ["saved", "imported"]) {
    const expected = expectedByOrigin[origin];
    const candidate = snapshot.candidates.find(
      (item) => item.entry.id === expected.id,
    );
    assert.ok(candidate);
    assert.equal(candidate.source, origin);
    assert.equal(candidate.entry.version, expected.version);
    assert.equal(
      candidate.entry.description,
      readForLibrary(expected.text, origin).belt.description,
    );
  }
}

for (const failingOrigin of ["saved", "imported"]) {
  for (const identicalStartingTexts of [false, true]) {
    test(`failed ${failingOrigin} publication leaves ${identicalStartingTexts ? "identical" : "distinct"} cross-origin state isolated`, async (t) => {
      const root = await makeRoot(t);
      const otherOrigin = failingOrigin === "saved" ? "imported" : "saved";
      const original = {
        saved: beltText({
          version: "1.0.0",
          description: "Original saved text.",
          task: "inspect saved origin",
        }),
        imported: beltText({
          version: "1.0.0",
          description: "Original imported text.",
        }),
      };
      if (identicalStartingTexts)
        original[otherOrigin] = original[failingOrigin];

      const replacement = {
        saved: beltText({
          version: "2.0.0",
          description: "Replacement saved text.",
          task: "inspect revised saved origin",
        }),
        imported: beltText({
          version: "2.0.0",
          description: "Replacement imported text.",
          task: "inspect revised imported origin",
        }),
      };
      for (const origin of ["saved", "imported"]) {
        assert.equal(readForLibrary(original[origin], origin).ok, true);
        assert.equal(readForLibrary(replacement[origin], origin).ok, true);
      }

      const seeder = open(root);
      const initial = {};
      for (const origin of ["saved", "imported"]) {
        const result = await seeder.put(original[origin], origin);
        assert.equal(result.status, "stored");
        initial[origin] = result.entry;
      }
      assert.equal(initial.saved.name, initial.imported.name);
      assert.notEqual(initial.saved.id, initial.imported.id);
      assert.equal(initial.saved.version, "1.0.0");
      assert.equal(initial.imported.version, "1.0.0");

      const barrier = failFirstPublication(initial[failingOrigin].id);
      const failingWriter = open(root, barrier.fs);
      const otherWriter = open(root);
      const failedAttempt = failingWriter.replaceIfUnchanged(
        initial[failingOrigin].id,
        original[failingOrigin],
        replacement[failingOrigin],
        failingOrigin,
      );
      await barrier.reached;

      const otherResult = await otherWriter.replaceIfUnchanged(
        initial[otherOrigin].id,
        original[otherOrigin],
        replacement[otherOrigin],
        otherOrigin,
      );
      assert.equal(otherResult.status, "stored");
      assert.equal(otherResult.entry.origin, otherOrigin);
      assert.equal(otherResult.entry.text, replacement[otherOrigin]);
      assert.equal(otherResult.entry.version, "2.0.0");
      barrier.release();
      await assert.rejects(
        failedAttempt,
        /synthetic conditional publication failure/,
      );

      const current = {
        [failingOrigin]: initial[failingOrigin],
        [otherOrigin]: otherResult.entry,
      };
      const thirdReader = open(root);
      await assertOriginEntries(thirdReader, current);

      const failedOriginRetry = await open(root).replaceIfUnchanged(
        initial[failingOrigin].id,
        original[failingOrigin],
        replacement[failingOrigin],
        failingOrigin,
      );
      assert.equal(failedOriginRetry.status, "stored");
      assert.equal(failedOriginRetry.entry.origin, failingOrigin);
      assert.equal(failedOriginRetry.entry.text, replacement[failingOrigin]);
      assert.equal(failedOriginRetry.entry.version, "2.0.0");

      const staleOtherRetry = await open(root).replaceIfUnchanged(
        initial[otherOrigin].id,
        original[otherOrigin],
        beltText({
          version: "3.0.0",
          description: "Stale cross-origin retry must not publish.",
          task: "inspect stale retry",
        }),
        otherOrigin,
      );
      assert.deepEqual(staleOtherRetry, { status: "changed" });

      current[failingOrigin] = failedOriginRetry.entry;
      await assertOriginEntries(thirdReader, current);
      await assertOriginEntries(open(root), current);
    });
  }
}
