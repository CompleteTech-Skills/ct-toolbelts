import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { readLibrarySearchSnapshot } from "../packages/core/src/library-search-snapshot.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "89abcdef0123456789abcdef0123456789abcdef";
const COMMIT_C = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT_A = `sha256:${"a".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"b".repeat(64)}`;
const FINGERPRINT_C = `sha256:${"c".repeat(64)}`;
const SHARED_NAME = "first-write-namesake";

function beltId(origin, name) {
  return createHash("sha256").update(`${origin}\0${name}`).digest("hex");
}

function readByOrigin(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function createTempRoot(t) {
  const dir = await realpath(
    await mkdtemp(join(tmpdir(), "lib-origin-first-write-")),
  );
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeLocalBelt({
  name = SHARED_NAME,
  version,
  description,
  category,
  tasks,
  server,
  toolName,
  fingerprint,
  eol = "\r\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: tool",
    `    server: ${server}`,
    "    tools:",
    `      - name: ${toolName}`,
    `        fingerprint: ${fingerprint}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function makePortableBelt({
  name = SHARED_NAME,
  version,
  description,
  category,
  tasks,
  skillName,
  skillPath,
  commit,
  eol = "\n",
}) {
  const lines = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    `description: ${JSON.stringify(description)}`,
    `category: ${category}`,
    "tasks:",
    ...tasks.map((task) => `  - ${JSON.stringify(task)}`),
    "items:",
    "  - kind: skill",
    `    name: ${skillName}`,
    "    repo: github.com/example-org/sample-skills",
    `    path: ${skillPath}`,
    `    commit: ${commit}`,
  ];
  return `${lines.join(eol)}${eol}`;
}

function snapshotById(snapshot) {
  return new Map(snapshot.candidates.map((c) => [c.entry.id, c]));
}

function assertSnapshotCandidate(candidate, expected) {
  assert.ok(candidate, `expected snapshot candidate for ${expected.id}`);
  assert.equal(candidate.source, expected.origin);
  assert.equal(candidate.entry.id, expected.id);
  assert.equal(candidate.entry.name, SHARED_NAME);
  assert.equal(candidate.entry.version, expected.version);
  assert.equal(candidate.entry.description, expected.description);
  assert.equal(candidate.entry.private, true);
  assert.equal(candidate.entry.mayBeSaved, false);
  assert.deepEqual(candidate.entry.kind, { value: "belt", origin: "stated" });
  assert.deepEqual(candidate.entry.sources, {
    value: [expected.origin],
    origin: "stated",
  });
  assert.deepEqual(candidate.entry.category, {
    value: expected.category,
    origin: "stated",
  });
  assert.deepEqual(candidate.entry.tasks, {
    value: expected.tasks,
    origin: "stated",
  });
}

function buildFixtures() {
  const saved = {
    origin: "saved",
    id: beltId("saved", SHARED_NAME),
    initial: {
      version: "1.0.0",
      description: "Initial local workflow tools",
      category: "testing-and-quality",
      tasks: [{ verb: "check", object: "local logs" }],
      text: makeLocalBelt({
        version: "1.0.0",
        description: "Initial local workflow tools",
        category: "testing-and-quality",
        tasks: ["check local logs"],
        server: "local-ops",
        toolName: "read_local_log",
        fingerprint: FINGERPRINT_A,
      }),
    },
    corrected: {
      version: "1.0.1",
      description: "Corrected local workflow tools",
      category: "testing-and-quality",
      tasks: [{ verb: "verify", object: "local ports" }],
      text: makeLocalBelt({
        version: "1.0.1",
        description: "Corrected local workflow tools",
        category: "testing-and-quality",
        tasks: ["verify local ports"],
        server: "local-ops",
        toolName: "check_local_port",
        fingerprint: FINGERPRINT_B,
      }),
    },
    replaced: {
      version: "1.2.0",
      description: "Replaced local workflow tools",
      category: "security",
      tasks: [{ verb: "audit", object: "local keys" }],
      text: makeLocalBelt({
        version: "1.2.0",
        description: "Replaced local workflow tools",
        category: "security",
        tasks: ["audit local keys"],
        server: "local-audit",
        toolName: "scan_local_keys",
        fingerprint: FINGERPRINT_C,
      }),
    },
  };

  const imported = {
    origin: "imported",
    id: beltId("imported", SHARED_NAME),
    initial: {
      version: "1.0.0",
      description: "Initial portable research skill",
      category: "documents-and-files",
      tasks: [{ verb: "summarize", object: "design notes" }],
      text: makePortableBelt({
        version: "1.0.0",
        description: "Initial portable research skill",
        category: "documents-and-files",
        tasks: ["summarize design notes"],
        skillName: "note-summarizer",
        skillPath: "skills/note-summarizer",
        commit: COMMIT_A,
      }),
    },
    corrected: {
      version: "1.0.1",
      description: "Corrected portable research skill",
      category: "documents-and-files",
      tasks: [{ verb: "draft", object: "release checklist" }],
      text: makePortableBelt({
        version: "1.0.1",
        description: "Corrected portable research skill",
        category: "documents-and-files",
        tasks: ["draft release checklist"],
        skillName: "release-drafter",
        skillPath: "skills/release-drafter",
        commit: COMMIT_B,
      }),
    },
    replaced: {
      version: "2.0.0",
      description: "Replaced portable skill",
      category: "testing-and-quality",
      tasks: [{ verb: "review", object: "pull requests" }],
      text: makePortableBelt({
        version: "2.0.0",
        description: "Replaced portable skill",
        category: "testing-and-quality",
        tasks: ["review pull requests"],
        skillName: "pr-reviewer",
        skillPath: "skills/pr-reviewer",
        commit: COMMIT_C,
      }),
    },
  };

  return { saved, imported };
}

test("first-write interruption recovers cleanly for both origin orders", async (t) => {
  const { saved, imported } = buildFixtures();
  assert.notEqual(saved.id, imported.id);

  // Confirm real readBelt enforces origin validation for the fixture documents.
  assert.equal(readBelt(saved.initial.text, "local").ok, true);
  assert.equal(readBelt(saved.initial.text, "portable").ok, false);
  assert.equal(readBelt(imported.initial.text, "portable").ok, true);

  const scenarios = [
    {
      title: "saved interrupted while imported completes",
      interrupted: saved,
      completed: imported,
    },
    {
      title: "imported interrupted while saved completes",
      interrupted: imported,
      completed: saved,
    },
  ];

  for (const { title, interrupted, completed } of scenarios) {
    await t.test(title, async (st) => {
      const root = await createTempRoot(st);
      const t1 = new Date("2026-12-30T10:00:00.000Z");
      const t2 = new Date("2026-12-30T11:00:00.000Z");
      const t3 = new Date("2026-12-30T12:00:00.000Z");
      const t4 = new Date("2026-12-30T13:00:00.000Z");

      const tempStaged = deferred();
      const releaseInterrupt = deferred();
      let stagedTempName;
      let interruptedSyncCount = 0;

      const interruptedHandle = openBeltLibrary({
        root,
        read: readByOrigin,
        now: () => t1,
        fs: {
          open: async (path, flags, mode) => {
            const { open } = await import("node:fs/promises");
            const fh = await open(path, flags, mode);
            return {
              writeFile: (data) => fh.writeFile(data),
              sync: async () => {
                await fh.sync();
                interruptedSyncCount += 1;
              },
              close: () => fh.close(),
            };
          },
          link: async (existingPath, _newPath) => {
            stagedTempName = basename(existingPath);
            tempStaged.resolve();
            await releaseInterrupt.promise;
            throw new Error(`interrupted ${interrupted.origin} first write`);
          },
          rm: async () => {
            // Simulate a crash leaving the staging file behind.
          },
        },
      });

      const completedHandle = openBeltLibrary({
        root,
        read: readByOrigin,
        now: () => t2,
      });

      const interruptedAttempt = interruptedHandle.put(
        interrupted.initial.text,
        interrupted.origin,
      );
      await tempStaged.promise;
      assert.equal(interruptedSyncCount, 1);
      assert.ok(stagedTempName && stagedTempName.endsWith(".tmp"));

      // Confirm temporary data is written on disk before the competing handle publishes.
      const stagedRaw = JSON.parse(
        await readFile(join(root, stagedTempName), "utf8"),
      );
      assert.equal(stagedRaw.format, 1);
      assert.equal(stagedRaw.origin, interrupted.origin);
      assert.equal(stagedRaw.text, interrupted.initial.text);

      // The independent handle completes publication of the namesake under the other origin.
      const completedResult = await completedHandle.put(
        completed.initial.text,
        completed.origin,
      );
      assert.equal(completedResult.status, "stored");
      assert.equal(completedResult.entry.id, completed.id);
      assert.equal(completedResult.entry.origin, completed.origin);
      assert.equal(completedResult.entry.text, completed.initial.text);
      assert.equal(completedResult.entry.storedAt, t2.toISOString());

      // Now fail the paused first publication.
      releaseInterrupt.resolve();
      await assert.rejects(
        interruptedAttempt,
        new RegExp(`interrupted ${interrupted.origin} first write`),
      );

      // Confirm the leftover staging file is still present.
      const namesAfterCrash = await readdir(root);
      assert.ok(namesAfterCrash.includes(stagedTempName));

      // Reopen from a third independent handle and verify only the completed origin is visible.
      const thirdHandle = openBeltLibrary({
        root,
        read: readByOrigin,
        now: () => t3,
      });

      assert.equal(await thirdHandle.get(interrupted.id), undefined);
      assert.deepEqual(
        await thirdHandle.get(completed.id),
        completedResult.entry,
      );

      const listAfterCrash = await thirdHandle.list();
      assert.deepEqual(listAfterCrash.unreadable, []);
      assert.deepEqual(listAfterCrash.entries, [completedResult.entry]);

      const completedDisk = JSON.parse(
        await readFile(join(root, `${completed.id}.json`), "utf8"),
      );
      assert.equal(completedDisk.origin, completed.origin);
      assert.equal(completedDisk.text, completed.initial.text);

      const snapAfterCrash = await readLibrarySearchSnapshot(thirdHandle);
      assert.deepEqual(snapAfterCrash.unreadable, []);
      assert.equal(snapAfterCrash.candidates.length, 1);
      assertSnapshotCandidate(snapshotById(snapAfterCrash).get(completed.id), {
        id: completed.id,
        origin: completed.origin,
        version: completed.initial.version,
        description: completed.initial.description,
        category: completed.initial.category,
        tasks: completed.initial.tasks,
      });

      // Retry the interrupted create with a corrected version.
      const retryResult = await thirdHandle.put(
        interrupted.corrected.text,
        interrupted.origin,
      );
      assert.equal(retryResult.status, "stored");
      assert.equal(retryResult.entry.id, interrupted.id);
      assert.equal(retryResult.entry.origin, interrupted.origin);
      assert.equal(retryResult.entry.name, SHARED_NAME);
      assert.equal(retryResult.entry.version, interrupted.corrected.version);
      assert.equal(retryResult.entry.text, interrupted.corrected.text);
      assert.equal(retryResult.entry.storedAt, t3.toISOString());

      // Verify both records through get, list, and the search snapshot.
      const afterRetryHandle = openBeltLibrary({
        root,
        read: readByOrigin,
        now: () => t3,
      });
      assert.deepEqual(
        await afterRetryHandle.get(completed.id),
        completedResult.entry,
      );
      assert.deepEqual(
        await afterRetryHandle.get(interrupted.id),
        retryResult.entry,
      );

      const listAfterRetry = await afterRetryHandle.list();
      assert.deepEqual(listAfterRetry.unreadable, []);
      assert.equal(listAfterRetry.entries.length, 2);
      assert.deepEqual(
        new Map(listAfterRetry.entries.map((e) => [e.id, e])),
        new Map([
          [completed.id, completedResult.entry],
          [interrupted.id, retryResult.entry],
        ]),
      );

      const snapAfterRetry = await readLibrarySearchSnapshot(afterRetryHandle);
      assert.deepEqual(snapAfterRetry.unreadable, []);
      assert.equal(snapAfterRetry.candidates.length, 2);
      const retryMap = snapshotById(snapAfterRetry);
      assertSnapshotCandidate(retryMap.get(completed.id), {
        id: completed.id,
        origin: completed.origin,
        version: completed.initial.version,
        description: completed.initial.description,
        category: completed.initial.category,
        tasks: completed.initial.tasks,
      });
      assertSnapshotCandidate(retryMap.get(interrupted.id), {
        id: interrupted.id,
        origin: interrupted.origin,
        version: interrupted.corrected.version,
        description: interrupted.corrected.description,
        category: interrupted.corrected.category,
        tasks: interrupted.corrected.tasks,
      });

      // Conditional replacement rejects stale expected text and wrong origin without side effects.
      const replaceHandle = openBeltLibrary({
        root,
        read: readByOrigin,
        now: () => t4,
      });
      const staleExpected = await replaceHandle.replaceIfUnchanged(
        interrupted.id,
        interrupted.initial.text,
        interrupted.replaced.text,
        interrupted.origin,
      );
      assert.equal(staleExpected.status, "changed");

      const wrongOrigin = await replaceHandle.replaceIfUnchanged(
        interrupted.id,
        interrupted.corrected.text,
        completed.replaced.text,
        completed.origin,
      );
      assert.equal(wrongOrigin.status, "changed");

      assert.deepEqual(
        await replaceHandle.get(interrupted.id),
        retryResult.entry,
      );
      assert.deepEqual(
        await replaceHandle.get(completed.id),
        completedResult.entry,
      );

      // Conditional replacement targeting the retried entry updates only that origin.
      const replacedResult = await replaceHandle.replaceIfUnchanged(
        interrupted.id,
        interrupted.corrected.text,
        interrupted.replaced.text,
        interrupted.origin,
      );
      assert.equal(replacedResult.status, "stored");
      assert.equal(replacedResult.entry.id, interrupted.id);
      assert.equal(replacedResult.entry.origin, interrupted.origin);
      assert.equal(replacedResult.entry.version, interrupted.replaced.version);
      assert.equal(replacedResult.entry.text, interrupted.replaced.text);
      assert.equal(replacedResult.entry.storedAt, t4.toISOString());

      const finalHandle = openBeltLibrary({
        root,
        read: readByOrigin,
        now: () => t4,
      });
      assert.deepEqual(
        await finalHandle.get(completed.id),
        completedResult.entry,
      );
      assert.deepEqual(
        await finalHandle.get(interrupted.id),
        replacedResult.entry,
      );

      const finalList = await finalHandle.list();
      assert.deepEqual(finalList.unreadable, []);
      assert.equal(finalList.entries.length, 2);
      assert.deepEqual(
        new Map(finalList.entries.map((e) => [e.id, e])),
        new Map([
          [completed.id, completedResult.entry],
          [interrupted.id, replacedResult.entry],
        ]),
      );

      const finalSnap = await readLibrarySearchSnapshot(finalHandle);
      assert.deepEqual(finalSnap.unreadable, []);
      assert.equal(finalSnap.candidates.length, 2);
      const finalMap = snapshotById(finalSnap);
      assertSnapshotCandidate(finalMap.get(completed.id), {
        id: completed.id,
        origin: completed.origin,
        version: completed.initial.version,
        description: completed.initial.description,
        category: completed.initial.category,
        tasks: completed.initial.tasks,
      });
      assertSnapshotCandidate(finalMap.get(interrupted.id), {
        id: interrupted.id,
        origin: interrupted.origin,
        version: interrupted.replaced.version,
        description: interrupted.replaced.description,
        category: interrupted.replaced.category,
        tasks: interrupted.replaced.tasks,
      });
    });
  }
});
