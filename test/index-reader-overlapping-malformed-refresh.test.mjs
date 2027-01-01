import assert from "node:assert/strict";
import test from "node:test";
import { createIndexReader } from "../packages/core/src/index-reader-refresh-lag.ts";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

const marked = (value) => ({ value, origin: "stated" });

function entry(id, version, isPrivate) {
  return {
    id,
    name: `${id} ${version}`,
    version,
    kind: marked("skill"),
    sources: marked(["synthetic-catalog"]),
    private: isPrivate,
    mayBeSaved: true,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function memoryFile(initialText) {
  let text = initialText;
  let replaceCalls = 0;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        replaceCalls += 1;
        text = next;
      },
    },
    getReplaceCalls() {
      return replaceCalls;
    },
  };
}

async function serializeScopes(scopes) {
  const stored = memoryFile(undefined);
  const index = await openLocalIndex(stored.file);
  await index.replaceScopes(scopes);
  return stored.file.read();
}

function malformedRecordText(validEntry) {
  return JSON.stringify({
    version: 1,
    records: [
      { scope: "belt-a", entry: validEntry },
      { scope: "belt-a", entry: { id: "skill:malformed" } },
    ],
  });
}

function createDeferredReaderFile(initialText, plans) {
  let readIndex = 0;
  let replaceCalls = 0;
  let lockCalls = 0;
  const starts = plans.map(() => deferred());
  const gates = plans.map(() => deferred());

  return {
    file: {
      async read() {
        if (readIndex === 0) {
          readIndex += 1;
          return initialText;
        }
        const planIndex = readIndex - 1;
        readIndex += 1;
        const plan = plans[planIndex];
        assert.ok(plan, `unexpected read index ${readIndex}`);
        starts[planIndex].resolve();
        await gates[planIndex].promise;
        if ("error" in plan) throw plan.error;
        return plan.text;
      },
      async replace() {
        replaceCalls += 1;
        throw new Error("IndexReader.refresh() must never write");
      },
      async withLock(operation) {
        lockCalls += 1;
        return operation();
      },
    },
    waitStarted(index) {
      return starts[index].promise;
    },
    settle(index) {
      gates[index].resolve();
    },
    getReadCount() {
      return readIndex;
    },
    getWriteCalls() {
      return replaceCalls;
    },
    getLockCalls() {
      return lockCalls;
    },
  };
}

const TEST_IDS = ["skill:alpha", "skill:beta", "skill:shared", "skill:missing"];
const TEST_SCOPES = ["belt-a", "belt-b", "other"];

async function assertMatchesFreshIndex(snapshot, text, label) {
  const fresh = await openLocalIndex(memoryFile(text).file);
  for (const id of TEST_IDS) {
    assert.deepEqual(snapshot.get(id), fresh.get(id), `${label}: get(${id})`);
  }
  assert.deepEqual(snapshot.all(), fresh.all(), `${label}: all()`);
  assert.deepEqual(
    snapshot.shareable(),
    fresh.shareable(),
    `${label}: shareable()`,
  );
  for (const scope of TEST_SCOPES) {
    for (const id of TEST_IDS) {
      assert.deepEqual(
        snapshot.getOutsideScope(scope, id),
        fresh.getOutsideScope(scope, id),
        `${label}: getOutsideScope(${scope}, ${id})`,
      );
    }
  }
}

async function buildGenerations() {
  const initialText = await serializeScopes([
    {
      scope: "belt-a",
      entries: [
        entry("skill:alpha", "1", false),
        entry("skill:shared", "1", true),
      ],
    },
    {
      scope: "belt-b",
      entries: [
        entry("skill:beta", "1", false),
        entry("skill:shared", "1", false),
      ],
    },
  ]);

  const oldestText = await serializeScopes([
    {
      scope: "belt-a",
      entries: [
        entry("skill:alpha", "2", true),
        entry("skill:shared", "2", false),
      ],
    },
    {
      scope: "belt-b",
      entries: [
        entry("skill:beta", "2", true),
        entry("skill:shared", "2", true),
      ],
    },
  ]);

  const middleMalformedText = malformedRecordText(
    entry("skill:alpha", "middle-valid", false),
  );

  const newestText = await serializeScopes([
    {
      scope: "belt-a",
      entries: [
        entry("skill:alpha", "3", false),
        entry("skill:shared", "3", true),
      ],
    },
    {
      scope: "belt-b",
      entries: [
        entry("skill:beta", "3", false),
        entry("skill:shared", "3", false),
      ],
    },
  ]);

  return { initialText, oldestText, middleMalformedText, newestText };
}

