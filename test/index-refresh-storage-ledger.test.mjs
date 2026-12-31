import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildIndexRefreshStorageLedger } from "../packages/core/src/index-refresh-storage-ledger.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

function makeEntry(overrides = {}) {
  const { id = "skill:example", name = "Example Skill", ...rest } = overrides;
  return {
    id,
    name,
    kind: { value: "skill", origin: "stated" },
    sources: { value: ["public-dir"], origin: "stated" },
    private: false,
    mayBeSaved: true,
    ...rest,
  };
}

function makeMemoryIndexFile(initialText) {
  let content = initialText;
  let replaceCount = 0;
  let failNextReplace = false;
  return {
    file: {
      async read() {
        return content;
      },
      async replace(text) {
        replaceCount += 1;
        if (failNextReplace) {
          failNextReplace = false;
          throw new Error("simulated interrupted replace");
        }
        content = text;
      },
    },
    get content() {
      return content;
    },
    set content(value) {
      content = value;
    },
    get replaceCount() {
      return replaceCount;
    },
    failNextReplaceOnce() {
      failNextReplace = true;
    },
  };
}

test("overlapping public and personal id is counted privately without leaking content", async () => {
  const storage = makeMemoryIndexFile();
  const index = await openLocalIndex(storage.file);

  const sharedId = "skill:shared-secret-overlap";
  const publicOnlyId = "skill:public-only";
  const privateOnlyId = "skill:personal-secret-only";

  const publicShared = makeEntry({
    id: sharedId,
    name: "Public Overlap Name",
    version: "1.0.0",
    sources: { value: ["public-source"], origin: "stated" },
    private: false,
    mayBeSaved: true,
  });
  const personalShared = makeEntry({
    id: sharedId,
    name: "SECRET_PERSONAL_NAME",
    description: "SECRET_PERSONAL_DESCRIPTION",
    version: "1.0.0",
    sources: { value: ["personal-secret-scope"], origin: "stated" },
    private: true,
    mayBeSaved: true,
  });
  const publicOnly = makeEntry({
    id: publicOnlyId,
    name: "Public Only",
    version: "2.0.0",
  });
  const privateOnly = makeEntry({
    id: privateOnlyId,
    name: "TOP_SECRET_TOOL",
    description: "PRIVATE_ONLY_CONTENT",
    version: "3.0.0",
    private: true,
    mayBeSaved: false,
  });

  await index.replaceScope("search:public", [publicShared, publicOnly]);
  await index.replaceScope("personal:library", [personalShared, privateOnly]);

  const replaceCountBefore = storage.replaceCount;
  const ledger = await buildIndexRefreshStorageLedger({
    running: index,
    file: storage.file,
    scopes: [
      { scope: "search:public", entries: [publicShared, publicOnly] },
      { scope: "personal:library", entries: [personalShared, privateOnly] },
    ],
  });

  assert.equal(storage.replaceCount, replaceCountBefore);
  assert.equal(ledger.readOnly, true);
  assert.equal(ledger.storageReadable, true);

  assert.deepEqual(ledger.publicCounts, {
    total: 1,
    matched: 1,
    changedInRecovery: 0,
    sessionOnly: 0,
    savedUnderOtherScope: 0,
    unexpectedLoss: 0,
    recoveredOnly: 0,
  });
  assert.deepEqual(ledger.privateCounts, {
    total: 2,
    matched: 1,
    changedInRecovery: 0,
    sessionOnly: 1,
    savedUnderOtherScope: 0,
    unexpectedLoss: 0,
    recoveredOnly: 0,
  });
  assert.deepEqual(
    ledger.entries.map((entry) => entry.id),
    [publicOnlyId],
  );
  assert.deepEqual(ledger.unexpectedLosses, []);

  const serialized = JSON.stringify(ledger);
  for (const forbidden of [
    sharedId,
    privateOnlyId,
    "SECRET_PERSONAL_NAME",
    "SECRET_PERSONAL_DESCRIPTION",
    "TOP_SECRET_TOOL",
    "PRIVATE_ONLY_CONTENT",
    "personal:library",
    "personal-secret-scope",
  ]) {
    assert.equal(
      serialized.includes(forbidden),
      false,
      `report must not leak ${forbidden}`,
    );
  }
});

