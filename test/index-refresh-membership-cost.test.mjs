import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function memoryFile(initial) {
  let text = initial;
  let failNext = false;
  let writeCount = 0;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(value) {
        if (failNext) {
          failNext = false;
          throw new Error("injected storage failure");
        }
        text = value;
        writeCount += 1;
      },
    },
    failNextWrite() {
      failNext = true;
    },
    getText() {
      return text;
    },
    getWriteCount() {
      return writeCount;
    },
  };
}

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry(id, options = {}) {
  return {
    id,
    name: options.name ?? id,
    kind: marked(options.kind ?? "skill"),
    sources: marked(options.sources ?? ["listing"], options.sourceOrigin),
    private: options.private ?? false,
    mayBeSaved: options.mayBeSaved ?? true,
    ...(options.version === undefined ? {} : { version: options.version }),
    ...(options.description === undefined
      ? {}
      : { description: options.description }),
  };
}

function assertStoredFormat(rawText) {
  assert.equal(typeof rawText, "string");
  const parsed = JSON.parse(rawText);
  assert.deepEqual(Object.keys(parsed), ["version", "records"]);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));
  for (const record of parsed.records) {
    assert.deepEqual(Object.keys(record), ["scope", "entry"]);
    assert.equal(typeof record.scope, "string");
    assert.ok(record.scope.length > 0);
    assert.equal(record.entry.mayBeSaved, true);
  }
  return parsed;
}

