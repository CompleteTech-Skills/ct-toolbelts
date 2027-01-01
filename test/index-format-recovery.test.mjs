import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const entry = (id, name = id) => ({
  id,
  name,
  kind: { value: "skill", origin: "stated" },
  sources: { value: ["local"], origin: "stated" },
  private: false,
  mayBeSaved: true,
});

function memoryFile(initial) {
  let text = initial;
  let readError;
  const replacements = [];
  return {
    file: {
      async read() {
        if (readError) throw readError;
        return text;
      },
      async replace(value) {
        replacements.push(value);
        text = value;
      },
    },
    replacements,
    get text() {
      return text;
    },
    failRead(error) {
      readError = error;
    },
  };
}

test("unsupported envelopes are ignored until a local refresh rebuilds the index", async () => {
  const oldRecord = {
    scope: "listing",
    entry: entry("old", "Old cached result"),
  };

  for (const version of [0, 2, "1", null, {}, []]) {
    const initial = JSON.stringify({ version, records: [oldRecord] });
    const stored = memoryFile(initial);
    const index = await openLocalIndex(stored.file);

    assert.deepEqual(index.all(), [], `version ${JSON.stringify(version)}`);
    assert.equal(stored.text, initial, "opening must not rewrite the cache");
    assert.equal(stored.replacements.length, 0);

    await index.refresh("listing", [entry("fresh", "Rebuilt local result")]);
    assert.deepEqual(
      index.all().map(({ id }) => id),
      ["fresh"],
    );
    assert.equal(JSON.parse(stored.text).version, 1);

    const reopened = await openLocalIndex(stored.file);
    assert.deepEqual(
      reopened.all().map(({ id }) => id),
      ["fresh"],
    );
  }
});

test("unversioned envelopes remain readable and valid versions recover good rows independently", async () => {
  const good = { scope: "listing", entry: entry("good") };
  const bad = { scope: "listing", entry: { id: "bad" } };

  const legacyText = JSON.stringify({ records: [good] });
  const legacy = memoryFile(legacyText);
  assert.deepEqual(
    (await openLocalIndex(legacy.file)).all().map(({ id }) => id),
    ["good"],
  );
  assert.equal(legacy.text, legacyText);
  assert.equal(legacy.replacements.length, 0);

  const currentText = JSON.stringify({ version: 1, records: [bad, good] });
  const current = memoryFile(currentText);
  assert.deepEqual(
    (await openLocalIndex(current.file)).all().map(({ id }) => id),
    ["good"],
  );
  assert.equal(current.text, currentText);
  assert.equal(current.replacements.length, 0);
});

test("read errors propagate from open", async () => {
  const stored = memoryFile(undefined);
  const failure = new Error("read failed");
  stored.failRead(failure);
  await assert.rejects(
    openLocalIndex(stored.file),
    (error) => error === failure,
  );
  assert.equal(stored.replacements.length, 0);
});
