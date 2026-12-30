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

test("a private copy added later keeps an earlier public copy private after refresh and restart", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);
  await index.add("public", [entry("x", { version: "1" })]);
  await index.add("private", [entry("x", { version: "1", private: true })]);
  assert.equal(index.get("x").private, true);
  assert.deepEqual(index.shareable(), []);

  await index.refresh("private", []);
  assert.equal(index.get("x").private, true);
  assert.deepEqual(index.shareable(), []);

  index = await openLocalIndex(stored.file);
  assert.equal(index.get("x").private, true);
  assert.deepEqual(index.shareable(), []);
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

test("a newer search-only copy preserves private saved data across restart", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);
  await index.add("private-saved", [
    entry("x", { version: "1", private: true }),
  ]);
  await index.add("search", [entry("x", { version: "2", mayBeSaved: false })]);
  assert.equal(index.get("x").version, "1");
  assert.equal(index.get("x").private, true);
  assert.deepEqual(index.shareable(), []);
  index = await openLocalIndex(stored.file);
  assert.equal(index.get("x").version, "1");
  assert.equal(index.get("x").private, true);
});

test("private search-only results keep saved copies private across scopes and refresh", async () => {
  for (const mode of ["cross-scope", "same-scope-add", "refresh"]) {
    const stored = memoryFile();
    let index = await openLocalIndex(stored.file);
    await index.add("saved", [entry("x", { version: "1" })]);
    await index.add("saved-other", [entry("x", { version: "1" })]);
    if (mode === "cross-scope") {
      await index.add("search", [
        entry("x", { version: "1", private: true, mayBeSaved: false }),
      ]);
    } else if (mode === "same-scope-add") {
      await index.add("saved", [
        entry("x", { version: "1", private: true, mayBeSaved: false }),
      ]);
    } else {
      await index.refresh("saved", [
        entry("x", { version: "1", private: true, mayBeSaved: false }),
      ]);
    }

    assert.equal(index.get("x").private, true, mode);
    assert.deepEqual(index.shareable(), [], mode);
    index = await openLocalIndex(stored.file);
    assert.equal(index.get("x").private, true, `${mode} after restart`);
    assert.deepEqual(index.shareable(), [], `${mode} after restart`);
  }
});

test("merged source labels stay within the entry limit", async () => {
  const index = await openLocalIndex(memoryFile().file);
  await index.add("first", [
    entry("x", {
      mayBeSaved: false,
      sources: Array.from({ length: 20 }, (_, i) => `source-${i}`),
    }),
  ]);
  await index.add("second", [
    entry("x", { mayBeSaved: false, sources: ["source-extra"] }),
  ]);
  assert.equal(index.get("x").sources.value.length, 20);
  assert.equal(index.all()[0].sources.value.length, 20);
  assert.equal(index.shareable().length, 1);
});

test("shareable keeps working when saveable scopes exceed the source limit", async () => {
  const index = await openLocalIndex(memoryFile().file);
  await index.add("first", [
    entry("x", {
      sources: Array.from({ length: 20 }, (_, i) => `source-${i}`),
    }),
  ]);
  await index.add("second", [entry("x", { sources: ["source-extra"] })]);
  assert.equal(index.shareable().length, 1);
  assert.equal(index.shareable()[0].sources.value.length, 20);
});

test("same-scope duplicates merge metadata across adds and within a batch", async () => {
  const index = await openLocalIndex(memoryFile().file);
  await index.add("s", [
    entry("x", { version: "1", sources: ["first"], description: "kept" }),
  ]);
  await index.add("s", [entry("x", { version: "1", sources: ["second"] })]);
  await index.add("s", [
    entry("x", { version: "1", sources: ["third"] }),
    entry("x", { version: "1", sources: ["fourth"] }),
  ]);
  assert.deepEqual(index.get("x").sources.value, [
    "first",
    "second",
    "third",
    "fourth",
  ]);
  assert.equal(index.get("x").description, "kept");
});

