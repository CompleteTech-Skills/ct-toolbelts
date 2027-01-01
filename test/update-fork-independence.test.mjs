import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { openSessionEvents } from "../packages/core/src/session-events.ts";
import { offerUpdateFromSession } from "../packages/core/src/update-from-session.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;
const SERVER_PKG = "npm:@example-org/site-tools@1.2.3";

const skill = (name, path, commit = COMMIT_A) => ({
  kind: "skill",
  name,
  repo: "github.com/example-org/sample-skills",
  path,
  commit,
});

const toolServer = (server, tools, pkg = SERVER_PKG) => ({
  kind: "tool",
  server,
  package: pkg,
  tools,
});

const baseBelt = () => ({
  format_version: 1,
  name: "sample-belt",
  version: "1.2.3",
  description: "Check a small website before release.",
  license: "CC-BY-4.0",
  tasks: ["check a website", "review links"],
  category: "testing-and-quality",
  items: [
    skill("site-check", "skills/site-check", COMMIT_A),
    toolServer("site-tools", [{ name: "check_links", fingerprint: FP_1 }]),
  ],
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
  const dir = await mkdtemp(
    join(tmpdir(), `update-fork-independence-${label}-`),
  );
  const root = await realpath(dir);
  t.after(() => rm(root, { recursive: true, force: true }));
  const libraryRoot = join(root, "library");
  let tick = 0;
  const openLibrary = () =>
    openBeltLibrary({
      root: libraryRoot,
      read: readForLibrary,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
  return { libraryRoot, openLibrary };
}

async function recordSession(sessionId, baseRefs, addedRefs) {
  const recorder = await openMemoryRecorder(sessionId);
  for (const ref of [...baseRefs, ...addedRefs]) {
    await recorder.record({ type: "load", item: ref, cause: "user" });
  }
  await recorder.record({ type: "round-end" });
  return recorder.list();
}

test("original belt and saved-as-new copy evolve independently in both update orders", async (t) => {
  for (const order of ["original-then-copy", "copy-then-original"]) {
    await t.test(order, async (st) => {
      const env = await sandbox(st, order);
      const library = env.openLibrary();

      // 1. Store a mixed belt as the original entry.
      const originalSeed = baseBelt();
      const initialText = JSON.stringify(originalSeed, null, 2);
      const putOriginal = await library.put(initialText, "imported");
      assert.equal(putOriginal.status, "stored");

      const baseSkillRef = { kind: "skill", id: "site-check" };
      const baseToolRef = { kind: "tool", id: "site-tools/check_links" };
      const baseRefs = [baseSkillRef, baseToolRef];

      const forkSkill = skill("link-audit", "skills/link-audit", COMMIT_B);
      const forkSkillRef = { kind: "skill", id: "link-audit" };

      const originalExtraTool = toolServer("site-tools", [
        { name: "check_headers", fingerprint: FP_2 },
      ]);
      const originalExtraToolRef = {
        kind: "tool",
        id: "site-tools/check_headers",
      };

      const copyExtraTool = toolServer("site-tools", [
        { name: "check_images", fingerprint: FP_3 },
      ]);
      const copyExtraToolRef = { kind: "tool", id: "site-tools/check_images" };

      const finalDeclinedTool = toolServer("site-tools", [
        { name: "check_sitemap", fingerprint: FP_4 },
      ]);
      const finalDeclinedToolRef = {
        kind: "tool",
        id: "site-tools/check_sitemap",
      };

      const copyInitialItems = [...originalSeed.items, forkSkill];
      const expectedOriginalItems = [
        originalSeed.items[0],
        toolServer("site-tools", [
          { name: "check_links", fingerprint: FP_1 },
          { name: "check_headers", fingerprint: FP_2 },
        ]),
      ];
      const expectedCopyItems = [
        originalSeed.items[0],
        toolServer("site-tools", [
          { name: "check_links", fingerprint: FP_1 },
          { name: "check_images", fingerprint: FP_3 },
        ]),
        forkSkill,
      ];

      // 2. Add a skill and save as a new belt copy, leaving the original untouched.
      const forkEvents = await recordSession(`${order}-fork`, baseRefs, [
        forkSkillRef,
      ]);
      const forkProposal = await offerUpdateFromSession({
        library,
        loaded: {
          id: putOriginal.entry.id,
          version: putOriginal.entry.version,
        },
        beltItems: baseRefs,
        events: forkEvents,
        candidates: [{ ref: forkSkillRef, item: forkSkill }],
      });
      assert.equal(forkProposal.status, "offered");
      assert.deepEqual(forkProposal.offer.gained, ["link-audit"]);
      assert.deepEqual(forkProposal.offer.conflicts, []);
      assert.equal(forkProposal.offer.nextVersion, "1.3.0");
      assert.deepEqual(forkProposal.offer.items, copyInitialItems);

      const savedCopy = await answerBeltUpdate({
        offer: forkProposal.offer,
        belt: originalSeed,
        answer: { choice: "save-as-new", name: "sample-belt-copy" },
        library,
      });
      assert.equal(savedCopy.status, "saved");
      assert.notEqual(savedCopy.entry.id, putOriginal.entry.id);
      assert.equal(savedCopy.entry.origin, "saved");
      assert.equal(savedCopy.entry.name, "sample-belt-copy");
      assert.equal(savedCopy.entry.version, "1.0.0");

      const originalAfterFork = await library.get(putOriginal.entry.id);
      assert.ok(originalAfterFork);
      assert.equal(originalAfterFork.text, initialText);
      assert.equal(originalAfterFork.version, "1.2.3");
      assert.deepEqual(
        readEntryBelt(originalAfterFork).items,
        originalSeed.items,
      );

      const copyAfterFork = readEntryBelt(savedCopy.entry);
      assertPreservedMetadata(copyAfterFork, originalSeed);
      assert.deepEqual(copyAfterFork.items, copyInitialItems);

      // 3. Offer different additional tools for the same existing server on each branch.
      const originalToolEvents = await recordSession(
        `${order}-orig-tool`,
        baseRefs,
        [originalExtraToolRef],
      );
      const originalToolProposal = await offerUpdateFromSession({
        library,
        loaded: {
          id: originalAfterFork.id,
          version: originalAfterFork.version,
        },
        beltItems: baseRefs,
        events: originalToolEvents,
        candidates: [{ ref: originalExtraToolRef, item: originalExtraTool }],
      });
      assert.equal(originalToolProposal.status, "offered");
      assert.equal(originalToolProposal.offer.entry.id, putOriginal.entry.id);
      assert.deepEqual(originalToolProposal.offer.gained, [
        "site-tools/check_headers",
      ]);
      assert.deepEqual(originalToolProposal.offer.conflicts, []);
      assert.equal(originalToolProposal.offer.nextVersion, "1.3.0");
      assert.deepEqual(originalToolProposal.offer.items, expectedOriginalItems);

      const copyToolEvents = await recordSession(
        `${order}-copy-tool`,
        [...baseRefs, forkSkillRef],
        [copyExtraToolRef],
      );
      const copyToolProposal = await offerUpdateFromSession({
        library,
        loaded: {
          id: savedCopy.entry.id,
          version: savedCopy.entry.version,
        },
        beltItems: [...baseRefs, forkSkillRef],
        events: copyToolEvents,
        candidates: [{ ref: copyExtraToolRef, item: copyExtraTool }],
      });
      assert.equal(copyToolProposal.status, "offered");
      assert.equal(copyToolProposal.offer.entry.id, savedCopy.entry.id);
      assert.deepEqual(copyToolProposal.offer.gained, [
        "site-tools/check_images",
      ]);
      assert.deepEqual(copyToolProposal.offer.conflicts, []);
      assert.equal(copyToolProposal.offer.nextVersion, "1.1.0");
      assert.deepEqual(copyToolProposal.offer.items, expectedCopyItems);

      // Offering does not mutate either stored entry.
      assert.equal(
        (await library.get(putOriginal.entry.id))?.text,
        initialText,
      );
      assert.equal(
        (await library.get(savedCopy.entry.id))?.text,
        savedCopy.entry.text,
      );

      // 4. Accept both updates in the order under test.
      const acceptOriginal = async () => {
        const result = await answerBeltUpdate({
          offer: originalToolProposal.offer,
          belt: readEntryBelt(originalAfterFork),
          answer: { choice: "update" },
          library,
        });
        assert.equal(result.status, "updated");
        assert.equal(result.entry.id, putOriginal.entry.id);
        assert.equal(result.entry.name, "sample-belt");
        assert.equal(result.entry.version, "1.3.0");
        return result.entry;
      };

      const acceptCopy = async () => {
        const result = await answerBeltUpdate({
          offer: copyToolProposal.offer,
          belt: readEntryBelt(savedCopy.entry),
          answer: { choice: "update" },
          library,
        });
        assert.equal(result.status, "updated");
        assert.equal(result.entry.id, savedCopy.entry.id);
        assert.equal(result.entry.name, "sample-belt-copy");
        assert.equal(result.entry.version, "1.1.0");
        return result.entry;
      };

      let updatedOriginal;
      let updatedCopy;
      if (order === "original-then-copy") {
        updatedOriginal = await acceptOriginal();
        assert.equal(
          (await library.get(savedCopy.entry.id))?.text,
          savedCopy.entry.text,
        );
        updatedCopy = await acceptCopy();
      } else {
        updatedCopy = await acceptCopy();
        assert.equal(
          (await library.get(putOriginal.entry.id))?.text,
          initialText,
        );
        updatedOriginal = await acceptOriginal();
      }

      // 5. Reopen the library and verify both branches stayed completely independent.
      const reopened = env.openLibrary();
      const listed = await reopened.list();
      assert.deepEqual(listed.unreadable, []);
      assert.equal(listed.entries.length, 2);

      const reopenedOriginal = await reopened.get(putOriginal.entry.id);
      const reopenedCopy = await reopened.get(savedCopy.entry.id);
      assert.ok(reopenedOriginal);
      assert.ok(reopenedCopy);
      assert.notEqual(reopenedOriginal.id, reopenedCopy.id);

      assert.equal(reopenedOriginal.origin, "imported");
      assert.equal(reopenedOriginal.name, "sample-belt");
      assert.equal(reopenedOriginal.version, "1.3.0");
      assert.equal(reopenedOriginal.text, updatedOriginal.text);
      const reopenedOriginalBelt = readEntryBelt(reopenedOriginal);
      assertPreservedMetadata(reopenedOriginalBelt, originalSeed);
      assert.deepEqual(reopenedOriginalBelt.items, expectedOriginalItems);

      assert.equal(reopenedCopy.origin, "saved");
      assert.equal(reopenedCopy.name, "sample-belt-copy");
      assert.equal(reopenedCopy.version, "1.1.0");
      assert.equal(reopenedCopy.text, updatedCopy.text);
      const reopenedCopyBelt = readEntryBelt(reopenedCopy);
      assertPreservedMetadata(reopenedCopyBelt, originalSeed);
      assert.deepEqual(reopenedCopyBelt.items, expectedCopyItems);

      // Re-offering each branch's own accepted tool reports no gains.
      const reofferOriginal = await offerUpdateFromSession({
        library: reopened,
        loaded: {
          id: reopenedOriginal.id,
          version: reopenedOriginal.version,
        },
        beltItems: [...baseRefs, originalExtraToolRef],
        events: originalToolEvents,
        candidates: [{ ref: originalExtraToolRef, item: originalExtraTool }],
      });
      assert.deepEqual(reofferOriginal, { status: "no-gains" });

      const reofferCopy = await offerUpdateFromSession({
        library: reopened,
        loaded: {
          id: reopenedCopy.id,
          version: reopenedCopy.version,
        },
        beltItems: [...baseRefs, forkSkillRef, copyExtraToolRef],
        events: copyToolEvents,
        candidates: [{ ref: copyExtraToolRef, item: copyExtraTool }],
      });
      assert.deepEqual(reofferCopy, { status: "no-gains" });

      // Stale loaded snapshots report the new version for each branch independently.
      const staleOriginal = await offerUpdateFromSession({
        library: reopened,
        loaded: { id: putOriginal.entry.id, version: "1.2.3" },
        beltItems: baseRefs,
        events: originalToolEvents,
        candidates: [{ ref: originalExtraToolRef, item: originalExtraTool }],
      });
      assert.deepEqual(staleOriginal, {
        status: "changed",
        loadedVersion: "1.2.3",
        currentVersion: "1.3.0",
      });

      const staleCopy = await offerUpdateFromSession({
        library: reopened,
        loaded: { id: savedCopy.entry.id, version: "1.0.0" },
        beltItems: [...baseRefs, forkSkillRef],
        events: copyToolEvents,
        candidates: [{ ref: copyExtraToolRef, item: copyExtraTool }],
      });
      assert.deepEqual(staleCopy, {
        status: "changed",
        loadedVersion: "1.0.0",
        currentVersion: "1.1.0",
      });

      // 6. Decline a final offer on each branch and verify both stored texts remain unchanged.
      const finalOriginalEvents = await recordSession(
        `${order}-orig-final`,
        [...baseRefs, originalExtraToolRef],
        [finalDeclinedToolRef],
      );
      const finalOriginalOffer = await offerUpdateFromSession({
        library: reopened,
        loaded: {
          id: reopenedOriginal.id,
          version: reopenedOriginal.version,
        },
        beltItems: [...baseRefs, originalExtraToolRef],
        events: finalOriginalEvents,
        candidates: [{ ref: finalDeclinedToolRef, item: finalDeclinedTool }],
      });
      assert.equal(finalOriginalOffer.status, "offered");
      assert.deepEqual(finalOriginalOffer.offer.gained, [
        "site-tools/check_sitemap",
      ]);
      assert.equal(finalOriginalOffer.offer.nextVersion, "1.4.0");

      const declinedOriginal = await answerBeltUpdate({
        offer: finalOriginalOffer.offer,
        belt: reopenedOriginalBelt,
        answer: { choice: "not-now" },
        library: reopened,
      });
      assert.deepEqual(declinedOriginal, { status: "not-saved" });

      const finalCopyEvents = await recordSession(
        `${order}-copy-final`,
        [...baseRefs, forkSkillRef, copyExtraToolRef],
        [finalDeclinedToolRef],
      );
      const finalCopyOffer = await offerUpdateFromSession({
        library: reopened,
        loaded: {
          id: reopenedCopy.id,
          version: reopenedCopy.version,
        },
        beltItems: [...baseRefs, forkSkillRef, copyExtraToolRef],
        events: finalCopyEvents,
        candidates: [{ ref: finalDeclinedToolRef, item: finalDeclinedTool }],
      });
      assert.equal(finalCopyOffer.status, "offered");
      assert.deepEqual(finalCopyOffer.offer.gained, [
        "site-tools/check_sitemap",
      ]);
      assert.equal(finalCopyOffer.offer.nextVersion, "1.2.0");

      const declinedCopy = await answerBeltUpdate({
        offer: finalCopyOffer.offer,
        belt: reopenedCopyBelt,
        answer: { choice: "not-now" },
        library: reopened,
      });
      assert.deepEqual(declinedCopy, { status: "not-saved" });

      const finalLibrary = env.openLibrary();
      const finalOriginal = await finalLibrary.get(putOriginal.entry.id);
      const finalCopy = await finalLibrary.get(savedCopy.entry.id);
      assert.ok(finalOriginal);
      assert.ok(finalCopy);
      assert.equal(finalOriginal.text, updatedOriginal.text);
      assert.equal(finalOriginal.version, "1.3.0");
      assert.equal(finalCopy.text, updatedCopy.text);
      assert.equal(finalCopy.version, "1.1.0");
    });
  }
});
