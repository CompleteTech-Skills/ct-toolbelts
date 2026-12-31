import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rename, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const NAME = "conditional-contention-belt";
const ORIGIN = "saved";
const IMPORTED_ORIGIN = "imported";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function beltText({ description, task, origin = ORIGIN }) {
  return [
    "format_version: 1",
    `name: ${NAME}`,
    "version: 2.0.0",
    `description: ${JSON.stringify(description)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(task)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: synthetic-tools",
    ...(origin === IMPORTED_ORIGIN
      ? ["    package: npm:@example/synthetic-tools@1.0.0"]
      : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: ${FINGERPRINT}`,
    "",
  ].join("\n");
}

const readForLibrary = (text, origin) =>
  readBelt(text, origin === IMPORTED_ORIGIN ? "portable" : "local");

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(await realpath(tmpdir()), "library-conditional-race-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: readForLibrary,
  now: () => new Date("2026-12-30T12:00:00.000Z"),
  ...extra,
});

function pauseFirstRename() {
  const reached = deferred();
  const release = deferred();
  let renameCount = 0;
  return {
    reached: reached.promise,
    release: () => release.resolve(),
    fs: {
      async rename(oldPath, newPath) {
        renameCount += 1;
        if (renameCount === 1) {
          reached.resolve();
          await release.promise;
        }
        return rename(oldPath, newPath);
      },
    },
  };
}

async function assertObserved(reader, root, target, imported, expectedText) {
  const expectedBelt = readForLibrary(expectedText, ORIGIN).belt;
  const rawRecord = await readFile(join(root, `${target.id}.json`), "utf8");
  assert.deepEqual(JSON.parse(rawRecord), {
    format: 1,
    origin: ORIGIN,
    storedAt: target.storedAt,
    text: expectedText,
  });

  const current = await reader.get(target.id);
  assert.ok(current);
  assert.equal(current.id, target.id);
  assert.equal(current.origin, ORIGIN);
  assert.equal(current.name, NAME);
  assert.equal(current.version, expectedBelt.version);
  assert.equal(current.text, expectedText);

  const listing = await reader.list();
  assert.deepEqual(listing.unreadable, []);
  assert.equal(listing.entries.length, 2);
  assert.equal(
    listing.entries.find((entry) => entry.id === target.id)?.text,
    expectedText,
  );
  assert.deepEqual(
    listing.entries.find((entry) => entry.id === imported.id),
    imported,
  );

  const snapshot = await readLibrarySearchSnapshot(reader);
  assert.deepEqual(snapshot.unreadable, []);
  assert.equal(snapshot.candidates.length, 2);
  const candidate = snapshot.candidates.find(
    (item) => item.entry.id === target.id,
  );
  assert.ok(candidate);
  assert.equal(candidate.source, ORIGIN);
  assert.equal(candidate.entry.id, target.id);
  assert.equal(candidate.entry.name, NAME);
  assert.equal(candidate.entry.version, expectedBelt.version);
  assert.equal(candidate.entry.description, expectedBelt.description);
  assert.deepEqual(candidate.entry.tasks, {
    value: [
      {
        verb: "inspect",
        object: expectedBelt.tasks[0].slice("inspect ".length),
      },
    ],
    origin: "stated",
  });
}

for (const winnerName of ["editor-a", "editor-b"]) {
  test(`${winnerName} wins same-version conditional contention; loser retries from winner snapshot`, async (t) => {
    const root = await makeRoot(t);
    const initialText = beltText({
      description: "Original shared snapshot.",
      task: "inspect original contents",
    }).replace("version: 2.0.0", "version: 1.0.0");
    const texts = {
      "editor-a": beltText({
        description: "Editor A complete proposal.",
        task: "inspect editor a contents",
      }),
      "editor-b": beltText({
        description: "Editor B complete proposal.",
        task: "inspect editor b contents",
      }),
    };
    const seeder = openBeltLibrary(options(root));
    const seeded = await seeder.put(initialText, ORIGIN);
    const importedText = beltText({
      description: "Independent imported entry with same name.",
      task: "inspect imported contents",
      origin: IMPORTED_ORIGIN,
    });
    const importedResult = await seeder.put(importedText, IMPORTED_ORIGIN);
    assert.equal(seeded.status, "stored");
    assert.equal(importedResult.status, "stored");
    assert.equal(importedResult.entry.name, seeded.entry.name);
    assert.notEqual(importedResult.entry.id, seeded.entry.id);

    const barrier = pauseFirstRename();
    const loserName = winnerName === "editor-a" ? "editor-b" : "editor-a";
    const writers = {
      "editor-a": openBeltLibrary(
        options(root, winnerName === "editor-a" ? { fs: barrier.fs } : {}),
      ),
      "editor-b": openBeltLibrary(
        options(root, winnerName === "editor-b" ? { fs: barrier.fs } : {}),
      ),
    };
    const winnerPromise = writers[winnerName].replaceIfUnchanged(
      seeded.entry.id,
      initialText,
      texts[winnerName],
      ORIGIN,
    );
    await barrier.reached;
    const loserPromise = writers[loserName].replaceIfUnchanged(
      seeded.entry.id,
      initialText,
      texts[loserName],
      ORIGIN,
    );

    const thirdReader = openBeltLibrary(options(root));
    await assertObserved(
      thirdReader,
      root,
      seeded.entry,
      importedResult.entry,
      initialText,
    );
    barrier.release();

    const winner = await winnerPromise;
    assert.equal(winner.status, "stored");
    assert.equal(winner.entry.id, seeded.entry.id);
    assert.equal(winner.entry.origin, ORIGIN);
    assert.equal(winner.entry.name, NAME);
    assert.equal(winner.entry.version, "2.0.0");
    assert.equal(winner.entry.text, texts[winnerName]);
    await assertObserved(
      thirdReader,
      root,
      winner.entry,
      importedResult.entry,
      texts[winnerName],
    );

    const losingAttempt = await loserPromise;
    assert.deepEqual(losingAttempt, { status: "changed" });
    await assertObserved(
      thirdReader,
      root,
      winner.entry,
      importedResult.entry,
      texts[winnerName],
    );

    const retry = await writers[loserName].replaceIfUnchanged(
      winner.entry.id,
      winner.entry.text,
      texts[loserName],
      ORIGIN,
    );
    assert.equal(retry.status, "stored");
    assert.equal(retry.entry.id, seeded.entry.id);
    assert.equal(retry.entry.origin, ORIGIN);
    assert.equal(retry.entry.name, NAME);
    assert.equal(retry.entry.version, "2.0.0");
    assert.equal(retry.entry.text, texts[loserName]);
    await assertObserved(
      thirdReader,
      root,
      retry.entry,
      importedResult.entry,
      texts[loserName],
    );
  });
}