test("public entries omit scopes shared with private records", async () => {
  const storage = makeMemoryIndexFile();
  const index = await openLocalIndex(storage.file);
  const publicEntry = makeEntry({
    id: "skill:public-shared-scope",
    name: "Public Entry",
  });
  const privateEntry = makeEntry({
    id: "skill:private-shared-scope",
    name: "Private Entry",
    private: true,
  });
  const privateScopeName = "personal:shared-library";

  await index.replaceScope(privateScopeName, [publicEntry, privateEntry]);
  const ledger = await buildIndexRefreshStorageLedger({
    running: index,
    file: storage.file,
    scopes: [{ scope: privateScopeName, entries: [publicEntry, privateEntry] }],
  });

  const publicRow = ledger.entries.find((row) => row.id === publicEntry.id);
  assert.deepEqual(publicRow?.expectedScopes, []);
  assert.deepEqual(publicRow?.recoveredScopes, []);
  assert.equal(JSON.stringify(ledger).includes(privateScopeName), false);
});

test("removal of one scope distinguishes retained copy from unexpected loss", async () => {
  const storage = makeMemoryIndexFile();
  const index = await openLocalIndex(storage.file);

  const retained = makeEntry({
    id: "skill:retained-in-other-scope",
    name: "Retained Skill",
    version: "1.2.0",
  });
  const soleEntry = makeEntry({
    id: "skill:sole-scope-entry",
    name: "Sole Entry",
    version: "0.9.0",
  });

  await index.replaceScope("search:source-a", [retained, soleEntry]);
  await index.replaceScope("search:source-b", [retained]);

  // Remove source-a while source-b still retains `retained`.
  await index.replaceScope("search:source-a", []);

  const ledger = await buildIndexRefreshStorageLedger({
    running: index,
    file: storage.file,
    scopes: [
      {
        scope: "search:source-a",
        entries: [retained, soleEntry],
        expectedSaved: true,
      },
      {
        scope: "search:source-b",
        entries: [retained],
        expectedSaved: true,
      },
    ],
  });

  const retainedRow = ledger.entries.find((row) => row.id === retained.id);
  const soleRow = ledger.entries.find((row) => row.id === soleEntry.id);

  assert.equal(retainedRow?.status, "matched");
  assert.deepEqual(retainedRow?.recoveredScopes, ["search:source-b"]);
  assert.deepEqual(retainedRow?.expectedScopes, [
    "search:source-a",
    "search:source-b",
  ]);

  assert.equal(soleRow?.status, "unexpected-loss");
  assert.equal(soleRow?.unexpectedLossReason, "expected-scope-missing");
  assert.deepEqual(soleRow?.recoveredScopes, []);
  assert.deepEqual(ledger.unexpectedLosses, [soleEntry.id]);
});

test("missing saveable entry is session-only when its supplied scope does not expect saving", async () => {
  const storage = makeMemoryIndexFile();
  const index = await openLocalIndex(storage.file);
  const entry = makeEntry({
    id: "skill:session-only-saveable",
    name: "Session Only Saveable",
    version: "1.0.0",
  });
  await index.replaceScope("search:temp", [entry]);
  storage.content = undefined;

  const ledger = await buildIndexRefreshStorageLedger({
    running: index,
    file: storage.file,
    scopes: [{ scope: "search:temp", entries: [entry], expectedSaved: false }],
  });

  const row = ledger.entries.find((item) => item.id === entry.id);
  assert.equal(row?.status, "session-only");
  assert.deepEqual(row?.expectedScopes, []);
  assert.deepEqual(row?.sessionOnlyScopes, ["search:temp"]);
  assert.equal(row?.unexpectedLossReason, undefined);
  assert.equal(ledger.publicCounts.sessionOnly, 1);
  assert.equal(ledger.publicCounts.unexpectedLoss, 0);
  assert.deepEqual(ledger.unexpectedLosses, []);
});

