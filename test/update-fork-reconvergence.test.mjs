import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import {
  readPersonalBeltCandidates,
  refreshLibraryBeltIndex,
} from "../packages/core/src/library-belt-refresh.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;

const skill = (name, path, commit = COMMIT_A) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path,
  commit,
});

const toolServer = (
  server = "site-tools",
  tools = [{ name: "check_links", fingerprint: FP_1 }],
  pkg = "npm:@example-org/site-tools@1.2.3",
) => ({
  kind: "tool",
  server,
  package: pkg,
  tools,
});

const baseBelt = (overrides = {}) => ({
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "Check a small website before release.",
  license: "CC-BY-4.0",
  tasks: ["check a website", "review links"],
  category: "testing-and-quality",
  items: [skill("site-check", "skills/site-check", COMMIT_A), toolServer()],
  ...overrides,
});

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function readEntryBelt(entry) {
  const parsed = readForLibrary(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  return parsed.belt;
}

function assertPreservedMetadata(actual, expected) {
  assert.equal(actual.format_version, 1);
  assert.equal(actual.description, expected.description);
  assert.equal(actual.license, expected.license);
  assert.deepEqual(actual.tasks, expected.tasks);
  assert.equal(actual.category, expected.category);
}

function memoryEventFiles() {
  const files = new Map();
  let lock = Promise.resolve();
  return {
    async mkdir() {},
    async read(path) {
      return files.has(path) ? files.get(path) : null;
    },
    async append(path, text) {
      files.set(path, (files.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      const current = files.get(path) ?? "";
      files.set(
        path,
        Buffer.from(current, "utf8").subarray(0, byteLength).toString("utf8"),
      );
    },
    async withLock(_path, action) {
      const previous = lock;
      let release;
      lock = new Promise((done) => {
        release = done;
      });
      await previous;
      try {
        return await action();
      } finally {
        release();
      }
    },
  };
}

async function openMemoryRecorder(sessionId) {
  let tick = 0;
  return openSessionEvents({
    root: resolve("in-memory-session-events"),
    sessionId,
    files: memoryEventFiles(),
    now: () => new Date(Date.UTC(2026, 11, 30, 10, 0, tick++)),
  });
}

async function sandbox(t, label) {
  const dir = await mkdtemp(join(tmpdir(), `update-fork-${label}-`));
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "library");
  const indexPath = join(root, "local-index.json");
  let tick = 0;
  const openLibrary = () =>
    openBeltLibrary({
      root: libraryRoot,
      read: readForLibrary,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
  const indexFile = nodeIndexFile(indexPath);
  const index = await openLocalIndex(indexFile);
  return { root, libraryRoot, indexPath, indexFile, index, openLibrary };
}

async function recordSession(sessionId, baseRefs, addedRefs) {
  const recorder = await openMemoryRecorder(sessionId);
  for (const ref of [...baseRefs, ...addedRefs]) {
    await recorder.record({ type: "load", item: ref, cause: "user" });
  }
  await recorder.record({ type: "round-end" });
  return recorder.list();
}

function summarizeDiscovery(candidates) {
  return candidates
    .map((candidate) => [
      candidate.source,
      candidate.entry.id,
      candidate.entry.name,
      candidate.entry.version,
    ])
    .sort((a, b) => a[1].localeCompare(b[1]));
}

test("forked belt copies reconverge on a skill, diverge on a tool, and preserve distinct identities", async (t) => {
  const env = await sandbox(t, "reconverge");
  const library = env.openLibrary();

  const originalSeed = baseBelt();
  const initialText = JSON.stringify(originalSeed, null, 2);
  const putOriginal = await library.put(initialText, "imported");
  assert.equal(putOriginal.status, "stored");

  const baseSkillRef = { kind: "skill", id: "site-check" };
  const baseToolRef = { kind: "tool", id: "site-tools/check_links" };
  const baseRefs = [baseSkillRef, baseToolRef];

  const gainedSkill = skill("link-audit", "skills/link-audit", COMMIT_B);
  const gainedSkillRef = { kind: "skill", id: "link-audit" };
  const gainedTool = toolServer("site-tools", [
    { name: "check_images", fingerprint: FP_2 },
  ]);
  const gainedToolRef = { kind: "tool", id: "site-tools/check_images" };

  const skillItems = [...originalSeed.items, gainedSkill];
  const skillAndToolItems = [
    originalSeed.items[0],
    toolServer("site-tools", [
      { name: "check_links", fingerprint: FP_1 },
      { name: "check_images", fingerprint: FP_2 },
    ]),
    gainedSkill,
  ];

  // 1. Save a gained skill as a new belt from the original.
  const skillEvents = await recordSession("save-branch-skill", baseRefs, [
    gainedSkillRef,
  ]);
  const branchProposal = await offerUpdateFromSession({
    library,
    loaded: { id: putOriginal.entry.id, version: putOriginal.entry.version },
    beltItems: baseRefs,
    events: skillEvents,
    candidates: [{ ref: gainedSkillRef, item: gainedSkill }],
  });
  assert.equal(branchProposal.status, "offered");
  assert.deepEqual(branchProposal.offer.gained, ["link-audit"]);
  assert.deepEqual(branchProposal.offer.conflicts, []);
  assert.equal(branchProposal.offer.nextVersion, "1.3.0");
  assert.deepEqual(branchProposal.offer.items, skillItems);

  const savedBranch = await answerBeltUpdate({
    offer: branchProposal.offer,
    belt: originalSeed,
    answer: { choice: "save-as-new", name: "sample-belt-branch" },
    library,
  });
  assert.equal(savedBranch.status, "saved");
  assert.notEqual(savedBranch.entry.id, putOriginal.entry.id);
  assert.equal(savedBranch.entry.origin, "saved");
  assert.equal(savedBranch.entry.name, "sample-belt-branch");
  assert.equal(savedBranch.entry.version, "1.0.0");

  const branchAfterSave = readEntryBelt(savedBranch.entry);
  assertPreservedMetadata(branchAfterSave, originalSeed);
  assert.deepEqual(branchAfterSave.items, skillItems);

  const originalAfterSave = await library.get(putOriginal.entry.id);
  assert.ok(originalAfterSave);
  assert.equal(originalAfterSave.text, initialText);
  assert.equal(originalAfterSave.origin, "imported");
  assert.equal(originalAfterSave.name, "sample-belt");
  assert.equal(originalAfterSave.version, "1.2.3");
  assert.deepEqual(readEntryBelt(originalAfterSave).items, originalSeed.items);

  // 2. Reopen both copies through a fresh library handle.
  const reopened = env.openLibrary();
  const reopenedOriginal = await reopened.get(putOriginal.entry.id);
  const reopenedBranch = await reopened.get(savedBranch.entry.id);
  assert.ok(reopenedOriginal);
  assert.ok(reopenedBranch);
  assert.notEqual(reopenedOriginal.id, reopenedBranch.id);

  // The skill is already present on the branch copy, so it is not offered as a gain there.
  const branchReofferSkill = await offerUpdateFromSession({
    library: reopened,
    loaded: { id: reopenedBranch.id, version: reopenedBranch.version },
    beltItems: [...baseRefs, gainedSkillRef],
    events: skillEvents,
    candidates: [{ ref: gainedSkillRef, item: gainedSkill }],
  });
  assert.deepEqual(branchReofferSkill, { status: "no-gains" });

  // Independently add that same skill to the original through the update choice.
  const originalSkillOffer = await offerUpdateFromSession({
    library: reopened,
    loaded: { id: reopenedOriginal.id, version: reopenedOriginal.version },
    beltItems: baseRefs,
    events: skillEvents,
    candidates: [{ ref: gainedSkillRef, item: gainedSkill }],
  });
  assert.equal(originalSkillOffer.status, "offered");
  assert.equal(originalSkillOffer.offer.entry.id, reopenedOriginal.id);
  assert.deepEqual(originalSkillOffer.offer.gained, ["link-audit"]);
  assert.equal(originalSkillOffer.offer.nextVersion, "1.3.0");
  assert.deepEqual(originalSkillOffer.offer.items, skillItems);

  const updatedOriginal = await answerBeltUpdate({
    offer: originalSkillOffer.offer,
    belt: readEntryBelt(reopenedOriginal),
    answer: { choice: "update" },
    library: reopened,
  });
  assert.equal(updatedOriginal.status, "updated");
  assert.equal(updatedOriginal.entry.id, putOriginal.entry.id);
  assert.equal(updatedOriginal.entry.origin, "imported");
  assert.equal(updatedOriginal.entry.name, "sample-belt");
  assert.equal(updatedOriginal.entry.version, "1.3.0");

  const originalAfterUpdate = readEntryBelt(updatedOriginal.entry);
  assertPreservedMetadata(originalAfterUpdate, originalSeed);
  assert.deepEqual(originalAfterUpdate.items, skillItems);

  // Equal item sets and metadata never collapse the two library identities.
  const branchStillUnchanged = await reopened.get(savedBranch.entry.id);
  assert.ok(branchStillUnchanged);
  assert.equal(branchStillUnchanged.text, savedBranch.entry.text);
  const branchBeltNow = readEntryBelt(branchStillUnchanged);
  assert.deepEqual(originalAfterUpdate.items, branchBeltNow.items);
  assert.notEqual(updatedOriginal.entry.id, branchStillUnchanged.id);

  const listedAfterReconverge = await reopened.list();
  assert.deepEqual(listedAfterReconverge.unreadable, []);
  assert.deepEqual(
    listedAfterReconverge.entries
      .map((entry) => [entry.origin, entry.id, entry.name, entry.version])
      .sort((a, b) => a[1].localeCompare(b[1])),
    [
      ["imported", putOriginal.entry.id, "sample-belt", "1.3.0"],
      ["saved", savedBranch.entry.id, "sample-belt-branch", "1.0.0"],
    ].sort((a, b) => a[1].localeCompare(b[1])),
  );

  // Skill stops appearing as a gain for the updated original too.
  const originalReofferSkill = await offerUpdateFromSession({
    library: reopened,
    loaded: {
      id: updatedOriginal.entry.id,
      version: updatedOriginal.entry.version,
    },
    beltItems: [...baseRefs, gainedSkillRef],
    events: skillEvents,
    candidates: [{ ref: gainedSkillRef, item: gainedSkill }],
  });
  assert.deepEqual(originalReofferSkill, { status: "no-gains" });

  // A stale loaded snapshot of the original reports the version change.
  const staleOriginalOffer = await offerUpdateFromSession({
    library: reopened,
    loaded: { id: putOriginal.entry.id, version: "1.2.3" },
    beltItems: baseRefs,
    events: skillEvents,
    candidates: [{ ref: gainedSkillRef, item: gainedSkill }],
  });
  assert.deepEqual(staleOriginalOffer, {
    status: "changed",
    loadedVersion: "1.2.3",
    currentVersion: "1.3.0",
  });

  // 3. Add a tool to only the branch copy and refresh discovery.
  const toolEvents = await recordSession(
    "add-branch-tool",
    [...baseRefs, gainedSkillRef],
    [gainedToolRef],
  );
  const branchToolOffer = await offerUpdateFromSession({
    library: reopened,
    loaded: {
      id: branchStillUnchanged.id,
      version: branchStillUnchanged.version,
    },
    beltItems: [...baseRefs, gainedSkillRef],
    events: toolEvents,
    candidates: [{ ref: gainedToolRef, item: gainedTool }],
  });
  assert.equal(branchToolOffer.status, "offered");
  assert.equal(branchToolOffer.offer.entry.id, savedBranch.entry.id);
  assert.deepEqual(branchToolOffer.offer.gained, ["site-tools/check_images"]);
  assert.deepEqual(branchToolOffer.offer.conflicts, []);
  assert.equal(branchToolOffer.offer.nextVersion, "1.1.0");
  assert.deepEqual(branchToolOffer.offer.items, skillAndToolItems);

  const updatedBranch = await answerBeltUpdate({
    offer: branchToolOffer.offer,
    belt: readEntryBelt(branchStillUnchanged),
    answer: { choice: "update" },
    library: reopened,
  });
  assert.equal(updatedBranch.status, "updated");
  assert.equal(updatedBranch.entry.id, savedBranch.entry.id);
  assert.equal(updatedBranch.entry.origin, "saved");
  assert.equal(updatedBranch.entry.name, "sample-belt-branch");
  assert.equal(updatedBranch.entry.version, "1.1.0");

  const branchFinalBelt = readEntryBelt(updatedBranch.entry);
  assertPreservedMetadata(branchFinalBelt, originalSeed);
  assert.deepEqual(branchFinalBelt.items, skillAndToolItems);

  const originalFinal = await reopened.get(putOriginal.entry.id);
  assert.ok(originalFinal);
  assert.equal(originalFinal.text, updatedOriginal.entry.text);
  assert.equal(originalFinal.version, "1.3.0");
  assert.deepEqual(readEntryBelt(originalFinal).items, skillItems);

  // Refresh discovery from a fresh library handle and verify both entries independently.
  const discoveryLibrary = env.openLibrary();
  const refreshed = await refreshLibraryBeltIndex({
    library: discoveryLibrary,
    index: env.index,
  });
  assert.equal(refreshed.status, "refreshed");
  assert.deepEqual(refreshed.unreadable, []);
  const expectedDiscovery = [
    ["imported", putOriginal.entry.id, "sample-belt", "1.3.0"],
    ["saved", savedBranch.entry.id, "sample-belt-branch", "1.1.0"],
  ].sort((a, b) => a[1].localeCompare(b[1]));
  assert.deepEqual(summarizeDiscovery(refreshed.candidates), expectedDiscovery);
  assert.deepEqual(
    summarizeDiscovery(readPersonalBeltCandidates(env.index)),
    expectedDiscovery,
  );

  const search = await searchBelts({
    needs: ["check a website"],
    local: async () => readPersonalBeltCandidates(env.index),
    publicBelts: async () => [],
  });
  assert.equal(search.next, "offer-belt");
  assert.deepEqual(
    summarizeDiscovery(search.matches.map((match) => match.candidate)),
    expectedDiscovery,
  );

  // The tool stops appearing as a gain for the branch copy, while remaining a gain for the original.
  const branchReofferTool = await offerUpdateFromSession({
    library: discoveryLibrary,
    loaded: {
      id: updatedBranch.entry.id,
      version: updatedBranch.entry.version,
    },
    beltItems: [...baseRefs, gainedSkillRef, gainedToolRef],
    events: toolEvents,
    candidates: [{ ref: gainedToolRef, item: gainedTool }],
  });
  assert.deepEqual(branchReofferTool, { status: "no-gains" });

  const originalOfferTool = await offerUpdateFromSession({
    library: discoveryLibrary,
    loaded: { id: originalFinal.id, version: originalFinal.version },
    beltItems: [...baseRefs, gainedSkillRef],
    events: toolEvents,
    candidates: [{ ref: gainedToolRef, item: gainedTool }],
  });
  assert.equal(originalOfferTool.status, "offered");
  assert.equal(originalOfferTool.offer.entry.id, originalFinal.id);
  assert.deepEqual(originalOfferTool.offer.gained, ["site-tools/check_images"]);
  assert.equal(originalOfferTool.offer.nextVersion, "1.4.0");
  assert.deepEqual(originalOfferTool.offer.items, skillAndToolItems);

  // Offering does not mutate either stored belt.
  assert.equal(
    (await discoveryLibrary.get(originalFinal.id))?.text,
    originalFinal.text,
  );
  assert.equal(
    (await discoveryLibrary.get(updatedBranch.entry.id))?.text,
    updatedBranch.entry.text,
  );
});

test("identical contents with the same name across saved and imported origins stay separate", async (t) => {
  const env = await sandbox(t, "same-name-origins");
  const library = env.openLibrary();

  const shared = baseBelt({ name: "shared-belt", version: "1.2.3" });
  const sharedText = JSON.stringify(shared, null, 2);

  const importedPut = await library.put(sharedText, "imported");
  const savedPut = await library.put(sharedText, "saved");
  assert.equal(importedPut.status, "stored");
  assert.equal(savedPut.status, "stored");
  assert.notEqual(importedPut.entry.id, savedPut.entry.id);
  assert.equal(importedPut.entry.text, savedPut.entry.text);

  const refreshed = await refreshLibraryBeltIndex({
    library,
    index: env.index,
  });
  assert.equal(refreshed.status, "refreshed");
  assert.deepEqual(refreshed.unreadable, []);
  assert.deepEqual(
    summarizeDiscovery(refreshed.candidates),
    [
      ["imported", importedPut.entry.id, "shared-belt", "1.2.3"],
      ["saved", savedPut.entry.id, "shared-belt", "1.2.3"],
    ].sort((a, b) => a[1].localeCompare(b[1])),
  );

  // Updating only the saved copy leaves the imported copy unchanged and still eligible for the gain.
  const baseRefs = [
    { kind: "skill", id: "site-check" },
    { kind: "tool", id: "site-tools/check_links" },
  ];
  const gainedSkill = skill("link-audit", "skills/link-audit", COMMIT_B);
  const gainedRef = { kind: "skill", id: "link-audit" };
  const events = await recordSession("origin-split", baseRefs, [gainedRef]);

  const savedOffer = await offerUpdateFromSession({
    library,
    loaded: { id: savedPut.entry.id, version: savedPut.entry.version },
    beltItems: baseRefs,
    events,
    candidates: [{ ref: gainedRef, item: gainedSkill }],
  });
  assert.equal(savedOffer.status, "offered");

  const updatedSaved = await answerBeltUpdate({
    offer: savedOffer.offer,
    belt: shared,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updatedSaved.status, "updated");
  assert.equal(updatedSaved.entry.id, savedPut.entry.id);
  assert.equal(updatedSaved.entry.origin, "saved");
  assert.equal(updatedSaved.entry.version, "1.3.0");

  const importedAfter = await library.get(importedPut.entry.id);
  assert.ok(importedAfter);
  assert.equal(importedAfter.text, sharedText);
  assert.equal(importedAfter.version, "1.2.3");

  const savedReoffer = await offerUpdateFromSession({
    library,
    loaded: {
      id: updatedSaved.entry.id,
      version: updatedSaved.entry.version,
    },
    beltItems: [...baseRefs, gainedRef],
    events,
    candidates: [{ ref: gainedRef, item: gainedSkill }],
  });
  assert.deepEqual(savedReoffer, { status: "no-gains" });

  const importedOffer = await offerUpdateFromSession({
    library,
    loaded: { id: importedAfter.id, version: importedAfter.version },
    beltItems: baseRefs,
    events,
    candidates: [{ ref: gainedRef, item: gainedSkill }],
  });
  assert.equal(importedOffer.status, "offered");
  assert.equal(importedOffer.offer.entry.id, importedPut.entry.id);
  assert.deepEqual(importedOffer.offer.gained, ["link-audit"]);
});
