import assert from "node:assert/strict";
import { cp, mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  offerBeltUpdate,
} from "../packages/core/src/belt-update-offer.ts";
import { traceUpdateOfferOrigins } from "../packages/picker/src/update-offer-origin-trace.ts";
import { readUpdateResultLibraryReceipt } from "../packages/picker/src/update-result-library-receipt.ts";

const FP = (ch) => `sha256:${ch.repeat(64)}`;
const COMMIT = (ch) => ch.repeat(40);
const BASE_TIME = Date.parse("2026-12-30T12:00:00.000Z");

const SHARED_REPO = "github.com/example-org/shared-skills";
const SHARED_SERVER = "shared-tools";
const SHARED_PACKAGE = "npm:@example-org/shared-tools@1.2.3";

const existingSkill = {
  kind: "skill",
  name: "existing-check",
  repo: SHARED_REPO,
  path: "skills/existing-check",
  commit: COMMIT("a"),
};

const addedSkill = {
  kind: "skill",
  name: "extra-check",
  repo: SHARED_REPO,
  path: "skills/extra-check",
  commit: COMMIT("b"),
};

const existingTool = { name: "read_item", fingerprint: FP("1") };
const addedTool = { name: "write_item", fingerprint: FP("2") };

const originalBelt = {
  format_version: 1,
  name: "parity-belt",
  version: "1.2.3",
  description: "Synthetic belt for origin-to-receipt parity checks.",
  license: "CC-BY-4.0",
  tasks: ["verify update origin receipt parity"],
  category: "testing-and-quality",
  items: [
    existingSkill,
    {
      kind: "tool",
      server: SHARED_SERVER,
      package: SHARED_PACKAGE,
      tools: [existingTool],
    },
  ],
};

const addedItems = [
  {
    kind: "tool",
    server: SHARED_SERVER,
    package: SHARED_PACKAGE,
    tools: [addedTool],
  },
  addedSkill,
];

const reviewCandidates = [
  { ref: { kind: "skill", id: "orig-skill" }, item: existingSkill },
  { ref: { kind: "skill", id: "added-skill" }, item: addedSkill },
  {
    ref: { kind: "tool", id: "orig-tool" },
    item: {
      kind: "tool",
      server: SHARED_SERVER,
      package: SHARED_PACKAGE,
      tools: [existingTool],
    },
  },
  {
    ref: { kind: "tool", id: "added-tool" },
    item: {
      kind: "tool",
      server: SHARED_SERVER,
      package: SHARED_PACKAGE,
      tools: [addedTool],
    },
  },
];

