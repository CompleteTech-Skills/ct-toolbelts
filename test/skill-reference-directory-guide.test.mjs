import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createSkillReader,
  describeSkill,
} from "../packages/server/src/skill-delivery.ts";
import {
  formatSkillReferenceDirectory,
  listSkillReferenceDirectory,
} from "../packages/server/src/skill-reference-directory-guide.ts";

async function makeFixtureSkill(t, name, fileContents, identityOverrides = {}) {
  const temporary = await mkdtemp(join(tmpdir(), `skill-dir-guide-${name}-`));
  const root = await realpath(temporary);
  t.after(() => rm(root, { recursive: true, force: true }));

  const files = Object.keys(fileContents);
  for (const [relativePath, content] of Object.entries(fileContents)) {
    const target = join(root, ...relativePath.split("/"));
    await mkdir(join(target, ".."), { recursive: true });
    await writeFile(target, content, "utf8");
  }

  const folder = {
    path: root,
    files,
    identity: {
      repository: "example-org/sample-skills",
      folder: `skills/${name}`,
      commit: "1111111111111111111111111111111111111111",
      ...identityOverrides,
    },
  };

  return { root, folder };
}

test("lists root and nested folders with counts without exposing file contents", async (t) => {
  const secretToken = "SYNTHETIC_FILE_BODY_NEVER_SHOW_IN_LISTING_90210";
  const { folder } = await makeFixtureSkill(t, "nested", {
    "SKILL.md": `---\ndescription: Nested guide fixture\n---\n${secretToken}\n`,
    "overview.md": `overview body ${secretToken}`,
    "guides/start.md": `start body ${secretToken}`,
    "guides/advanced/tuning.md": `tuning body ${secretToken}`,
    "guides/advanced/limits.md": `limits body ${secretToken}`,
    "notes.md": `root notes ${secretToken}`,
  });

  const rootListing = listSkillReferenceDirectory(folder);
  assert.equal(rootListing.directory, "");
  assert.equal(rootListing.exists, true);
  assert.deepEqual(rootListing.revision, folder.identity);
  assert.deepEqual(rootListing.counts, {
    immediateFiles: 3,
    immediateFolders: 1,
    totalFiles: 6,
    inventoryFiles: 6,
  });
  assert.deepEqual(
    rootListing.files.map((entry) => entry.path),
    ["SKILL.md", "notes.md", "overview.md"],
  );
  assert.deepEqual(rootListing.folders, [
    {
      name: "guides",
      directory: "guides",
      fileCount: 3,
      folderCount: 1,
      directFileCount: 1,
    },
  ]);

  const guidesListing = listSkillReferenceDirectory(folder, "guides");
  assert.equal(guidesListing.directory, "guides");
  assert.equal(guidesListing.exists, true);
  assert.deepEqual(guidesListing.counts, {
    immediateFiles: 1,
    immediateFolders: 1,
    totalFiles: 3,
    inventoryFiles: 6,
  });
  assert.deepEqual(
    guidesListing.files.map((entry) => ({
      name: entry.name,
      path: entry.path,
      fileArg: entry.fileArg,
    })),
    [
      {
        name: "start.md",
        path: "guides/start.md",
        fileArg: "guides/start.md",
      },
    ],
  );
  assert.deepEqual(guidesListing.folders, [
    {
      name: "advanced",
      directory: "guides/advanced",
      fileCount: 2,
      folderCount: 0,
      directFileCount: 2,
    },
  ]);

  const advancedListing = listSkillReferenceDirectory(
    folder,
    "guides/advanced",
  );
  assert.deepEqual(
    advancedListing.files.map((entry) => entry.path),
    ["guides/advanced/limits.md", "guides/advanced/tuning.md"],
  );
  assert.deepEqual(advancedListing.folders, []);
  assert.equal(advancedListing.counts.totalFiles, 2);

  for (const listing of [rootListing, guidesListing, advancedListing]) {
    const rendered = formatSkillReferenceDirectory(listing);
    assert.ok(!rendered.includes(secretToken));
  }
  assert.match(
    formatSkillReferenceDirectory(rootListing),
    /guides\/ \(3 files, 1 folder\)/,
  );
  assert.match(
    formatSkillReferenceDirectory(guidesListing),
    /advanced\/ \(2 files\)/,
  );
});