function sortById(entries) {
  return [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

test("bulk replacement of many sparse disjoint scopes matches expected results and file format", async () => {
  const scopeCount = 200;
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);

  // Seed 200 disjoint scopes, each with a unique ID (every 10th is private).
  const initialReplacements = [];
  const expectedById = new Map();
  const initialOrder = [];
  for (let i = 0; i < scopeCount; i++) {
    const scope = `sparse:${String(i).padStart(3, "0")}`;
    const id = `skill:sparse-${String(i).padStart(3, "0")}`;
    const isPrivate = i % 10 === 0;
    const item = makeEntry(id, {
      name: `Sparse ${i}`,
      version: "1.0.0",
      sources: [`src-${i}`],
      description: `desc-v1-${i}`,
      private: isPrivate,
    });
    initialReplacements.push({ scope, entries: [item] });
    expectedById.set(id, item);
    initialOrder.push({ scope, id });
  }
  await index.replaceScopes(initialReplacements);
  assert.equal(stored.getWriteCount(), 1);

  const initialParsed = assertStoredFormat(stored.getText());
  assert.equal(initialParsed.records.length, scopeCount);

  // Bulk replace:
  // - i % 4 === 0: retire scope (empty entries)
  // - i % 4 === 1: bump version to 2.0.0 and drop private flag (prior saved privacy is discarded on replaceScopes)
  // - i % 4 === 2: keep version 1.0.0 with updated metadata
  // - i % 4 === 3: leave untouched
  // Plus add 10 brand new scopes.
  const bulkUpdates = [];
  for (let i = 0; i < scopeCount; i++) {
    const scope = `sparse:${String(i).padStart(3, "0")}`;
    const id = `skill:sparse-${String(i).padStart(3, "0")}`;
    if (i % 4 === 0) {
      bulkUpdates.push({ scope, entries: [] });
      expectedById.delete(id);
    } else if (i % 4 === 1) {
      const updated = makeEntry(id, {
        name: `Sparse ${i} v2`,
        version: "2.0.0",
        sources: [`src-v2-${i}`],
        description: `desc-v2-${i}`,
        private: false,
      });
      bulkUpdates.push({ scope, entries: [updated] });
      expectedById.set(id, updated);
    } else if (i % 4 === 2) {
      const updated = makeEntry(id, {
        name: `Sparse ${i} refreshed`,
        version: "1.0.0",
        sources: [`src-ref-${i}`],
        private: i % 10 === 0,
      });
      bulkUpdates.push({ scope, entries: [updated] });
      expectedById.set(id, updated);
    }
  }
  for (let i = scopeCount; i < scopeCount + 10; i++) {
    const scope = `sparse:${String(i).padStart(3, "0")}`;
    const id = `skill:sparse-${String(i).padStart(3, "0")}`;
    const added = makeEntry(id, {
      name: `Sparse ${i} new`,
      version: "1.0.0",
      sources: [`src-new-${i}`],
      private: i % 2 === 0,
    });
    bulkUpdates.push({ scope, entries: [added] });
    expectedById.set(id, added);
  }

  await index.replaceScopes(bulkUpdates);
  assert.equal(stored.getWriteCount(), 2);

  const expectedAll = sortById(expectedById.values());
  const expectedShareable = expectedAll.filter((item) => !item.private);

  assert.deepEqual(index.all(), expectedAll);
  assert.deepEqual(index.shareable(), expectedShareable);

  for (let i = 0; i < scopeCount + 10; i++) {
    const scope = `sparse:${String(i).padStart(3, "0")}`;
    const id = `skill:sparse-${String(i).padStart(3, "0")}`;
    const expected = expectedById.get(id);
    assert.deepEqual(index.get(id), expected);
    // Every ID is unique to its own scope, so getOutsideScope is always undefined.
    assert.equal(index.getOutsideScope(scope, id), undefined);
    // From a different scope, the entry is visible whenever it exists.
    assert.deepEqual(index.getOutsideScope("sparse:other", id), expected);
  }

  // Reopen and verify exact state and record ordering.
  const storedAfter = assertStoredFormat(stored.getText());
  const expectedRecordScopes = [
    ...initialOrder.filter((_, i) => i % 4 !== 0).map(({ scope }) => scope),
    ...Array.from(
      { length: 10 },
      (_, k) => `sparse:${String(scopeCount + k).padStart(3, "0")}`,
    ),
  ];
  assert.deepEqual(
    storedAfter.records.map((r) => r.scope),
    expectedRecordScopes,
  );

  const reopened = await openLocalIndex(stored.file);
  assert.deepEqual(reopened.all(), expectedAll);
  assert.deepEqual(reopened.shareable(), expectedShareable);
  assert.equal(
    reopened.getOutsideScope("sparse:001", "skill:sparse-001"),
    undefined,
  );
  assert.deepEqual(
    reopened.getOutsideScope("sparse:000", "skill:sparse-001"),
    expectedById.get("skill:sparse-001"),
  );
});

test("highly shared IDs preserve ordering, privacy propagation, saved precedence, and version replacement", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);

  const sharedScopes = Array.from({ length: 12 }, (_, i) => `team:${i}`);
  // Put shared-a (v1) in every scope; team:5 marks it private.
  // Put shared-b (v1) in every scope with distinct source labels.
  await index.replaceScopes(
    sharedScopes.map((scope, i) => ({
      scope,
      entries: [
        makeEntry("shared-a", {
          version: "1.0.0",
          sources: [`a-src-${i}`],
          description: i === 2 ? "from-team-2" : undefined,
          private: i === 5,
        }),
        makeEntry("shared-b", {
          version: "1.0.0",
          sources: [`b-src-${i}`, `b-extra-${i}`],
        }),
      ],
    })),
  );

  // shared-a is private across all scopes because team:5 marked it private.
  assert.equal(index.get("shared-a").private, true);
  assert.equal(index.get("shared-a").description, "from-team-2");
  assert.deepEqual(
    index.get("shared-a").sources.value,
    sharedScopes.map((_, i) => `a-src-${i}`),
  );
  // shared-b has 24 distinct source labels; merged output keeps first 20 in order.
  assert.equal(index.get("shared-b").sources.value.length, 20);
  assert.deepEqual(
    index.get("shared-b").sources.value,
    sharedScopes.flatMap((_, i) => [`b-src-${i}`, `b-extra-${i}`]).slice(0, 20),
  );
  // Only shared-b is shareable.
  assert.deepEqual(
    index.shareable().map((e) => e.id),
    ["shared-b"],
  );

  // Version replacement of shared-a via a single scope removes v1 from ALL other scopes
  // while keeping private: true because team:5 had it private.
  await index.replaceScope("team:0", [
    makeEntry("shared-a", {
      version: "2.0.0",
      sources: ["a-v2"],
      description: "v2-desc",
      private: false,
    }),
  ]);

  const sharedA = index.get("shared-a");
  assert.equal(sharedA.version, "2.0.0");
  assert.equal(sharedA.private, true);
  assert.deepEqual(sharedA.sources.value, ["a-v2"]);
  assert.equal(sharedA.description, "v2-desc");
  // All other scopes lost shared-a v1, so outside team:0 it is gone.
  assert.equal(index.getOutsideScope("team:0", "shared-a"), undefined);
  // Outside team:0, shared-b still exists from team:1..team:11.
  assert.equal(index.getOutsideScope("team:0", "shared-b").id, "shared-b");
  assert.deepEqual(
    index.getOutsideScope("team:0", "shared-b").sources.value,
    sharedScopes
      .slice(1)
      .flatMap((_, idx) => [`b-src-${idx + 1}`, `b-extra-${idx + 1}`])
      .slice(0, 20),
  );

  // Ephemeral newer version of shared-b must NOT erase saved v1 copies in other scopes.
  await index.replaceScope("search:temp", [
    makeEntry("shared-b", {
      version: "9.9.9",
      sources: ["ephemeral-src"],
      description: "temp-only-text",
      mayBeSaved: false,
      private: true,
    }),
  ]);

  // Memory keeps saved version/mayBeSaved precedence, marks shared-b private,
  // and lets the ephemeral copy fill the absent description in memory only.
  const bAfterTemp = index.get("shared-b");
  assert.equal(bAfterTemp.version, "1.0.0");
  assert.equal(bAfterTemp.mayBeSaved, true);
  assert.equal(bAfterTemp.private, true);
  assert.equal(bAfterTemp.description, "temp-only-text");
  assert.deepEqual(index.shareable(), []);

  // Raw file must not contain ephemeral text or version.
  const raw = stored.getText();
  assert.equal(raw.includes("temp-only-text"), false);
  assert.equal(raw.includes("ephemeral-src"), false);
  assert.equal(raw.includes("9.9.9"), false);
  assertStoredFormat(raw);

  // Reopen: saved copies survive with private: true, ephemeral text is absent.
  const reopened = await openLocalIndex(stored.file);
  assert.equal(reopened.get("shared-a").version, "2.0.0");
  assert.equal(reopened.get("shared-a").private, true);
  assert.equal(reopened.get("shared-b").version, "1.0.0");
  assert.equal(reopened.get("shared-b").private, true);
  assert.equal(reopened.get("shared-b").description, undefined);
  assert.deepEqual(reopened.shareable(), []);
  assert.equal(reopened.getOutsideScope("team:0", "shared-a"), undefined);
  assert.equal(reopened.getOutsideScope("team:0", "shared-b").private, true);
});

