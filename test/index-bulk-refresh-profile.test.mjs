import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  createMixedWorkload,
  createSmallFixture,
  formatProfileMarkdown,
  runBulkRefreshProfile,
  verifyReopenedParity,
  wrapIndexFile,
} from "../experiments/index-bulk-refresh-profile.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

async function withTempDir(fn) {
  const base = await realpath(os.tmpdir());
  const dir = await realpath(
    await mkdtemp(path.join(base, "ct-index-profile-test-")),
  );
  try {
    await fn(dir);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("wrapIndexFile counts reads, replacements, and UTF-8 bytes written and preserves optional withLock", async () => {
  await withTempDir(async (dir) => {
    const filePath = path.join(dir, "index.json");
    const wrapped = wrapIndexFile(nodeIndexFile(filePath));
    assert.equal(typeof wrapped.file.withLock, "function");

    assert.equal(await wrapped.file.read(), undefined);
    const sample = '{"hello":"café"}';
    await wrapped.file.replace(sample);

    assert.deepEqual(wrapped.snapshot(), {
      reads: 1,
      replacements: 1,
      bytesWritten: Buffer.byteLength(sample, "utf8"),
    });

    wrapped.reset();
    assert.deepEqual(wrapped.snapshot(), {
      reads: 0,
      replacements: 0,
      bytesWritten: 0,
    });
  });

  // Does not fabricate withLock when the underlying IndexFile does not provide it.
  const minimal = wrapIndexFile({
    async read() {
      return undefined;
    },
    async replace() {
      throw new Error("disk full");
    },
  });
  assert.equal(minimal.file.withLock, undefined);
  await assert.rejects(() => minimal.file.replace("abc"), /disk full/);
  assert.deepEqual(minimal.snapshot(), {
    reads: 0,
    replacements: 0,
    bytesWritten: 0,
  });
});

test("invalid workloads are refused cleanly", async () => {
  await assert.rejects(() => runBulkRefreshProfile(null), TypeError);
  await assert.rejects(
    () =>
      runBulkRefreshProfile({
        name: "   ",
        initial: [],
        updates: [],
        retiredScopes: [],
        queries: [],
      }),
    TypeError,
  );
  await assert.rejects(
    () =>
      runBulkRefreshProfile({
        name: "dup-refresh",
        initial: [],
        updates: [{ scope: "skill:a", entries: [] }],
        retiredScopes: ["skill:a"],
        queries: [],
      }),
    TypeError,
  );
  assert.throws(() => createMixedWorkload(0), TypeError);
});

test("verifyReopenedParity rejects mismatched indexes and leaked private entries", async () => {
  await withTempDir(async (dir) => {
    const aPath = path.join(dir, "a.json");
    const bPath = path.join(dir, "b.json");

    const a = await openLocalIndex(nodeIndexFile(aPath));
    const b = await openLocalIndex(nodeIndexFile(bPath));
    await a.replaceScope("skill:one", [
      {
        id: "skill:one:1",
        name: "Shared item",
        kind: { value: "skill", origin: "stated" },
        sources: { value: ["https://example.test"], origin: "stated" },
        private: false,
        mayBeSaved: true,
      },
    ]);
    await b.replaceScope("skill:one", [
      {
        id: "skill:one:1",
        name: "Shared item",
        kind: { value: "skill", origin: "stated" },
        sources: { value: ["https://example.test"], origin: "stated" },
        private: true,
        mayBeSaved: true,
      },
    ]);

    await assert.rejects(
      () => verifyReopenedParity(aPath, bPath, ["Shared"]),
      /Parity mismatch/,
    );
  });

  await withTempDir(async (dir) => {
    const aPath = path.join(dir, "a.json");
    const bPath = path.join(dir, "b.json");
    const validRecord = JSON.stringify({
      version: 1,
      records: [
        {
          scope: "skill:one",
          entry: {
            id: "skill:one:1",
            name: "Private item",
            kind: { value: "skill", origin: "stated" },
            sources: { value: ["https://example.test"], origin: "stated" },
            private: true,
            mayBeSaved: true,
          },
        },
      ],
    });
    await writeFile(aPath, validRecord, "utf8");
    await writeFile(bPath, validRecord, "utf8");

    const summary = await verifyReopenedParity(aPath, bPath, ["Private"]);
    assert.deepEqual(summary, {
      matched: true,
      allCount: 1,
      shareableCount: 0,
      privateCount: 1,
      queriesChecked: 1,
    });
  });
});

test("small fixture with unequal scopes and empty replacements verifies parity and compares counts", async () => {
  const fixture = createSmallFixture();
  const result = await runBulkRefreshProfile(fixture);

  assert.equal(result.parity.matched, true);
  assert.equal(result.workload.initialScopes, 4);
  assert.equal(result.workload.initialEntries, 10);
  assert.equal(result.workload.updatedScopes, 2);
  assert.equal(result.workload.retiredScopes, 2);
  // Final: alpha (2), beta (2), gamma (2); retire-me (0), never-existed (0)
  assert.equal(result.workload.finalEntries, 6);
  // Private: alpha:02 and beta:02 remain private and excluded from shareable.
  assert.equal(result.workload.finalPrivate, 2);
  assert.equal(result.workload.finalShareable, 4);

  const expectedPublications =
    fixture.updates.length + fixture.retiredScopes.length;
  assert.equal(result.individual.scopePublications, expectedPublications);
  assert.equal(result.bulk.scopePublications, expectedPublications);

  assert.equal(result.individual.reads, expectedPublications);
  assert.equal(result.individual.replacements, expectedPublications);
  assert.equal(result.bulk.reads, 1);
  assert.equal(result.bulk.replacements, 1);
  assert.ok(result.individual.bytesWritten > result.bulk.bytesWritten);
  assert.equal(result.individual.finalDiskBytes, result.bulk.finalDiskBytes);
  assert.ok(result.individual.elapsedMs >= 0);
  assert.ok(result.bulk.elapsedMs >= 0);
});

test("10,000-entry mixed skill, belt, and tool workload profiles individual vs replaceScopes with parity", async () => {
  const workload = createMixedWorkload(10_000);
  const initialTotal = workload.initial.reduce(
    (sum, item) => sum + item.entries.length,
    0,
  );
  assert.equal(initialTotal, 10_000);

  const result = await runBulkRefreshProfile(workload);
  assert.equal(result.parity.matched, true);
  assert.equal(result.workload.initialEntries, 10_000);
  assert.ok(result.workload.finalPrivate > 0);
  assert.equal(
    result.workload.finalEntries,
    result.workload.finalShareable + result.workload.finalPrivate,
  );

  const expectedPublications =
    workload.updates.length + workload.retiredScopes.length;
  assert.equal(result.individual.reads, expectedPublications);
  assert.equal(result.individual.replacements, expectedPublications);
  assert.equal(result.bulk.reads, 1);
  assert.equal(result.bulk.replacements, 1);
  assert.ok(result.individual.bytesWritten > result.bulk.bytesWritten);
  assert.equal(result.individual.finalDiskBytes, result.bulk.finalDiskBytes);

  const markdown = formatProfileMarkdown(result);
  assert.match(markdown, /individual/);
  assert.match(markdown, /replaceScopes/);
  assert.match(markdown, /10000 entries/);
  assert.match(markdown, /Reopened parity verified: yes/);
  assert.match(markdown, /no claims about other machines/);
});