function readEntryBelt(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function openTempLibrary(root, fsOverride) {
  let tick = 0;
  return openBeltLibrary({
    root,
    read: readEntryBelt,
    now: () => new Date(BASE_TIME + tick++),
    ...(fsOverride ? { fs: fsOverride } : {}),
  });
}

function identitySortKey(identity) {
  if (identity.kind === "skill") {
    return `skill\0${identity.repo}\0${identity.path}\0${identity.name}\0${identity.commit}`;
  }
  return `tool\0${identity.server}\0${identity.toolName}\0${identity.package ?? ""}\0${identity.url ?? ""}\0${identity.fingerprint}`;
}

function sortIdentities(identities) {
  return [...identities].sort((a, b) =>
    identitySortKey(a).localeCompare(identitySortKey(b)),
  );
}

function extractIdentities(belt) {
  const identities = [];
  for (const item of belt.items) {
    if (item.kind === "skill") {
      identities.push({
        kind: "skill",
        name: item.name,
        repo: item.repo,
        path: item.path,
        commit: item.commit,
      });
      continue;
    }
    for (const tool of item.tools) {
      identities.push({
        kind: "tool",
        server: item.server,
        toolName: tool.name,
        fingerprint: tool.fingerprint,
        ...(item.package !== undefined ? { package: item.package } : {}),
        ...(item.url !== undefined ? { url: item.url } : {}),
      });
    }
  }
  return sortIdentities(identities);
}

function expectedIdentitiesFromTrace(trace) {
  return sortIdentities([
    ...trace.alreadyInOriginal.map((entry) => entry.identity),
    ...trace.gains.map((gain) => gain.identity),
  ]);
}

function assertCommonTrace(trace) {
  assert.equal(trace.readOnly, true);
  assert.equal(trace.originalReadable, true);
  assert.equal(trace.unresolvedGains.length, 0);
  assert.equal(trace.unmatchedCandidates.length, 0);

  assert.deepEqual(trace.gains.map((gain) => gain.label).sort(), [
    "extra-check",
    "shared-tools/write_item",
  ]);
  for (const gain of trace.gains) {
    assert.equal(gain.status, "single-reference");
    assert.equal(gain.hasConflicts, false);
    assert.equal(gain.distinctRefCount, 1);
  }

  const skillGain = trace.gains.find((gain) => gain.kind === "skill");
  const toolGain = trace.gains.find((gain) => gain.kind === "tool");
  assert.ok(skillGain);
  assert.ok(toolGain);
  assert.deepEqual(skillGain.identity, {
    kind: "skill",
    name: "extra-check",
    repo: SHARED_REPO,
    path: "skills/extra-check",
    commit: COMMIT("b"),
  });
  assert.deepEqual(skillGain.contributingRefs, [
    { ref: { kind: "skill", id: "added-skill" }, observations: 1 },
  ]);
  assert.deepEqual(toolGain.identity, {
    kind: "tool",
    server: SHARED_SERVER,
    toolName: "write_item",
    package: SHARED_PACKAGE,
    fingerprint: FP("2"),
  });
  assert.deepEqual(toolGain.contributingRefs, [
    { ref: { kind: "tool", id: "added-tool" }, observations: 1 },
  ]);

  assert.deepEqual(trace.alreadyInOriginal.map((entry) => entry.label).sort(), [
    "existing-check",
    "shared-tools/read_item",
  ]);
  for (const item of trace.alreadyInOriginal) {
    assert.equal(item.relation, "exact-match");
    assert.equal(item.conflictingRefs.length, 0);
  }
}

async function createBaseFixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "update-origin-receipt-parity-"));
  const workspaceRoot = await realpath(dir);
  t.after(() => rm(workspaceRoot, { recursive: true, force: true }));

  const baseRoot = join(workspaceRoot, "base");
  const baseLibrary = openTempLibrary(baseRoot);
  const stored = await baseLibrary.put(
    JSON.stringify(originalBelt, null, 2),
    "imported",
  );
  assert.equal(stored.status, "stored");

  const originalEntryFile = `${stored.entry.id}.json`;
  const originalRawBytes = await readFile(join(baseRoot, originalEntryFile));
  const offer = offerBeltUpdate(stored.entry, originalBelt, addedItems);
  assert.ok(offer);

  async function cloneLibrary(label) {
    const root = join(workspaceRoot, label);
    await cp(baseRoot, root, { recursive: true });
    return root;
  }

  return {
    offer,
    originalEntry: stored.entry,
    originalEntryFile,
    originalRawBytes,
    cloneLibrary,
  };
}

