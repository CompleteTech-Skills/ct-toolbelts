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
const FP_5 = `sha256:${"5".repeat(64)}`;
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
    join(tmpdir(), `update-fork-version-interleave-${label}-`),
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

test("save-as-new and update on independent handles interleave cleanly in both orders", async (t) => {
  for (const order of ["save-first", "update-first"]) {
    await t.test(order, async (st) => {
      const env = await sandbox(st, order);

      // Seed the shared original belt.
      const seedLibrary = env.openLibrary();
      const originalSeed = baseBelt();
      const initialText = JSON.stringify(originalSeed, null, 2);
      const putOriginal = await seedLibrary.put(initialText, "imported");
      assert.equal(putOriginal.status, "stored");
      const originalId = putOriginal.entry.id;

      const baseSkillRef = { kind: "skill", id: "site-check" };
      const baseToolRef = { kind: "tool", id: "site-tools/check_links" };
      const baseRefs = [baseSkillRef, baseToolRef];

      // Reader A gains a skill and will save under a fresh name.
      const forkSkill = skill("link-audit", "skills/link-audit", COMMIT_B);
      const forkSkillRef = { kind: "skill", id: "link-audit" };

      // Reader B gains a tool on the existing server and will update the original.
      const originalExtraTool = toolServer("site-tools", [
        { name: "check_headers", fingerprint: FP_2 },
      ]);
      const originalExtraToolRef = {
        kind: "tool",
        id: "site-tools/check_headers",
      };

      // A stale third reader prepares an offer against the initial 1.2.3 snapshot.
      const staleTool = toolServer("site-tools", [
        { name: "check_robots", fingerprint: FP_3 },
      ]);
      const staleToolRef = { kind: "tool", id: "site-tools/check_robots" };

      // Next-round gains prepared after both readers reload.
      const forkNextTool = toolServer("site-tools", [
        { name: "check_images", fingerprint: FP_4 },
      ]);
      const forkNextToolRef = { kind: "tool", id: "site-tools/check_images" };
      const originalNextTool = toolServer("site-tools", [
        { name: "check_sitemap", fingerprint: FP_5 },
      ]);
      const originalNextToolRef = {
        kind: "tool",
        id: "site-tools/check_sitemap",
      };

      const expectedForkItems = [...originalSeed.items, forkSkill];
      const expectedOriginalItems = [
        originalSeed.items[0],
        toolServer("site-tools", [
          { name: "check_links", fingerprint: FP_1 },
          { name: "check_headers", fingerprint: FP_2 },
        ]),
      ];

      // Three independent library handles read the same initial 1.2.3 entry.
      const readerALibrary = env.openLibrary();
      const readerBLibrary = env.openLibrary();
      const staleLibrary = env.openLibrary();

      const forkEvents = await recordSession(`${order}-fork`, baseRefs, [
        forkSkillRef,
      ]);
      const originalEvents = await recordSession(`${order}-orig`, baseRefs, [
        originalExtraToolRef,
      ]);
      const staleEvents = await recordSession(`${order}-stale`, baseRefs, [
        staleToolRef,
      ]);

      const [offerAResult, offerBResult, staleOfferResult] = await Promise.all([
        offerUpdateFromSession({
          library: readerALibrary,
          loaded: { id: originalId, version: "1.2.3" },
          beltItems: baseRefs,
          events: forkEvents,
          candidates: [{ ref: forkSkillRef, item: forkSkill }],
        }),
        offerUpdateFromSession({
          library: readerBLibrary,
          loaded: { id: originalId, version: "1.2.3" },
          beltItems: baseRefs,
          events: originalEvents,
          candidates: [{ ref: originalExtraToolRef, item: originalExtraTool }],
        }),
        offerUpdateFromSession({
          library: staleLibrary,
          loaded: { id: originalId, version: "1.2.3" },
          beltItems: baseRefs,
          events: staleEvents,
          candidates: [{ ref: staleToolRef, item: staleTool }],
        }),
      ]);

      assert.equal(offerAResult.status, "offered");
      assert.deepEqual(offerAResult.offer.gained, ["link-audit"]);
      assert.deepEqual(offerAResult.offer.conflicts, []);
      assert.equal(offerAResult.offer.nextVersion, "1.3.0");
      assert.deepEqual(offerAResult.offer.items, expectedForkItems);

      assert.equal(offerBResult.status, "offered");
      assert.deepEqual(offerBResult.offer.gained, ["site-tools/check_headers"]);
      assert.deepEqual(offerBResult.offer.conflicts, []);
      assert.equal(offerBResult.offer.nextVersion, "1.3.0");
      assert.deepEqual(offerBResult.offer.items, expectedOriginalItems);

      assert.equal(staleOfferResult.status, "offered");
      assert.deepEqual(staleOfferResult.offer.gained, [
        "site-tools/check_robots",
      ]);
      assert.equal(staleOfferResult.offer.nextVersion, "1.3.0");

      const saveFork = async () => {
        const result = await answerBeltUpdate({
          offer: offerAResult.offer,
          belt: originalSeed,
          answer: { choice: "save-as-new", name: "sample-belt-fork" },
          library: readerALibrary,
        });
        assert.equal(result.status, "saved");
        assert.notEqual(result.entry.id, originalId);
        assert.equal(result.entry.origin, "saved");
        assert.equal(result.entry.name, "sample-belt-fork");
        assert.equal(result.entry.version, "1.0.0");
        return result.entry;
      };

      const updateOriginal = async () => {
        const result = await answerBeltUpdate({
          offer: offerBResult.offer,
          belt: originalSeed,
          answer: { choice: "update" },
          library: readerBLibrary,
        });
        assert.equal(result.status, "updated");
        assert.equal(result.entry.id, originalId);
        assert.equal(result.entry.origin, "imported");
        assert.equal(result.entry.name, "sample-belt");
        assert.equal(result.entry.version, "1.3.0");
        return result.entry;
      };

      // Exercise the completion order under test.
      let savedForkEntry;
      let updatedOriginalEntry;
      if (order === "save-first") {
        savedForkEntry = await saveFork();
        const stillOriginal = await readerBLibrary.get(originalId);
        assert.ok(stillOriginal);
        assert.equal(stillOriginal.version, "1.2.3");
        assert.equal(stillOriginal.text, initialText);
        updatedOriginalEntry = await updateOriginal();
      } else {
        updatedOriginalEntry = await updateOriginal();
        savedForkEntry = await saveFork();
      }

      // Apply the stale original offer and verify it conflicts without side effects.
      const staleAnswer = await answerBeltUpdate({
        offer: staleOfferResult.offer,
        belt: originalSeed,
        answer: { choice: "update" },
        library: staleLibrary,
      });
      assert.deepEqual(staleAnswer, { status: "changed" });

      // Both readers reload the library through fresh independent handles.
      const reloadedA = env.openLibrary();
      const reloadedB = env.openLibrary();

      const listedA = await reloadedA.list();
      const listedB = await reloadedB.list();
      assert.deepEqual(listedA.unreadable, []);
      assert.deepEqual(listedB.unreadable, []);
      assert.equal(listedA.entries.length, 2);
      assert.equal(listedB.entries.length, 2);

      const forkReloaded = await reloadedA.get(savedForkEntry.id);
      const originalReloaded = await reloadedB.get(originalId);
      assert.ok(forkReloaded);
      assert.ok(originalReloaded);

      // The new belt contains only its selected gains and original baseline.
      assert.equal(forkReloaded.origin, "saved");
      assert.equal(forkReloaded.name, "sample-belt-fork");
      assert.equal(forkReloaded.version, "1.0.0");
      assert.equal(forkReloaded.text, savedForkEntry.text);
      const forkBelt = readEntryBelt(forkReloaded);
      assertPreservedMetadata(forkBelt, originalSeed);
      assert.deepEqual(forkBelt.items, expectedForkItems);

      // The original keeps its name, advances version, and excludes fork and stale gains.
      assert.equal(originalReloaded.origin, "imported");
      assert.equal(originalReloaded.name, "sample-belt");
      assert.equal(originalReloaded.version, "1.3.0");
      assert.equal(originalReloaded.text, updatedOriginalEntry.text);
      const originalBelt = readEntryBelt(originalReloaded);
      assertPreservedMetadata(originalBelt, originalSeed);
      assert.deepEqual(originalBelt.items, expectedOriginalItems);

      // Subsequent stale offer check against the original reports the version change.
      const staleOfferCheck = await offerUpdateFromSession({
        library: reloadedB,
        loaded: { id: originalId, version: "1.2.3" },
        beltItems: baseRefs,
        events: staleEvents,
        candidates: [{ ref: staleToolRef, item: staleTool }],
      });
      assert.deepEqual(staleOfferCheck, {
        status: "changed",
        loadedVersion: "1.2.3",
        currentVersion: "1.3.0",
      });

      // Re-offering each belt's own accepted gain reports no gains.
      assert.deepEqual(
        await offerUpdateFromSession({
          library: reloadedA,
          loaded: { id: forkReloaded.id, version: forkReloaded.version },
          beltItems: [...baseRefs, forkSkillRef],
          events: forkEvents,
          candidates: [{ ref: forkSkillRef, item: forkSkill }],
        }),
        { status: "no-gains" },
      );
      assert.deepEqual(
        await offerUpdateFromSession({
          library: reloadedB,
          loaded: {
            id: originalReloaded.id,
            version: originalReloaded.version,
          },
          beltItems: [...baseRefs, originalExtraToolRef],
          events: originalEvents,
          candidates: [{ ref: originalExtraToolRef, item: originalExtraTool }],
        }),
        { status: "no-gains" },
      );

      // Subsequent offers on each reloaded belt compare against its own history.
      const forkNextEvents = await recordSession(
        `${order}-fork-next`,
        [...baseRefs, forkSkillRef],
        [forkNextToolRef],
      );
      const forkNextOffer = await offerUpdateFromSession({
        library: reloadedA,
        loaded: { id: forkReloaded.id, version: forkReloaded.version },
        beltItems: [...baseRefs, forkSkillRef],
        events: forkNextEvents,
        candidates: [{ ref: forkNextToolRef, item: forkNextTool }],
      });
      assert.equal(forkNextOffer.status, "offered");
      assert.equal(forkNextOffer.offer.entry.id, savedForkEntry.id);
      assert.deepEqual(forkNextOffer.offer.gained, ["site-tools/check_images"]);
      assert.deepEqual(forkNextOffer.offer.conflicts, []);
      assert.equal(forkNextOffer.offer.nextVersion, "1.1.0");
      assert.deepEqual(forkNextOffer.offer.items, [
        originalSeed.items[0],
        toolServer("site-tools", [
          { name: "check_links", fingerprint: FP_1 },
          { name: "check_images", fingerprint: FP_4 },
        ]),
        forkSkill,
      ]);

      const originalNextEvents = await recordSession(
        `${order}-orig-next`,
        [...baseRefs, originalExtraToolRef],
        [originalNextToolRef],
      );
      const originalNextOffer = await offerUpdateFromSession({
        library: reloadedB,
        loaded: {
          id: originalReloaded.id,
          version: originalReloaded.version,
        },
        beltItems: [...baseRefs, originalExtraToolRef],
        events: originalNextEvents,
        candidates: [{ ref: originalNextToolRef, item: originalNextTool }],
      });
      assert.equal(originalNextOffer.status, "offered");
      assert.equal(originalNextOffer.offer.entry.id, originalId);
      assert.deepEqual(originalNextOffer.offer.gained, [
        "site-tools/check_sitemap",
      ]);
      assert.deepEqual(originalNextOffer.offer.conflicts, []);
      assert.equal(originalNextOffer.offer.nextVersion, "1.4.0");
      assert.deepEqual(originalNextOffer.offer.items, [
        originalSeed.items[0],
        toolServer("site-tools", [
          { name: "check_links", fingerprint: FP_1 },
          { name: "check_headers", fingerprint: FP_2 },
          { name: "check_sitemap", fingerprint: FP_5 },
        ]),
      ]);

      // Each belt still sees the other branch's gain as absent from its own history.
      const forkCrossOffer = await offerUpdateFromSession({
        library: reloadedA,
        loaded: { id: forkReloaded.id, version: forkReloaded.version },
        beltItems: [...baseRefs, forkSkillRef],
        events: originalEvents,
        candidates: [{ ref: originalExtraToolRef, item: originalExtraTool }],
      });
      assert.equal(forkCrossOffer.status, "offered");
      assert.deepEqual(forkCrossOffer.offer.gained, [
        "site-tools/check_headers",
      ]);
      assert.equal(forkCrossOffer.offer.nextVersion, "1.1.0");

      const originalCrossOffer = await offerUpdateFromSession({
        library: reloadedB,
        loaded: {
          id: originalReloaded.id,
          version: originalReloaded.version,
        },
        beltItems: [...baseRefs, originalExtraToolRef],
        events: forkEvents,
        candidates: [{ ref: forkSkillRef, item: forkSkill }],
      });
      assert.equal(originalCrossOffer.status, "offered");
      assert.deepEqual(originalCrossOffer.offer.gained, ["link-audit"]);
      assert.equal(originalCrossOffer.offer.nextVersion, "1.4.0");

      // Preparing offers and rejecting the stale update leave both stored belts intact.
      const verifyLibrary = env.openLibrary();
      const finalFork = await verifyLibrary.get(savedForkEntry.id);
      const finalOriginal = await verifyLibrary.get(originalId);
      assert.ok(finalFork);
      assert.ok(finalOriginal);
      assert.equal(finalFork.text, savedForkEntry.text);
      assert.equal(finalFork.version, "1.0.0");
      assert.equal(finalOriginal.text, updatedOriginalEntry.text);
      assert.equal(finalOriginal.version, "1.3.0");
    });
  }
});
