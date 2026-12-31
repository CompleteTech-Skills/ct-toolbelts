import assert from "node:assert/strict";
import test from "node:test";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });
const ID = "skill:shared";
const SCOPES = ["scope:alpha", "scope:bravo", "scope:charlie"];

function entry(version, { private: isPrivate = false } = {}) {
  return {
    id: ID,
    name: `shared ${version}`,
    version,
    description: `marker ${version}`,
    kind: marked("skill"),
    sources: marked([`source-${version}`]),
    private: isPrivate,
    mayBeSaved: true,
  };
}

function memoryFile(initial) {
  let text = initial;
  let failRead = false;
  return {
    file: {
      async read() {
        if (failRead) throw new Error("temporary read failure");
        return text;
      },
      async replace(value) {
        text = value;
      },
    },
  };
}

function stored(entries) {
  return JSON.stringify({
    version: 1,
    records: entries.map(([scope, value]) => ({ scope, entry: value })),
  });
}

function assertSameRevision(actual, expected, label) {
  assert.deepEqual(actual.all(), expected.all(), `${label}: all`);
  assert.deepEqual(actual.get(ID), expected.get(ID), `${label}: get`);
  assert.deepEqual(
    actual.shareable(),
    expected.shareable(),
    `${label}: shareable`,
  );
  for (const scope of SCOPES) {
    assert.deepEqual(
      actual.getOutsideScope(scope, ID),
      expected.getOutsideScope(scope, ID),
      `${label}: getOutsideScope(${scope})`,
    );
  }
}

test("scope fallback stays on one published revision across missed and failed refreshes", async () => {
  const initial = [
    [SCOPES[0], entry("1", { private: false })],
    [SCOPES[1], entry("2", { private: true })],
    [SCOPES[2], entry("3", { private: false })],
  ];
  const storedFile = memoryFile(stored(initial));
  const writer = await openLocalIndex(storedFile.file);
  let failReaderRead = false;
  const reader = await createIndexReader({
    ...storedFile.file,
    async read() {
      if (failReaderRead) throw new Error("temporary read failure");
      return storedFile.file.read();
    },
  });
  const original = reader.snapshot();
  const initialReopen = await openLocalIndex(storedFile.file);
  assertSameRevision(original, initialReopen, "initial revision");
  assert.equal(original.get(ID)?.version, "3");
  assert.equal(original.get(ID)?.private, true);
  assert.equal(original.getOutsideScope(SCOPES[0], ID)?.version, "3");
  assert.equal(original.getOutsideScope(SCOPES[1], ID)?.version, "3");
  assert.equal(original.getOutsideScope(SCOPES[2], ID)?.version, "2");

  await writer.replaceScope(SCOPES[2], []);
  failReaderRead = true;
  const failed = await reader.refresh();
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(String(failed.error), /temporary read failure/);
  assertSameRevision(reader.snapshot(), initialReopen, "after failed read");

  await writer.refresh(SCOPES[1], [entry("4", { private: false })]);
  failReaderRead = false;
  assert.deepEqual(await reader.refresh(), { ok: true, published: true });
  const recoveredReopen = await openLocalIndex(storedFile.file);
  assertSameRevision(reader.snapshot(), recoveredReopen, "recovered revision");
  assert.equal(reader.snapshot().get(ID)?.version, "4");
  assert.equal(reader.snapshot().get(ID)?.private, true);
  assert.equal(reader.snapshot().getOutsideScope(SCOPES[0], ID)?.version, "4");
  assert.equal(reader.snapshot().getOutsideScope(SCOPES[1], ID), undefined);
  assert.equal(reader.snapshot().getOutsideScope(SCOPES[2], ID)?.version, "4");

  assert.equal(original.get(ID)?.version, "3");
  assert.equal(original.getOutsideScope(SCOPES[0], ID)?.version, "3");
  assert.equal(original.getOutsideScope(SCOPES[1], ID)?.version, "3");
  assert.equal(original.getOutsideScope(SCOPES[2], ID)?.version, "2");
  assert.equal(original.get(ID)?.private, true);
});
