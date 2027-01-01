import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { previewImport } from "../packages/core/src/import-preview.ts";
import { compareLibraryOriginMetadataDelta } from "../packages/core/src/library-origin-metadata-delta.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { compareImportReviewFolderMoves } from "../packages/picker/src/import-review-folder-moves.ts";
import { compareImportPreviews } from "../packages/picker/src/import-revision-review-diff.ts";

const repo = "github.com/example-org/skills";
const cacheRepo = "example-org/skills";

function git(repositoryPath, ...args) {
  return execFileSync("git", ["-C", repositoryPath, ...args], {
    encoding: "buffer",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function parseTree(raw) {
  const entries = [];
  for (let offset = 0; offset < raw.length;) {
    const end = raw.indexOf(0, offset);
    const field = raw.toString("utf8", offset, end);
    const space = field.indexOf(" ");
    const mode = field.slice(0, space);
    const name = field.slice(space + 1);
    const id = raw.subarray(end + 1, end + 21).toString("hex");
    entries.push({ mode, name, id });
    offset = end + 21;
  }
  return entries;
}

function snapshotFromGit(repositoryPath, identity) {
  const commitBytes = git(
    repositoryPath,
    "cat-file",
    "commit",
    identity.commit,
  );
  const rootTree = /^tree ([0-9a-f]+)$/m.exec(
    commitBytes.toString("utf8"),
  )?.[1];
  assert.ok(rootTree);
  const trees = {};
  const entries = [];
  let folderTree = rootTree;

  if (identity.folder !== ".") {
    for (const segment of identity.folder.split("/")) {
      const raw = git(repositoryPath, "cat-file", "tree", folderTree);
      trees[folderTree] = raw.toString("base64");
      const child = parseTree(raw).find(
        (entry) => entry.name === segment && entry.mode === "40000",
      );
      if (!child) throw new Error(`Folder missing: ${identity.folder}`);
      folderTree = child.id;
    }
  }

  const visit = (treeId, prefix = "") => {
    const raw = git(repositoryPath, "cat-file", "tree", treeId);
    trees[treeId] = raw.toString("base64");
    for (const entry of parseTree(raw)) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.mode === "40000") {
        visit(entry.id, path);
      } else if (entry.mode === "100644" || entry.mode === "100755") {
        entries.push({
          path,
          kind: "file",
          executable: entry.mode === "100755",
          bytes: git(repositoryPath, "cat-file", "blob", entry.id),
        });
      }
    }
  };
  visit(folderTree);
  return {
    ...identity,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries,
  };
}

function makeBeltJson({
  name = "copy-check",
  version = "1.0.0",
  description,
  license = "CC-BY-4.0",
  category = "testing",
  tasks,
  items,
}) {
  return JSON.stringify(
    {
      format_version: 1,
      name,
      version,
      description,
      license,
      category,
      tasks,
      items,
    },
    null,
    2,
  );
}

function makeEntry(id, origin, text, storedAt = "2026-06-01T12:00:00.000Z") {
  const parsed = JSON.parse(text);
  return {
    id,
    origin,
    storedAt,
    name: parsed.name,
    version: parsed.version,
    text,
  };
}

async function previewJson(text) {
  let fetchCalls = 0;
  const bytes = new TextEncoder().encode(text);
  const result = await previewImport(
    { kind: "file", path: "copy.json" },
    {
      async openFile() {
        return {
          isFile: true,
          chunks: (async function* () {
            yield bytes;
          })(),
        };
      },
      async fetch() {
        fetchCalls++;
        throw new Error("Unexpected fetch during offline preview");
      },
    },
  );
  assert.equal(fetchCalls, 0);
  assert.equal(result.status, "preview");
  return result;
}

function skillKey(path, commit) {
  return JSON.stringify([repo, path, commit]);
}

async function createFixture(t) {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "ct-origin-move-cache-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const repositoryPath = join(temporary, "repo");
  const cacheRoot = join(temporary, "cache");
  await mkdir(repositoryPath);
  git(repositoryPath, "init", "--quiet");
  git(repositoryPath, "config", "user.name", "Fixture");
  git(repositoryPath, "config", "user.email", "fixture@example.invalid");

  const folderContents = new Map([
    [".", Buffer.from("root skill body\n")],
    ["alpha/check", Buffer.from("alpha check skill body\n")],
    ["beta/check", Buffer.from("beta check skill body\n")],
    ["moved/check", Buffer.from("moved check skill body\n")],
  ]);

  for (const [folder, bytes] of folderContents) {
    const target =
      folder === "."
        ? join(repositoryPath, "SKILL.md")
        : join(repositoryPath, folder, "SKILL.md");
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, bytes);
  }

  git(repositoryPath, "add", ".");
  git(repositoryPath, "commit", "--quiet", "-m", "add fixture skill folders");
  const pin = git(repositoryPath, "rev-parse", "HEAD").toString("utf8").trim();

  return { temporary, repositoryPath, cacheRoot, folderContents, pin };
}

