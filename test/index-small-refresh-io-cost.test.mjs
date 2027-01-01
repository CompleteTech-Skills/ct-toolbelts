import assert from "node:assert/strict";
import test from "node:test";
import {
  compareSmallRefreshIoCost,
  createMeteredIndexFile,
  createSmallRefreshFixture,
  DEFAULT_LARGE_ENTRY_COUNT,
  runSmallRefreshIoCostWithTempFiles,
} from "../packages/core/src/index-small-refresh-io-cost.ts";

test("createMeteredIndexFile counts UTF-8 bytes and preserves optional withLock", async () => {
  let stored = undefined;
  const baseWithLock = {
    async read() {
      return stored;
    },
    async replace(text) {
      stored = text;
    },
    async withLock(operation) {
      return operation();
    },
  };

  const metered = createMeteredIndexFile(baseWithLock);
  assert.equal(typeof metered.file.withLock, "function");

  assert.equal(await metered.file.read(), undefined);
  const payload = "café — 😀";
  const expectedBytes = Buffer.byteLength(payload, "utf8");
  assert.ok(expectedBytes > payload.length);

  await metered.file.withLock(async () => {
    await metered.file.replace(payload);
    assert.equal(await metered.file.read(), payload);
  });

  assert.deepEqual(metered.metrics(), {
    readCount: 2,
    replaceCount: 1,
    lockCount: 1,
    bytesRead: expectedBytes,
    bytesWritten: expectedBytes,
    cumulativeBytes: expectedBytes * 2,
    lastStoredBytes: expectedBytes,
  });

  metered.reset();
  assert.deepEqual(metered.metrics(), {
    readCount: 0,
    replaceCount: 0,
    lockCount: 0,
    bytesRead: 0,
    bytesWritten: 0,
    cumulativeBytes: 0,
    lastStoredBytes: expectedBytes,
  });

  const baseWithoutLock = {
    async read() {
      return undefined;
    },
    async replace() {},
  };
  const meteredNoLock = createMeteredIndexFile(baseWithoutLock);
  assert.equal(meteredNoLock.file.withLock, undefined);
});

test("createMeteredIndexFile does not record written bytes when replace fails", async () => {
  let stored = "initial";
  const metered = createMeteredIndexFile({
    async read() {
      return stored;
    },
    async replace() {
      throw new Error("disk full");
    },
  });

  await metered.file.read();
  await assert.rejects(() => metered.file.replace("café failed"), /disk full/);
  const metrics = metered.metrics();
  assert.equal(metrics.readCount, 1);
  assert.equal(metrics.replaceCount, 1);
  assert.equal(metrics.bytesWritten, 0);
  assert.equal(metrics.lastStoredBytes, Buffer.byteLength("initial", "utf8"));
});

test("small deterministic comparison matches visible and shareable entries with unchanged scopes, deletions, and private overlap", async () => {
  const fixture = createSmallRefreshFixture({
    entryCount: 40,
    scopeCount: 5,
  });

  const result = await compareSmallRefreshIoCost({
    initialScopes: fixture.initialScopes,
    replacements: fixture.replacements,
  });

  assert.equal(result.correction.initialScopes, 5);
  assert.equal(result.correction.initialRecordCount, 40);
  assert.equal(result.correction.unchangedScopeCount, 2);
  assert.equal(result.correction.changedScopeCount, 3);
  assert.equal(result.correction.replacementCount, 3);
  assert.equal(result.correction.updatedRecordCount, 1);
  assert.equal(result.correction.addedRecordCount, 2);
  assert.equal(result.correction.deletedRecordCount, 1);
  assert.equal(result.correction.changedRecordCount, 4);
  assert.equal(result.correction.privateOverlapIdCount, 1);

  assert.equal(result.separate.io.readCount, 3);
  assert.equal(result.separate.io.replaceCount, 3);
  assert.equal(result.separate.io.lockCount, 3);
  assert.equal(result.batched.io.readCount, 1);
  assert.equal(result.batched.io.replaceCount, 1);
  assert.equal(result.batched.io.lockCount, 1);

  assert.equal(result.savings.readCount, 2);
  assert.equal(result.savings.replaceCount, 2);
  assert.equal(result.savings.lockCount, 2);
  assert.ok(result.savings.bytesRead > 0);
  assert.ok(result.savings.bytesWritten > 0);
  assert.equal(
    result.savings.cumulativeBytes,
    result.savings.bytesRead + result.savings.bytesWritten,
  );
  assert.ok(
    result.separate.io.cumulativeBytes > result.batched.io.cumulativeBytes,
  );

  // Cumulative traffic is reported separately from final stored bytes.
  assert.ok(
    result.separate.io.cumulativeBytes > result.separate.finalStoredBytes,
  );
  assert.ok(
    result.batched.io.cumulativeBytes > result.batched.finalStoredBytes,
  );
  assert.equal(result.finalStoredBytesMatch, true);
  assert.equal(result.visibleEntriesMatch, true);
  assert.equal(result.shareableEntriesMatch, true);
  assert.equal(result.privateOverlapProtected, true);
  // 40 initial + 1 new entry (the overlap copy shares an existing ID) - 1 deleted = 40 visible
  assert.equal(result.batched.reopenedVisibleCount, 40);
  // The overlapped ID became private so shareable drops by 1.
  assert.equal(result.batched.reopenedShareableCount, 39);
});

test("10,000-entry synthetic case on real temporary index files shows cumulative I/O savings and identical reopen results", async () => {
  const result = await runSmallRefreshIoCostWithTempFiles({
    entryCount: DEFAULT_LARGE_ENTRY_COUNT,
    scopeCount: 10,
  });

  assert.equal(result.correction.initialRecordCount, 10_000);
  assert.equal(result.correction.unchangedScopeCount, 7);
  assert.equal(result.correction.changedScopeCount, 3);
  assert.equal(result.correction.changedRecordCount, 4);
  assert.equal(result.correction.privateOverlapIdCount, 1);

  assert.equal(result.separate.io.readCount, 3);
  assert.equal(result.separate.io.replaceCount, 3);
  assert.equal(result.batched.io.readCount, 1);
  assert.equal(result.batched.io.replaceCount, 1);

  assert.ok(result.savings.cumulativeBytes > 0);
  assert.ok(
    result.separate.io.cumulativeBytes > result.batched.io.cumulativeBytes,
  );
  assert.ok(
    result.batched.io.cumulativeBytes > result.batched.finalStoredBytes,
  );
  assert.equal(result.visibleEntriesMatch, true);
  assert.equal(result.shareableEntriesMatch, true);
  assert.equal(result.finalStoredBytesMatch, true);
  assert.equal(result.privateOverlapProtected, true);
  assert.equal(result.batched.reopenedVisibleCount, 10_000);
  assert.equal(result.batched.reopenedShareableCount, 9_999);
});

test("rejects invalid inputs without side effects", async () => {
  assert.throws(() => createMeteredIndexFile({}), TypeError);
  assert.throws(
    () => createSmallRefreshFixture({ entryCount: 3, scopeCount: 4 }),
    RangeError,
  );
  assert.throws(
    () => createSmallRefreshFixture({ entryCount: 10, scopeCount: 3 }),
    RangeError,
  );
  await assert.rejects(
    () =>
      compareSmallRefreshIoCost({
        initialScopes: [
          { scope: "dup", entries: [] },
          { scope: "dup", entries: [] },
        ],
        replacements: [],
      }),
    /duplicate scope/,
  );
});
