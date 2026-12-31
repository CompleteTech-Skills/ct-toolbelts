import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function memoryFile() {
  let text;
  let nextGate;
  let rejectNext = false;
  return {
    file: {
      async read() {
        return text;
      },
      async replace(next) {
        const gate = nextGate;
        nextGate = undefined;
        if (gate) {
          gate.entered.resolve();
          await gate.release.promise;
        }
        if (rejectNext) {
          rejectNext = false;
          throw new Error("write rejected");
        }
        text = next;
      },
    },
    holdNextWrite() {
      const entered = deferred();
      const release = deferred();
      nextGate = { entered, release };
      return { entered: entered.promise, release: release.resolve };
    },
    rejectNextWrite() {
      rejectNext = true;
    },
  };
}

const marked = (value) => ({ value, origin: "stated" });
const entry = (id, name, version, isPrivate = false) => ({
  id,
  name,
  kind: marked("skill"),
  sources: marked(["synthetic-catalog"]),
  private: isPrivate,
  mayBeSaved: true,
  version,
});

const scopeA = "scope:a";
const scopeB = "scope:b";
const scopeC = "scope:older";
const alphaV1 = entry("skill:alpha", "alpha v1", "1");
const betaV1 = entry("skill:beta", "beta v1", "1", true);
const alphaV2 = entry("skill:alpha", "alpha v2", "2");
const betaV2 = entry("skill:beta", "beta v2", "2", true);
const older = entry("skill:older-only", "older only", "1");

function expectedView(index, alpha, beta, olderEntry, label) {
  assert.deepEqual(
    index.all(),
    [alpha, beta, olderEntry].sort((a, b) => a.id.localeCompare(b.id)),
    `${label}: all entries`,
  );
  assert.deepEqual(index.get("skill:alpha"), alpha, `${label}: alpha`);
  assert.deepEqual(index.get("skill:beta"), beta, `${label}: beta`);
  assert.deepEqual(
    index.getOutsideScope(scopeA, "skill:alpha"),
    alpha,
    `${label}: alpha outside A`,
  );
  assert.deepEqual(
    index.getOutsideScope(scopeB, "skill:beta"),
    beta,
    `${label}: beta outside B`,
  );
  assert.deepEqual(
    index.getOutsideScope(scopeC, "skill:alpha"),
    alpha,
    `${label}: alpha outside older scope`,
  );
  assert.deepEqual(
    index.getOutsideScope(scopeC, "skill:beta"),
    beta,
    `${label}: beta outside older scope`,
  );
  assert.deepEqual(
    index.getOutsideScope(scopeA, "skill:older-only"),
    olderEntry,
    `${label}: unrelated older entry survives`,
  );
  assert.deepEqual(
    index.shareable(),
    [alpha, olderEntry].sort((a, b) => a.id.localeCompare(b.id)),
    `${label}: private beta is not shareable`,
  );
}

async function seeded(storage) {
  const writer = await openLocalIndex(storage.file);
  await writer.add(scopeA, [alphaV1]);
  await writer.add(scopeB, [betaV1]);
  await writer.add(scopeC, [alphaV1, betaV1, older]);
  return writer;
}

function assertRemaining(index, present, missing, label) {
  assert.deepEqual(
    index.all(),
    [...present, older].sort((a, b) => a.id.localeCompare(b.id)),
    `${label}: all surviving entries`,
  );
  for (const item of present) {
    assert.deepEqual(index.get(item.id), item, `${label}: ${item.id}`);
    assert.ok(
      index.getOutsideScope(scopeC, item.id),
      `${label}: ${item.id} survives outside C`,
    );
  }
  for (const item of missing) {
    assert.equal(
      index.get(item.id),
      undefined,
      `${label}: ${item.id} was cleared`,
    );
  }
  assert.deepEqual(
    index.shareable(),
    [...present.filter((item) => !item.private), older].sort((a, b) =>
      a.id.localeCompare(b.id),
    ),
    `${label}: private entries are not shareable`,
  );
}

async function assertClearingDestinations(storage) {
  const clearA = await openLocalIndex(storage.file);
  await clearA.replaceScope(scopeA, []);
  const afterA = await openLocalIndex(storage.file);
  assertRemaining(afterA, [alphaV2], [betaV2], "after clearing A");

  const secondStorage = memoryFile();
  await seeded(secondStorage);
  const secondWriter = await openLocalIndex(secondStorage.file);
  await secondWriter.replaceScopes([
    { scope: scopeA, entries: [betaV2] },
    { scope: scopeB, entries: [alphaV2] },
  ]);
  const clearB = await openLocalIndex(secondStorage.file);
  await clearB.replaceScope(scopeB, []);
  const afterB = await openLocalIndex(secondStorage.file);
  assertRemaining(afterB, [betaV2], [alphaV2], "after clearing B");
}

test("replaceScopes swaps two scopes as one publication for independent readers", async () => {
  const storage = memoryFile();
  const writer = await seeded(storage);
  const gate = storage.holdNextWrite();
  const publication = writer.replaceScopes([
    { scope: scopeA, entries: [betaV2] },
    { scope: scopeB, entries: [alphaV2] },
  ]);
  await gate.entered;

  const before = await openLocalIndex(storage.file);
  assert.deepEqual(before.get("skill:alpha"), alphaV1);
  assert.deepEqual(before.get("skill:beta"), betaV1);
  assert.deepEqual(before.get("skill:older-only"), older);
  assert.deepEqual(before.getOutsideScope(scopeA, "skill:alpha"), alphaV1);
  assert.deepEqual(before.getOutsideScope(scopeB, "skill:beta"), betaV1);
  assert.deepEqual(before.shareable(), [alphaV1, older]);

  gate.release();
  await publication;
  const after = await openLocalIndex(storage.file);
  expectedView(after, alphaV2, betaV2, older, "after atomic swap");
  expectedView(writer, alphaV2, betaV2, older, "writer after atomic swap");
  await assertClearingDestinations(storage);
});

test("a rejected replaceScopes write leaves readers intact and a retry publishes the whole swap", async () => {
  const storage = memoryFile();
  const writer = await seeded(storage);
  const before = await openLocalIndex(storage.file);
  storage.rejectNextWrite();

  await assert.rejects(
    writer.replaceScopes([
      { scope: scopeA, entries: [betaV2] },
      { scope: scopeB, entries: [alphaV2] },
    ]),
    /write rejected/,
  );
  const afterFailure = await openLocalIndex(storage.file);
  assert.deepEqual(afterFailure.all(), before.all());
  assert.deepEqual(afterFailure.shareable(), before.shareable());
  assert.deepEqual(writer.all(), before.all());

  const gate = storage.holdNextWrite();
  const retry = writer.replaceScopes([
    { scope: scopeA, entries: [betaV2] },
    { scope: scopeB, entries: [alphaV2] },
  ]);
  await gate.entered;
  const duringRetry = await openLocalIndex(storage.file);
  assert.deepEqual(duringRetry.all(), before.all());
  gate.release();
  await retry;

  const afterRetry = await openLocalIndex(storage.file);
  expectedView(afterRetry, alphaV2, betaV2, older, "after successful retry");
  expectedView(
    writer,
    alphaV2,
    betaV2,
    older,
    "retry writer after publication",
  );
  await assertClearingDestinations(storage);
});
