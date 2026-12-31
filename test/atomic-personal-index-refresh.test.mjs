import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import {
  IMPORTED_BELTS_SCOPE,
  SAVED_BELTS_SCOPE,
  readPersonalBeltCandidates,
  refreshLibraryBeltIndex,
} from "../packages/core/src/library-belt-refresh.ts";
import {
  nodeIndexFile,
  openLocalIndex,
} from "../packages/core/src/local-index.ts";
import {
  refreshServerToolIndex,
  toolEntryId,
} from "../packages/core/src/tool-index-refresh.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT = `sha256:${"a".repeat(64)}`;

function readForLibrary(text, origin) {
  return readBelt(text, origin === "saved" ? "local" : "portable");
}

function makeLibrary(root) {
  return openBeltLibrary({
    root,
    read: readForLibrary,
    now: () => new Date("2026-06-01T12:00:00.000Z"),
  });
}

function yamlBelt({
  name,
  version = "1.0.0",
  description,
  tasks,
  localToolOnly = false,
  eol = "\n",
}) {
  const lines = ["format_version: 1", `name: ${name}`, `version: ${version}`];
  if (description !== undefined) {
    lines.push(`description: ${JSON.stringify(description)}`);
  }
  if (tasks !== undefined) {
    lines.push("tasks:");
    for (const task of tasks) {
      lines.push(`  - ${JSON.stringify(task)}`);
    }
  }
  lines.push("items:");
  if (localToolOnly) {
    lines.push(
      "  - kind: tool",
      "    server: local-tools",
      "    tools:",
      "      - name: run_check",
      `        fingerprint: ${FINGERPRINT}`,
    );
  } else {
    lines.push(
      "  - kind: skill",
      "    name: sample-skill",
      "    repo: github.com/example-org/sample-skills",
      "    path: skills/sample-skill",
      `    commit: ${COMMIT}`,
    );
  }
  return `${lines.join(eol)}${eol}`;
}

