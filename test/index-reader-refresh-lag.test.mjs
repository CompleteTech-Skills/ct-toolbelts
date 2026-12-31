import assert from "node:assert/strict";
import test from "node:test";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });
const entry = (id, version) => ({
  id,
  name: `${id} ${version}`,
  version,
  kind: marked("skill"),
  sources: marked(["memory"]),
  private: false,
  mayBeSaved: true,
});

function memoryFile(initial) {
  let text = initial;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        text = value;
      },
    },
    getText() {
      return text;
    },
  };
}

test("refresh publishes another handle's completed changes and retains old snapshots", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  const reader = await createIndexReader(stored.file);
  const before = reader.snapshot();
  assert.deepEqual(before.all(), []);

  await writer.replaceScope("belt", [
    entry("skill:one", "1"),
    entry("skill:two", "1"),
  ]);
  const added = await reader.refresh();
  assert.deepEqual(added, { ok: true, published: true });
  assert.deepEqual(
    reader
      .snapshot()
      .all()
      .map((item) => item.version),
    ["1", "1"],
  );
  assert.deepEqual(before.all(), []);

  await writer.replaceScope("belt", [entry("skill:one", "2")]);
  const updated = await reader.refresh();
  assert.equal(updated.ok, true);
  assert.deepEqual(
    reader
      .snapshot()
      .all()
      .map((item) => [item.id, item.version]),
    [["skill:one", "2"]],
  );
  assert.deepEqual(before.all(), []);
});

test("failed reads retain the last snapshot and distinguish failure from an empty index", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  await writer.add("belt", [entry("skill:one", "1")]);
  let fail = false;
  const reader = await createIndexReader({
    ...stored.file,
    async read() {
      if (fail) throw new Error("temporary read failure");
      return stored.file.read();
    },
  });

  await writer.replaceScope("belt", [entry("skill:one", "2")]);
  fail = true;
  const failed = await reader.refresh();
  assert.equal(failed.ok, false);
  if (!failed.ok) assert.match(String(failed.error), /temporary read failure/);
  assert.equal(reader.snapshot().get("skill:one")?.version, "1");

  fail = false;
  await writer.replaceScope("belt", []);
  const empty = await reader.refresh();
  assert.deepEqual(empty, { ok: true, published: true });
  assert.deepEqual(reader.snapshot().all(), []);
});

test("damaged stored files fail refresh without losing the last snapshot", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  await writer.add("belt", [entry("skill:one", "1")]);
  const reader = await createIndexReader(stored.file);
  for (const text of [
    '{"version":1,"records":[{"scope":"belt"',
    "not json at all",
    "null",
    "[]",
    '{"version":2,"records":[]}',
    '{"version":1,"records":{}}',
    JSON.stringify({ version: 1, records: [{ scope: "belt", entry: {} }] }),
    JSON.stringify({
      version: 1,
      records: [{ scope: "", entry: entry("skill:one", "2") }],
    }),
  ]) {
    await stored.file.replace(text);
    assert.equal((await reader.refresh()).ok, false, text);
    assert.equal(reader.snapshot().get("skill:one")?.version, "1", text);
  }
  await stored.file.replace('{"version":1,"records":[]}');
  assert.deepEqual(await reader.refresh(), { ok: true, published: true });
  assert.deepEqual(reader.snapshot().all(), []);
});

test("refresh keeps private entries out of shareable results and ignores session-only writes", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  await writer.add("private-belt", [
    { ...entry("skill:private", "1"), private: true },
  ]);
  await writer.add("session", [
    { ...entry("skill:session", "1"), private: true, mayBeSaved: false },
  ]);
  const reader = await createIndexReader(stored.file);

  assert.equal(reader.snapshot().get("skill:private")?.private, true);
  assert.deepEqual(reader.snapshot().shareable(), []);
  assert.equal(reader.snapshot().get("skill:session"), undefined);
  assert.equal(stored.getText().includes("skill:session"), false);
});

test("a slower earlier refresh cannot overwrite a later completed refresh", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  await writer.add("belt", [entry("skill:one", "1")]);

  let releaseFirst;
  let readCount = 0;
  const delayedFile = {
    ...stored.file,
    async read() {
      readCount++;
      if (readCount === 2) {
        await new Promise((resolve) => {
          releaseFirst = resolve;
        });
        return JSON.stringify({
          version: 1,
          records: [{ scope: "belt", entry: entry("skill:one", "2") }],
        });
      }
      return stored.file.read();
    },
  };
  const reader = await createIndexReader(delayedFile);
  const earlier = reader.refresh();
  await new Promise((resolve) => setImmediate(resolve));
  await writer.replaceScope("belt", [entry("skill:one", "3")]);
  const later = await reader.refresh();
  assert.deepEqual(later, { ok: true, published: true });
  assert.equal(reader.snapshot().get("skill:one")?.version, "3");

  releaseFirst();
  assert.deepEqual(await earlier, { ok: true, published: false });
  assert.equal(reader.snapshot().get("skill:one")?.version, "3");
});

test("a successful earlier refresh publishes after a later refresh fails", async () => {
  const stored = memoryFile();
  const writer = await openLocalIndex(stored.file);
  await writer.add("belt", [entry("skill:one", "1")]);

  let releaseFirst;
  let readCount = 0;
  const delayedFile = {
    ...stored.file,
    async read() {
      readCount++;
      if (readCount === 2) {
        await new Promise((resolve) => {
          releaseFirst = resolve;
        });
        return JSON.stringify({
          version: 1,
          records: [{ scope: "belt", entry: entry("skill:one", "2") }],
        });
      }
      if (readCount === 3) throw new Error("temporary read failure");
      return stored.file.read();
    },
  };
  const reader = await createIndexReader(delayedFile);
  const earlier = reader.refresh();
  await new Promise((resolve) => setImmediate(resolve));

  const later = await reader.refresh();
  assert.equal(later.ok, false);
  assert.equal(reader.snapshot().get("skill:one")?.version, "1");

  releaseFirst();
  assert.deepEqual(await earlier, { ok: true, published: true });
  assert.equal(reader.snapshot().get("skill:one")?.version, "2");
});
