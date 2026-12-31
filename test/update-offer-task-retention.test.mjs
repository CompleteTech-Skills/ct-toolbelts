import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { answerBeltUpdate } from "../packages/core/src/belt-update-offer.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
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

function belt() {
  return {
    format_version: 1,
    name: "ledger",
    version: "1.2.3",
    description: "A curated collection for reviewing release readiness.",
    license: "CC-BY-4.0",
    tasks: ["review release readiness", "check deployment records"],
    category: "testing-and-quality",
    items: [
      {
        kind: "skill",
        name: "release-check",
        repo: "github.com/example-org/sample-skills",
        path: "skills/release-check",
        commit: COMMIT_A,
      },
    ],
  };
}

function readForLibrary(text, origin) {
  return readBelt(text, origin === "imported" ? "portable" : "local");
}

function readEntryBelt(entry) {
  const parsed = readForLibrary(entry.text, entry.origin);
  assert.equal(parsed.ok, true);
  return parsed.belt;
}

function memoryEventFiles() {
  const files = new Map();
  let lock = Promise.resolve();
  return {
    async mkdir() {},
    async read(path) {
      return files.get(path) ?? null;
    },
    async append(path, text) {
      files.set(path, (files.get(path) ?? "") + text);
    },
    async truncate(path, byteLength) {
      files.set(
        path,
        Buffer.from(files.get(path) ?? "", "utf8")
          .subarray(0, byteLength)
          .toString("utf8"),
      );
    },
    async withLock(_path, action) {
      const previous = lock;
      let release;
      lock = new Promise((resolveLock) => {
        release = resolveLock;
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

async function sandbox(t, label) {
  const folder = await realpath(
    await mkdtemp(join(tmpdir(), `update-offer-task-retention-${label}-`)),
  );
  t.after(() => rm(folder, { recursive: true, force: true }));
  let tick = 0;
  const libraryRoot = join(folder, "library");
  const openLibrary = () =>
    openBeltLibrary({
      root: libraryRoot,
      read: readForLibrary,
      now: () => new Date(Date.UTC(2026, 11, 30, 12, 0, tick++)),
    });
  const index = await openLocalIndex(
    nodeIndexFile(join(folder, "local-index.json")),
  );
  const recorder = await openSessionEvents({
    root: folder,
    sessionId: `task-retention-${label}`,
    files: memoryEventFiles(),
    now: () => new Date("2026-12-30T10:00:00.000Z"),
  });
  return { openLibrary, index, recorder };
}

test("both update offer answers retain curated tasks and category through reopened task discovery", async (t) => {
  for (const choice of ["update", "save-as-new"]) {
    await t.test(choice, async (st) => {
      const env = await sandbox(st, choice);
      const initial = belt();
      const originalText = JSON.stringify(initial, null, 2);
      const initialLibrary = env.openLibrary();
      const stored = await initialLibrary.put(originalText, "saved");
      assert.equal(stored.status, "stored");

      const existingRef = { kind: "skill", id: "release-check" };
      const newRef = { kind: "skill", id: "diagram-helper" };
      await env.recorder.record({
        type: "load",
        item: existingRef,
        cause: "user",
      });
      await env.recorder.record({ type: "load", item: newRef, cause: "user" });
      await env.recorder.record({ type: "round-end" });
      const extraSkill = {
        kind: "skill",
        name: "diagram-helper",
        repo: "github.com/example-org/sample-skills",
        path: "skills/diagram-helper",
        commit: COMMIT_B,
        description: "Create illustrations and visual design assets.",
      };
      const proposal = await offerUpdateFromSession({
        library: initialLibrary,
        loaded: { id: stored.entry.id, version: stored.entry.version },
        beltItems: [existingRef],
        events: await env.recorder.list(),
        candidates: [{ ref: newRef, item: extraSkill }],
      });
      assert.equal(proposal.status, "offered");
      assert.deepEqual(proposal.offer.gained, ["diagram-helper"]);
      assert.equal(proposal.offer.nextVersion, "1.3.0");

      const answer = await answerBeltUpdate({
        offer: proposal.offer,
        belt: initial,
        answer:
          choice === "update"
            ? { choice: "update" }
            : { choice: "save-as-new", name: "ledger-copy" },
        library: initialLibrary,
      });
      assert.equal(answer.status, choice === "update" ? "updated" : "saved");
      const updatedEntry = answer.entry;
      assert.equal(
        updatedEntry.name,
        choice === "update" ? "ledger" : "ledger-copy",
      );
      assert.equal(
        updatedEntry.version,
        choice === "update" ? "1.3.0" : "1.0.0",
      );

      const reopenedLibrary = env.openLibrary();
      const reopened = await reopenedLibrary.get(updatedEntry.id);
      assert.ok(reopened);
      assert.equal(reopened.name, updatedEntry.name);
      assert.equal(reopened.version, updatedEntry.version);
      const saved = readEntryBelt(reopened);
      assert.deepEqual(saved.tasks, initial.tasks);
      assert.equal(saved.category, initial.category);
      assert.equal(saved.description, initial.description);
      assert.deepEqual(saved.items, [
        ...initial.items,
        {
          kind: "skill",
          name: "diagram-helper",
          repo: "github.com/example-org/sample-skills",
          path: "skills/diagram-helper",
          commit: COMMIT_B,
        },
      ]);

      const originalAfter = await reopenedLibrary.get(stored.entry.id);
      assert.ok(originalAfter);
      if (choice === "update") {
        assert.equal(originalAfter.name, "ledger");
        assert.equal(originalAfter.version, "1.3.0");
      } else {
        assert.equal(originalAfter.text, originalText);
        assert.equal(originalAfter.version, "1.2.3");
        assert.deepEqual(readEntryBelt(originalAfter).items, initial.items);
      }

      const refreshed = await refreshLibraryBeltIndex({
        library: reopenedLibrary,
        index: env.index,
      });
      assert.equal(refreshed.status, "refreshed");
      assert.deepEqual(refreshed.unreadable, []);
      const indexed = readPersonalBeltCandidates(env.index).find(
        ({ entry }) => entry.id === updatedEntry.id,
      );
      assert.ok(indexed);
      assert.deepEqual(indexed.entry.tasks, {
        value: [
          { verb: "review", object: "release readiness" },
          { verb: "check", object: "deployment records" },
        ],
        origin: "stated",
      });
      assert.deepEqual(indexed.entry.category, {
        value: "testing-and-quality",
        origin: "stated",
      });
      const discovery = await searchBelts({
        needs: ["review release readiness"],
        local: async () => readPersonalBeltCandidates(env.index),
        publicBelts: async () => [],
      });
      const expectedMatches =
        choice === "update"
          ? [updatedEntry.id]
          : [stored.entry.id, updatedEntry.id].sort();
      assert.deepEqual(
        discovery.matches.map(({ candidate }) => candidate.entry.id).sort(),
        expectedMatches,
      );
      assert.ok(discovery.matches.every((match) => match.covers));
    });
  }
});
