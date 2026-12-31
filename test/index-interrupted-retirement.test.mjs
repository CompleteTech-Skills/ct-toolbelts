import assert from "node:assert/strict";
import test from "node:test";
import { openLocalIndex } from "../packages/core/src/local-index.ts";

function createControllableLockedFile(initialText) {
  let text = initialText;
  let lockChain = Promise.resolve();
  let activeLocks = 0;
  let maxConcurrentLocks = 0;
  let lockCount = 0;
  let replaceCount = 0;
  let pendingReplaceError;

  const file = {
    async read() {
      return text;
    },
    async replace(nextText) {
      replaceCount += 1;
      if (pendingReplaceError !== undefined) {
        const error = pendingReplaceError;
        pendingReplaceError = undefined;
        throw error;
      }
      text = nextText;
    },
    async withLock(operation) {
      const previous = lockChain;
      let release;
      lockChain = new Promise((resolve) => {
        release = resolve;
      });
      await previous;
      activeLocks += 1;
      lockCount += 1;
      if (activeLocks > maxConcurrentLocks) {
        maxConcurrentLocks = activeLocks;
      }
      try {
        return await operation();
      } finally {
        activeLocks -= 1;
        release();
      }
    },
  };

  return {
    file,
    getText() {
      return text;
    },
    getStats() {
      return { activeLocks, maxConcurrentLocks, lockCount, replaceCount };
    },
    failNextReplace(error) {
      pendingReplaceError = error;
    },
  };
}

const makeSkill = (id, options = {}) => ({
  id,
  name: options.name ?? id,
  kind: { value: "skill", origin: "stated" },
  sources: { value: options.sources ?? ["default-source"], origin: "stated" },
  private: options.private ?? false,
  mayBeSaved: options.mayBeSaved ?? true,
  ...(options.version === undefined ? {} : { version: options.version }),
  ...(options.description === undefined
    ? {}
    : { description: options.description }),
  ...(options.sourceTags === undefined
    ? {}
    : { sourceTags: options.sourceTags }),
});

function captureView(index, scopes, ids) {
  return {
    all: index.all(),
    shareable: index.shareable(),
    byId: Object.fromEntries(ids.map((id) => [id, index.get(id)])),
    outsideScope: Object.fromEntries(
      scopes.map((scope) => [
        scope,
        Object.fromEntries(
          ids.map((id) => [id, index.getOutsideScope(scope, id)]),
        ),
      ]),
    ),
  };
}

