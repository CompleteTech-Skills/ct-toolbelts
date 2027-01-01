import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry({
  id = "skill:shared",
  name,
  description,
  version = "1.0.0",
  kind = "skill",
  kindOrigin = "stated",
  category,
  categoryOrigin = "stated",
  provider,
  providerOrigin = "stated",
  useCases,
  useCasesOrigin = "worked-out",
  tasks,
  tasksOrigin = "worked-out",
  sources,
  sourcesOrigin = "stated",
  sourceTags,
  sourceCategories,
  private: isPrivate = false,
  mayBeSaved = true,
}) {
  const value = {
    id,
    name,
    version,
    kind: marked(kind, kindOrigin),
    sources: marked(sources, sourcesOrigin),
    private: isPrivate,
    mayBeSaved,
  };
  if (description !== undefined) value.description = description;
  if (category !== undefined) value.category = marked(category, categoryOrigin);
  if (provider !== undefined) value.provider = marked(provider, providerOrigin);
  if (useCases !== undefined) value.useCases = marked(useCases, useCasesOrigin);
  if (tasks !== undefined) value.tasks = marked(tasks, tasksOrigin);
  if (sourceTags !== undefined) value.sourceTags = sourceTags;
  if (sourceCategories !== undefined) value.sourceCategories = sourceCategories;
  return value;
}

function memoryIndexFile() {
  let text;
  return {
    async read() {
      return text;
    },
    async replace(next) {
      text = next;
    },
    snapshot() {
      return text;
    },
  };
}

function readPersisted(text) {
  assert.equal(typeof text, "string", "expected persisted index JSON text");
  const parsed = JSON.parse(text);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));
  return parsed.records;
}

function persistedScopeOrder(records) {
  const order = [];
  for (const record of records) {
    if (!order.includes(record.scope)) order.push(record.scope);
  }
  return order;
}

async function seedPair(keptOpen, reopenedSeed) {
  const initialFirst = makeEntry({
    name: "Initial First",
    description: "Initial entry in scope:first.",
    version: "1.0.0",
    kind: "skill",
    kindOrigin: "stated",
    category: "research-and-search",
    categoryOrigin: "stated",
    provider: "first-initial-provider",
    providerOrigin: "stated",
    sources: ["first-initial"],
    sourcesOrigin: "stated",
    sourceTags: ["initial-tag"],
    private: false,
    mayBeSaved: true,
  });
  const surviving = makeEntry({
    name: "Surviving Entry",
    description: "Entry that survives the empty replacement.",
    version: "1.0.0",
    kind: "skill",
    kindOrigin: "worked-out",
    category: "software-development",
    categoryOrigin: "worked-out",
    provider: "surviving-provider",
    providerOrigin: "worked-out",
    useCases: ["surviving use case"],
    useCasesOrigin: "worked-out",
    tasks: [{ verb: "inspect", object: "surviving scope" }],
    tasksOrigin: "worked-out",
    sources: ["surviving-source", "shared-source"],
    sourcesOrigin: "worked-out",
    sourceTags: ["surviving-tag"],
    sourceCategories: ["surviving-cat"],
    private: false,
    mayBeSaved: true,
  });
  const stable = makeEntry({
    id: "skill:stable",
    name: "Stable Entry",
    description: "Unrelated entry in scope:stable.",
    sources: ["stable-source"],
    private: false,
    mayBeSaved: true,
  });

  for (const index of [keptOpen, reopenedSeed]) {
    await index.add("scope:first", [initialFirst]);
    await index.add("scope:surviving", [surviving]);
    await index.add("scope:stable", [stable]);
  }
  return { initialFirst, surviving, stable };
}

function assertViewsEqual(actual, expected, ids, scopes, label) {
  for (const id of ids) {
    assert.deepEqual(actual.get(id), expected.get(id), `${label}: get(${id})`);
    for (const scope of scopes) {
      assert.deepEqual(
        actual.getOutsideScope(scope, id),
        expected.getOutsideScope(scope, id),
        `${label}: getOutsideScope(${scope}, ${id})`,
      );
    }
  }
  assert.deepEqual(actual.all(), expected.all(), `${label}: all()`);
  assert.deepEqual(
    actual.shareable(),
    expected.shareable(),
    `${label}: shareable()`,
  );
}

const emptyMethods = [
  {
    name: "refresh",
    empty: (index, scope) => index.refresh(scope, []),
  },
  {
    name: "replaceScope",
    empty: (index, scope) => index.replaceScope(scope, []),
  },
  {
    name: "replaceScopes",
    empty: (index, scope) => index.replaceScopes([{ scope, entries: [] }]),
  },
];

