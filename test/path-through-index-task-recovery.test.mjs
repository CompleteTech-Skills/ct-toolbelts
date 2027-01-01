import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  checkIndexEntry,
  entryFromListing,
  taskText,
} from "../packages/core/src/index-entry.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import {
  applyFiltersWithFocus,
  removeFilterAndRecover,
} from "../packages/picker/src/filter-recovery-current-page.ts";
import { applyIndexFilters } from "../packages/picker/src/index-filters.ts";

const REPO = "github.com/example-org/sample-skills";
const CANONICAL_REPO = "example-org/sample-skills";
const SHARED_NAME = "shared-skill";
const SHARED_TASK = { verb: "review", object: "pull requests" };
const SHARED_TASK_TEXT = taskText(SHARED_TASK);
const ROOT_PATH = ".";
const NESTED_PATH = "skills/shared-skill";
const ROOT_CATEGORY = "software-development";
const NESTED_CATEGORY = "testing-and-quality";
const ROOT_SKILL_BYTES = Buffer.from(
  "---\nname: shared-skill\n---\n# Root skill content\n",
);
const NESTED_SKILL_BYTES = Buffer.from(
  "---\nname: shared-skill\n---\n# Nested skill content\n",
);
const NONCANONICAL_PATHS = [
  "./",
  "skills//x",
  "skills/./x",
  "skills/x/",
  "./skills/x",
];

function buildRepoFixture() {
  const trees = {};

  function objectId(type, body) {
    return createHash("sha1")
      .update(Buffer.from(`${type} ${body.length}\0`))
      .update(body)
      .digest("hex");
  }

  function makeTree(...items) {
    const sorted = [...items].sort(([, aName], [, bName]) =>
      aName < bName ? -1 : aName > bName ? 1 : 0,
    );
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  }

  const rootSkillId = objectId("blob", ROOT_SKILL_BYTES);
  const nestedSkillId = objectId("blob", NESTED_SKILL_BYTES);
  const nestedTreeId = makeTree(["100644", "SKILL.md", nestedSkillId]);
  const skillsTreeId = makeTree(["40000", "shared-skill", nestedTreeId]);
  const rootTreeId = makeTree(
    ["100644", "SKILL.md", rootSkillId],
    ["40000", "skills", skillsTreeId],
  );
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBody = Buffer.from(
    `tree ${rootTreeId}\nauthor ${author}\ncommitter ${author}\n\nroot and nested skills\n`,
  );
  const commit = objectId("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  return {
    commit,
    snapshotFor(folder) {
      if (folder === ROOT_PATH) {
        return {
          repository: CANONICAL_REPO,
          folder: ROOT_PATH,
          commit,
          complete: true,
          git,
          entries: [
            {
              path: "SKILL.md",
              kind: "file",
              executable: false,
              bytes: ROOT_SKILL_BYTES,
            },
            {
              path: `${NESTED_PATH}/SKILL.md`,
              kind: "file",
              executable: false,
              bytes: NESTED_SKILL_BYTES,
            },
          ],
        };
      }
      if (folder === NESTED_PATH) {
        return {
          repository: CANONICAL_REPO,
          folder: NESTED_PATH,
          commit,
          complete: true,
          git,
          entries: [
            {
              path: "SKILL.md",
              kind: "file",
              executable: false,
              bytes: NESTED_SKILL_BYTES,
            },
          ],
        };
      }
      throw new Error(`Unexpected folder lookup: ${folder}`);
    },
  };
}

function makeBeltJson(path) {
  return JSON.stringify({
    format_version: 1,
    name: "path-check-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: SHARED_NAME,
        repo: REPO,
        path,
        commit: "0123456789abcdef0123456789abcdef01234567",
      },
    ],
  });
}

async function createCacheRoot(t) {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "path-through-index-task-recovery-")),
  );
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

