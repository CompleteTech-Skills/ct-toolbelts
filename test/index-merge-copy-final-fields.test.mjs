import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function largeTasks(prefix, count = 20, origin = "stated") {
  return marked(
    Array.from({ length: count }, (_, index) => ({
      verb: "check",
      object: `${prefix}-task-${index}`,
    })),
    origin,
  );
}

function makeEntry(id, overrides = {}) {
  return {
    id,
    name: overrides.name ?? id,
    kind: overrides.kind ?? marked("skill"),
    sources: overrides.sources ?? marked(["source-a"]),
    private: overrides.private ?? false,
    mayBeSaved: overrides.mayBeSaved ?? true,
    ...(Object.hasOwn(overrides, "description")
      ? { description: overrides.description }
      : {}),
    ...(Object.hasOwn(overrides, "version")
      ? { version: overrides.version }
      : {}),
    ...(Object.hasOwn(overrides, "tasks") ? { tasks: overrides.tasks } : {}),
    ...(Object.hasOwn(overrides, "category")
      ? { category: overrides.category }
      : {}),
    ...(Object.hasOwn(overrides, "useCases")
      ? { useCases: overrides.useCases }
      : {}),
    ...(Object.hasOwn(overrides, "provider")
      ? { provider: overrides.provider }
      : {}),
    ...(Object.hasOwn(overrides, "sourceTags")
      ? { sourceTags: overrides.sourceTags }
      : {}),
    ...(Object.hasOwn(overrides, "sourceCategories")
      ? { sourceCategories: overrides.sourceCategories }
      : {}),
  };
}