test("newest valid refresh wins when settled before malformed middle and oldest valid reads", async () => {
  const { initialText, oldestText, middleMalformedText, newestText } =
    await buildGenerations();
  const deferredFile = createDeferredReaderFile(initialText, [
    { text: oldestText },
    { text: middleMalformedText },
    { text: newestText },
  ]);

  const reader = await createIndexReader(deferredFile.file);
  const initialSnapshot = reader.snapshot();
  await assertMatchesFreshIndex(initialSnapshot, initialText, "initial");

  const oldestRefresh = reader.refresh();
  await deferredFile.waitStarted(0);
  const middleRefresh = reader.refresh();
  await deferredFile.waitStarted(1);
  const newestRefresh = reader.refresh();
  await deferredFile.waitStarted(2);

  assert.equal(reader.snapshot(), initialSnapshot);
  await assertMatchesFreshIndex(
    reader.snapshot(),
    initialText,
    "all reads pending",
  );

  deferredFile.settle(2);
  assert.deepEqual(await newestRefresh, { ok: true, published: true });
  const newestSnapshot = reader.snapshot();
  await assertMatchesFreshIndex(newestSnapshot, newestText, "after newest");
  await assertMatchesFreshIndex(
    initialSnapshot,
    initialText,
    "initial isolated after newest",
  );

  deferredFile.settle(1);
  const middleResult = await middleRefresh;
  assert.equal(middleResult.ok, false);
  assert.equal(reader.snapshot(), newestSnapshot);
  await assertMatchesFreshIndex(
    reader.snapshot(),
    newestText,
    "after malformed middle",
  );

  deferredFile.settle(0);
  assert.deepEqual(await oldestRefresh, { ok: true, published: false });
  assert.equal(reader.snapshot(), newestSnapshot);
  await assertMatchesFreshIndex(
    reader.snapshot(),
    newestText,
    "after stale oldest",
  );
  await assertMatchesFreshIndex(
    initialSnapshot,
    initialText,
    "initial isolated at end",
  );

  assert.equal(deferredFile.getReadCount(), 4);
  assert.equal(deferredFile.getWriteCalls(), 0);
  assert.equal(deferredFile.getLockCalls(), 0);
});

test("oldest valid refresh publishes when newer reads fail (newest read error, middle malformed)", async () => {
  const { initialText, oldestText, middleMalformedText } =
    await buildGenerations();
  const deferredFile = createDeferredReaderFile(initialText, [
    { text: oldestText },
    { text: middleMalformedText },
    { error: new Error("synthetic newest read failure") },
  ]);

  const reader = await createIndexReader(deferredFile.file);
  const initialSnapshot = reader.snapshot();
  await assertMatchesFreshIndex(initialSnapshot, initialText, "initial");

  const oldestRefresh = reader.refresh();
  await deferredFile.waitStarted(0);
  const middleRefresh = reader.refresh();
  await deferredFile.waitStarted(1);
  const newestRefresh = reader.refresh();
  await deferredFile.waitStarted(2);

  deferredFile.settle(2);
  const newestResult = await newestRefresh;
  assert.equal(newestResult.ok, false);
  if (!newestResult.ok) {
    assert.match(String(newestResult.error), /synthetic newest read failure/);
  }
  assert.equal(reader.snapshot(), initialSnapshot);
  await assertMatchesFreshIndex(
    reader.snapshot(),
    initialText,
    "after newest failure",
  );

  deferredFile.settle(1);
  const middleResult = await middleRefresh;
  assert.equal(middleResult.ok, false);
  assert.equal(reader.snapshot(), initialSnapshot);
  await assertMatchesFreshIndex(
    reader.snapshot(),
    initialText,
    "after malformed middle failure",
  );

  deferredFile.settle(0);
  assert.deepEqual(await oldestRefresh, { ok: true, published: true });
  const oldestSnapshot = reader.snapshot();
  await assertMatchesFreshIndex(
    oldestSnapshot,
    oldestText,
    "after oldest valid publishes",
  );
  await assertMatchesFreshIndex(
    initialSnapshot,
    initialText,
    "initial isolated after oldest publishes",
  );

  assert.equal(deferredFile.getReadCount(), 4);
  assert.equal(deferredFile.getWriteCalls(), 0);
  assert.equal(deferredFile.getLockCalls(), 0);
});

test("oldest valid refresh published first stays published when middle malformed and newest fail", async () => {
  const { initialText, oldestText, middleMalformedText } =
    await buildGenerations();
  const deferredFile = createDeferredReaderFile(initialText, [
    { text: oldestText },
    { text: middleMalformedText },
    { error: new Error("synthetic newest read failure") },
  ]);

  const reader = await createIndexReader(deferredFile.file);
  const initialSnapshot = reader.snapshot();

  const oldestRefresh = reader.refresh();
  await deferredFile.waitStarted(0);
  const middleRefresh = reader.refresh();
  await deferredFile.waitStarted(1);
  const newestRefresh = reader.refresh();
  await deferredFile.waitStarted(2);

  deferredFile.settle(0);
  assert.deepEqual(await oldestRefresh, { ok: true, published: true });
  const oldestSnapshot = reader.snapshot();
  await assertMatchesFreshIndex(
    oldestSnapshot,
    oldestText,
    "after oldest valid publishes first",
  );

  deferredFile.settle(1);
  const middleResult = await middleRefresh;
  assert.equal(middleResult.ok, false);
  assert.equal(reader.snapshot(), oldestSnapshot);
  await assertMatchesFreshIndex(
    reader.snapshot(),
    oldestText,
    "after malformed middle fails",
  );

  deferredFile.settle(2);
  const newestResult = await newestRefresh;
  assert.equal(newestResult.ok, false);
  if (!newestResult.ok) {
    assert.match(String(newestResult.error), /synthetic newest read failure/);
  }
  assert.equal(reader.snapshot(), oldestSnapshot);
  await assertMatchesFreshIndex(
    reader.snapshot(),
    oldestText,
    "after newest fails",
  );
  await assertMatchesFreshIndex(
    initialSnapshot,
    initialText,
    "initial isolated at end",
  );

  assert.equal(deferredFile.getReadCount(), 4);
  assert.equal(deferredFile.getWriteCalls(), 0);
  assert.equal(deferredFile.getLockCalls(), 0);
});