test("root and nested skills share name and task, recover by index identity, and reopen offline without exchanging bytes", async (t) => {
  const fixture = buildRepoFixture();
  const cacheRoot = await createCacheRoot(t);

  const records = [
    {
      name: SHARED_NAME,
      repo: REPO,
      path: ROOT_PATH,
      commit: fixture.commit,
      category: ROOT_CATEGORY,
      listingUrl: `https://${REPO}/tree/${fixture.commit}/${ROOT_PATH}`,
      sources: ["https://example.invalid/catalog"],
      skillBytes: ROOT_SKILL_BYTES,
    },
    {
      name: SHARED_NAME,
      repo: REPO,
      path: NESTED_PATH,
      commit: fixture.commit,
      category: NESTED_CATEGORY,
      listingUrl: `https://${REPO}/tree/${fixture.commit}/${NESTED_PATH}`,
      sources: ["https://example.invalid/catalog"],
      skillBytes: NESTED_SKILL_BYTES,
    },
  ];

  // Both canonical paths are accepted by the belt reader.
  for (const record of records) {
    const read = readBelt(makeBeltJson(record.path), "portable");
    assert.equal(
      read.ok,
      true,
      `expected belt reader to accept ${record.path}`,
    );
  }

  // Convert listings through entryFromListing and attach the shared stated task.
  const entries = records.map((record) => {
    const base = entryFromListing(
      {
        name: record.name,
        repo: record.repo,
        path: record.path,
        categories: [record.category],
        listingUrl: record.listingUrl,
        sources: record.sources,
      },
      { mayBeSaved: true },
    );
    return checkIndexEntry({
      ...base,
      tasks: { value: [SHARED_TASK], origin: "stated" },
    });
  });

  // Index identities are distinct even though name, repo, task, and revision match.
  const [rootEntry, nestedEntry] = entries;
  assert.notEqual(rootEntry.id, nestedEntry.id);
  assert.equal(
    rootEntry.id,
    `skill:${JSON.stringify(["repo", REPO, ROOT_PATH])}`,
  );
  assert.equal(
    nestedEntry.id,
    `skill:${JSON.stringify(["repo", REPO, NESTED_PATH])}`,
  );

  // Original records keyed strictly by index identity.
  const recordsById = new Map(
    entries.map((entry, index) => [entry.id, records[index]]),
  );

  // Task filtering keeps both entries; adding a category isolates each sibling.
  const byTask = applyIndexFilters(entries, { task: SHARED_TASK_TEXT });
  assert.deepEqual(
    byTask.map((entry) => entry.id),
    [rootEntry.id, nestedEntry.id],
  );
  assert.deepEqual(
    applyIndexFilters(entries, {
      task: SHARED_TASK_TEXT,
      category: ROOT_CATEGORY,
    }).map((entry) => entry.id),
    [rootEntry.id],
  );
  assert.deepEqual(
    applyIndexFilters(entries, {
      task: SHARED_TASK_TEXT,
      category: NESTED_CATEGORY,
    }).map((entry) => entry.id),
    [nestedEntry.id],
  );

  // Populate the fixture folder cache once for each canonical path.
  let fetchCount = 0;
  for (const entry of entries) {
    const record = recordsById.get(entry.id);
    assert.ok(record);
    const cached = await cacheSkillFolder({
      repository: record.repo,
      folder: record.path,
      commit: record.commit,
      cacheRoot,
      readSnapshot: async ({ folder }) => {
        fetchCount += 1;
        return fixture.snapshotFor(folder);
      },
    });
    assert.equal(cached.identity.folder, record.path);
    assert.equal(cached.identity.commit, fixture.commit);
  }
  assert.equal(fetchCount, 2);

  // Hide each skill with its sibling's category filter, recover it, look up its
  // original record by index identity, and reopen offline with exact bytes.
  const cases = [
    {
      label: "root hidden by nested category",
      focused: rootEntry,
      sibling: nestedEntry,
      blockingCategory: NESTED_CATEGORY,
      expectedPath: ROOT_PATH,
    },
    {
      label: "nested hidden by root category",
      focused: nestedEntry,
      sibling: rootEntry,
      blockingCategory: ROOT_CATEGORY,
      expectedPath: NESTED_PATH,
    },
  ];

  for (const {
    label,
    focused,
    sibling,
    blockingCategory,
    expectedPath,
  } of cases) {
    await t.test(label, async () => {
      const hidden = applyFiltersWithFocus(
        entries,
        { task: SHARED_TASK_TEXT, category: blockingCategory },
        {
          focusedId: focused.id,
          selectedIds: [],
          pageSize: 1,
        },
      );
      assert.equal(hidden.status, "hidden");
      assert.equal(hidden.focusTarget, "filter-category");
      assert.deepEqual(
        hidden.entries.map((entry) => entry.id),
        [sibling.id],
      );

      const recovered = removeFilterAndRecover(entries, hidden, "category", 1);
      assert.equal(recovered.status, "restored");
      assert.equal(recovered.rememberedId, focused.id);
      assert.equal(recovered.total, 2);
      assert.deepEqual(
        recovered.entries.map((entry) => entry.id),
        [focused.id],
      );

      const record = recordsById.get(recovered.entries[0].id);
      const siblingRecord = recordsById.get(sibling.id);
      assert.ok(record);
      assert.ok(siblingRecord);
      assert.equal(record.path, expectedPath);

      const reopened = await cacheSkillFolder({
        repository: record.repo,
        folder: record.path,
        commit: record.commit,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("Offline reopen must not fetch snapshots");
        },
      });
      assert.equal(reopened.identity.repository, CANONICAL_REPO);
      assert.equal(reopened.identity.folder, expectedPath);
      assert.equal(reopened.identity.commit, fixture.commit);

      const bytes = await readFile(join(reopened.path, "SKILL.md"));
      assert.deepEqual(bytes, record.skillBytes);
      assert.notDeepEqual(bytes, siblingRecord.skillBytes);
    });
  }
});

test("noncanonical spellings are rejected by the belt reader and cache before retrieval", async (t) => {
  const fixture = buildRepoFixture();
  const cacheRoot = await createCacheRoot(t);

  for (const badPath of NONCANONICAL_PATHS) {
    await t.test(`rejects ${JSON.stringify(badPath)}`, async () => {
      const beltResult = readBelt(makeBeltJson(badPath), "portable");
      assert.equal(beltResult.ok, false);
      assert.ok(
        beltResult.problems.some(
          (problem) => problem.field === "items[0].path",
        ),
        `expected items[0].path problem for ${JSON.stringify(badPath)}`,
      );

      let readSnapshotCalls = 0;
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository: REPO,
            folder: badPath,
            commit: fixture.commit,
            cacheRoot,
            readSnapshot: async () => {
              readSnapshotCalls += 1;
              return fixture.snapshotFor(badPath);
            },
          }),
        /Invalid folder identity/,
      );
      assert.equal(readSnapshotCalls, 0);
    });
  }
});