for (const update of ["add", "refresh"]) {
  test(`${update} merges duplicates of a replacement version`, async () => {
    for (const mayBeSaved of [true, false]) {
      const stored = memoryFile();
      const index = await openLocalIndex(stored.file);
      await index.add("s", [
        entry("x", {
          version: "1",
          sources: ["old"],
          private: true,
          mayBeSaved,
        }),
      ]);
      const options = { version: "2", mayBeSaved };
      await index[update]("s", [
        entry("x", { ...options, sources: ["first"], description: "kept" }),
        entry("x", { ...options, sources: ["second"] }),
      ]);

      const expected = entry("x", {
        ...options,
        sources: ["first", "second"],
        description: "kept",
        private: true,
      });
      assert.deepEqual(index.get("x"), expected);
      assert.deepEqual(index.shareable(), []);
      const reopened = await openLocalIndex(stored.file);
      assert.deepEqual(reopened.get("x"), mayBeSaved ? expected : undefined);
    }
  });
}

test("a different search version cannot erase matching saved copies", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  await index.add("one", [
    entry("x", { version: "1", sources: ["a"], description: "kept" }),
  ]);
  await index.add("two", [entry("x", { version: "1", sources: ["b"] })]);
  await index.add("search", [entry("x", { version: "2", mayBeSaved: false })]);
  await index.add("one", [entry("x", { version: "1", sources: ["c"] })]);

  const reopened = await openLocalIndex(stored.file);
  assert.deepEqual(reopened.get("x").sources.value, ["a", "c", "b"]);
  assert.equal(reopened.get("x").description, "kept");
});

test("same-scope search-only duplicates merge metadata across adds and within a batch", async () => {
  for (const mode of ["adds", "batch"]) {
    const stored = memoryFile();
    const index = await openLocalIndex(stored.file);
    const first = entry("x", {
      version: "1",
      mayBeSaved: false,
      sources: ["first"],
      description: "kept",
    });
    const second = entry("x", {
      version: "1",
      mayBeSaved: false,
      sources: ["second"],
    });

    if (mode === "adds") {
      await index.add("s", [first]);
      await index.add("s", [second]);
    } else {
      await index.refresh("s", [first, second]);
    }

    assert.deepEqual(index.get("x").sources.value, ["first", "second"], mode);
    assert.equal(index.get("x").description, "kept", mode);
    assert.deepEqual(JSON.parse(stored.getText()).records, [], mode);
  }
});

for (const mode of ["add", "refresh", "separate adds"]) {
  test(`search duplicates merge in memory alongside a saved scope with ${mode}`, async () => {
    const stored = memoryFile();
    const index = await openLocalIndex(stored.file);
    const saved = entry("x", { version: "1", sources: ["saved"] });
    await index.add("saved", [saved]);
    const search = { version: "1", mayBeSaved: false };
    const first = entry("x", {
      ...search,
      sources: ["first"],
      description: "temporary",
    });
    const second = entry("x", { ...search, sources: ["second"] });
    if (mode === "separate adds") {
      await index.add("search", [first]);
      await index.add("search", [second]);
    } else {
      await index[mode]("search", [first, second]);
    }

    const expected = entry("x", {
      version: "1",
      sources: ["first", "second", "saved"],
      description: "temporary",
    });
    assert.deepEqual(index.get("x"), expected);
    assert.deepEqual(index.all(), [expected]);
    assert.deepEqual(index.shareable(), [expected]);
    assert.deepEqual(JSON.parse(stored.getText()).records, [
      { scope: "saved", entry: saved },
    ]);
    assert.deepEqual((await openLocalIndex(stored.file)).all(), [saved]);
  });
}

test("replacing search duplicates retains privacy after the saved scope is removed", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  await index.add("saved", [entry("x", { version: "1", private: true })]);
  await index.add("search", [
    entry("x", { version: "1", mayBeSaved: false, description: "old" }),
  ]);
  const options = { version: "2", mayBeSaved: false };
  await index.add("search", [
    entry("x", { ...options, sources: ["first"] }),
    entry("x", { ...options, sources: ["second"] }),
  ]);
  assert.equal(index.get("x").version, "1");
  await index.refresh("saved", []);
  assert.deepEqual(
    index.get("x"),
    entry("x", {
      ...options,
      sources: ["first", "second"],
      private: true,
    }),
  );
  assert.deepEqual(index.shareable(), []);
  assert.deepEqual(JSON.parse(stored.getText()).records, []);
});

