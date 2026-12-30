import assert from "node:assert/strict";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { searchBelts } from "../packages/core/src/belt-search.ts";
import { entryFromListing } from "../packages/core/src/index-entry.ts";
import {
  IMPORTED_BELTS_SCOPE,
  SAVED_BELTS_SCOPE,
  libraryBeltScope,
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
  toolIndexScope,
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

async function withWorkspace(run) {
  const raw = await mkdtemp(path.join(os.tmpdir(), "library-belt-refresh-"));
  const dir = await realpath(raw);
  try {
    const libraryRoot = path.join(dir, "library");
    const indexPath = path.join(dir, "local-index.json");
    await run({
      dir,
      libraryRoot,
      indexPath,
      indexFile: nodeIndexFile(indexPath),
    });
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function yamlBelt({
  name,
  version = "1.0.0",
  description,
  tasks,
  category,
  localToolOnly = false,
  eol = "\n",
}) {
  const lines = ["format_version: 1", `name: ${name}`, `version: ${version}`];
  if (description !== undefined) {
    lines.push(`description: ${JSON.stringify(description)}`);
  }
  if (category !== undefined) {
    lines.push(`category: ${category}`);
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

function publicSkillEntry(name = "public-lint") {
  return entryFromListing(
    {
      name,
      listingUrl: `https://example.invalid/skills/${name}`,
      sources: ["example-list"],
      description: "Public skill entry",
      repo: "github.com/example-org/example-skills",
      path: `skills/${name}`,
      version: "1.0.0",
    },
    { mayBeSaved: true, private: false },
  );
}

test("two library handles share saved and imported belts, keep origins separate, and never persist personal belts", async () => {
  await withWorkspace(async ({ libraryRoot, indexPath, indexFile }) => {
    const writer = makeLibrary(libraryRoot);
    const reader = makeLibrary(libraryRoot);
    const index = await openLocalIndex(indexFile);

    const publicSkill = publicSkillEntry("unrelated-skill");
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

    assert.notEqual(SAVED_BELTS_SCOPE, IMPORTED_BELTS_SCOPE);
    assert.notEqual(SAVED_BELTS_SCOPE, toolIndexScope("local-alpha"));
    assert.notEqual(IMPORTED_BELTS_SCOPE, toolIndexScope("local-alpha"));
    assert.equal(libraryBeltScope("saved"), SAVED_BELTS_SCOPE);
    assert.equal(libraryBeltScope("imported"), IMPORTED_BELTS_SCOPE);

    const savedText = yamlBelt({
      name: "shared-check",
      version: "1.0.0",
      description: "Locally saved website checker",
      category: "testing-and-quality",
      tasks: ["check a website"],
      localToolOnly: true,
      eol: "\r\n",
    });
    const importedText = yamlBelt({
      name: "shared-check",
      version: "2.0.0",
      description: "Imported website checker",
      category: "testing-and-quality",
      tasks: ["check a website"],
    });

    const savedPut = await writer.put(savedText, "saved");
    const importedPut = await writer.put(importedText, "imported");
    assert.equal(savedPut.status, "stored");
    assert.equal(importedPut.status, "stored");

    const refreshed = await refreshLibraryBeltIndex({
      library: reader,
      index,
    });
    assert.equal(refreshed.status, "refreshed");
    assert.deepEqual(refreshed.scopes, {
      saved: SAVED_BELTS_SCOPE,
      imported: IMPORTED_BELTS_SCOPE,
    });
    assert.deepEqual(refreshed.unreadable, []);
    assert.equal(refreshed.candidates.length, 2);

    const search = await searchBelts({
      needs: ["check a website"],
      local: async () => readPersonalBeltCandidates(index),
      publicBelts: async () => [],
    });
    assert.equal(search.next, "offer-belt");
    assert.deepEqual(
      search.matches.map((m) => [
        m.candidate.source,
        m.candidate.entry.id,
        m.candidate.entry.version,
        m.candidate.entry.private,
        m.candidate.entry.mayBeSaved,
      ]),
      [
        ["saved", savedPut.entry.id, "1.0.0", true, false],
        ["imported", importedPut.entry.id, "2.0.0", true, false],
      ],
    );

    // Public and tool scopes stay intact and personal belts never enter shareable().
    assert.deepEqual(index.get(publicSkill.id), publicSkill);
    assert.equal(
      index.get(toolEntryId("local-alpha", "ping"))?.description,
      "Unrelated tool",
    );
    assert.deepEqual(index.shareable(), [publicSkill]);

    // Personal belts never reach the index file on disk.
    const rawOnDisk = await readFile(indexPath, "utf8");
    const parsedOnDisk = JSON.parse(rawOnDisk);
    assert.equal(
      parsedOnDisk.records.some(
        (r) =>
          r.scope === SAVED_BELTS_SCOPE ||
          r.scope === IMPORTED_BELTS_SCOPE ||
          r.entry.id === savedPut.entry.id ||
          r.entry.id === importedPut.entry.id,
      ),
      false,
    );
    assert.equal(rawOnDisk.includes("shared-check"), false);

    // Replace saved version through writer and refresh through reader.
    const updatedText = yamlBelt({
      name: "shared-check",
      version: "1.1.0",
      description: "Locally saved website checker v1.1",
      category: "security",
      tasks: ["audit dependencies"],
      localToolOnly: true,
    });
    const replaced = await writer.replaceIfUnchanged(
      savedPut.entry.id,
      savedText,
      updatedText,
      "saved",
    );
    assert.equal(replaced.status, "stored");

    const secondRefresh = await refreshLibraryBeltIndex({
      library: reader,
      index,
    });
    assert.equal(secondRefresh.status, "refreshed");

    const afterUpdateOldNeed = await searchBelts({
      needs: ["check a website"],
      local: async () => readPersonalBeltCandidates(index),
      publicBelts: async () => [],
    });
    assert.deepEqual(
      afterUpdateOldNeed.matches.map((m) => [
        m.candidate.source,
        m.candidate.entry.id,
        m.candidate.entry.version,
      ]),
      [["imported", importedPut.entry.id, "2.0.0"]],
    );

    const afterUpdateNewNeed = await searchBelts({
      needs: ["audit dependencies"],
      local: async () => readPersonalBeltCandidates(index),
      publicBelts: async () => [],
    });
    assert.deepEqual(
      afterUpdateNewNeed.matches.map((m) => [
        m.candidate.source,
        m.candidate.entry.id,
        m.candidate.entry.version,
      ]),
      [["saved", savedPut.entry.id, "1.1.0"]],
    );

    // Reopen the index: personal belts are absent until rebuilt from the library.
    const reopened = await openLocalIndex(indexFile);
    assert.equal(reopened.get(savedPut.entry.id), undefined);
    assert.equal(reopened.get(importedPut.entry.id), undefined);
    assert.deepEqual(readPersonalBeltCandidates(reopened), []);
    assert.deepEqual(reopened.get(publicSkill.id), publicSkill);
    assert.equal(
      reopened.get(toolEntryId("local-alpha", "ping"))?.description,
      "Unrelated tool",
    );

    const rebuilt = await refreshLibraryBeltIndex({
      library: reader,
      index: reopened,
    });
    assert.equal(rebuilt.status, "refreshed");
    assert.equal(reopened.get(savedPut.entry.id)?.version, "1.1.0");
    assert.equal(reopened.get(importedPut.entry.id)?.version, "2.0.0");

    const diskAfterRebuild = await readFile(indexPath, "utf8");
    assert.equal(diskAfterRebuild.includes("shared-check"), false);
  });
});

test("damaged library record preserves existing entries, surfaces diagnostics, recovers, and clears on empty complete library", async () => {
  await withWorkspace(async ({ libraryRoot, indexPath, indexFile }) => {
    const writer = makeLibrary(libraryRoot);
    const reader = makeLibrary(libraryRoot);
    const index = await openLocalIndex(indexFile);

    const publicSkill = publicSkillEntry("keep-public");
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

    const savedText = yamlBelt({
      name: "alpha-belt",
      version: "1.0.0",
      tasks: ["check code"],
      localToolOnly: true,
    });
    const savedPut = await writer.put(savedText, "saved");
    assert.equal(savedPut.status, "stored");

    const initial = await refreshLibraryBeltIndex({
      library: reader,
      index,
    });
    assert.equal(initial.status, "refreshed");
    assert.equal(index.get(savedPut.entry.id)?.version, "1.0.0");

    // Corrupt a second file while leaving the saved belt on disk.
    const badFile = `${"0".repeat(64)}.json`;
    await writeFile(path.join(libraryRoot, badFile), "{not valid json");

    const preserved = await refreshLibraryBeltIndex({
      library: reader,
      index,
    });
    assert.equal(preserved.status, "preserved");
    assert.deepEqual(preserved.unreadable, [
      { kind: "library", name: badFile },
    ]);
    assert.equal(index.get(savedPut.entry.id)?.version, "1.0.0");
    assert.deepEqual(index.get(publicSkill.id), publicSkill);
    assert.equal(
      index.get(toolEntryId("local-beta", "status"))?.description,
      "Keep tool",
    );

    // A record-level failure returned by a library stub also preserves existing entries.
    const stubLibrary = {
      async list() {
        return {
          unreadable: [],
          entries: [
            {
              id: "1".repeat(64),
              origin: "imported",
              storedAt: "2026-06-01T12:00:00.000Z",
              name: "broken-belt",
              version: "1.0.0",
              text: ":::not a belt:::",
            },
          ],
        };
      },
    };
    const stubPreserved = await refreshLibraryBeltIndex({
      library: stubLibrary,
      index,
    });
    assert.equal(stubPreserved.status, "preserved");
    assert.equal(stubPreserved.unreadable.length, 1);
    assert.equal(stubPreserved.unreadable[0].kind, "record");
    assert.equal(index.get(savedPut.entry.id)?.version, "1.0.0");

    // Recover by removing the damaged file and updating the saved belt.
    await rm(path.join(libraryRoot, badFile), { force: true });
    const v2Text = yamlBelt({
      name: "alpha-belt",
      version: "2.0.0",
      tasks: ["check code"],
      localToolOnly: true,
    });
    const replaced = await writer.replaceIfUnchanged(
      savedPut.entry.id,
      savedText,
      v2Text,
      "saved",
    );
    assert.equal(replaced.status, "stored");

    const recovered = await refreshLibraryBeltIndex({
      library: reader,
      index,
    });
    assert.equal(recovered.status, "refreshed");
    assert.deepEqual(recovered.unreadable, []);
    assert.equal(index.get(savedPut.entry.id)?.version, "2.0.0");

    // Remove the belt file so the library is empty and complete.
    await rm(path.join(libraryRoot, `${savedPut.entry.id}.json`), {
      force: true,
    });

    const cleared = await refreshLibraryBeltIndex({
      library: reader,
      index,
    });
    assert.equal(cleared.status, "refreshed");
    assert.deepEqual(cleared.unreadable, []);
    assert.deepEqual(cleared.candidates, []);
    assert.equal(index.get(savedPut.entry.id), undefined);
    assert.deepEqual(readPersonalBeltCandidates(index), []);
    assert.deepEqual(index.get(publicSkill.id), publicSkill);
    assert.equal(
      index.get(toolEntryId("local-beta", "status"))?.description,
      "Keep tool",
    );

    const disk = await readFile(indexPath, "utf8");
    assert.equal(disk.includes("alpha-belt"), false);

    const reopened = await openLocalIndex(indexFile);
    assert.deepEqual(reopened.get(publicSkill.id), publicSkill);
    assert.equal(
      reopened.get(toolEntryId("local-beta", "status"))?.description,
      "Keep tool",
    );
    assert.equal(reopened.get(savedPut.entry.id), undefined);
  });
});

test("rejects invalid inputs without modifying the index", async () => {
  await withWorkspace(async ({ indexFile }) => {
    const index = await openLocalIndex(indexFile);
    const publicSkill = publicSkillEntry("safe-skill");
    await index.add("public-skills", [publicSkill]);

    assert.throws(() => libraryBeltScope("public"), TypeError);
    assert.throws(() => readPersonalBeltCandidates(null), TypeError);

    await assert.rejects(() => refreshLibraryBeltIndex(null), TypeError);
    await assert.rejects(
      () => refreshLibraryBeltIndex({ library: {}, index }),
      TypeError,
    );
    await assert.rejects(
      () =>
        refreshLibraryBeltIndex({
          library: { async list() {} },
          index: {},
        }),
      TypeError,
    );

    assert.deepEqual(index.get(publicSkill.id), publicSkill);
  });
});