test("keeps repeated basenames distinct and round-trips through createSkillReader", async (t) => {
  const contents = {
    "SKILL.md": "---\ndescription: Repeated basenames\n---\nInstructions\n",
    "notes.md": "root notes content",
    "alpha/notes.md": "alpha notes content",
    "beta/notes.md": "beta notes content",
    "beta/sub/notes.md": "beta sub notes content",
  };
  const { folder } = await makeFixtureSkill(t, "repeated", contents);
  const delivered = await describeSkill("repeated", folder);
  const reader = createSkillReader(() => true);
  reader.add(delivered);

  for (const directory of ["", "alpha", "beta", "beta/sub"]) {
    const listing = listSkillReferenceDirectory(folder, directory);
    for (const file of listing.files) {
      assert.equal(
        await reader.read("repeated", file.fileArg),
        contents[file.path],
      );
    }
  }

  const alphaFile = listSkillReferenceDirectory(folder, "alpha").files[0];
  const betaFile = listSkillReferenceDirectory(folder, "beta").files[0];
  assert.equal(alphaFile.name, "notes.md");
  assert.equal(betaFile.name, "notes.md");
  assert.notEqual(alphaFile.path, betaFile.path);
  assert.notEqual(alphaFile.fileArg, betaFile.fileArg);
});

test("quotes spaces and commas for safe round-trip through createSkillReader", async (t) => {
  const contents = {
    "SKILL.md": "---\ndescription: Spaces and commas\n---\nInstructions\n",
    "folder with spaces/read me.md": "space content",
    "punctuation/a, b.md": "comma content",
    "folder with spaces/comma, child/item one.md": "space and comma content",
  };
  const { folder } = await makeFixtureSkill(t, "quoting", contents);
  const delivered = await describeSkill("quoting", folder);
  const reader = createSkillReader(() => true);
  reader.add(delivered);

  const spacedDir = listSkillReferenceDirectory(folder, "folder with spaces");
  assert.deepEqual(spacedDir.files, [
    {
      name: "read me.md",
      path: "folder with spaces/read me.md",
      fileArg: JSON.stringify("folder with spaces/read me.md"),
    },
  ]);
  assert.deepEqual(spacedDir.folders, [
    {
      name: "comma, child",
      directory: "folder with spaces/comma, child",
      fileCount: 1,
      folderCount: 0,
      directFileCount: 1,
    },
  ]);

  const rendered = formatSkillReferenceDirectory(spacedDir);
  assert.match(rendered, /quoted paths are JSON strings/);
  assert.ok(!rendered.includes("space content"));

  for (const directory of [
    "folder with spaces",
    "punctuation",
    "folder with spaces/comma, child",
  ]) {
    const listing = listSkillReferenceDirectory(folder, directory);
    for (const file of listing.files) {
      assert.equal(
        await reader.read("quoting", file.fileArg),
        contents[file.path],
      );
      assert.equal(file.fileArg, JSON.stringify(file.path));
    }
  }
});

test("handles an empty selection and an empty inventory", () => {
  const emptyFolder = {
    path: "/synthetic/empty",
    files: [],
    identity: {
      repository: "example-org/sample-skills",
      folder: "skills/empty",
      commit: "2222222222222222222222222222222222222222",
    },
  };

  const emptyRoot = listSkillReferenceDirectory(emptyFolder);
  assert.equal(emptyRoot.exists, true);
  assert.deepEqual(emptyRoot.files, []);
  assert.deepEqual(emptyRoot.folders, []);
  assert.deepEqual(emptyRoot.counts, {
    immediateFiles: 0,
    immediateFolders: 0,
    totalFiles: 0,
    inventoryFiles: 0,
  });
  assert.match(
    formatSkillReferenceDirectory(emptyRoot),
    /No shipped files in this inventory\./,
  );

  const nonEmptyFolder = {
    path: "/synthetic/non-empty",
    files: ["SKILL.md", "docs/guide.md"],
    identity: emptyFolder.identity,
  };
  const missingDir = listSkillReferenceDirectory(nonEmptyFolder, "docs/empty");
  assert.equal(missingDir.exists, false);
  assert.deepEqual(missingDir.files, []);
  assert.deepEqual(missingDir.folders, []);
  assert.deepEqual(missingDir.counts, {
    immediateFiles: 0,
    immediateFolders: 0,
    totalFiles: 0,
    inventoryFiles: 2,
  });
  assert.match(
    formatSkillReferenceDirectory(missingDir),
    /No shipped files under docs\/empty\./,
  );
});