test("traces exact folder identity across metadata delta, folder moves, reversed copies, and reopened cache", async (t) => {
  const { repositoryPath, cacheRoot, folderContents, pin } =
    await createFixture(t);

  const savedText = makeBeltJson({
    description: "Saved copy description",
    tasks: ["inspect links", "review paths"],
    items: [
      {
        kind: "skill",
        name: "root-check",
        repo,
        path: ".",
        commit: pin,
        found_on: ["catalog.example"],
      },
      {
        kind: "skill",
        name: "sibling-check",
        repo,
        path: "alpha/check",
        commit: pin,
        found_on: ["skills.sh"],
      },
      {
        kind: "skill",
        name: "moving-check",
        repo,
        path: "beta/check",
        commit: pin,
        found_on: ["catalog.example"],
      },
    ],
  });

  const importedText = makeBeltJson({
    description: "Imported copy description",
    tasks: ["review paths", "inspect links"],
    items: [
      {
        kind: "skill",
        name: "root-check",
        repo,
        path: ".",
        commit: pin,
        found_on: ["catalog.example", "registry.example"],
      },
      {
        kind: "skill",
        name: "sibling-check",
        repo,
        path: "alpha/check",
        commit: pin,
        found_on: ["skills.sh"],
      },
      {
        kind: "skill",
        name: "moving-check",
        repo,
        path: "moved/check",
        commit: pin,
        found_on: ["catalog.example"],
      },
    ],
  });

  // Both documents validate through readBelt.
  assert.equal(readBelt(savedText, "local").ok, true);
  assert.equal(readBelt(importedText, "portable").ok, true);

  const savedEntry = makeEntry("saved-1", "saved", savedText);
  const importedEntry = makeEntry("imported-1", "imported", importedText);
  const savedPreview = await previewJson(savedText);
  const importedPreview = await previewJson(importedText);

  await t.test(
    "forward comparison keeps move distinct from unchanged siblings",
    () => {
      const delta = compareLibraryOriginMetadataDelta(
        savedEntry,
        importedEntry,
      );
      assert.equal(delta.status, "different");
      assert.deepEqual(delta.readable, { saved: true, imported: true });
      assert.deepEqual(delta.ambiguousSkills, []);

      const byField = new Map(delta.differences.map((d) => [d.field, d]));
      assert.equal(byField.get("description")?.kind, "changed");
      assert.equal(byField.get("tasks")?.kind, "reordered");
      assert.equal(
        byField.get(`skills[${skillKey(".", pin)}].found_on`)?.kind,
        "changed",
      );
      assert.equal(
        byField.get(`skills[${skillKey("beta/check", pin)}]`)?.kind,
        "removed",
      );
      assert.equal(
        byField.get(`skills[${skillKey("moved/check", pin)}]`)?.kind,
        "added",
      );
      assert.equal(byField.has(`skills[${skillKey(".", pin)}]`), false);
      assert.equal(
        byField.has(`skills[${skillKey("alpha/check", pin)}]`),
        false,
      );

      const { comparison, possibleMoves } = compareImportReviewFolderMoves(
        savedPreview,
        importedPreview,
      );
      assert.deepEqual(
        comparison,
        compareImportPreviews(savedPreview, importedPreview),
      );
      assert.equal(comparison.status, "compared");
      assert.equal(comparison.unchangedCount, 2);
      assert.deepEqual(
        comparison.removed.map((row) => row.path),
        ["beta/check"],
      );
      assert.deepEqual(
        comparison.added.map((row) => row.path),
        ["moved/check"],
      );
      assert.deepEqual(possibleMoves, [
        {
          repo,
          name: "moving-check",
          commit: pin,
          previousPath: "beta/check",
          currentPath: "moved/check",
        },
      ]);
    },
  );

  await t.test(
    "reversing the copies swaps removed, added, and move direction",
    () => {
      const delta = compareLibraryOriginMetadataDelta(
        importedEntry,
        savedEntry,
      );
      assert.equal(delta.status, "different");
      assert.deepEqual(delta.ambiguousSkills, []);

      const byField = new Map(delta.differences.map((d) => [d.field, d]));
      assert.equal(
        byField.get("description")?.saved,
        "Imported copy description",
      );
      assert.equal(
        byField.get("description")?.imported,
        "Saved copy description",
      );
      assert.equal(
        byField.get(`skills[${skillKey("moved/check", pin)}]`)?.kind,
        "removed",
      );
      assert.equal(
        byField.get(`skills[${skillKey("beta/check", pin)}]`)?.kind,
        "added",
      );
      assert.equal(byField.has(`skills[${skillKey(".", pin)}]`), false);
      assert.equal(
        byField.has(`skills[${skillKey("alpha/check", pin)}]`),
        false,
      );

      const { comparison, possibleMoves } = compareImportReviewFolderMoves(
        importedPreview,
        savedPreview,
      );
      assert.equal(comparison.status, "compared");
      assert.equal(comparison.unchangedCount, 2);
      assert.deepEqual(
        comparison.removed.map((row) => row.path),
        ["moved/check"],
      );
      assert.deepEqual(
        comparison.added.map((row) => row.path),
        ["beta/check"],
      );
      assert.deepEqual(possibleMoves, [
        {
          repo,
          name: "moving-check",
          commit: pin,
          previousPath: "moved/check",
          currentPath: "beta/check",
        },
      ]);
    },
  );

  await t.test(
    "synthetic cache entries reopen with exact folder identity and bytes",
    async () => {
      const folders = [".", "alpha/check", "beta/check", "moved/check"];
      const snapshots = new Map(
        folders.map((folder) => {
          const identity = { repository: cacheRepo, folder, commit: pin };
          return [folder, snapshotFromGit(repositoryPath, identity)];
        }),
      );

      const filled = new Map();
      const fetchLog = [];
      for (const folder of folders) {
        const cached = await cacheSkillFolder({
          repository: repo,
          folder,
          commit: pin,
          cacheRoot,
          async readSnapshot(identity) {
            fetchLog.push(identity);
            return snapshots.get(identity.folder);
          },
        });
        filled.set(folder, cached);
      }
      assert.deepEqual(
        fetchLog.map((id) => id.folder),
        folders,
      );

      // Every folder gets its own distinct cache directory.
      const paths = new Set([...filled.values()].map((entry) => entry.path));
      assert.equal(paths.size, folders.length);

      // Reopen offline without invoking readSnapshot again.
      const offlineRefused = [];
      for (const folder of folders) {
        const reopened = await cacheSkillFolder({
          repository: cacheRepo,
          folder,
          commit: pin,
          cacheRoot,
          async readSnapshot(identity) {
            offlineRefused.push(identity);
            throw new Error(`Unexpected refetch for ${identity.folder}`);
          },
        });
        assert.equal(reopened.path, filled.get(folder).path);
        assert.equal(reopened.identity.folder, folder);
        assert.equal(reopened.identity.repository, cacheRepo);
        assert.equal(reopened.identity.commit, pin);
        assert.deepEqual(
          await readFile(join(reopened.path, "SKILL.md")),
          folderContents.get(folder),
        );
      }
      assert.deepEqual(offlineRefused, []);
    },
  );

  await t.test(
    "label-only edits never produce a move, and moves with label edits stay separate",
    async () => {
      const labelEditedText = makeBeltJson({
        description: "Relabeled description",
        tasks: ["review paths", "inspect links"],
        items: [
          {
            kind: "skill",
            name: "root-check",
            repo,
            path: ".",
            commit: pin,
            found_on: ["catalog.example", "alt.example"],
          },
          {
            kind: "skill",
            name: "sibling-check-renamed",
            repo,
            path: "alpha/check",
            commit: pin,
            found_on: ["skills.sh"],
          },
          {
            kind: "skill",
            name: "moving-check",
            repo,
            path: "beta/check",
            commit: pin,
            found_on: ["catalog.example"],
          },
        ],
      });

      const labelEntry = makeEntry("label-1", "imported", labelEditedText);
      const labelPreview = await previewJson(labelEditedText);

      for (const [leftEntry, rightEntry, leftPreview, rightPreview] of [
        [savedEntry, labelEntry, savedPreview, labelPreview],
        [labelEntry, savedEntry, labelPreview, savedPreview],
      ]) {
        const delta = compareLibraryOriginMetadataDelta(leftEntry, rightEntry);
        assert.equal(delta.status, "different");
        assert.deepEqual(delta.ambiguousSkills, []);
        assert.deepEqual(
          delta.differences.filter(
            (d) => d.kind === "added" || d.kind === "removed",
          ),
          [],
        );
        assert.ok(
          delta.differences.some(
            (d) => d.field === `skills[${skillKey("alpha/check", pin)}].name`,
          ),
        );

        const { comparison, possibleMoves } = compareImportReviewFolderMoves(
          leftPreview,
          rightPreview,
        );
        assert.equal(comparison.status, "compared");
        assert.deepEqual(comparison.removed, []);
        assert.deepEqual(comparison.added, []);
        assert.deepEqual(possibleMoves, []);
        assert.equal(comparison.changed.length, 1);
        assert.equal(comparison.changed[0].path, "alpha/check");
        assert.equal(comparison.changed[0].nameChanged, true);
        assert.equal(comparison.changed[0].commitChanged, false);
      }

      // Move plus rename on the moved skill still shows distinct removed/added folders.
      const movedAndRenamedText = makeBeltJson({
        description: "Moved and renamed description",
        tasks: ["inspect links", "review paths"],
        items: [
          {
            kind: "skill",
            name: "root-check",
            repo,
            path: ".",
            commit: pin,
            found_on: ["catalog.example"],
          },
          {
            kind: "skill",
            name: "sibling-check",
            repo,
            path: "alpha/check",
            commit: pin,
            found_on: ["skills.sh"],
          },
          {
            kind: "skill",
            name: "moving-check-renamed",
            repo,
            path: "moved/check",
            commit: pin,
            found_on: ["catalog.example"],
          },
        ],
      });
      const movedRenamedEntry = makeEntry(
        "moved-renamed",
        "imported",
        movedAndRenamedText,
      );
      const movedRenamedPreview = await previewJson(movedAndRenamedText);

      const mrDelta = compareLibraryOriginMetadataDelta(
        savedEntry,
        movedRenamedEntry,
      );
      assert.equal(mrDelta.status, "different");
      assert.ok(
        mrDelta.differences.some(
          (d) =>
            d.field === `skills[${skillKey("beta/check", pin)}]` &&
            d.kind === "removed",
        ),
      );
      assert.ok(
        mrDelta.differences.some(
          (d) =>
            d.field === `skills[${skillKey("moved/check", pin)}]` &&
            d.kind === "added",
        ),
      );

      const mrMoves = compareImportReviewFolderMoves(
        savedPreview,
        movedRenamedPreview,
      );
      assert.deepEqual(
        mrMoves.comparison.removed.map((row) => row.path),
        ["beta/check"],
      );
      assert.deepEqual(
        mrMoves.comparison.added.map((row) => row.path),
        ["moved/check"],
      );
      assert.deepEqual(mrMoves.possibleMoves, []);
    },
  );

  await t.test(
    "reader and cache reject alternate separator spellings consistently",
    async () => {
      const invalidPaths = [
        "./",
        "./alpha/check",
        "alpha//check",
        "alpha/./check",
        "alpha/check/",
        "alpha/../beta/check",
        "alpha\\check",
        "/alpha/check",
        "",
        "../check",
      ];

      for (const badPath of invalidPaths) {
        const badBeltText = makeBeltJson({
          description: "Invalid path check",
          tasks: ["check path spelling"],
          items: [
            {
              kind: "skill",
              name: "bad-path-skill",
              repo,
              path: badPath,
              commit: pin,
            },
          ],
        });

        assert.equal(
          readBelt(badBeltText, "local").ok,
          false,
          `readBelt local should reject ${JSON.stringify(badPath)}`,
        );
        assert.equal(
          readBelt(badBeltText, "portable").ok,
          false,
          `readBelt portable should reject ${JSON.stringify(badPath)}`,
        );

        const delta = compareLibraryOriginMetadataDelta(
          savedEntry,
          makeEntry("bad-entry", "imported", badBeltText),
        );
        assert.equal(delta.status, "unreadable");
        assert.equal(delta.readable.saved, true);
        assert.equal(delta.readable.imported, false);

        let fetchCalls = 0;
        await assert.rejects(
          () =>
            cacheSkillFolder({
              repository: cacheRepo,
              folder: badPath,
              commit: pin,
              cacheRoot,
              async readSnapshot() {
                fetchCalls++;
                throw new Error("Should not fetch for invalid folder identity");
              },
            }),
          /Invalid folder identity/,
          `cacheSkillFolder should reject ${JSON.stringify(badPath)}`,
        );
        assert.equal(fetchCalls, 0);
      }
    },
  );
});
