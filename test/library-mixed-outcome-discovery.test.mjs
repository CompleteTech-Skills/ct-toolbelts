import assert from "node:assert/strict";
import { link, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function beltYaml({ name, origin, version, detail, fingerprintChar }) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(detail)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`check ${detail}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: synthetic-server",
    ...(origin === "imported"
      ? ["    package: npm:@example/synthetic-server@1.0.0"]
      : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: sha256:${fingerprintChar.repeat(64)}`,
  ];
  return `${lines.join("\n")}\n`;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function makeRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-mixed-outcome-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function createClock(startIso) {
  let ms = Date.parse(startIso);
  return () => {
    const value = new Date(ms);
    ms += 1000;
    return value;
  };
}

function options(root, now, extra = {}) {
  return {
    root,
    read: readByOrigin,
    now,
    ...extra,
  };
}

function sortEntries(entries) {
  return [...entries].sort((a, b) =>
    a.name < b.name
      ? -1
      : a.name > b.name
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
}

async function assertPublishedView(root, expectedEntries) {
  const expected = sortEntries(expectedEntries);
  const reader = openBeltLibrary(
    options(root, () => new Date("2026-12-30T13:00:00.000Z")),
  );

  const listed = await reader.list();
  assert.deepEqual(listed.unreadable, []);
  assert.deepEqual(listed.entries, expected);

  const detailed = await reader.listDetailed();
  assert.deepEqual(detailed.unreadable, []);
  assert.deepEqual(detailed.rejected, []);
  assert.deepEqual(
    detailed.entries,
    expected.map(({ text: _text, ...summary }) => summary),
  );

  for (const entry of expected) {
    const loaded = await reader.get(entry.id);
    assert.deepEqual(loaded, entry);
    assert.equal(loaded.name, entry.name);
    assert.equal(loaded.origin, entry.origin);
    assert.equal(loaded.version, entry.version);
    assert.equal(loaded.text, entry.text);
  }
}

async function assertEntriesMatch(root, expectedEntries) {
  await assertPublishedView(root, expectedEntries);
  const files = (await readdir(root)).sort();
  assert.deepEqual(
    files,
    expectedEntries.map((entry) => `${entry.id}.json`).sort(),
  );
}

const scenarios = [
  {
    label: "distinct names",
    savedName: "new-saved-belt",
    importedName: "replaced-import-belt",
    untouchedName: "untouched-saved-belt",
  },
  {
    label: "identical names across origins",
    savedName: "shared-name-belt",
    importedName: "shared-name-belt",
    untouchedName: "untouched-saved-belt",
  },
];

const completionOrders = ["new-saved-first", "failed-import-first"];

for (const scenario of scenarios) {
  for (const order of completionOrders) {
    test(`mixed write outcomes (${scenario.label}, ${order})`, async (t) => {
      const root = await makeRoot(t);
      const clock = createClock("2026-12-30T12:00:00.000Z");

      const untouchedText = beltYaml({
        name: scenario.untouchedName,
        origin: "saved",
        version: "1.0.0",
        detail: "untouched existing saved belt",
        fingerprintChar: "1",
      });
      const importedV1Text = beltYaml({
        name: scenario.importedName,
        origin: "imported",
        version: "1.0.0",
        detail: "original published imported belt",
        fingerprintChar: "2",
      });
      const importedV2Text = beltYaml({
        name: scenario.importedName,
        origin: "imported",
        version: "2.0.0",
        detail: "replacement imported belt payload",
        fingerprintChar: "3",
      });
      const newSavedText = beltYaml({
        name: scenario.savedName,
        origin: "saved",
        version: "1.0.0",
        detail: "new saved belt published during mixed cycle",
        fingerprintChar: "4",
      });

      const seeder = openBeltLibrary(options(root, clock));
      const untouchedPut = await seeder.put(untouchedText, "saved");
      const importedV1Put = await seeder.put(importedV1Text, "imported");
      assert.equal(untouchedPut.status, "stored");
      assert.equal(importedV1Put.status, "stored");

      const untouchedEntry = untouchedPut.entry;
      const importedV1Entry = importedV1Put.entry;

      const savedAtBarrier = deferred();
      const releaseSaved = deferred();
      const importAtBarrier = deferred();
      const releaseImport = deferred();

      const savedWriter = openBeltLibrary(
        options(root, clock, {
          fs: {
            async link(existingPath, newPath) {
              savedAtBarrier.resolve();
              await releaseSaved.promise;
              return link(existingPath, newPath);
            },
          },
        }),
      );

      const importWriter = openBeltLibrary(
        options(root, clock, {
          fs: {
            async rename() {
              importAtBarrier.resolve();
              await releaseImport.promise;
              throw new Error("injected pre-publication rename failure");
            },
          },
        }),
      );

      const savedWrite = savedWriter.put(newSavedText, "saved");
      const importWrite = importWriter
        .replaceIfUnchanged(
          importedV1Entry.id,
          importedV1Text,
          importedV2Text,
          "imported",
        )
        .then(
          (value) => ({ ok: true, value }),
          (error) => ({ ok: false, error }),
        );

      let savedResult;
      let importOutcome;
      try {
        await Promise.all([savedAtBarrier.promise, importAtBarrier.promise]);

        // Discovery during the cycle while both staged writes are paused sees
        // only the last published entries and ignores temporary files.
        await assertPublishedView(root, [untouchedEntry, importedV1Entry]);

        if (order === "new-saved-first") {
          releaseSaved.resolve();
          savedResult = await savedWrite;
          releaseImport.resolve();
          importOutcome = await importWrite;
        } else {
          releaseImport.resolve();
          importOutcome = await importWrite;
          releaseSaved.resolve();
          savedResult = await savedWrite;
        }
      } finally {
        releaseSaved.resolve();
        releaseImport.resolve();
      }

      assert.equal(savedResult.status, "stored");
      assert.equal(importOutcome.ok, false);
      assert.match(
        importOutcome.error?.message ?? "",
        /injected pre-publication rename failure/,
      );

      const newSavedEntry = savedResult.entry;
      assert.equal(newSavedEntry.name, scenario.savedName);
      assert.equal(newSavedEntry.origin, "saved");
      assert.equal(newSavedEntry.version, "1.0.0");
      assert.equal(newSavedEntry.text, newSavedText);
      assert.notEqual(newSavedEntry.id, importedV1Entry.id);

      // Fresh reader after all writers settle sees the successful new saved belt,
      // the previous published imported belt, and the untouched belt.
      await assertEntriesMatch(root, [
        untouchedEntry,
        importedV1Entry,
        newSavedEntry,
      ]);

      // Retry the failed imported replacement using a fresh handle.
      const retryWriter = openBeltLibrary(options(root, clock));
      const retryResult = await retryWriter.replaceIfUnchanged(
        importedV1Entry.id,
        importedV1Text,
        importedV2Text,
        "imported",
      );
      assert.equal(retryResult.status, "stored");

      const importedV2Entry = retryResult.entry;
      assert.equal(importedV2Entry.id, importedV1Entry.id);
      assert.equal(importedV2Entry.name, scenario.importedName);
      assert.equal(importedV2Entry.origin, "imported");
      assert.equal(importedV2Entry.version, "2.0.0");
      assert.equal(importedV2Entry.text, importedV2Text);

      // Fresh reader after retry confirms both the retried replacement and the
      // first writer's new saved belt remain discoverable alongside the untouched belt.
      await assertEntriesMatch(root, [
        untouchedEntry,
        importedV2Entry,
        newSavedEntry,
      ]);
    });
  }
}