function publicSkillEntry(name = "public-lint", version = "1.0.0") {
  return entryFromListing(
    {
      name,
      listingUrl: `https://example.invalid/skills/${name}`,
      sources: ["example-list"],
      description: `Public skill ${name}`,
      repo: "github.com/example-org/example-skills",
      path: `skills/${name}`,
      version,
    },
    { mayBeSaved: true, private: false },
  );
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

function controllableIndexFile(backing) {
  let replaceCount = 0;
  let hook = undefined;
  const file = {
    read: () => backing.read(),
    withLock: backing.withLock
      ? (operation) => backing.withLock(operation)
      : undefined,
    async replace(text) {
      replaceCount += 1;
      if (hook) {
        const current = hook;
        hook = undefined;
        await current(text, replaceCount);
      }
      await backing.replace(text);
    },
  };
  return {
    file,
    getReplaceCount: () => replaceCount,
    setNextReplaceHook(fn) {
      hook = fn;
    },
  };
}

function snapshotPersonal(index) {
  return readPersonalBeltCandidates(index)
    .map((candidate) => ({
      source: candidate.source,
      id: candidate.entry.id,
      version: candidate.entry.version,
      private: candidate.entry.private,
      mayBeSaved: candidate.entry.mayBeSaved,
    }))
    .sort((a, b) =>
      a.source !== b.source
        ? a.source.localeCompare(b.source)
        : a.id.localeCompare(b.id),
    );
}

function assertNoPersonalScopesOnDisk(rawText) {
  const parsed = JSON.parse(rawText);
  assert.equal(Array.isArray(parsed.records), true);
  assert.equal(
    parsed.records.some(
      (record) =>
        record.scope === SAVED_BELTS_SCOPE ||
        record.scope === IMPORTED_BELTS_SCOPE ||
        record.entry?.mayBeSaved === false,
    ),
    false,
  );
}

async function withWorkspace(run) {
  const raw = await mkdtemp(
    path.join(os.tmpdir(), "atomic-personal-index-refresh-"),
  );
  const dir = await realpath(raw);
  try {
    const libraryRoot = path.join(dir, "library");
    const indexPath = path.join(dir, "local-index.json");
    await run({
      dir,
      libraryRoot,
      indexPath,
      backing: nodeIndexFile(indexPath),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

test("publishes saved and imported scopes together with no mixed snapshot during a pause", async () => {
  await withWorkspace(async ({ libraryRoot, indexPath, backing }) => {
    const writer = makeLibrary(libraryRoot);
    const reader = makeLibrary(libraryRoot);
    const wrapped = controllableIndexFile(backing);
    const index = await openLocalIndex(wrapped.file);

    const publicSkill = publicSkillEntry("keep-public");
    await index.add("public-skills", [publicSkill]);
    await refreshServerToolIndex({
      index,
      server: "local-alpha",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [{ name: "ping", description: "Unrelated tool" }],
      },
    });

    const savedV1 = await writer.put(
      yamlBelt({
        name: "saved-old",
        version: "1.0.0",
        description: "Old saved belt",
        tasks: ["old saved task"],
        localToolOnly: true,
        eol: "\r\n",
      }),
      "saved",
    );
    const importedV1 = await writer.put(
      yamlBelt({
        name: "imported-old",
        version: "1.0.0",
        description: "Old imported belt",
        tasks: ["old imported task"],
      }),
      "imported",
    );
    assert.equal(savedV1.status, "stored");
    assert.equal(importedV1.status, "stored");

    const beforeRefreshCount = wrapped.getReplaceCount();
    const initial = await refreshLibraryBeltIndex({ library: reader, index });
    assert.equal(initial.status, "refreshed");
    assert.equal(wrapped.getReplaceCount(), beforeRefreshCount + 1);

    const initialExpected = [
      {
        source: "imported",
        id: importedV1.entry.id,
        version: "1.0.0",
        private: true,
        mayBeSaved: false,
      },
      {
        source: "saved",
        id: savedV1.entry.id,
        version: "1.0.0",
        private: true,
        mayBeSaved: false,
      },
    ];
    assert.deepEqual(snapshotPersonal(index), initialExpected);

    // Replace both origins in the library so stale entries must disappear together.
    await rm(path.join(libraryRoot, `${savedV1.entry.id}.json`), {
      force: true,
    });
    await rm(path.join(libraryRoot, `${importedV1.entry.id}.json`), {
      force: true,
    });
    const savedV2 = await writer.put(
      yamlBelt({
        name: "saved-new",
        version: "2.0.0",
        description: "New saved belt",
        tasks: ["new saved task"],
        localToolOnly: true,
      }),
      "saved",
    );
    const importedV2 = await writer.put(
      yamlBelt({
        name: "imported-new",
        version: "2.0.0",
        description: "New imported belt",
        tasks: ["new imported task"],
      }),
      "imported",
    );
    assert.equal(savedV2.status, "stored");
    assert.equal(importedV2.status, "stored");

    const entered = deferred();
    const release = deferred();
    wrapped.setNextReplaceHook(async () => {
      entered.resolve();
      await release.promise;
    });

    const countBeforePause = wrapped.getReplaceCount();
    const refreshPromise = refreshLibraryBeltIndex({ library: reader, index });
    await entered.promise;

    // During the controlled pause, a reader still sees the complete previous snapshot.
    assert.deepEqual(snapshotPersonal(index), initialExpected);
    assert.equal(index.get(savedV2.entry.id), undefined);
    assert.equal(index.get(importedV2.entry.id), undefined);
    assert.deepEqual(index.get(publicSkill.id), publicSkill);
    assert.equal(
      index.get(toolEntryId("local-alpha", "ping"))?.description,
      "Unrelated tool",
    );

    release.resolve();
    const updated = await refreshPromise;
    assert.equal(updated.status, "refreshed");
    assert.equal(wrapped.getReplaceCount(), countBeforePause + 1);

    // After release, both new entries are visible and both stale entries are gone.
    assert.deepEqual(snapshotPersonal(index), [
      {
        source: "imported",
        id: importedV2.entry.id,
        version: "2.0.0",
        private: true,
        mayBeSaved: false,
      },
      {
        source: "saved",
        id: savedV2.entry.id,
        version: "2.0.0",
        private: true,
        mayBeSaved: false,
      },
    ]);
    assert.equal(index.get(savedV1.entry.id), undefined);
    assert.equal(index.get(importedV1.entry.id), undefined);
    assert.deepEqual(index.get(publicSkill.id), publicSkill);
    assert.equal(
      index.get(toolEntryId("local-alpha", "ping"))?.description,
      "Unrelated tool",
    );
    assert.deepEqual(index.shareable(), [publicSkill]);

    const rawOnDisk = await readFile(indexPath, "utf8");
    assertNoPersonalScopesOnDisk(rawOnDisk);
    assert.equal(rawOnDisk.includes("saved-old"), false);
    assert.equal(rawOnDisk.includes("saved-new"), false);
    assert.equal(rawOnDisk.includes("imported-old"), false);
    assert.equal(rawOnDisk.includes("imported-new"), false);
  });
});

test("failed replacement preserves both origins, retry succeeds, and empty library clears both together", async () => {
  await withWorkspace(async ({ libraryRoot, indexPath, backing }) => {
    const writer = makeLibrary(libraryRoot);
    const reader = makeLibrary(libraryRoot);
    const wrapped = controllableIndexFile(backing);
    const index = await openLocalIndex(wrapped.file);

    const publicSkill = publicSkillEntry("keep-safe");
    await index.add("public-skills", [publicSkill]);
    await refreshServerToolIndex({
      index,
      server: "local-beta",
      mayBeSaved: true,
      inventory: {
        status: "complete",
        tools: [{ name: "status", description: "Keep tool" }],
      },
    });

    const savedV1 = await writer.put(
      yamlBelt({
        name: "alpha-saved",
        version: "1.0.0",
        tasks: ["check alpha"],
        localToolOnly: true,
      }),
      "saved",
    );
    const importedV1 = await writer.put(
      yamlBelt({
        name: "alpha-imported",
        version: "1.0.0",
        tasks: ["check alpha"],
      }),
      "imported",
    );
    assert.equal(savedV1.status, "stored");
    assert.equal(importedV1.status, "stored");

    assert.equal(
      (await refreshLibraryBeltIndex({ library: reader, index })).status,
      "refreshed",
    );
    const v1Snapshot = snapshotPersonal(index);
    assert.equal(v1Snapshot.length, 2);

    // Update both origins, then fail the single publication call.
    await rm(path.join(libraryRoot, `${savedV1.entry.id}.json`), {
      force: true,
    });
    await rm(path.join(libraryRoot, `${importedV1.entry.id}.json`), {
      force: true,
    });
    const savedV2 = await writer.put(
      yamlBelt({
        name: "beta-saved",
        version: "2.0.0",
        tasks: ["check beta"],
        localToolOnly: true,
      }),
      "saved",
    );
    const importedV2 = await writer.put(
      yamlBelt({
        name: "beta-imported",
        version: "2.0.0",
        tasks: ["check beta"],
      }),
      "imported",
    );
    assert.equal(savedV2.status, "stored");
    assert.equal(importedV2.status, "stored");

    wrapped.setNextReplaceHook(async () => {
      throw new Error("simulated publication failure");
    });

    await assert.rejects(
      () => refreshLibraryBeltIndex({ library: reader, index }),
      /simulated publication failure/,
    );

    // Neither origin was partially updated.
    assert.deepEqual(snapshotPersonal(index), v1Snapshot);
    assert.equal(index.get(savedV2.entry.id), undefined);
    assert.equal(index.get(importedV2.entry.id), undefined);
    assert.deepEqual(index.get(publicSkill.id), publicSkill);
    assert.equal(
      index.get(toolEntryId("local-beta", "status"))?.description,
      "Keep tool",
    );

    // Retry succeeds in a single publication and replaces both origins together.
    const countBeforeRetry = wrapped.getReplaceCount();
    const retried = await refreshLibraryBeltIndex({ library: reader, index });
    assert.equal(retried.status, "refreshed");
    assert.equal(wrapped.getReplaceCount(), countBeforeRetry + 1);
    assert.deepEqual(snapshotPersonal(index), [
      {
        source: "imported",
        id: importedV2.entry.id,
        version: "2.0.0",
        private: true,
        mayBeSaved: false,
      },
      {
        source: "saved",
        id: savedV2.entry.id,
        version: "2.0.0",
        private: true,
        mayBeSaved: false,
      },
    ]);
    assert.equal(index.get(savedV1.entry.id), undefined);
    assert.equal(index.get(importedV1.entry.id), undefined);

    // Empty complete library clears both origins together in one publication.
    await rm(path.join(libraryRoot, `${savedV2.entry.id}.json`), {
      force: true,
    });
    await rm(path.join(libraryRoot, `${importedV2.entry.id}.json`), {
      force: true,
    });

    const countBeforeEmpty = wrapped.getReplaceCount();
    const cleared = await refreshLibraryBeltIndex({ library: reader, index });
    assert.equal(cleared.status, "refreshed");
    assert.equal(wrapped.getReplaceCount(), countBeforeEmpty + 1);
    assert.deepEqual(cleared.candidates, []);
    assert.deepEqual(cleared.unreadable, []);
    assert.deepEqual(snapshotPersonal(index), []);
    assert.equal(index.get(savedV2.entry.id), undefined);
    assert.equal(index.get(importedV2.entry.id), undefined);
    assert.deepEqual(index.get(publicSkill.id), publicSkill);
    assert.equal(
      index.get(toolEntryId("local-beta", "status"))?.description,
      "Keep tool",
    );

    const disk = await readFile(indexPath, "utf8");
    assertNoPersonalScopesOnDisk(disk);
  });
});

test("replaceScopes prepares all scopes before publishing and keeps single-scope operations compatible", async () => {
  await withWorkspace(async ({ backing }) => {
    const wrapped = controllableIndexFile(backing);
    const index = await openLocalIndex(wrapped.file);

    const skillA = publicSkillEntry("scope-a-skill", "1.0.0");
    const skillB = publicSkillEntry("scope-b-skill", "1.0.0");
    const skillC = publicSkillEntry("scope-c-skill", "1.0.0");

    await index.replaceScope("scope-a", [skillA]);
    await index.add("scope-b", [skillB]);
    const countAfterSetup = wrapped.getReplaceCount();

    // Validation failures in the batch never publish or modify either scope.
    await assert.rejects(() => index.replaceScopes(null), TypeError);
    await assert.rejects(() => index.replaceScopes([null]), TypeError);
    await assert.rejects(
      () => index.replaceScopes([{ scope: " ", entries: [] }]),
      TypeError,
    );
    await assert.rejects(
      () =>
        index.replaceScopes([
          { scope: "scope-a", entries: [skillC] },
          { scope: "scope-a", entries: [] },
        ]),
      TypeError,
    );
    await assert.rejects(
      () =>
        index.replaceScopes([
          { scope: "scope-a", entries: [skillC] },
          { scope: "scope-b", entries: [{ not: "an index entry" }] },
        ]),
      Error,
    );

    assert.equal(wrapped.getReplaceCount(), countAfterSetup);
    assert.deepEqual(index.get(skillA.id), skillA);
    assert.deepEqual(index.get(skillB.id), skillB);
    assert.equal(index.get(skillC.id), undefined);

    // Empty batch is a safe no-op.
    await index.replaceScopes([]);
    assert.equal(wrapped.getReplaceCount(), countAfterSetup);

    // refreshLibraryBeltIndex requires replaceScopes.
    await assert.rejects(
      () =>
        refreshLibraryBeltIndex({
          library: { async list() {} },
          index: { async replaceScope() {} },
        }),
      TypeError,
    );

    // Single-scope refresh/replaceScope remain compatible after batch replacement.
    await index.replaceScopes([
      { scope: "scope-a", entries: [skillC] },
      { scope: "scope-b", entries: [] },
    ]);
    assert.equal(wrapped.getReplaceCount(), countAfterSetup + 1);
    assert.equal(index.get(skillA.id), undefined);
    assert.equal(index.get(skillB.id), undefined);
    assert.deepEqual(index.get(skillC.id), skillC);

    await index.refresh("scope-a", [skillA]);
    assert.deepEqual(index.get(skillA.id), skillA);
    assert.equal(index.get(skillC.id), undefined);
  });
});