test("multiple revisions, scope retirement, and ephemeral refresh keep consistent state", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);

  // Revision 1: seed three scopes plus an ephemeral-only entry in memory.
  await index.replaceScopes([
    {
      scope: "s1",
      entries: [
        makeEntry("id:1", { version: "1", sources: ["s1-v1"] }),
        makeEntry("id:2", { version: "1", sources: ["s1-2"], private: true }),
      ],
    },
    {
      scope: "s2",
      entries: [
        makeEntry("id:2", { version: "1", sources: ["s2-2"] }),
        makeEntry("id:3", { version: "1", sources: ["s2-3"] }),
      ],
    },
    {
      scope: "s3",
      entries: [makeEntry("id:3", { version: "1", sources: ["s3-3"] })],
    },
  ]);
  await index.add("search", [
    makeEntry("id:ephemeral", {
      version: "1",
      sources: ["tmp"],
      mayBeSaved: false,
      description: "in-memory-only",
    }),
  ]);

  assert.deepEqual(
    index.all().map((e) => e.id),
    ["id:1", "id:2", "id:3", "id:ephemeral"],
  );
  assert.equal(index.getOutsideScope("other", "id:ephemeral"), undefined);
  assert.deepEqual(
    index.shareable().map((e) => e.id),
    ["id:1", "id:3", "id:ephemeral"],
  );

  // Revision 2: refresh s1 with a newer version of id:1 (ephemeral) and drop id:2.
  // Because s1 previously had a saved id:1, refresh protects it.
  await index.refresh("s1", [
    makeEntry("id:1", {
      version: "2",
      sources: ["s1-ephemeral"],
      mayBeSaved: false,
      description: "blocked-by-saved",
    }),
  ]);
  assert.equal(index.get("id:1").version, "1");
  assert.equal(index.get("id:1").mayBeSaved, true);
  assert.deepEqual(index.get("id:1").sources.value, ["s1-v1"]);
  // id:2 still exists in s2 and remains private from revision 1.
  assert.equal(index.get("id:2").private, true);
  assert.deepEqual(index.get("id:2").sources.value, ["s2-2"]);
  // id:ephemeral in search scope survived unrelated refresh.
  assert.equal(index.get("id:ephemeral").description, "in-memory-only");

  // Revision 3: bulk replace s2 (retire) and s3 (upgrade id:3 to v2) and search (clear).
  await index.replaceScopes([
    { scope: "s2", entries: [] },
    {
      scope: "s3",
      entries: [
        makeEntry("id:3", {
          version: "2",
          sources: ["s3-v2"],
          description: "upgraded",
        }),
      ],
    },
    { scope: "search", entries: [] },
  ]);

  assert.deepEqual(
    index.all().map((e) => e.id),
    ["id:1", "id:3"],
  );
  assert.equal(index.get("id:2"), undefined);
  assert.equal(index.get("id:ephemeral"), undefined);
  assert.equal(index.get("id:3").version, "2");
  assert.equal(index.get("id:3").description, "upgraded");
  assert.equal(index.getOutsideScope("s3", "id:3"), undefined);
  assert.equal(index.getOutsideScope("s1", "id:3").version, "2");
  assert.deepEqual(
    index.shareable().map((e) => e.id),
    ["id:1", "id:3"],
  );

  // Revision 4: retire remaining scopes.
  await index.replaceScopes([
    { scope: "s1", entries: [] },
    { scope: "s3", entries: [] },
  ]);
  assert.deepEqual(index.all(), []);
  assert.deepEqual(index.shareable(), []);

  const parsed = assertStoredFormat(stored.getText());
  assert.deepEqual(parsed.records, []);
  const reopened = await openLocalIndex(stored.file);
  assert.deepEqual(reopened.all(), []);
  assert.deepEqual(reopened.shareable(), []);
});