for (const method of emptyMethods) {
  for (const repopulatedPrivate of [false, true]) {
    test(`empty ${method.name} keeps reopened and open histories consistent after repopulation (private=${repopulatedPrivate})`, async () => {
      const fileOpen = memoryIndexFile();
      const fileReopened = memoryIndexFile();
      const keptOpen = await openLocalIndex(fileOpen);
      const reopenedSeed = await openLocalIndex(fileReopened);

      await seedPair(keptOpen, reopenedSeed);
      assert.equal(
        fileOpen.snapshot(),
        fileReopened.snapshot(),
        "seeded files must start identical",
      );
      assert.deepEqual(
        persistedScopeOrder(readPersisted(fileOpen.snapshot())),
        ["scope:first", "scope:surviving", "scope:stable"],
      );

      await method.empty(keptOpen, "scope:first");
      await method.empty(reopenedSeed, "scope:first");

      // Reopen the second history at the point where the emptied scope vanished on disk.
      const reopened = await openLocalIndex(fileReopened);

      assert.deepEqual(
        persistedScopeOrder(readPersisted(fileOpen.snapshot())),
        ["scope:surviving", "scope:stable"],
      );
      assert.equal(
        fileOpen.snapshot(),
        fileReopened.snapshot(),
        "files after emptying must remain identical",
      );

      const repopulated = makeEntry({
        name: "Repopulated First",
        description: "Fresh entry written back into scope:first.",
        version: "1.0.0",
        kind: "skill",
        kindOrigin: "stated",
        category: "testing-and-quality",
        categoryOrigin: "stated",
        // Omit provider, useCases, tasks, and sourceCategories to observe merge fallback from surviving scope.
        sources: ["shared-source", "repopulated-first"],
        sourcesOrigin: "stated",
        sourceTags: ["repopulated-tag"],
        private: repopulatedPrivate,
        mayBeSaved: true,
      });

      await keptOpen.add("scope:first", [repopulated]);
      await reopened.add("scope:first", [repopulated]);

      const persistedOpen = readPersisted(fileOpen.snapshot());
      const persistedReopened = readPersisted(fileReopened.snapshot());
      assert.deepEqual(persistedOpen, persistedReopened);
      assert.deepEqual(persistedScopeOrder(persistedOpen), [
        "scope:surviving",
        "scope:stable",
        "scope:first",
      ]);

      const ids = ["skill:shared", "skill:stable"];
      const scopes = ["scope:first", "scope:surviving", "scope:stable"];
      assertViewsEqual(
        keptOpen,
        reopened,
        ids,
        scopes,
        "live keptOpen vs reopened",
      );

      // Verify merged metadata, provenance, source order, and privacy match the persisted order.
      const sharedOpen = keptOpen.get("skill:shared");
      assert.ok(sharedOpen);
      assert.equal(sharedOpen.name, "Repopulated First");
      assert.equal(
        sharedOpen.description,
        "Fresh entry written back into scope:first.",
      );
      assert.deepEqual(sharedOpen.kind, marked("skill", "stated"));
      assert.deepEqual(
        sharedOpen.category,
        marked("testing-and-quality", "stated"),
      );
      assert.deepEqual(
        sharedOpen.provider,
        marked("surviving-provider", "worked-out"),
      );
      assert.deepEqual(
        sharedOpen.useCases,
        marked(["surviving use case"], "worked-out"),
      );
      assert.deepEqual(
        sharedOpen.tasks,
        marked([{ verb: "inspect", object: "surviving scope" }], "worked-out"),
      );
      assert.deepEqual(sharedOpen.sourceTags, ["repopulated-tag"]);
      assert.deepEqual(sharedOpen.sourceCategories, ["surviving-cat"]);
      assert.deepEqual(sharedOpen.sources, {
        value: ["surviving-source", "shared-source", "repopulated-first"],
        origin: "stated",
      });
      assert.equal(sharedOpen.private, repopulatedPrivate);

      const outsideFirst = keptOpen.getOutsideScope(
        "scope:first",
        "skill:shared",
      );
      assert.ok(outsideFirst);
      assert.equal(outsideFirst.name, "Surviving Entry");
      assert.deepEqual(outsideFirst.sources, {
        value: ["surviving-source", "shared-source"],
        origin: "worked-out",
      });
      assert.equal(outsideFirst.private, repopulatedPrivate);

      const outsideSurviving = keptOpen.getOutsideScope(
        "scope:surviving",
        "skill:shared",
      );
      assert.ok(outsideSurviving);
      assert.equal(outsideSurviving.name, "Repopulated First");
      assert.deepEqual(outsideSurviving.sources, {
        value: ["shared-source", "repopulated-first"],
        origin: "stated",
      });
      assert.equal(outsideSurviving.private, repopulatedPrivate);

      const reloadedOpen = await openLocalIndex(fileOpen);
      const reloadedReopened = await openLocalIndex(fileReopened);

      assertViewsEqual(
        reloadedOpen,
        reloadedReopened,
        ids,
        scopes,
        "reloadedOpen vs reloadedReopened",
      );
      assertViewsEqual(
        keptOpen,
        reloadedOpen,
        ids,
        scopes,
        "keptOpen vs reloadedOpen",
      );
      assertViewsEqual(
        reopened,
        reloadedReopened,
        ids,
        scopes,
        "reopened vs reloadedReopened",
      );
    });
  }
}