test("detects a changed revision and updates cleanly when queried without a pinned revision", async (t) => {
  const rev1 = {
    repository: "example-org/sample-skills",
    folder: "skills/rev",
    commit: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  };
  const rev2 = {
    repository: "example-org/sample-skills",
    folder: "skills/rev",
    commit: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  };

  const { folder: folder1 } = await makeFixtureSkill(
    t,
    "rev1",
    {
      "SKILL.md": "---\ndescription: Rev 1\n---\nInstructions v1\n",
      "refs/old.md": "old content",
    },
    rev1,
  );
  const { folder: folder2 } = await makeFixtureSkill(
    t,
    "rev2",
    {
      "SKILL.md": "---\ndescription: Rev 2\n---\nInstructions v2\n",
      "refs/new.md": "new content",
    },
    rev2,
  );

  const firstListing = listSkillReferenceDirectory(folder1, "refs");
  assert.deepEqual(
    firstListing.files.map((entry) => entry.path),
    ["refs/old.md"],
  );

  // Passing the previous revision against a changed folder must refuse.
  assert.throws(
    () =>
      listSkillReferenceDirectory(folder2, "refs", {
        expectedRevision: firstListing.revision,
      }),
    /revision changed/i,
  );

  // Querying fresh returns the new revision's inventory with no stale paths.
  const secondListing = listSkillReferenceDirectory(folder2, "refs");
  assert.deepEqual(secondListing.revision, rev2);
  assert.deepEqual(
    secondListing.files.map((entry) => entry.path),
    ["refs/new.md"],
  );

  // Round-trip the new revision's reference through createSkillReader.
  const reader = createSkillReader(() => true);
  reader.add(await describeSkill("rev", folder2));
  assert.equal(
    await reader.read("rev", secondListing.files[0].fileArg),
    "new content",
  );
  await assert.rejects(
    reader.read("rev", firstListing.files[0].fileArg),
    /not shipped/,
  );
});

test("refuses invalid directory paths without modifying the input folder", () => {
  const files = ["SKILL.md", "docs/a.md"];
  const identity = {
    repository: "example-org/sample-skills",
    folder: "skills/safe",
    commit: "3333333333333333333333333333333333333333",
  };
  const folder = {
    path: "/synthetic/safe",
    files: [...files],
    identity: { ...identity },
  };

  for (const invalid of [
    "/docs",
    "../secret",
    "docs/../secret",
    "docs\\a",
    "docs//a",
    ".",
    "docs/./a",
    "docs\0a",
  ]) {
    assert.throws(
      () => listSkillReferenceDirectory(folder, invalid),
      /Invalid directory path/,
    );
  }

  assert.deepEqual(folder.files, files);
  assert.deepEqual(folder.identity, identity);
});

test("deduplicates repeated inventory entries and does not mutate caller data", () => {
  const files = ["refs/b.md", "refs/a.md", "refs/a.md", "SKILL.md"];
  const folder = {
    path: "/synthetic/dedup",
    files,
    identity: {
      repository: "example-org/sample-skills",
      folder: "skills/dedup",
      commit: "4444444444444444444444444444444444444444",
    },
  };

  const listing = listSkillReferenceDirectory(folder, "refs");
  assert.deepEqual(
    listing.files.map((entry) => entry.path),
    ["refs/a.md", "refs/b.md"],
  );
  assert.equal(listing.counts.totalFiles, 2);
  assert.equal(listing.counts.inventoryFiles, 3);
  assert.deepEqual(folder.files, [
    "refs/b.md",
    "refs/a.md",
    "refs/a.md",
    "SKILL.md",
  ]);
  assert.ok(Object.isFrozen(listing));
  assert.ok(Object.isFrozen(listing.revision));
  assert.ok(Object.isFrozen(listing.files));
  assert.ok(Object.isFrozen(listing.folders));
});