test("interrupted replaceScope retirement preserves durable state across unrelated write and matches clean reconstruction after retry", async () => {
  const store = createControllableLockedFile();
  const retiringHandle = await openLocalIndex(store.file);
  const otherHandle = await openLocalIndex(store.file);

  const retiringScope = "scope:retiring";
  const survivingScope = "scope:surviving";
  const unrelatedScope = "scope:unrelated";

  const retiringOnlyId =
    'skill:["repo","github.com/example-org/retiring","skills/only"]';
  const sharedId =
    'skill:["repo","github.com/example-org/shared","skills/common"]';
  const survivingOnlyId =
    'skill:["repo","github.com/example-org/surviving","skills/only"]';
  const unrelatedPublicId =
    'skill:["repo","github.com/example-org/unrelated","skills/public"]';
  const unrelatedPrivateId =
    'skill:["repo","github.com/example-org/unrelated","skills/private"]';

  const allScopes = [retiringScope, survivingScope, unrelatedScope];
  const allIds = [
    retiringOnlyId,
    sharedId,
    survivingOnlyId,
    unrelatedPublicId,
    unrelatedPrivateId,
  ];

  const survivingEntries = [
    makeSkill(sharedId, {
      name: "shared-skill",
      sources: ["surviving-source", "common-source"],
      version: "1.0.0",
      description: "Surviving description.",
      sourceTags: ["survivingtag"],
      private: false,
    }),
    makeSkill(survivingOnlyId, {
      name: "surviving-only",
      sources: ["surviving-only-source"],
      version: "1.0.0",
      description: "Surviving unique skill.",
      sourceTags: ["survivingonlytag"],
      private: false,
    }),
  ];

  const retiringEntries = [
    makeSkill(retiringOnlyId, {
      name: "retiring-only",
      sources: ["retiring-only-source"],
      version: "1.0.0",
      description: "Retiring unique private skill.",
      sourceTags: ["retiringonlytag"],
      private: true,
    }),
    makeSkill(sharedId, {
      name: "shared-skill",
      sources: ["retiring-source", "common-source"],
      version: "1.0.0",
      description: "Retiring description.",
      sourceTags: ["retiringtag"],
      private: false,
    }),
  ];

  const unrelatedEntries = [
    makeSkill(unrelatedPublicId, {
      name: "unrelated-public",
      sources: ["unrelated-public-source"],
      version: "2.0.0",
      description: "Unrelated public update.",
      sourceTags: ["unrelatedpublictag"],
      private: false,
    }),
    makeSkill(unrelatedPrivateId, {
      name: "unrelated-private",
      sources: ["unrelated-private-source"],
      version: "2.0.0",
      description: "Unrelated private update.",
      sourceTags: ["unrelatedprivatetag"],
      private: true,
    }),
  ];

  await retiringHandle.add(survivingScope, survivingEntries);
  await retiringHandle.add(retiringScope, retiringEntries);

  const durableBeforeFailure = store.getText();
  const snapshotBeforeFailure = captureView(
    await openLocalIndex(store.file),
    allScopes,
    allIds,
  );

  // Inject failure on the empty replacement that retires the scope.
  store.failNextReplace(new Error("simulated replacement failure"));
  await assert.rejects(
    retiringHandle.replaceScope(retiringScope, []),
    /simulated replacement failure/,
  );

  // Lock must be released and durable snapshot must be unchanged.
  assert.equal(store.getStats().activeLocks, 0);
  assert.equal(store.getText(), durableBeforeFailure);

  const afterFailureHandle = await openLocalIndex(store.file);
  assert.deepEqual(
    captureView(afterFailureHandle, allScopes, allIds),
    snapshotBeforeFailure,
  );
  assert.equal(afterFailureHandle.get(retiringOnlyId)?.private, true);
  assert.deepEqual(afterFailureHandle.get(sharedId)?.sources.value, [
    "surviving-source",
    "common-source",
    "retiring-source",
  ]);
  assert.deepEqual(
    retiringHandle.get(retiringOnlyId)?.sources.value,
    ["retiring-only-source"],
    "failed replacement must not mutate the retiring handle view",
  );

  // Second handle publishes unrelated updates before retirement is retried.
  await otherHandle.add(unrelatedScope, unrelatedEntries);
  const afterUnrelatedHandle = await openLocalIndex(store.file);
  assert.ok(afterUnrelatedHandle.get(retiringOnlyId));
  assert.ok(afterUnrelatedHandle.get(unrelatedPublicId));
  assert.ok(afterUnrelatedHandle.get(unrelatedPrivateId));
  assert.equal(afterUnrelatedHandle.get(unrelatedPrivateId)?.private, true);

  // Retry retirement on the original handle.
  await retiringHandle.replaceScope(retiringScope, []);

  // Build a clean reconstruction containing only surviving scopes.
  const cleanStore = createControllableLockedFile();
  const cleanIndex = await openLocalIndex(cleanStore.file);
  await cleanIndex.add(survivingScope, survivingEntries);
  await cleanIndex.add(unrelatedScope, unrelatedEntries);
  const expected = captureView(cleanIndex, allScopes, allIds);

  // Reopen the durable index from a new handle and compare every view.
  const reopened = await openLocalIndex(store.file);
  assert.deepEqual(captureView(reopened, allScopes, allIds), expected);

  // Explicitly check retired, shared, surviving, and unrelated fields.
  assert.equal(reopened.get(retiringOnlyId), undefined);
  assert.equal(
    reopened.getOutsideScope(retiringScope, retiringOnlyId),
    undefined,
  );
  assert.equal(
    reopened.getOutsideScope(survivingScope, retiringOnlyId),
    undefined,
  );

  const shared = reopened.get(sharedId);
  assert.ok(shared);
  assert.equal(shared.private, false);
  assert.deepEqual(shared.sources.value, ["surviving-source", "common-source"]);
  assert.equal(shared.description, "Surviving description.");
  assert.deepEqual(shared.sourceTags, ["survivingtag"]);

  assert.equal(reopened.getOutsideScope(survivingScope, sharedId), undefined);
  assert.deepEqual(
    reopened.getOutsideScope(retiringScope, sharedId)?.sources.value,
    ["surviving-source", "common-source"],
  );
  assert.deepEqual(
    reopened.shareable().map((entry) => entry.id),
    [sharedId, survivingOnlyId, unrelatedPublicId].sort(),
  );
  assert.deepEqual(
    reopened.all().map((entry) => entry.id),
    [sharedId, survivingOnlyId, unrelatedPrivateId, unrelatedPublicId].sort(),
  );

  // Retired scope text must not persist in storage.
  const finalDisk = store.getText();
  assert.equal(finalDisk.includes("retiring-only-source"), false);
  assert.equal(finalDisk.includes("retiring-source"), false);
  assert.equal(finalDisk.includes("retiringtag"), false);
  assert.equal(finalDisk.includes("retiringonlytag"), false);
  assert.equal(finalDisk.includes(retiringScope), false);

  // Lock serialized every transaction without overlap.
  const stats = store.getStats();
  assert.equal(stats.activeLocks, 0);
  assert.equal(stats.maxConcurrentLocks, 1);
  assert.equal(stats.lockCount, 5);
});