test("memory-only control stays unpersisted and preserves persisted order on reload", async () => {
  const fileOpen = memoryIndexFile();
  const fileReopened = memoryIndexFile();
  const keptOpen = await openLocalIndex(fileOpen);
  const reopenedSeed = await openLocalIndex(fileReopened);

  await seedPair(keptOpen, reopenedSeed);
  await keptOpen.refresh("scope:first", []);
  await reopenedSeed.refresh("scope:first", []);

  // Reopen the second history without the memory-only control entries.
  const reopened = await openLocalIndex(fileReopened);

  const memoryOnlyShared = makeEntry({
    id: "skill:shared",
    name: "Memory-Only Shared",
    description: "Transient entry that must never be persisted.",
    version: "1.0.0",
    kind: "skill",
    kindOrigin: "worked-out",
    sources: ["memory-shared"],
    sourcesOrigin: "worked-out",
    private: false,
    mayBeSaved: false,
  });
  const memoryOnlyPrivate = makeEntry({
    id: "skill:memory-control",
    name: "Memory-Only Private Control",
    description: "Transient private control entry.",
    version: "1.0.0",
    sources: ["memory-private"],
    sourcesOrigin: "worked-out",
    private: true,
    mayBeSaved: false,
  });

  await keptOpen.add("scope:memory", [memoryOnlyShared, memoryOnlyPrivate]);

  // Memory-only entries appear in live get/all on keptOpen, never in getOutsideScope or on disk.
  assert.equal(keptOpen.get("skill:memory-control")?.mayBeSaved, false);
  assert.equal(
    keptOpen.getOutsideScope("scope:surviving", "skill:memory-control"),
    undefined,
  );
  assert.equal(
    keptOpen.shareable().some((item) => item.id === "skill:memory-control"),
    false,
  );
  assert.deepEqual(keptOpen.get("skill:shared")?.sources, {
    value: ["memory-shared", "surviving-source", "shared-source"],
    origin: "worked-out",
  });

  const repopulated = makeEntry({
    name: "Repopulated First",
    description: "Saved entry written back into scope:first.",
    version: "1.0.0",
    kind: "skill",
    kindOrigin: "stated",
    category: "testing-and-quality",
    categoryOrigin: "stated",
    sources: ["repopulated-first"],
    sourcesOrigin: "stated",
    private: false,
    mayBeSaved: true,
  });

  await keptOpen.add("scope:first", [repopulated]);
  await reopened.add("scope:first", [repopulated]);

  // Persisted JSON must be identical and omit all memory-only entries.
  const persistedOpen = readPersisted(fileOpen.snapshot());
  const persistedReopened = readPersisted(fileReopened.snapshot());
  assert.deepEqual(persistedOpen, persistedReopened);
  assert.deepEqual(persistedScopeOrder(persistedOpen), [
    "scope:surviving",
    "scope:stable",
    "scope:first",
  ]);
  for (const forbidden of [
    "memory-shared",
    "memory-private",
    "skill:memory-control",
  ]) {
    assert.equal(
      fileOpen.snapshot().includes(forbidden),
      false,
      `memory-only token must not be persisted: ${forbidden}`,
    );
  }

  // While keptOpen is still live, memory-only shared precedes saveable entries in get/all,
  // while getOutsideScope matches the reopened history because it ignores memory-only entries.
  assert.deepEqual(keptOpen.get("skill:shared")?.sources, {
    value: [
      "memory-shared",
      "surviving-source",
      "shared-source",
      "repopulated-first",
    ],
    origin: "stated",
  });
  assert.deepEqual(reopened.get("skill:shared")?.sources, {
    value: ["surviving-source", "shared-source", "repopulated-first"],
    origin: "stated",
  });
  for (const scope of [
    "scope:first",
    "scope:surviving",
    "scope:stable",
    "scope:memory",
  ]) {
    assert.deepEqual(
      keptOpen.getOutsideScope(scope, "skill:shared"),
      reopened.getOutsideScope(scope, "skill:shared"),
      `live getOutsideScope(${scope}) ignores memory-only entry`,
    );
  }

  // After reloading both histories, both views match each other and the persisted order.
  const reloadedOpen = await openLocalIndex(fileOpen);
  const reloadedReopened = await openLocalIndex(fileReopened);
  const ids = ["skill:shared", "skill:stable", "skill:memory-control"];
  const scopes = [
    "scope:first",
    "scope:surviving",
    "scope:stable",
    "scope:memory",
  ];
  assertViewsEqual(
    reloadedOpen,
    reloadedReopened,
    ids,
    scopes,
    "reloadedOpen vs reloadedReopened",
  );
  assert.equal(reloadedOpen.get("skill:memory-control"), undefined);
  assert.deepEqual(reloadedOpen.get("skill:shared")?.sources, {
    value: ["surviving-source", "shared-source", "repopulated-first"],
    origin: "stated",
  });
});
