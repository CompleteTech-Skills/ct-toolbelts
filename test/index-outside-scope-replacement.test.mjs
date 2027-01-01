import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { buildIndexRefreshStorageLedger } from "../packages/core/src/index-refresh-storage-ledger.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";

const durableA = "search:source-a";
const durableB = "search:source-b";
const privateScope = "personal:vault";
const session = "search:session";
const sharedId = "skill:shared-move";
const privateId = "skill:private-row";

function entry(id, source, overrides = {}) {
  return {
    id,
    name: id === privateId ? "Private catalog entry" : "Shared catalog entry",
    kind: { value: "skill", origin: "stated" },
    sources: { value: [source], origin: "stated" },
    version: "1.0.0",
    private: false,
    mayBeSaved: true,
    ...overrides,
  };
}

const assertCounts = (
  ledger,
  { publicTotal, publicSessionOnly, privateTotal },
) => {
  assert.equal(ledger.publicCounts.total, publicTotal);
  assert.equal(ledger.publicCounts.sessionOnly, publicSessionOnly);
  assert.equal(ledger.privateCounts.total, privateTotal);
  assert.deepEqual(ledger.unexpectedLosses, []);
};

async function ledgerFor(index, file, scopes) {
  const ledger = await buildIndexRefreshStorageLedger({
    running: index,
    file,
    scopes,
  });
  assert.equal(ledger.storageReadable, true);
  assert.equal(ledger.readOnly, true);
  return ledger;
}

function assertOutsideScope(index, scope, expected, label) {
  assert.deepEqual(
    index.getOutsideScope(scope, sharedId),
    expected,
    `${label}: shared saved entry outside ${scope}`,
  );
}

test("ledger tracks durable scope moves with a surviving session copy", async (t) => {
  const folder = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "index-outside-scope-replacement-")),
  );
  t.after(() => rm(folder, { recursive: true, force: true }));

  const file = nodeIndexFile(path.join(folder, "local-index.json"));
  const sharedA = entry(sharedId, "durable-source-a");
  const sharedB = entry(sharedId, "durable-source-b");
  const sharedSession = entry(sharedId, "session-source", {
    mayBeSaved: false,
  });
  const privateEntry = entry(privateId, "private-source", { private: true });

  const writer = await openLocalIndex(file);
  await writer.replaceScopes([
    { scope: durableA, entries: [sharedA] },
    { scope: durableB, entries: [] },
    { scope: privateScope, entries: [privateEntry] },
    { scope: session, entries: [sharedSession] },
  ]);

  const initial = await openLocalIndex(file);
  const initialLedger = await ledgerFor(initial, file, [
    { scope: durableA, entries: [sharedA] },
    { scope: durableB, entries: [] },
    { scope: privateScope, entries: [privateEntry] },
    { scope: session, entries: [sharedSession], expectedSaved: false },
  ]);
  const initialRow = initialLedger.entries.find((row) => row.id === sharedId);
  assert.deepEqual(initialRow?.recoveredScopes, [durableA]);
  assert.deepEqual(initialRow?.sessionOnlyScopes, [session]);
  assert.deepEqual(initialRow?.expectedScopes, [durableA]);
  assertCounts(initialLedger, {
    publicTotal: 1,
    publicSessionOnly: 0,
    privateTotal: 1,
  });
  assertOutsideScope(initial, durableA, undefined, "initial");
  assertOutsideScope(initial, durableB, sharedA, "initial");
  assertOutsideScope(initial, session, sharedA, "initial");

  // A rejected multi-scope publication must preserve the last committed storage.
  let failNextReplace = true;
  const failingFile = {
    async read() {
      return file.read();
    },
    async replace(text) {
      if (failNextReplace) {
        failNextReplace = false;
        throw new Error("synthetic replacement failure");
      }
      return file.replace(text);
    },
  };
  const failingWriter = await openLocalIndex(failingFile);
  await assert.rejects(
    failingWriter.replaceScopes([
      { scope: durableA, entries: [] },
      { scope: durableB, entries: [sharedB] },
    ]),
    /synthetic replacement failure/,
  );
  const afterFailure = await openLocalIndex(file);
  const failedLedger = await ledgerFor(afterFailure, file, [
    { scope: durableA, entries: [sharedA] },
    { scope: durableB, entries: [] },
    { scope: privateScope, entries: [privateEntry] },
    { scope: session, entries: [sharedSession], expectedSaved: false },
  ]);
  assert.deepEqual(
    failedLedger.entries.find((row) => row.id === sharedId)?.recoveredScopes,
    [durableA],
  );
  assertCounts(failedLedger, {
    publicTotal: 1,
    publicSessionOnly: 0,
    privateTotal: 1,
  });
  assertOutsideScope(
    afterFailure,
    durableB,
    sharedA,
    "after failed replacement",
  );

  await writer.replaceScopes([
    { scope: durableA, entries: [] },
    { scope: durableB, entries: [sharedB] },
  ]);
  const moved = await openLocalIndex(file);
  const movedLedger = await ledgerFor(moved, file, [
    { scope: durableA, entries: [] },
    { scope: durableB, entries: [sharedB] },
    { scope: privateScope, entries: [privateEntry] },
    { scope: session, entries: [sharedSession], expectedSaved: false },
  ]);
  const movedRow = movedLedger.entries.find((row) => row.id === sharedId);
  assert.deepEqual(movedRow?.recoveredScopes, [durableB]);
  assert.deepEqual(movedRow?.sessionOnlyScopes, [session]);
  assert.deepEqual(movedRow?.expectedScopes, [durableB]);
  assert.equal(movedRow?.runningVersion, "1.0.0");
  assert.equal(movedRow?.recoveredVersion, "1.0.0");
  assertCounts(movedLedger, {
    publicTotal: 1,
    publicSessionOnly: 0,
    privateTotal: 1,
  });
  assertOutsideScope(moved, durableA, sharedB, "after move");
  assertOutsideScope(moved, durableB, undefined, "after move");
  assertOutsideScope(moved, session, sharedB, "after move");

  await writer.replaceScope(durableB, []);
  const retired = await openLocalIndex(file);
  const survivingSession = writer.get(sharedId);
  assert.ok(survivingSession, "writer retains the session-only copy");
  assert.equal(survivingSession.mayBeSaved, false);
  const retiredLedger = await ledgerFor(writer, file, [
    { scope: durableA, entries: [] },
    { scope: durableB, entries: [] },
    { scope: privateScope, entries: [privateEntry] },
    { scope: session, entries: [sharedSession], expectedSaved: false },
  ]);
  const retiredRow = retiredLedger.entries.find((row) => row.id === sharedId);
  assert.deepEqual(retiredRow?.recoveredScopes, []);
  assert.deepEqual(retiredRow?.sessionOnlyScopes, [session]);
  assert.deepEqual(retiredRow?.expectedScopes, []);
  assert.equal(retiredRow?.status, "session-only");
  assertCounts(retiredLedger, {
    publicTotal: 1,
    publicSessionOnly: 1,
    privateTotal: 1,
  });
  assert.equal(retired.getOutsideScope(durableA, sharedId), undefined);
  assert.equal(retired.getOutsideScope(durableB, sharedId), undefined);
  assert.equal(retired.getOutsideScope(session, sharedId), undefined);
});
