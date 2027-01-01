import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value, origin = "stated") => ({ value, origin });

function makeEntry({
  id,
  name = id,
  kind = "skill",
  version = "1.0.0",
  description,
  tasks = [{ verb: "check", object: "site" }],
  sources = ["catalog"],
  useCases = ["before release"],
  sourceTags = ["alpha"],
  sourceCategories = ["testing"],
  isPrivate = false,
  mayBeSaved = true,
}) {
  return {
    id,
    name,
    kind: marked(kind),
    version,
    tasks: marked(tasks.map((task) => ({ ...task }))),
    sources: marked([...sources]),
    useCases: marked([...useCases]),
    sourceTags: [...sourceTags],
    sourceCategories: [...sourceCategories],
    private: isPrivate,
    mayBeSaved,
    ...(description === undefined ? {} : { description }),
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function createControllableMemoryFile(initial) {
  let text = initial;
  let pendingReadGate;
  let pendingReplaceGate;
  let replaceCount = 0;

  const file = {
    async read() {
      const snapshot = text;
      if (pendingReadGate) {
        const gate = pendingReadGate;
        pendingReadGate = undefined;
        gate.started.resolve(snapshot);
        await gate.decision.promise;
      }
      return snapshot;
    },
    async replace(nextText) {
      replaceCount += 1;
      if (pendingReplaceGate) {
        const gate = pendingReplaceGate;
        pendingReplaceGate = undefined;
        gate.started.resolve(nextText);
        await gate.decision.promise;
      }
      text = nextText;
    },
  };

  return {
    file,
    getText() {
      return text;
    },
    getReplaceCount() {
      return replaceCount;
    },
    pauseNextRead() {
      const started = createDeferred();
      const decision = createDeferred();
      pendingReadGate = { started, decision };
      return {
        started: started.promise,
        release() {
          decision.resolve();
        },
        fail(error) {
          decision.reject(error);
        },
      };
    },
    pauseNextReplace() {
      const started = createDeferred();
      const decision = createDeferred();
      pendingReplaceGate = { started, decision };
      return {
        started: started.promise,
        release() {
          decision.resolve();
        },
        fail(error) {
          decision.reject(error);
        },
      };
    },
  };
}

function mutateEntryInPlace(entry, suffix) {
  entry.version = `9.9.${suffix}`;
  entry.private = !entry.private;
  entry.mayBeSaved = !entry.mayBeSaved;
  entry.name = `Mutated ${suffix}`;
  entry.sources.origin =
    entry.sources.origin === "stated" ? "worked-out" : "stated";
  entry.sources.value[0] = `mutated-source-${suffix}`;
  entry.sources.value.push(`extra-source-${suffix}`);
  entry.tasks.origin =
    entry.tasks.origin === "stated" ? "worked-out" : "stated";
  entry.tasks.value[0].verb = "rewrite";
  entry.tasks.value[0].object = `mutated-${suffix}`;
  entry.tasks.value.push({ verb: "leak", object: `draft-${suffix}` });
  entry.useCases.value[0] = `mutated-case-${suffix}`;
  entry.sourceTags[0] = `mutated-tag-${suffix}`;
  entry.sourceCategories[0] = `mutated-category-${suffix}`;
}

function assertSnapshotMatches(index, expectedAll, ids) {
  const expectedShareable = expectedAll.filter((entry) => !entry.private);
  assert.deepEqual(index.all(), expectedAll);
  assert.deepEqual(index.shareable(), expectedShareable);
  for (const id of ids) {
    const expected = expectedAll.find((entry) => entry.id === id);
    assert.deepEqual(index.get(id), expected, `get(${id})`);
  }
}

test("single-scope replaceScope ignores caller mutations while replace is paused", async () => {
  const storage = createControllableMemoryFile();
  const index = await openLocalIndex(storage.file);

  const seed = makeEntry({
    id: "skill:seed",
    name: "Seed Skill",
    version: "0.1.0",
    sources: ["seed"],
    tasks: [{ verb: "scan", object: "draft" }],
  });
  await index.replaceScope("scope-a", [seed]);
  const textBefore = storage.getText();

  const accepted = makeEntry({
    id: "skill:alpha",
    name: "Alpha Skill",
    version: "1.0.0",
    sources: ["listing-a"],
    tasks: [{ verb: "check", object: "links" }],
    isPrivate: false,
    mayBeSaved: true,
  });
  const callerEntries = [accepted];
  const expectedSnapshot = structuredClone([accepted]);

  const gate = storage.pauseNextReplace();
  const writePromise = index.replaceScope("scope-a", callerEntries);
  const serialized = await gate.started;

  // Storage must still hold the previous snapshot while paused.
  assert.equal(storage.getText(), textBefore);
  const parsed = JSON.parse(serialized);
  assert.equal(parsed.version, 1);
  assert.ok(Array.isArray(parsed.records));

  // Mutate nested fields and reuse the caller's array before completing the write.
  mutateEntryInPlace(callerEntries[0], "1");
  callerEntries.push(
    makeEntry({
      id: "skill:intruder",
      name: "Intruder Skill",
      version: "8.0.0",
      sources: ["intruder"],
      isPrivate: true,
    }),
  );

  gate.release();
  await writePromise;

  assertSnapshotMatches(index, expectedSnapshot, [
    "skill:alpha",
    "skill:seed",
    "skill:intruder",
  ]);
  const reopened = await openLocalIndex(storage.file);
  assertSnapshotMatches(reopened, expectedSnapshot, [
    "skill:alpha",
    "skill:seed",
    "skill:intruder",
  ]);
});

test("single-scope replaceScope ignores caller mutations while read is paused after preparation", async () => {
  const storage = createControllableMemoryFile();
  const index = await openLocalIndex(storage.file);

  const accepted = makeEntry({
    id: "skill:beta",
    name: "Beta Skill",
    version: "1.2.0",
    sources: ["listing-b"],
    tasks: [{ verb: "audit", object: "forms" }],
    isPrivate: false,
    mayBeSaved: true,
  });
  const callerEntries = [accepted];
  const expectedSnapshot = structuredClone([accepted]);

  const gate = storage.pauseNextRead();
  const writePromise = index.replaceScope("scope-b", callerEntries);
  await gate.started;

  mutateEntryInPlace(callerEntries[0], "read-pause");
  callerEntries.length = 0;

  gate.release();
  await writePromise;

  assertSnapshotMatches(index, expectedSnapshot, ["skill:beta"]);
  const reopened = await openLocalIndex(storage.file);
  assertSnapshotMatches(reopened, expectedSnapshot, ["skill:beta"]);
});

test("multi-scope replaceScopes publishes one coherent batch when caller mutates inputs mid-write", async () => {
  const storage = createControllableMemoryFile();
  const index = await openLocalIndex(storage.file);

  const kept = makeEntry({
    id: "skill:kept",
    name: "Kept Skill",
    version: "1.0.0",
    sources: ["unrelated"],
    tasks: [{ verb: "review", object: "notes" }],
    isPrivate: false,
  });
  await index.replaceScope("scope-keep", [kept]);

  const oldOne = makeEntry({
    id: "skill:one-old",
    name: "Old One",
    version: "0.5.0",
    sources: ["scope-one-old"],
  });
  const oldTwo = makeEntry({
    id: "skill:two-old",
    name: "Old Two",
    version: "0.5.0",
    sources: ["scope-two-old"],
  });
  await index.replaceScopes([
    { scope: "scope-one", entries: [oldOne] },
    { scope: "scope-two", entries: [oldTwo] },
  ]);

  const nextOne = makeEntry({
    id: "skill:one-new",
    name: "New One",
    version: "2.0.0",
    sources: ["scope-one-v2"],
    tasks: [{ verb: "validate", object: "bundle" }],
    isPrivate: false,
    mayBeSaved: true,
  });
  const nextTwo = makeEntry({
    id: "skill:two-new",
    name: "New Two",
    version: "2.1.0",
    sources: ["scope-two-v2"],
    tasks: [{ verb: "index", object: "entries" }],
    isPrivate: true,
    mayBeSaved: true,
  });
  const replacements = [
    { scope: "scope-one", entries: [nextOne] },
    { scope: "scope-two", entries: [nextTwo] },
  ];
  const expectedAll = structuredClone([kept, nextOne, nextTwo]).sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const allIds = [
    "skill:kept",
    "skill:one-old",
    "skill:two-old",
    "skill:one-new",
    "skill:two-new",
    "skill:extra",
  ];

  const gate = storage.pauseNextReplace();
  const writePromise = index.replaceScopes(replacements);
  await gate.started;

  // Rename scopes, mutate nested entry fields, and append extra batch items.
  replacements[0].scope = "scope-renamed";
  mutateEntryInPlace(replacements[0].entries[0], "one");
  mutateEntryInPlace(replacements[1].entries[0], "two");
  replacements[1].entries.push(
    makeEntry({
      id: "skill:extra",
      name: "Extra Skill",
      sources: ["extra"],
    }),
  );
  replacements.push({
    scope: "scope-keep",
    entries: [],
  });

  gate.release();
  await writePromise;

  assertSnapshotMatches(index, expectedAll, allIds);
  const reopened = await openLocalIndex(storage.file);
  assertSnapshotMatches(reopened, expectedAll, allIds);
});

test("failed replace preserves prior state and a fresh retry publishes the edited input", async () => {
  const storage = createControllableMemoryFile();
  const index = await openLocalIndex(storage.file);

  const seedOne = makeEntry({
    id: "skill:item-a",
    name: "Item A v1",
    version: "1.0.0",
    sources: ["seed-a"],
    tasks: [{ verb: "check", object: "a" }],
    isPrivate: false,
  });
  const seedTwo = makeEntry({
    id: "skill:item-b",
    name: "Item B v1",
    version: "1.0.0",
    sources: ["seed-b"],
    tasks: [{ verb: "check", object: "b" }],
    isPrivate: false,
  });
  await index.replaceScopes([
    { scope: "scope-a", entries: [seedOne] },
    { scope: "scope-b", entries: [seedTwo] },
  ]);
  const expectedSeed = structuredClone([seedOne, seedTwo]);

  const candidateA = makeEntry({
    id: "skill:item-a",
    name: "Item A v2",
    version: "2.0.0",
    sources: ["batch-a-v2"],
    tasks: [{ verb: "inspect", object: "a-v2" }],
    isPrivate: false,
  });
  const candidateB = makeEntry({
    id: "skill:item-b",
    name: "Item B v2",
    version: "2.0.0",
    sources: ["batch-b-v2"],
    tasks: [{ verb: "inspect", object: "b-v2" }],
    isPrivate: false,
  });
  const replacements = [
    { scope: "scope-a", entries: [candidateA] },
    { scope: "scope-b", entries: [candidateB] },
  ];

  const gate = storage.pauseNextReplace();
  const failedWrite = index.replaceScopes(replacements);
  await gate.started;

  // Edit the caller's input in place to become v3 (with item-b marked private).
  candidateA.name = "Item A v3";
  candidateA.version = "3.0.0";
  candidateA.sources.value[0] = "batch-a-v3";
  candidateA.tasks.value[0].verb = "verify";
  candidateA.tasks.value[0].object = "a-v3";
  candidateB.name = "Item B v3";
  candidateB.version = "3.0.0";
  candidateB.sources.value[0] = "batch-b-v3";
  candidateB.tasks.value[0].verb = "verify";
  candidateB.tasks.value[0].object = "b-v3";
  candidateB.private = true;

  gate.fail(new Error("simulated replace failure"));
  await assert.rejects(failedWrite, /simulated replace failure/);

  // Neither v2 nor v3 should be visible after the failed replace.
  assertSnapshotMatches(index, expectedSeed, ["skill:item-a", "skill:item-b"]);
  const reopenedAfterFailure = await openLocalIndex(storage.file);
  assertSnapshotMatches(reopenedAfterFailure, expectedSeed, [
    "skill:item-a",
    "skill:item-b",
  ]);

  // A fresh retry using the edited input must publish the coherent v3 batch.
  const expectedRetry = structuredClone([candidateA, candidateB]);
  await index.replaceScopes(replacements);

  assertSnapshotMatches(index, expectedRetry, ["skill:item-a", "skill:item-b"]);
  assert.deepEqual(
    index.shareable().map((item) => item.id),
    ["skill:item-a"],
  );
  const reopenedAfterRetry = await openLocalIndex(storage.file);
  assertSnapshotMatches(reopenedAfterRetry, expectedRetry, [
    "skill:item-a",
    "skill:item-b",
  ]);
  assert.deepEqual(
    reopenedAfterRetry.shareable().map((item) => item.id),
    ["skill:item-a"],
  );
});

test("editing returned results from get, all, and shareable cannot alter subsequent reads", async () => {
  const storage = createControllableMemoryFile();
  const index = await openLocalIndex(storage.file);

  const pub = makeEntry({
    id: "skill:public",
    name: "Public Skill",
    version: "1.0.0",
    sources: ["public-src"],
    tasks: [{ verb: "check", object: "page" }],
    useCases: ["release check"],
    sourceTags: ["web"],
    sourceCategories: ["quality"],
    isPrivate: false,
  });
  const priv = makeEntry({
    id: "skill:private",
    name: "Private Skill",
    version: "2.0.0",
    sources: ["private-src"],
    tasks: [{ verb: "audit", object: "notes" }],
    useCases: ["internal audit"],
    sourceTags: ["internal"],
    sourceCategories: ["security"],
    isPrivate: true,
  });
  await index.replaceScopes([
    { scope: "scope-pub", entries: [pub] },
    { scope: "scope-priv", entries: [priv] },
  ]);

  const expectedAll = structuredClone([priv, pub]).sort((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
  );
  const ids = ["skill:private", "skill:public"];

  const got = index.get("skill:public");
  assert.ok(got);
  mutateEntryInPlace(got, "from-get");

  const allResult = index.all();
  for (const item of allResult) mutateEntryInPlace(item, "from-all");
  allResult.length = 0;

  const shareableResult = index.shareable();
  for (const item of shareableResult) {
    mutateEntryInPlace(item, "from-shareable");
  }
  shareableResult.length = 0;

  assertSnapshotMatches(index, expectedAll, ids);
  const reopened = await openLocalIndex(storage.file);
  assertSnapshotMatches(reopened, expectedAll, ids);
});
