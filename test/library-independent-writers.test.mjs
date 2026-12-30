import assert from "node:assert/strict";
import { mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";

const NAME = "same-name-belt";
const readByOrigin = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function textFor(origin, version, detail) {
  const lines = [
    "format_version: 1",
    `name: ${NAME}`,
    `version: ${version}`,
    `description: ${JSON.stringify(detail)}`,
    "license: CC-BY-4.0",
    "tasks:",
    `  - ${JSON.stringify(`inspect ${detail}`)}`,
    "category: testing-and-quality",
    "items:",
    "  - kind: tool",
    "    server: synthetic-server",
    ...(origin === "imported"
      ? ["    package: npm:@example/synthetic-server@1.0.0"]
      : []),
    "    tools:",
    "      - name: inspect",
    `        fingerprint: sha256:${(version === "1.0.0" ? "a" : "b").repeat(64)}`,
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

async function rootFor(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "library-writers-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

const options = (root, extra = {}) => ({
  root,
  read: readByOrigin,
  now: () => new Date("2026-12-30T12:00:00.000Z"),
  ...extra,
});

for (const heldOrigin of ["saved", "imported"]) {
  test(`same-name ${heldOrigin} replacement does not block the other origin`, async (t) => {
    const root = await rootFor(t);
    const otherOrigin = heldOrigin === "saved" ? "imported" : "saved";
    const heldV1 = textFor(
      heldOrigin,
      "1.0.0",
      `${heldOrigin} original full text`,
    );
    const heldV2 = textFor(
      heldOrigin,
      "2.0.0",
      `${heldOrigin} held replacement full text`,
    );
    const otherV1 = textFor(
      otherOrigin,
      "1.0.0",
      `${otherOrigin} original full text`,
    );
    const otherV2 = textFor(
      otherOrigin,
      "2.0.0",
      `${otherOrigin} independent replacement full text`,
    );
    const setup = openBeltLibrary(options(root));
    const heldEntry = await setup.put(heldV1, heldOrigin);
    const otherEntry = await setup.put(otherV1, otherOrigin);
    assert.equal(heldEntry.status, "stored");
    assert.equal(otherEntry.status, "stored");
    assert.equal(heldEntry.entry.name, otherEntry.entry.name);
    assert.notEqual(heldEntry.entry.id, otherEntry.entry.id);

    const renameStarted = deferred();
    const releaseRename = deferred();
    const holder = openBeltLibrary(
      options(root, {
        fs: {
          async rename() {
            renameStarted.resolve();
            await releaseRename.promise;
            throw new Error("held rename failed");
          },
        },
      }),
    );
    const heldWrite = holder.put(heldV2, heldOrigin, { replace: true }).then(
      (value) => ({ value }),
      (error) => ({ error }),
    );

    try {
      await renameStarted.promise;
      const independentWriter = openBeltLibrary(options(root));
      const independent = await independentWriter.put(otherV2, otherOrigin, {
        replace: true,
      });
      assert.equal(independent.status, "stored");

      const thirdReader = openBeltLibrary(options(root));
      const observed = await thirdReader.list();
      assert.deepEqual(observed.unreadable, []);
      assert.equal(observed.entries.length, 2);
      assert.equal(
        (await thirdReader.get(otherEntry.entry.id))?.origin,
        otherOrigin,
      );
      assert.equal((await thirdReader.get(otherEntry.entry.id))?.text, otherV2);
      assert.equal((await thirdReader.get(heldEntry.entry.id))?.text, heldV1);
    } finally {
      releaseRename.resolve();
    }

    const failed = await heldWrite;
    assert.match(failed.error?.message ?? "", /held rename failed/);
    const reopened = openBeltLibrary(options(root));
    const finalList = await reopened.list();
    assert.deepEqual(finalList.unreadable, []);
    assert.equal(finalList.entries.length, 2);
    const held = await reopened.get(heldEntry.entry.id);
    const other = await reopened.get(otherEntry.entry.id);
    assert.equal(held?.origin, heldOrigin);
    assert.equal(held?.text, heldV1);
    assert.equal(other?.origin, otherOrigin);
    assert.equal(other?.text, otherV2);
    assert.deepEqual(
      (await readdir(root)).sort(),
      [`${heldEntry.entry.id}.json`, `${otherEntry.entry.id}.json`].sort(),
    );
  });
}
