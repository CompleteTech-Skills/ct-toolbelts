import assert from "node:assert/strict";
import { mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginRevisionMatrix } from "../packages/core/src/library-origin-revision-matrix.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const read = (text, origin) =>
  readBelt(text, origin === "saved" ? "local" : "portable");

function belt(name, items) {
  return `${[
    "format_version: 1",
    `name: ${name}`,
    "version: 1.0.0",
    "items:",
    ...items.flatMap((item) => [
      "  - kind: skill",
      `    name: ${item.name}`,
      `    repo: ${item.repo}`,
      `    path: ${item.path}`,
      `    commit: ${item.commit}`,
    ]),
  ].join("\n")}\n`;
}

async function setup(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "revision-matrix-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  const options = {
    root,
    read,
    now: () => new Date("2026-12-30T12:00:00.000Z"),
  };
  return { root, options, library: openBeltLibrary(options) };
}

const skill = (path, commit = COMMIT_A, name = path.split("/").at(-1)) => ({
  name,
  repo: "github.com/example/skills",
  path,
  commit,
});

test("groups exact revisions by repository, folder, and full commit with every item position", async (t) => {
  const { library } = await setup(t);
  const saved = await library.put(
    belt("saved-belt", [skill("skills/shared"), skill("skills/other")]),
    "saved",
  );
  const savedNewer = await library.put(
    belt("saved-newer", [skill("skills/shared", COMMIT_B)]),
    "saved",
  );
  const imported = await library.put(
    belt("imported-belt", [
      skill("skills/extra"),
      skill("skills/shared", COMMIT_A, "shared-next"),
    ]),
    "imported",
  );
  assert.equal(saved.status, "stored");
  assert.equal(imported.status, "stored");

  const result = await compareLibraryOriginRevisionMatrix(library);
  assert.equal(result.provisional, false);
  assert.deepEqual(
    result.revisions.map(({ folder, commit, status }) => ({
      folder,
      commit,
      status,
    })),
    [
      { folder: "skills/extra", commit: COMMIT_A, status: "imported-only" },
      { folder: "skills/other", commit: COMMIT_A, status: "saved-only" },
      { folder: "skills/shared", commit: COMMIT_A, status: "both" },
      { folder: "skills/shared", commit: COMMIT_B, status: "saved-only" },
    ],
  );
  const same = result.revisions.find(
    (entry) => entry.commit === COMMIT_A && entry.folder === "skills/shared",
  );
  assert.deepEqual(
    same.saved.map(({ entryId, itemPosition }) => ({ entryId, itemPosition })),
    [{ entryId: saved.entry.id, itemPosition: 0 }],
  );
  assert.deepEqual(
    same.imported.map(({ entryId, itemPosition }) => ({
      entryId,
      itemPosition,
    })),
    [{ entryId: imported.entry.id, itemPosition: 1 }],
  );
  const newerSaved = result.revisions.find(
    (entry) => entry.commit === COMMIT_B && entry.folder === "skills/shared",
  );
  assert.deepEqual(
    newerSaved.saved.map(({ entryId, itemPosition }) => ({
      entryId,
      itemPosition,
    })),
    [{ entryId: savedNewer.entry.id, itemPosition: 0 }],
  );
});

test("saved replacement and a repaired unreadable copy are reflected after reopening storage", async (t) => {
  const { root, options, library } = await setup(t);
  const initial = belt("saved-belt", [skill("skills/shared")]);
  const saved = (await library.put(initial, "saved")).entry;
  await library.put(
    belt("imported-belt", [skill("skills/shared", COMMIT_B)]),
    "imported",
  );
  await writeFile(join(root, `${"f".repeat(64)}.json`), "not json");

  const uncertain = await compareLibraryOriginRevisionMatrix(library);
  assert.equal(uncertain.provisional, true);
  assert.ok(uncertain.revisions.every((revision) => revision.provisional));
  assert.ok(
    uncertain.problems.some((problem) => problem.reason === "unreadable"),
  );

  const replaced = await library.replaceIfUnchanged(
    saved.id,
    initial,
    belt("saved-belt", [skill("skills/shared"), skill("skills/new", COMMIT_B)]),
    "saved",
  );
  assert.equal(replaced.status, "stored");
  await rm(join(root, `${"f".repeat(64)}.json`));

  const reopened = openBeltLibrary(options);
  const afterReopen = await compareLibraryOriginRevisionMatrix(reopened);
  assert.equal(afterReopen.provisional, false);
  assert.equal(
    afterReopen.revisions.find((entry) => entry.folder === "skills/new")
      ?.status,
    "saved-only",
  );
  assert.equal(
    afterReopen.revisions.find(
      (entry) => entry.folder === "skills/shared" && entry.commit === COMMIT_A,
    )?.status,
    "saved-only",
  );
  assert.equal(
    afterReopen.revisions.find(
      (entry) => entry.folder === "skills/shared" && entry.commit === COMMIT_B,
    )?.status,
    "imported-only",
  );
});

test("marks a revision provisional when its saved copy changes while being read", async (t) => {
  const { library } = await setup(t);
  const text = belt("saved-belt", [skill("skills/shared")]);
  const saved = (await library.put(text, "saved")).entry;
  let getCount = 0;
  const racing = {
    listDetailed: () => library.listDetailed(),
    async get(id) {
      getCount++;
      if (getCount === 2) {
        await library.replaceIfUnchanged(
          id,
          text,
          belt("saved-belt", [skill("skills/shared", COMMIT_B)]),
          "saved",
        );
      }
      return library.get(id);
    },
  };

  const result = await compareLibraryOriginRevisionMatrix(racing);
  assert.ok(
    result.problems.some(
      (problem) =>
        problem.reason === "changed-during-read" &&
        problem.entryId === saved.id,
    ),
  );
  assert.equal(result.provisional, true);
  assert.ok(result.revisions.every((revision) => revision.provisional));
});
