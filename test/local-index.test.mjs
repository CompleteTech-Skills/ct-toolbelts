import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  openLocalIndex,
  nodeIndexFile,
} from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });
const entry = (id, options = {}) => ({
  id,
  name: options.name ?? id,
  kind: marked("skill"),
  sources: marked(options.sources ?? ["listing"]),
  private: options.private ?? false,
  mayBeSaved: options.mayBeSaved ?? true,
  ...(options.version === undefined ? {} : { version: options.version }),
  ...(options.description === undefined
    ? {}
    : { description: options.description }),
});

async function withFolder(run) {
  const folder = await mkdtemp(path.join(os.tmpdir(), "local-index-"));
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

function memoryFile(initial) {
  let text = initial;
  let fail = false;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        if (fail) throw new Error("write failed");
        text = value;
      },
    },
    setFail(value) {
      fail = value;
    },
    getText() {
      return text;
    },
  };
}

test("persists entries across restart and refresh deletes then rebuilds a scope", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);
  await index.add("saved", [entry("a"), entry("b")]);
  index = await openLocalIndex(stored.file);
  assert.deepEqual(
    index.all().map((item) => item.id),
    ["a", "b"],
  );
  await index.refresh("saved", [entry("b")]);
  assert.deepEqual(
    index.all().map((item) => item.id),
    ["b"],
  );
  await index.refresh("saved", [entry("c")]);
  assert.deepEqual(
    index.all().map((item) => item.id),
    ["c"],
  );
});

test("joins duplicate sources, fills absent fields, replaces versions and tracks shared scopes", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  await index.add("one", [
    entry("x", { version: "1", description: "kept", sources: ["a"] }),
  ]);
  await index.add("two", [entry("x", { version: "1", sources: ["b"] })]);
  assert.deepEqual(index.get("x").sources.value, ["a", "b"]);
  assert.equal(index.get("x").description, "kept");
  await index.refresh("one", []);
  assert.deepEqual(index.get("x").sources.value, ["b"]);
  await index.add("two", [entry("x", { version: "2", name: "new" })]);
  assert.equal(index.get("x").version, "2");
  assert.equal(index.get("x").name, "new");
});

test("private wins and non-savable entries enrich memory without reaching disk", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  await index.add("saved", [entry("x", { name: "saved", sources: ["saved"] })]);
  await index.add("private", [
    entry("x", { private: true, name: "saved", sources: ["private"] }),
  ]);
  await index.add("search", [
    entry("x", { mayBeSaved: false, description: "temporary text" }),
  ]);
  assert.equal(index.get("x").name, "saved");
  assert.equal(index.get("x").private, true);
  assert.equal(index.get("x").description, "temporary text");
  assert.deepEqual(index.shareable(), []);
  assert.ok(!stored.getText().includes("temporary text"));
  assert.ok(!stored.getText().includes('"mayBeSaved":false'));
});

test("a private copy stays private when a newer version replaces it across scopes", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  await index.add("private", [entry("x", { version: "1", private: true })]);
  await index.add("public", [entry("x", { version: "2", private: false })]);
  assert.equal(index.get("x").version, "2");
  assert.equal(index.get("x").private, true);
  assert.deepEqual(index.shareable(), []);
});

test("a newer search-only copy does not remove a saved copy from disk", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  await index.add("saved", [entry("y", { version: "1" })]);
  await index.add("search", [entry("y", { version: "2", mayBeSaved: false })]);
  assert.equal(index.get("y").mayBeSaved, true);
  assert.equal(
    JSON.parse(stored.getText()).records.some(
      (record) => record.scope === "saved" && record.entry.id === "y",
    ),
    true,
  );
  const reopened = await openLocalIndex(stored.file);
  assert.equal(reopened.get("y").version, "1");
});

test("validates a whole batch and leaves the previous state after a failed write", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  await index.add("s", [entry("existing")]);
  const before = stored.getText();
  await assert.rejects(
    index.add("s", [entry("new"), { id: "bad" }]),
    TypeError,
  );
  assert.equal(stored.getText(), before);
  stored.setFail(true);
  await assert.rejects(index.add("s", [entry("new")]), /write failed/);
  assert.equal(stored.getText(), before);
  assert.equal(index.get("new"), undefined);
});

test("opens a damaged file empty and skips invalid persisted records", async () => {
  const damaged = memoryFile("not json");
  assert.deepEqual((await openLocalIndex(damaged.file)).all(), []);
  const mixed = memoryFile(
    JSON.stringify({
      records: [
        { scope: "s", entry: entry("good") },
        { scope: "s", entry: { id: "bad" } },
      ],
    }),
  );
  assert.deepEqual(
    (await openLocalIndex(mixed.file)).all().map((item) => item.id),
    ["good"],
  );
});

test("node file replaces atomically with private permissions", async () => {
  await withFolder(async (folder) => {
    const filename = path.join(folder, "nested", "index.json");
    const file = nodeIndexFile(filename);
    const index = await openLocalIndex(file);
    await index.add("s", [entry("x")]);
    const info = await stat(filename);
    if (process.platform !== "win32") assert.equal(info.mode & 0o777, 0o600);
    assert.equal(
      JSON.parse(await readFile(filename, "utf8")).records.length,
      1,
    );
  });
});

test("opens and looks up 10,000 entries", async (t) => {
  const stored = memoryFile();
  const entries = Array.from({ length: 10_000 }, (_, i) =>
    entry(`id-${String(i).padStart(5, "0")}`),
  );
  const startWrite = performance.now();
  const first = await openLocalIndex(stored.file);
  await first.add("generated", entries);
  const text = stored.getText();
  const openStart = performance.now();
  const index = await openLocalIndex(stored.file);
  const openMs = performance.now() - openStart;
  const lookupStart = performance.now();
  for (let i = 0; i < 10_000; i++)
    assert.ok(index.get(`id-${String(i).padStart(5, "0")}`));
  const lookupMs = performance.now() - lookupStart;
  t.diagnostic(
    `10,000 entries: open ${openMs.toFixed(1)} ms; 10,000 lookups ${lookupMs.toFixed(1)} ms; ${Buffer.byteLength(text)} bytes (write setup ${(performance.now() - startWrite).toFixed(1)} ms)`,
  );
  assert.equal(index.all().length, 10_000);
});