async function withFolder(run) {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-merge-copy-final-")),
  );
  try {
    await run(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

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

async function countStructuredClones(run) {
  const original = globalThis.structuredClone;
  let calls = 0;
  globalThis.structuredClone = function countedStructuredClone(value, options) {
    calls++;
    return original.call(this, value, options);
  };
  try {
    const result = await run();
    return { calls, result };
  } finally {
    globalThis.structuredClone = original;
  }
}

test("all, get, getOutsideScope, and shareable preserve scope order, source cap, privacy, and persistence", async () => {
  await withFolder(async (folder) => {
    const filePath = path.join(folder, "local-index.json");
    const index = await openLocalIndex(nodeIndexFile(filePath));

    const ephemeralId = "skill:ephemeral-overlap";
    const sharedId = "skill:shared-public";
    const privateId = "skill:shared-private";

    // Overlapping scopes with large task arrays, missing optional fields, and mixed retention.
    await index.add("scope-a", [
      makeEntry(sharedId, {
        name: "from-a",
        version: "1.0.0",
        description: "description from scope-a",
        tasks: largeTasks("a"),
        category: marked("testing-and-quality", "worked-out"),
        useCases: marked(["use-a-1", "use-a-2"], "worked-out"),
        provider: marked("provider-a", "worked-out"),
        sources: marked(
          Array.from({ length: 12 }, (_, i) => `a-src-${i}`),
          "worked-out",
        ),
        sourceTags: ["tag-a"],
        sourceCategories: ["cat-a"],
      }),
      makeEntry(privateId, {
        name: "private-from-a",
        version: "1.0.0",
        tasks: largeTasks("pa"),
        sources: marked(["p-a"]),
        private: false,
      }),
    ]);

    await index.add("scope-b", [
      // Missing optional fields: description, tasks, category, useCases, provider, sourceTags, sourceCategories
      makeEntry(sharedId, {
        name: "from-b",
        version: "1.0.0",
        sources: marked(
          [
            "a-src-10",
            "a-src-11",
            ...Array.from({ length: 12 }, (_, i) => `b-src-${i}`),
          ],
          "stated",
        ),
      }),
      makeEntry(privateId, {
        name: "private-from-b",
        version: "1.0.0",
        description: "private detail",
        sources: marked(["p-b"]),
        private: true,
      }),
      // Non-savable entry overlapping with a saved entry in scope-c
      makeEntry(ephemeralId, {
        name: "ephemeral-name",
        version: "2.0.0",
        description: "ephemeral description",
        tasks: largeTasks("eph"),
        sources: marked(["eph-src"], "worked-out"),
        mayBeSaved: false,
      }),
    ]);

    await index.add("scope-c", [
      makeEntry(sharedId, {
        name: "from-c",
        version: "1.0.0",
        tasks: largeTasks("c"),
        sourceTags: ["tag-c-1", "tag-c-2"],
        sources: marked(["c-src-late"], "stated"),
      }),
      makeEntry(ephemeralId, {
        name: "saved-name",
        version: "2.0.0",
        category: marked("software-development", "stated"),
        sources: marked(["saved-src"], "stated"),
        mayBeSaved: true,
      }),
    ]);

    const gotShared = index.get(sharedId);
    assert.ok(gotShared);
    assert.equal(gotShared.name, "from-c");
    assert.equal(gotShared.description, "description from scope-a");
    assert.equal(gotShared.tasks.value.length, 20);
    assert.equal(gotShared.tasks.value[0].object, "c-task-0");
    assert.deepEqual(gotShared.category, {
      value: "testing-and-quality",
      origin: "worked-out",
    });
    assert.deepEqual(gotShared.useCases, {
      value: ["use-a-1", "use-a-2"],
      origin: "worked-out",
    });
    assert.deepEqual(gotShared.provider, {
      value: "provider-a",
      origin: "worked-out",
    });
    assert.deepEqual(gotShared.sourceTags, ["tag-c-1", "tag-c-2"]);
    assert.deepEqual(gotShared.sourceCategories, ["cat-a"]);
    assert.equal(gotShared.sources.origin, "stated");
    assert.equal(gotShared.sources.value.length, 20);
    assert.deepEqual(gotShared.sources.value, [
      ...Array.from({ length: 12 }, (_, i) => `a-src-${i}`),
      ...Array.from({ length: 8 }, (_, i) => `b-src-${i}`),
    ]);
    assert.equal(gotShared.private, false);
    assert.equal(gotShared.mayBeSaved, true);

    // Mixed retention: saved entry fields win over unsaved entry fields,
    // while unsaved-only fields still fill gaps in memory.
    const gotEphemeral = index.get(ephemeralId);
    assert.ok(gotEphemeral);
    assert.equal(gotEphemeral.name, "saved-name");
    assert.equal(gotEphemeral.description, "ephemeral description");
    assert.equal(gotEphemeral.tasks.value[0].object, "eph-task-0");
    assert.deepEqual(gotEphemeral.category, {
      value: "software-development",
      origin: "stated",
    });
    assert.equal(gotEphemeral.sources.origin, "stated");
    assert.deepEqual(gotEphemeral.sources.value, ["eph-src", "saved-src"]);
    assert.equal(gotEphemeral.mayBeSaved, true);

    // getOutsideScope excludes the named scope and non-savable entries.
    const outsideA = index.getOutsideScope("scope-a", sharedId);
    assert.ok(outsideA);
    assert.equal(outsideA.name, "from-c");
    assert.equal(outsideA.description, undefined);
    assert.equal(outsideA.sourceCategories, undefined);
    assert.equal(outsideA.sources.value.length, 15);
    assert.equal(outsideA.sources.value[0], "a-src-10");
    assert.equal(outsideA.sources.value.at(-1), "c-src-late");

    const outsideC = index.getOutsideScope("scope-c", ephemeralId);
    assert.equal(outsideC, undefined);

    // all() is sorted by id and agrees with get().
    const allEntries = index.all();
    assert.deepEqual(
      allEntries.map((item) => item.id),
      [ephemeralId, privateId, sharedId],
    );
    assert.deepEqual(allEntries[2], gotShared);

    // shareable() excludes private entries.
    const shareableEntries = index.shareable();
    assert.deepEqual(
      shareableEntries.map((item) => item.id),
      [ephemeralId, sharedId],
    );

    // File format and persistence rules remain unchanged.
    const stored = JSON.parse(await readFile(filePath, "utf8"));
    assert.equal(stored.version, 1);
    assert.equal(
      stored.records.some((record) => record.entry.mayBeSaved === false),
      false,
    );
    assert.equal(
      stored.records.some(
        (record) => record.entry.description === "ephemeral description",
      ),
      false,
    );
  });
});

test("mutating returned nested values from all, get, getOutsideScope, and shareable leaves later reads independent", async () => {
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);
  const id = "skill:mutation-isolation";

  await index.add("scope-1", [
    makeEntry(id, {
      name: "one",
      version: "1.0.0",
      tasks: largeTasks("m1", 3),
      category: marked("testing-and-quality", "stated"),
      useCases: marked(["uc-1"], "stated"),
      provider: marked("prov-1", "stated"),
      sources: marked(["src-1"], "stated"),
      sourceTags: ["tag-1"],
      sourceCategories: ["cat-1"],
    }),
  ]);
  await index.add("scope-2", [
    makeEntry(id, {
      name: "two",
      version: "1.0.0",
      sources: marked(["src-2"], "stated"),
      sourceTags: ["tag-2"],
    }),
  ]);

  const mutate = (entry) => {
    entry.kind.value = "tool";
    entry.sources.value.push("tampered-source");
    entry.tasks.value[0].object = "tampered-task";
    entry.tasks.value.push({ verb: "delete", object: "everything" });
    entry.category.value = "other";
    entry.useCases.value.push("tampered-use-case");
    entry.provider.value = "tampered-provider";
    entry.sourceTags.push("tampered-tag");
    entry.sourceCategories.push("tampered-category");
  };

  for (const read of [
    () => index.get(id),
    () => index.getOutsideScope("scope-2", id),
    () => index.all()[0],
    () => index.shareable()[0],
  ]) {
    mutate(read());
    const fresh = index.get(id);
    assert.equal(fresh.kind.value, "skill");
    assert.deepEqual(fresh.sources.value, ["src-1", "src-2"]);
    assert.equal(fresh.tasks.value.length, 3);
    assert.equal(fresh.tasks.value[0].object, "m1-task-0");
    assert.equal(fresh.category.value, "testing-and-quality");
    assert.deepEqual(fresh.useCases.value, ["uc-1"]);
    assert.equal(fresh.provider.value, "prov-1");
    assert.deepEqual(fresh.sourceTags, ["tag-2"]);
    assert.deepEqual(fresh.sourceCategories, ["cat-1"]);
  }

  assert.equal(stored.getText().includes("tampered"), false);
});

test("10,000 overlapping synthetic entries avoid intermediate structuredClone calls", async () => {
  const count = 10_000;
  const scopeNames = ["scope-1", "scope-2", "scope-3"];
  const stored = memoryFile();
  const index = await openLocalIndex(stored.file);

  const scopes = scopeNames.map((scope, scopeIndex) => ({
    scope,
    entries: Array.from({ length: count }, (_, i) => {
      const id = `skill:perf-${String(i).padStart(5, "0")}`;
      return makeEntry(id, {
        name: `entry-${i}-s${scopeIndex}`,
        version: "1.0.0",
        description: `description ${i} from ${scope}`,
        tasks: largeTasks(`s${scopeIndex}`, 5),
        useCases: marked([`uc-${scopeIndex}-a`, `uc-${scopeIndex}-b`]),
        sources: marked([`${scope}-src-${i % 7}`]),
        sourceTags: [`tag-${scopeIndex}`],
        ...(scopeIndex === 0
          ? {
              category: marked("software-development"),
              provider: marked("provider-0"),
              sourceCategories: ["cat-0"],
            }
          : {}),
      });
    }),
  }));

  await index.replaceScopes(scopes);

  const allMeasured = await countStructuredClones(() => index.all());
  assert.equal(allMeasured.result.length, count);
  assert.equal(allMeasured.result[0].name, "entry-0-s2");
  assert.equal(allMeasured.result[0].category.value, "software-development");
  assert.deepEqual(allMeasured.result[0].sources.value, [
    "scope-1-src-0",
    "scope-2-src-0",
    "scope-3-src-0",
  ]);
  assert.equal(allMeasured.calls, 0);

  const getMeasured = await countStructuredClones(() =>
    index.get("skill:perf-00000"),
  );
  assert.equal(getMeasured.result.name, "entry-0-s2");
  assert.equal(getMeasured.calls, 0);

  const outsideMeasured = await countStructuredClones(() =>
    index.getOutsideScope("scope-3", "skill:perf-00000"),
  );
  assert.equal(outsideMeasured.result.name, "entry-0-s1");
  assert.equal(outsideMeasured.calls, 0);

  const shareableMeasured = await countStructuredClones(() =>
    index.shareable(),
  );
  assert.equal(shareableMeasured.result.length, count);
  assert.equal(shareableMeasured.calls, 0);
});