test("changed storage preference separates session-only from saved versions under another scope", async () => {
  const storage = makeMemoryIndexFile();
  const index = await openLocalIndex(storage.file);

  const savedOtherScope = makeEntry({
    id: "skill:dual-scope",
    name: "Dual Scope Skill",
    version: "1.0.0",
    category: { value: "software-development", origin: "stated" },
    sources: { value: ["source-b"], origin: "stated" },
    mayBeSaved: true,
  });
  const sessionOverride = makeEntry({
    id: "skill:dual-scope",
    name: "Dual Scope Skill",
    version: "1.0.0",
    category: { value: "testing-and-quality", origin: "worked-out" },
    sources: { value: ["source-a"], origin: "stated" },
    mayBeSaved: false,
  });
  const sessionOnly = makeEntry({
    id: "skill:ephemeral-only",
    name: "Ephemeral Only",
    version: "2.0.0",
    mayBeSaved: false,
  });

  await index.replaceScope("search:source-b", [savedOtherScope]);
  await index.replaceScope("search:source-a", [sessionOverride, sessionOnly]);

  const ledger = await buildIndexRefreshStorageLedger({
    running: index,
    file: storage.file,
    scopes: [
      { scope: "search:source-b", entries: [savedOtherScope] },
      { scope: "search:source-a", entries: [sessionOverride, sessionOnly] },
    ],
  });

  const dualRow = ledger.entries.find((row) => row.id === savedOtherScope.id);
  const ephemeralRow = ledger.entries.find((row) => row.id === sessionOnly.id);

  assert.equal(dualRow?.status, "saved-under-other-scope");
  assert.equal(dualRow?.savedUnderOtherScope, true);
  assert.deepEqual(dualRow?.recoveredScopes, ["search:source-b"]);
  assert.deepEqual(dualRow?.sessionOnlyScopes, ["search:source-a"]);
  assert.equal(dualRow?.runningVersion, "1.0.0");
  assert.equal(dualRow?.recoveredVersion, "1.0.0");

  assert.equal(ephemeralRow?.status, "session-only");
  assert.equal(ephemeralRow?.savedUnderOtherScope, false);
  assert.deepEqual(ephemeralRow?.recoveredScopes, []);
  assert.deepEqual(ledger.unexpectedLosses, []);
});

test("reports version and field origin differences between running and recovered views", async () => {
  const storage = makeMemoryIndexFile();
  const initialEntry = makeEntry({
    id: "skill:origin-drift",
    name: "Origin Drift Skill",
    version: "1.0.0",
    category: { value: "security", origin: "stated" },
    provider: { value: "Example Org", origin: "stated" },
  });
  const index = await openLocalIndex(storage.file);
  await index.replaceScope("search:source-a", [initialEntry]);

  const runningView = {
    all: () => [
      makeEntry({
        id: "skill:origin-drift",
        name: "Origin Drift Skill",
        version: "2.0.0",
        category: { value: "security", origin: "worked-out" },
        tasks: {
          value: [{ verb: "audit", object: "repository" }],
          origin: "worked-out",
        },
      }),
    ],
  };

  const ledger = await buildIndexRefreshStorageLedger({
    running: runningView,
    file: storage.file,
  });

  assert.equal(ledger.publicCounts.changedInRecovery, 1);
  const row = ledger.entries[0];
  assert.equal(row?.status, "changed-in-recovery");
  assert.equal(row?.runningVersion, "2.0.0");
  assert.equal(row?.recoveredVersion, "1.0.0");
  assert.deepEqual(row?.originDifferences, {
    tasks: { running: "worked-out" },
    category: { running: "worked-out", recovered: "stated" },
    provider: { recovered: "stated" },
  });
});

