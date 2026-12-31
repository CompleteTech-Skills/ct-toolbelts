import assert from "node:assert/strict";
import test from "node:test";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });
const entry = (id, version, { private: isPrivate = false } = {}) => ({
  id,
  name: `${id} ${version}`,
  version,
  kind: marked("skill"),
  sources: marked(["memory"]),
  private: isPrivate,
  mayBeSaved: true,
});

function deferred() {
  let resolve;
  const promise = new Promise((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function memoryFile() {
  let text;
  let failRead = false;
  let nextReadGate;
  const file = {
    async read() {
      if (failRead) throw new Error("temporary read failure");
      const captured = text;
      const gate = nextReadGate;
      nextReadGate = undefined;
      if (gate) {
        gate.started.resolve();
        await gate.release.promise;
      }
      return captured;
    },
    async replace(value) {
      text = value;
    },
  };
  return {
    file,
    delete() {
      text = undefined;
    },
    failReads(value) {
      failRead = value;
    },
    delayNextRead() {
      const gate = { started: deferred(), release: deferred() };
      nextReadGate = gate;
      return gate;
    },
  };
}

function assertSameSnapshot(actual, expected, ids, scopes, label) {
  for (const id of ids) {
    assert.deepEqual(actual.get(id), expected.get(id), `${label}: get ${id}`);
    for (const scope of scopes) {
      assert.deepEqual(
        actual.getOutsideScope(scope, id),
        expected.getOutsideScope(scope, id),
        `${label}: getOutsideScope ${scope} ${id}`,
      );
    }
  }
  assert.deepEqual(actual.all(), expected.all(), `${label}: all`);
  assert.deepEqual(
    actual.shareable(),
    expected.shareable(),
    `${label}: shareable`,
  );
}

test("deletion and reconstruction cannot be overwritten by a delayed reader refresh", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  await writer.replaceScopes([
    {
      scope: "public:old",
      entries: [entry("skill:shared", "1"), entry("skill:withdrawn", "1")],
    },
    { scope: "retained:old", entries: [entry("skill:retained", "1")] },
  ]);
  const reader = await createIndexReader(stored.file);
  const original = reader.snapshot();

  const firstGate = stored.delayNextRead();
  const delayedBeforeDelete = reader.refresh();
  await firstGate.started.promise;
  stored.delete();
  assert.deepEqual(await reader.refresh(), { ok: true, published: true });
  const independentlyOpenedEmpty = await openLocalIndex(stored.file);
  assertSameSnapshot(
    reader.snapshot(),
    independentlyOpenedEmpty,
    ["skill:shared", "skill:withdrawn", "skill:retained"],
    ["public:old", "retained:old"],
    "deleted index",
  );
  assert.deepEqual(reader.snapshot().all(), []);

  const rebuilt = await openLocalIndex(stored.file);
  await rebuilt.replaceScopes([
    {
      scope: "private:replacement",
      entries: [entry("skill:shared", "2", { private: true })],
    },
    {
      scope: "retained:replacement",
      entries: [entry("skill:retained", "2"), entry("skill:new", "1")],
    },
  ]);
  assert.deepEqual(await reader.refresh(), { ok: true, published: true });
  const independentlyOpenedRebuild = await openLocalIndex(stored.file);
  assertSameSnapshot(
    reader.snapshot(),
    independentlyOpenedRebuild,
    ["skill:shared", "skill:withdrawn", "skill:retained", "skill:new"],
    ["private:replacement", "retained:replacement", "public:old"],
    "rebuilt index",
  );
  assert.equal(reader.snapshot().get("skill:withdrawn"), undefined);
  assert.equal(reader.snapshot().get("skill:shared")?.private, true);
  assert.deepEqual(
    reader
      .snapshot()
      .shareable()
      .map(({ id }) => id),
    ["skill:new", "skill:retained"],
  );
  assert.equal(
    reader.snapshot().getOutsideScope("retained:replacement", "skill:shared")
      ?.private,
    true,
  );

  firstGate.release.resolve();
  assert.deepEqual(await delayedBeforeDelete, { ok: true, published: false });
  assertSameSnapshot(
    reader.snapshot(),
    independentlyOpenedRebuild,
    ["skill:shared", "skill:withdrawn", "skill:retained", "skill:new"],
    ["private:replacement", "retained:replacement", "public:old"],
    "after delayed read",
  );

  assert.equal(original.get("skill:shared")?.version, "1");
  assert.equal(original.get("skill:withdrawn")?.version, "1");
  assert.equal(original.get("skill:retained")?.version, "1");
  assert.equal(original.get("skill:shared")?.private, false);
  assert.deepEqual(
    original.shareable().map(({ id }) => id),
    ["skill:retained", "skill:shared", "skill:withdrawn"],
  );

  const secondGate = stored.delayNextRead();
  const delayedBeforeFailure = reader.refresh();
  await secondGate.started.promise;
  stored.delete();
  assert.deepEqual(await reader.refresh(), { ok: true, published: true });
  stored.failReads(true);
  const failed = await reader.refresh();
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(String(failed.error), /temporary read failure/);
  assert.deepEqual(reader.snapshot().all(), []);

  stored.failReads(false);
  const rebuiltAgain = await openLocalIndex(stored.file);
  await rebuiltAgain.replaceScopes([
    {
      scope: "public:again",
      entries: [entry("skill:shared", "3"), entry("skill:another", "1")],
    },
    {
      scope: "retained:again",
      entries: [entry("skill:retained", "3")],
    },
  ]);
  assert.deepEqual(await reader.refresh(), { ok: true, published: true });
  const independentlyOpenedAgain = await openLocalIndex(stored.file);
  assertSameSnapshot(
    reader.snapshot(),
    independentlyOpenedAgain,
    ["skill:shared", "skill:withdrawn", "skill:retained", "skill:another"],
    ["public:again", "retained:again", "private:replacement"],
    "rebuilt after failure",
  );
  assert.equal(reader.snapshot().get("skill:withdrawn"), undefined);
  assert.equal(reader.snapshot().get("skill:shared")?.private, false);
  assert.deepEqual(
    reader
      .snapshot()
      .shareable()
      .map(({ id }) => id),
    ["skill:another", "skill:retained", "skill:shared"],
  );

  secondGate.release.resolve();
  assert.deepEqual(await delayedBeforeFailure, {
    ok: true,
    published: false,
  });
  assertSameSnapshot(
    reader.snapshot(),
    independentlyOpenedAgain,
    ["skill:shared", "skill:withdrawn", "skill:retained", "skill:another"],
    ["public:again", "retained:again", "private:replacement"],
    "after delayed read and failed refresh",
  );
});