test("injected storage failure during bulk replace leaves memory and disk untouched and retry succeeds", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);

  const scopes = Array.from({ length: 40 }, (_, i) => `pkg:${i}`);
  await index.replaceScopes(
    scopes.map((scope, i) => ({
      scope,
      entries: [
        makeEntry(`item:${String(i).padStart(2, "0")}`, {
          version: "1",
          sources: [`s-${i}`],
          private: i % 5 === 0,
        }),
        makeEntry("shared:hub", {
          version: "1",
          sources: [`hub-${i}`],
        }),
      ],
    })),
  );

  const snapshotText = stored.getText();
  const snapshotAll = index.all();
  const snapshotShareable = index.shareable();
  const snapshotOutside = index.getOutsideScope("pkg:0", "shared:hub");

  const nextBatch = [
    { scope: "pkg:0", entries: [] },
    {
      scope: "pkg:1",
      entries: [
        makeEntry("item:01", { version: "2", sources: ["s-1-v2"] }),
        makeEntry("shared:hub", {
          version: "2",
          sources: ["hub-v2"],
          private: true,
        }),
      ],
    },
    {
      scope: "pkg:new",
      entries: [makeEntry("item:new", { version: "1", sources: ["new"] })],
    },
  ];

  // Inject failure on replace.
  stored.failNextWrite();
  await assert.rejects(
    index.replaceScopes(nextBatch),
    /injected storage failure/,
  );

  // Neither disk nor in-memory index changed.
  assert.equal(stored.getText(), snapshotText);
  assert.deepEqual(index.all(), snapshotAll);
  assert.deepEqual(index.shareable(), snapshotShareable);
  assert.deepEqual(
    index.getOutsideScope("pkg:0", "shared:hub"),
    snapshotOutside,
  );
  assert.equal(index.get("item:new"), undefined);

  const afterFailure = await openLocalIndex(stored.file);
  assert.deepEqual(afterFailure.all(), snapshotAll);
  assert.deepEqual(afterFailure.shareable(), snapshotShareable);
  assert.deepEqual(
    afterFailure.getOutsideScope("pkg:0", "shared:hub"),
    snapshotOutside,
  );

  // Retry succeeds and publishes the entire batch.
  await index.replaceScopes(nextBatch);
  assertStoredFormat(stored.getText());
  assert.equal(index.get("item:00"), undefined);
  assert.equal(index.get("item:01").version, "2");
  assert.equal(index.get("item:new").version, "1");
  assert.equal(index.get("shared:hub").version, "2");
  assert.equal(index.get("shared:hub").private, true);
  assert.equal(index.getOutsideScope("pkg:1", "shared:hub"), undefined);
  assert.equal(
    index.shareable().some((e) => e.id === "shared:hub"),
    false,
  );

  const reopened = await openLocalIndex(stored.file);
  assert.deepEqual(reopened.all(), index.all());
  assert.deepEqual(reopened.shareable(), index.shareable());
  assert.equal(reopened.getOutsideScope("pkg:1", "shared:hub"), undefined);
  assert.equal(reopened.get("item:new").version, "1");
});

test("replaces duplicate same-scope entries in a single batch and maintains lookup across intra-batch updates", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);

  await index.replaceScopes([
    {
      scope: "a",
      entries: [
        makeEntry("x", {
          version: "1",
          sources: ["first"],
          description: "from-first",
        }),
        makeEntry("x", {
          version: "1",
          sources: ["second"],
        }),
        makeEntry("x", {
          version: "2",
          sources: ["v2-first"],
          private: true,
        }),
        makeEntry("x", {
          version: "2",
          sources: ["v2-second"],
          description: "v2-desc",
        }),
      ],
    },
    {
      scope: "b",
      entries: [
        makeEntry("x", {
          version: "2",
          sources: ["b-v2"],
        }),
      ],
    },
  ]);

  const entry = index.get("x");
  assert.equal(entry.version, "2");
  assert.equal(entry.private, true);
  assert.equal(entry.description, "v2-desc");
  assert.deepEqual(entry.sources.value, ["v2-first", "v2-second", "b-v2"]);
  assert.deepEqual(index.shareable(), []);
  assert.deepEqual(index.getOutsideScope("a", "x"), {
    ...makeEntry("x", {
      version: "2",
      sources: ["b-v2"],
      private: true,
    }),
  });

  const reopened = await openLocalIndex(stored.file);
  assert.deepEqual(reopened.all(), index.all());
  assert.deepEqual(reopened.shareable(), []);
});