test("interrupted replace flags expected loss and successful retry clears it", async () => {
  const storage = makeMemoryIndexFile();
  const index = await openLocalIndex(storage.file);

  const baseline = makeEntry({
    id: "skill:baseline",
    name: "Baseline Skill",
    version: "1.0.0",
  });
  await index.replaceScope("search:main", [baseline]);

  const nextEntry = makeEntry({
    id: "skill:new-after-replace",
    name: "New After Replace",
    version: "1.1.0",
  });

  storage.failNextReplaceOnce();
  await assert.rejects(
    index.replaceScope("search:main", [baseline, nextEntry]),
    /simulated interrupted replace/,
  );

  const afterFailure = await buildIndexRefreshStorageLedger({
    running: index,
    file: storage.file,
    scopes: [{ scope: "search:main", entries: [baseline, nextEntry] }],
  });

  assert.equal(afterFailure.publicCounts.matched, 1);
  assert.equal(afterFailure.publicCounts.unexpectedLoss, 1);
  assert.deepEqual(afterFailure.unexpectedLosses, [nextEntry.id]);

  // Successful retry commits the full scope.
  await index.replaceScope("search:main", [baseline, nextEntry]);

  const afterRetry = await buildIndexRefreshStorageLedger({
    running: index,
    file: storage.file,
    scopes: [{ scope: "search:main", entries: [baseline, nextEntry] }],
  });

  assert.equal(afterRetry.publicCounts.matched, 2);
  assert.equal(afterRetry.publicCounts.unexpectedLoss, 0);
  assert.deepEqual(afterRetry.unexpectedLosses, []);
});

test("works with nodeIndexFile and reports unreadable storage without mutating disk", async (t) => {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-refresh-ledger-")),
  );
  t.after(() => rm(folder, { recursive: true, force: true }));

  const filename = path.join(folder, "local-index.json");
  const file = nodeIndexFile(filename);
  const index = await openLocalIndex(file);
  const saved = makeEntry({
    id: "skill:disk-entry",
    name: "Disk Entry",
    version: "1.0.0",
  });
  await index.replaceScope("search:disk", [saved]);

  // Corrupt the file on disk to simulate an unreadable snapshot for a fresh reader.
  const corruptText = "{broken-json";
  await writeFile(filename, corruptText, "utf8");

  const ledger = await buildIndexRefreshStorageLedger({
    running: index,
    file,
  });

  assert.equal(ledger.storageReadable, false);
  assert.equal(ledger.storageReadError, "Storage content could not be parsed");
  assert.equal(ledger.publicCounts.unexpectedLoss, 1);
  assert.equal(
    ledger.entries[0]?.unexpectedLossReason,
    "running-saveable-missing",
  );
  assert.deepEqual(ledger.unexpectedLosses, [saved.id]);

  // Ledger must never overwrite the file.
  assert.equal(await readFile(filename, "utf8"), corruptText);
});

test("private unexpected loss increments privateCounts without appearing in unexpectedLosses", async () => {
  const storage = makeMemoryIndexFile();
  const index = await openLocalIndex(storage.file);
  const privateEntry = makeEntry({
    id: "skill:private-lost",
    name: "Private Lost",
    version: "1.0.0",
    private: true,
    mayBeSaved: true,
  });
  await index.replaceScope("personal:vault", [privateEntry]);

  // Simulate loss on disk while running still holds it.
  storage.content = undefined;

  const ledger = await buildIndexRefreshStorageLedger({
    running: index,
    file: storage.file,
  });

  assert.equal(ledger.privateCounts.unexpectedLoss, 1);
  assert.equal(ledger.publicCounts.total, 0);
  assert.deepEqual(ledger.entries, []);
  assert.deepEqual(ledger.unexpectedLosses, []);
  assert.equal(JSON.stringify(ledger).includes("skill:private-lost"), false);
});

test("rejects invalid inputs with TypeError", async () => {
  const storage = makeMemoryIndexFile();
  const index = await openLocalIndex(storage.file);

  await assert.rejects(buildIndexRefreshStorageLedger(null), TypeError);
  await assert.rejects(
    buildIndexRefreshStorageLedger({ running: {}, file: storage.file }),
    TypeError,
  );
  await assert.rejects(
    buildIndexRefreshStorageLedger({ running: index, file: {} }),
    TypeError,
  );
  await assert.rejects(
    buildIndexRefreshStorageLedger({
      running: index,
      file: storage.file,
      scopes: "invalid",
    }),
    TypeError,
  );
  await assert.rejects(
    buildIndexRefreshStorageLedger({
      running: index,
      file: storage.file,
      scopes: [{ scope: "", entries: [] }],
    }),
    TypeError,
  );
});