test("traces added items from offer through receipt and reopened libraries", async (t) => {
  const fixture = await createBaseFixture(t);
  const { offer, originalEntry, originalEntryFile, originalRawBytes } = fixture;

  await t.test(
    "update preserves name, increments version, and matches traced pins after reopen",
    async () => {
      const updateRoot = await fixture.cloneLibrary("update-copy");
      const trace = traceUpdateOfferOrigins(offer, reviewCandidates, {
        mode: "update",
      });
      assertCommonTrace(trace);
      assert.deepEqual(trace.summary, {
        mode: "update",
        originalName: "parity-belt",
        originalVersion: "1.2.3",
        targetName: "parity-belt",
        targetVersion: "1.3.0",
        leavesOriginalUnchanged: false,
      });

      const library = openTempLibrary(updateRoot);
      const result = await answerBeltUpdate({
        offer,
        belt: originalBelt,
        answer: { choice: "update" },
        library,
      });
      assert.equal(result.status, "updated");

      const receipt = await readUpdateResultLibraryReceipt(
        offer,
        result,
        library,
      );
      assert.equal(receipt.status, "confirmed");
      assert.equal(receipt.result.status, "updated");
      assert.deepEqual(receipt.original, {
        name: "parity-belt",
        version: "1.2.3",
      });
      assert.equal(receipt.current.id, originalEntry.id);
      assert.equal(receipt.current.name, trace.summary.targetName);
      assert.equal(receipt.current.version, trace.summary.targetVersion);
      assert.equal(receipt.originalMatchesReviewedCopy, false);
      assert.equal(receipt.originalMissing, false);

      const reopenedLibrary = openTempLibrary(updateRoot);
      const reopenedEntry = await reopenedLibrary.get(receipt.current.id);
      assert.ok(reopenedEntry);
      assert.equal(reopenedEntry.name, "parity-belt");
      assert.equal(reopenedEntry.version, "1.3.0");
      assert.equal(reopenedEntry.origin, originalEntry.origin);
      assert.equal(reopenedEntry.text, receipt.current.text);

      const parsed = readEntryBelt(reopenedEntry.text, reopenedEntry.origin);
      assert.equal(parsed.ok, true);
      assert.deepEqual(
        extractIdentities(parsed.belt),
        expectedIdentitiesFromTrace(trace),
      );
    },
  );

  await t.test(
    "save as new leaves original bytes intact and matches traced pins after reopen",
    async () => {
      const forkRoot = await fixture.cloneLibrary("fork-copy");
      const forkName = "parity-belt-fork";
      const trace = traceUpdateOfferOrigins(offer, reviewCandidates, {
        mode: "save-as-new",
        proposedName: forkName,
      });
      assertCommonTrace(trace);
      assert.deepEqual(trace.summary, {
        mode: "save-as-new",
        originalName: "parity-belt",
        originalVersion: "1.2.3",
        targetName: forkName,
        targetVersion: "1.0.0",
        leavesOriginalUnchanged: true,
      });

      const library = openTempLibrary(forkRoot);
      const result = await answerBeltUpdate({
        offer,
        belt: originalBelt,
        answer: { choice: "save-as-new", name: forkName },
        library,
      });
      assert.equal(result.status, "saved");

      const receipt = await readUpdateResultLibraryReceipt(
        offer,
        result,
        library,
      );
      assert.equal(receipt.status, "confirmed");
      assert.equal(receipt.result.status, "saved");
      assert.deepEqual(receipt.original, {
        name: "parity-belt",
        version: "1.2.3",
      });
      assert.equal(receipt.current.name, trace.summary.targetName);
      assert.equal(receipt.current.version, trace.summary.targetVersion);
      assert.equal(receipt.current.origin, "saved");
      assert.notEqual(receipt.current.id, originalEntry.id);
      assert.equal(receipt.originalMatchesReviewedCopy, true);
      assert.equal(receipt.originalMissing, false);

      const reopenedOriginalBytes = await readFile(
        join(forkRoot, originalEntryFile),
      );
      assert.deepEqual(reopenedOriginalBytes, originalRawBytes);

      const reopenedLibrary = openTempLibrary(forkRoot);
      const reopenedOriginal = await reopenedLibrary.get(originalEntry.id);
      assert.ok(reopenedOriginal);
      assert.equal(reopenedOriginal.text, offer.entry.text);
      const parsedOriginal = readEntryBelt(
        reopenedOriginal.text,
        reopenedOriginal.origin,
      );
      assert.equal(parsedOriginal.ok, true);
      assert.deepEqual(
        extractIdentities(parsedOriginal.belt),
        sortIdentities(trace.alreadyInOriginal.map((entry) => entry.identity)),
      );

      const reopenedFork = await reopenedLibrary.get(receipt.current.id);
      assert.ok(reopenedFork);
      assert.equal(reopenedFork.name, forkName);
      assert.equal(reopenedFork.version, "1.0.0");
      assert.equal(reopenedFork.origin, "saved");
      assert.equal(reopenedFork.text, receipt.current.text);
      const parsedFork = readEntryBelt(reopenedFork.text, reopenedFork.origin);
      assert.equal(parsedFork.ok, true);
      assert.deepEqual(
        extractIdentities(parsedFork.belt),
        expectedIdentitiesFromTrace(trace),
      );
    },
  );

  await t.test(
    "declined offer produces no success receipt and leaves library unchanged",
    async () => {
      const declineRoot = await fixture.cloneLibrary("decline-copy");
      const library = openTempLibrary(declineRoot);
      const result = await answerBeltUpdate({
        offer,
        belt: originalBelt,
        answer: { choice: "not-now" },
        library,
      });
      assert.deepEqual(result, { status: "not-saved" });

      const receipt = await readUpdateResultLibraryReceipt(
        offer,
        result,
        library,
      );
      assert.deepEqual(receipt, {
        status: "not-written",
        result: { status: "not-saved" },
      });

      const reopenedLibrary = openTempLibrary(declineRoot);
      const listing = await reopenedLibrary.list();
      assert.equal(listing.unreadable.length, 0);
      assert.equal(listing.entries.length, 1);
      assert.equal(listing.entries[0].id, originalEntry.id);
      assert.deepEqual(
        await readFile(join(declineRoot, originalEntryFile)),
        originalRawBytes,
      );
    },
  );

  await t.test(
    "failed writes produce no success receipt and leave original bytes intact",
    async () => {
      const staleRoot = await fixture.cloneLibrary("failed-stale-copy");
      const staleLibrary = openTempLibrary(staleRoot);
      const competingBelt = {
        ...originalBelt,
        version: "1.2.4",
        description: "Updated concurrently before the offer was submitted.",
      };
      const competingWrite = await staleLibrary.put(
        JSON.stringify(competingBelt, null, 2),
        originalEntry.origin,
        { replace: true },
      );
      assert.equal(competingWrite.status, "stored");
      const competingBytes = await readFile(join(staleRoot, originalEntryFile));

      const staleResult = await answerBeltUpdate({
        offer,
        belt: originalBelt,
        answer: { choice: "update" },
        library: staleLibrary,
      });
      assert.deepEqual(staleResult, { status: "changed" });
      const staleReceipt = await readUpdateResultLibraryReceipt(
        offer,
        staleResult,
        staleLibrary,
      );
      assert.deepEqual(staleReceipt, {
        status: "not-written",
        result: { status: "changed" },
      });
      assert.deepEqual(
        await readFile(join(staleRoot, originalEntryFile)),
        competingBytes,
      );

      const takenRoot = await fixture.cloneLibrary("failed-name-taken-copy");
      const takenLibrary = openTempLibrary(takenRoot);
      const existingFork = {
        ...originalBelt,
        name: "already-here",
        version: "1.0.0",
      };
      const existingForkWrite = await takenLibrary.put(
        JSON.stringify(existingFork, null, 2),
        "saved",
      );
      assert.equal(existingForkWrite.status, "stored");
      const existingForkBytes = await readFile(
        join(takenRoot, `${existingForkWrite.entry.id}.json`),
      );

      const takenResult = await answerBeltUpdate({
        offer,
        belt: originalBelt,
        answer: { choice: "save-as-new", name: "already-here" },
        library: takenLibrary,
      });
      assert.deepEqual(takenResult, { status: "name-taken" });
      const takenReceipt = await readUpdateResultLibraryReceipt(
        offer,
        takenResult,
        takenLibrary,
      );
      assert.deepEqual(takenReceipt, {
        status: "not-written",
        result: { status: "name-taken" },
      });
      assert.deepEqual(
        await readFile(join(takenRoot, originalEntryFile)),
        originalRawBytes,
      );
      assert.deepEqual(
        await readFile(join(takenRoot, `${existingForkWrite.entry.id}.json`)),
        existingForkBytes,
      );

      const ioRoot = await fixture.cloneLibrary("failed-io-copy");
      let receiptProduced = false;
      const ioError = Object.assign(new Error("Synthetic write failure"), {
        code: "EIO",
      });
      const failingLibrary = openTempLibrary(ioRoot, {
        open: async () => {
          throw ioError;
        },
      });
      await assert.rejects(
        async () => {
          const result = await answerBeltUpdate({
            offer,
            belt: originalBelt,
            answer: { choice: "update" },
            library: failingLibrary,
          });
          await readUpdateResultLibraryReceipt(offer, result, failingLibrary);
          receiptProduced = true;
        },
        (error) => error === ioError,
      );
      assert.equal(receiptProduced, false);

      const reopenedIoLibrary = openTempLibrary(ioRoot);
      const listing = await reopenedIoLibrary.list();
      assert.equal(listing.unreadable.length, 0);
      assert.equal(listing.entries.length, 1);
      assert.equal(listing.entries[0].id, originalEntry.id);
      assert.deepEqual(
        await readFile(join(ioRoot, originalEntryFile)),
        originalRawBytes,
      );
    },
  );
});