test("interrupted refresh retirement with private retiring shared copy retains sticky privacy and removes retiring sources after unrelated update", async () => {
  const store = createControllableLockedFile();
  const retiringHandle = await openLocalIndex(store.file);
  const otherHandle = await openLocalIndex(store.file);

  const retiringScope = "scope:private-retiring";
  const survivingScope = "scope:public-surviving";
  const unrelatedScope = "scope:later-unrelated";

  const retiringOnlyId =
    'skill:["repo","github.com/example-org/priv-retire","skills/only"]';
  const sharedId =
    'skill:["repo","github.com/example-org/priv-retire","skills/shared"]';
  const unrelatedId =
    'skill:["repo","github.com/example-org/priv-retire","skills/unrelated"]';

  const allScopes = [retiringScope, survivingScope, unrelatedScope];
  const allIds = [retiringOnlyId, sharedId, unrelatedId];

  const survivingEntries = [
    makeSkill(sharedId, {
      name: "shared-sticky",
      sources: ["surviving-public-source"],
      version: "1.0.0",
      description: "Public surviving description.",
      sourceTags: ["publicsurvivingtag"],
      private: false,
    }),
  ];

  const retiringEntries = [
    makeSkill(retiringOnlyId, {
      name: "private-retiring-only",
      sources: ["private-retiring-only-source"],
      version: "1.0.0",
      description: "Private retiring unique item.",
      sourceTags: ["privateretiringonlytag"],
      private: true,
    }),
    makeSkill(sharedId, {
      name: "shared-sticky",
      sources: ["private-retiring-source"],
      version: "1.0.0",
      description: "Private retiring description.",
      sourceTags: ["privateretiringtag"],
      private: true,
    }),
  ];

  const unrelatedEntries = [
    makeSkill(unrelatedId, {
      name: "unrelated-after-failure",
      sources: ["unrelated-after-source"],
      version: "3.0.0",
      description: "Published while retirement was pending retry.",
      sourceTags: ["unrelatedaftertag"],
      private: false,
    }),
  ];

  await retiringHandle.add(survivingScope, survivingEntries);
  await retiringHandle.add(retiringScope, retiringEntries);

  const durableBeforeFailure = store.getText();

  // Fail empty refresh replacement.
  store.failNextReplace(new Error("disk busy"));
  await assert.rejects(retiringHandle.refresh(retiringScope, []), /disk busy/);

  assert.equal(store.getStats().activeLocks, 0);
  assert.equal(store.getText(), durableBeforeFailure);

  // Inspect durable state from a new handle before unrelated update.
  const midHandle = await openLocalIndex(store.file);
  assert.equal(midHandle.get(retiringOnlyId)?.private, true);
  assert.deepEqual(midHandle.get(sharedId)?.sources.value, [
    "surviving-public-source",
    "private-retiring-source",
  ]);
  assert.equal(midHandle.get(sharedId)?.private, true);

  // Publish unrelated update from second handle.
  await otherHandle.add(unrelatedScope, unrelatedEntries);

  // Retry retirement.
  await retiringHandle.refresh(retiringScope, []);

  // Reopen and verify against clean reconstruction reflecting surviving evidence
  // and sticky privacy propagated from the retired private copy.
  const cleanStore = createControllableLockedFile();
  const cleanIndex = await openLocalIndex(cleanStore.file);
  await cleanIndex.add(survivingScope, [
    makeSkill(sharedId, {
      name: "shared-sticky",
      sources: ["surviving-public-source"],
      version: "1.0.0",
      description: "Public surviving description.",
      sourceTags: ["publicsurvivingtag"],
      private: true,
    }),
  ]);
  await cleanIndex.add(unrelatedScope, unrelatedEntries);

  const reopened = await openLocalIndex(store.file);
  assert.deepEqual(
    captureView(reopened, allScopes, allIds),
    captureView(cleanIndex, allScopes, allIds),
  );

  assert.equal(reopened.get(retiringOnlyId), undefined);
  assert.equal(reopened.get(sharedId)?.private, true);
  assert.deepEqual(reopened.get(sharedId)?.sources.value, [
    "surviving-public-source",
  ]);
  assert.equal(
    reopened.get(sharedId)?.description,
    "Public surviving description.",
  );
  assert.deepEqual(reopened.get(sharedId)?.sourceTags, ["publicsurvivingtag"]);
  assert.deepEqual(
    reopened.shareable().map((entry) => entry.id),
    [unrelatedId],
  );
  assert.deepEqual(
    reopened.all().map((entry) => entry.id),
    [sharedId, unrelatedId].sort(),
  );

  const finalDisk = store.getText();
  assert.equal(finalDisk.includes("private-retiring-only-source"), false);
  assert.equal(finalDisk.includes("private-retiring-source"), false);
  assert.equal(finalDisk.includes("privateretiringtag"), false);
  assert.equal(finalDisk.includes(retiringScope), false);

  assert.equal(store.getStats().activeLocks, 0);
  assert.equal(store.getStats().maxConcurrentLocks, 1);
});