test("same-scope search-only text stays out of saved records", async () => {
  for (const update of ["add", "refresh"]) {
    const stored = memoryFile();
    const index = await openLocalIndex(stored.file);
    await index.add("s", [
      entry("x", {
        version: "1",
        mayBeSaved: false,
        description: "SEARCH-ONLY TEXT",
      }),
    ]);
    await index[update]("s", [entry("x", { version: "1" })]);
    assert.equal(stored.getText().includes("SEARCH-ONLY TEXT"), false);
    assert.equal(index.get("x").mayBeSaved, true);
  }
});

test("saved entries earlier in add and refresh batches survive later search-only entries", async () => {
  for (const update of ["add", "refresh"]) {
    const stored = memoryFile();
    let index = await openLocalIndex(stored.file);
    await index.add("s", [
      entry("x", {
        version: "1",
        description: "OLD",
        sources: ["old"],
      }),
    ]);
    await index[update]("s", [
      entry("x", {
        version: "2",
        description: "NEW",
        sources: ["new"],
      }),
      entry("x", {
        version: "2",
        mayBeSaved: false,
        description: "search-only",
        sources: ["search"],
      }),
    ]);

    assert.equal(index.get("x").version, "2", update);
    assert.equal(index.get("x").description, "NEW", update);
    assert.deepEqual(index.get("x").sources.value, ["new"], update);
    assert.equal(JSON.parse(stored.getText()).records[0].entry.version, "2");
    assert.equal(stored.getText().includes("search-only"), false);

    index = await openLocalIndex(stored.file);
    assert.equal(index.get("x").version, "2", `${update} after restart`);
    assert.equal(index.get("x").description, "NEW", `${update} after restart`);
  }
});

test("refresh replaces old metadata and sources in memory and after restart", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);
  await index.refresh("s", [
    entry("x", { version: "1", sources: ["old"], description: "OLD" }),
  ]);
  await index.refresh("s", [entry("x", { version: "1", sources: ["new"] })]);
  assert.deepEqual(index.get("x").sources.value, ["new"]);
  assert.equal(index.get("x").description, undefined);
  index = await openLocalIndex(stored.file);
  assert.deepEqual(index.get("x").sources.value, ["new"]);
  assert.equal(index.get("x").description, undefined);
});

test("refresh merges same-version duplicates from the refreshed batch", async () => {
  const index = await openLocalIndex(memoryFile().file);
  await index.refresh("s", [
    entry("x", { version: "1", sources: ["first"], description: "kept" }),
    entry("x", { version: "1", sources: ["second"] }),
  ]);
  assert.deepEqual(index.get("x").sources.value, ["first", "second"]);
  assert.equal(index.get("x").description, "kept");
});

test("refresh preserves privacy and saved copies against search-only results", async () => {
  const stored = memoryFile();
  let index = await openLocalIndex(stored.file);
  await index.add("s", [entry("x", { version: "1", private: true })]);
  await index.refresh("s", [
    entry("x", { version: "1", private: false, mayBeSaved: false }),
  ]);
  assert.equal(index.get("x").private, true);
  assert.deepEqual(index.shareable(), []);
  await index.refresh("s", [entry("x", { version: "2", private: false })]);
  assert.equal(index.get("x").version, "2");
  assert.equal(index.get("x").private, true);

  await index.add("saved", [entry("y", { version: "1" })]);
  await index.refresh("saved", [
    entry("y", { version: "2", mayBeSaved: false }),
  ]);
  assert.equal(index.get("y").version, "1");
  assert.equal(
    JSON.parse(stored.getText()).records.some(
      (record) => record.scope === "saved" && record.entry.id === "y",
    ),
    true,
  );
  index = await openLocalIndex(stored.file);
  assert.equal(index.get("y").version, "1");
});

test("a read I/O error rejects before an index can overwrite saved data", async () => {
  const original = JSON.stringify({
    version: 1,
    records: [{ scope: "saved", entry: entry("keep") }],
  });
  let text = original;
  let shouldFail = true;
  const file = {
    async read() {
      if (shouldFail) {
        shouldFail = false;
        const error = new Error("temporary read failure");
        error.code = "EMFILE";
        throw error;
      }
      return text;
    },
    async replace(value) {
      text = value;
    },
  };
  await assert.rejects(openLocalIndex(file), /temporary read failure/);
  const index = await openLocalIndex(file);
  await index.add("other", [entry("new")]);
  assert.deepEqual(
    JSON.parse(text)
      .records.map((record) => record.entry.id)
      .sort(),
    ["keep", "new"],
  );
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
