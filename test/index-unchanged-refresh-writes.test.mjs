import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function entry(id, overrides = {}) {
  return {
    id,
    name: id,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["catalog"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    version: "1",
    ...overrides,
  };
}

function countingFile() {
  let tail = Promise.resolve();
  let locked = false;
  return {
    text: undefined,
    locks: 0,
    lockedReads: 0,
    writes: 0,
    withLock(operation) {
      const result = tail.then(async () => {
        this.locks++;
        locked = true;
        try {
          return await operation();
        } finally {
          locked = false;
        }
      });
      tail = result.catch(() => undefined);
      return result;
    },
    async read() {
      if (locked) this.lockedReads++;
      return this.text;
    },
    async replace(text) {
      assert.ok(locked);
      this.writes++;
      this.text = text;
    },
  };
}

test("repeated adds, refreshes and scope batches read under lock without rewriting identical records", async () => {
  const file = countingFile();
  const index = await openLocalIndex(file);
  const first = { scope: "first", entries: [entry("a")] };
  const second = { scope: "second", entries: [entry("b")] };
  await index.add(first.scope, first.entries);
  await index.add(first.scope, first.entries);
  assert.equal(file.writes, 1);
  await index.refresh(second.scope, second.entries);
  await index.refresh(second.scope, second.entries);
  assert.equal(file.writes, 2);
  await index.replaceScopes([first, second]);
  await index.replaceScopes([first, second]);
  assert.equal(file.writes, 2);
  assert.equal(file.locks, 6);
  assert.equal(file.lockedReads, 6);
  assert.deepEqual((await openLocalIndex(file)).all(), [
    entry("a"),
    entry("b"),
  ]);
});

test("memory-only changes are published even when the saved records stay empty", async () => {
  const file = countingFile();
  const index = await openLocalIndex(file);
  const temporary = entry("temporary", { mayBeSaved: false });
  await index.add("search", [temporary]);
  assert.equal(file.text, JSON.stringify({ version: 1, records: [] }));
  const revised = { ...temporary, name: "Updated" };
  await index.refresh("search", [revised]);
  assert.deepEqual(index.get("temporary"), revised);
  assert.deepEqual((await openLocalIndex(file)).all(), []);
  await index.replaceScopes([{ scope: "search", entries: [] }]);
  assert.deepEqual(index.all(), []);
  assert.equal(file.writes, 1);
});

test("a repeated search picks up a concurrent writer's records without replacing them", async () => {
  const file = countingFile();
  const index = await openLocalIndex(file);
  await index.add("search", [entry("a")]);
  const writer = await openLocalIndex(file);
  const other = entry("b", { private: true });

  // The writer queues for the shared lock first.
  await Promise.all([
    writer.add("other", [other]),
    index.add("search", [entry("a")]),
  ]);
  assert.deepEqual(index.all(), [entry("a"), other]);
  assert.deepEqual(index.shareable(), [entry("a")]);
  assert.equal(file.writes, 2);

  await writer.refresh("search", []);
  await index.refresh("search", [entry("a")]);
  assert.equal(file.writes, 4);
  assert.deepEqual((await openLocalIndex(file)).all(), [entry("a"), other]);
});

test("a damaged record forces repair even when the surviving entries match", async () => {
  const file = countingFile();
  const index = await openLocalIndex(file);
  await index.refresh("search", [entry("a")]);
  const original = file.text;
  const damaged = JSON.parse(original);
  damaged.records.push({ scope: "search", entry: { id: "bad" } });
  file.text = JSON.stringify(damaged);
  await index.refresh("search", [entry("a")]);
  assert.equal(file.text, original);
  assert.equal(file.writes, 2);
});

test("version changes, privacy changes and removals still reach disk", async () => {
  const file = countingFile();
  const index = await openLocalIndex(file);
  await index.add("saved", [entry("a")]);
  const updated = entry("a", { version: "2" });
  await index.add("saved", [updated]);
  assert.deepEqual((await openLocalIndex(file)).all(), [updated]);

  await index.add("search", [entry("a", { private: true, mayBeSaved: false })]);
  const reopened = await openLocalIndex(file);
  assert.deepEqual(reopened.all(), [{ ...updated, private: true }]);
  assert.deepEqual(reopened.shareable(), []);
  await index.refresh("saved", []);
  assert.deepEqual((await openLocalIndex(file)).all(), []);
  assert.equal(file.writes, 4);
});

test("an identical refresh still propagates read errors and a failed change stays unpublished", async () => {
  const file = countingFile();
  const index = await openLocalIndex(file);
  const saved = entry("a");
  await index.add("search", [saved]);
  const original = file.text;
  const { read, replace } = file;
  file.read = async () => {
    throw new Error("read failed");
  };
  await assert.rejects(index.refresh("search", [saved]), /read failed/);
  assert.equal(file.writes, 1);
  file.read = read;
  file.replace = async () => {
    throw new Error("write failed");
  };
  await index.refresh("search", [saved]);
  await assert.rejects(index.refresh("search", []), /write failed/);
  assert.equal(file.text, original);
  assert.deepEqual(index.all(), [saved]);
  file.replace = replace;
  await index.refresh("search", []);
  assert.deepEqual(index.all(), []);
});
