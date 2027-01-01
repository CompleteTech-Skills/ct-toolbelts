import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { collectAlternateNameProvenance } from "../packages/core/src/merge-alternate-name-provenance.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import {
  cacheSkillFolder,
  canonicalRepository,
} from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/punctuated-skills";
const CANONICAL_REPO = canonicalRepository(REPO);

const FOLDER_A = "skills/team.alpha/check";
const FOLDER_B = "skills/team-alpha/check";

const BYTES_A = Buffer.from(
  "---\nname: check-alpha\n---\n\nDistinct bytes for team.alpha/check.\n",
  "utf8",
);
const BYTES_B = Buffer.from(
  "---\nname: check-beta\n---\n\nDistinct bytes for team-alpha/check.\n",
  "utf8",
);

const INVALID_FOLDER_SPELLINGS = [
  "./",
  "skills//team.alpha/check",
  "skills/./team.alpha/check",
  "skills/../team.alpha/check",
  "skills/team.alpha/check/",
  "./skills/team.alpha/check",
  "/skills/team.alpha/check",
  "skills\\team.alpha\\check",
  "",
];

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function buildSnapshot(folder, bytes, message) {
  const blobId = objectId("blob", bytes);
  const leafTree = Buffer.concat([
    Buffer.from("100644 SKILL.md\0"),
    Buffer.from(blobId, "hex"),
  ]);
  const trees = {};
  let treeId = objectId("tree", leafTree);
  trees[treeId] = leafTree.toString("base64");

  for (const segment of folder.split("/").reverse()) {
    const parentBody = Buffer.concat([
      Buffer.from(`40000 ${segment}\0`),
      Buffer.from(treeId, "hex"),
    ]);
    treeId = objectId("tree", parentBody);
    trees[treeId] = parentBody.toString("base64");
  }

  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${treeId}\nauthor ${author}\ncommitter ${author}\n\n${message}\n`,
  );
  const commit = objectId("commit", commitBytes);

  return {
    repository: CANONICAL_REPO,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: [
      {
        path: "SKILL.md",
        kind: "file",
        executable: false,
        bytes: Buffer.from(bytes),
      },
    ],
  };
}

function buildBeltYaml(beltName, items) {
  return [
    "format_version: 1",
    `name: ${beltName}`,
    'version: "1.0.0"',
    "license: CC-BY-4.0",
    "items:",
    ...items.flatMap(({ name, repo, path, commit, foundOn }) => [
      "  - kind: skill",
      `    name: ${name}`,
      `    repo: ${repo}`,
      `    path: ${JSON.stringify(path)}`,
      `    commit: ${commit}`,
      ...(foundOn
        ? ["    found_on:", ...foundOn.map((source) => `      - ${source}`)]
        : []),
    ]),
    "",
  ].join("\n");
}

function assertDeepFrozen(value, seen = new Set()) {
  if (value === null || typeof value !== "object" || seen.has(value)) return;
  seen.add(value);
  assert.equal(Object.isFrozen(value), true);
  for (const child of Object.values(value)) {
    assertDeepFrozen(child, seen);
  }
}

test("canonical folder path survives alternate-name provenance, belt parsing, and exact cache reads", async (t) => {
  const tempDir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-alternate-name-folder-")),
  );
  t.after(() => rm(tempDir, { recursive: true, force: true }));

  const snapshotA = buildSnapshot(FOLDER_A, BYTES_A, "team.alpha fixture");
  const snapshotB = buildSnapshot(FOLDER_B, BYTES_B, "team-alpha fixture");
  const snapshotsByKey = new Map([
    [JSON.stringify([CANONICAL_REPO, FOLDER_A, snapshotA.commit]), snapshotA],
    [JSON.stringify([CANONICAL_REPO, FOLDER_B, snapshotB.commit]), snapshotB],
  ]);

  const merged = mergeListings([
    {
      source: "alpha",
      name: "check-alpha",
      listingUrl: "https://alpha.example/check-alpha",
      repo: REPO,
      path: FOLDER_A,
    },
    {
      source: "beta",
      name: "check-beta",
      listingUrl: "https://beta.example/check-beta",
      repo: REPO,
      path: FOLDER_B,
    },
    {
      source: "gamma",
      name: "alternate-check",
      listingUrl: "https://gamma.example/alternate-check",
      repo: REPO.toUpperCase(),
      path: FOLDER_A,
    },
  ]);

  assert.equal(merged.length, 2);

  const provenance = collectAlternateNameProvenance(merged);
  assertDeepFrozen(provenance);
  assert.equal(provenance.length, 2);

  const provA = provenance.find((entry) => entry.origin?.path === FOLDER_A);
  const provB = provenance.find((entry) => entry.origin?.path === FOLDER_B);
  assert.ok(provA);
  assert.ok(provB);

  assert.deepEqual(provA.origin, { repo: REPO, path: FOLDER_A });
  assert.deepEqual(provA.foundOn, ["alpha", "gamma"]);
  assert.deepEqual(provA.names, [
    {
      name: "alternate-check",
      isCanonical: false,
      sources: ["gamma"],
      listingCount: 1,
      listingUrls: ["https://gamma.example/alternate-check"],
    },
    {
      name: "check-alpha",
      isCanonical: true,
      sources: ["alpha"],
      listingCount: 1,
      listingUrls: ["https://alpha.example/check-alpha"],
    },
  ]);

  assert.deepEqual(provB.origin, { repo: REPO, path: FOLDER_B });
  assert.deepEqual(provB.foundOn, ["beta"]);
  assert.deepEqual(provB.names, [
    {
      name: "check-beta",
      isCanonical: true,
      sources: ["beta"],
      listingCount: 1,
      listingUrls: ["https://beta.example/check-beta"],
    },
  ]);

  const commitsByFolder = new Map([
    [FOLDER_A, snapshotA.commit],
    [FOLDER_B, snapshotB.commit],
  ]);
  const expectedBytesByFolder = new Map([
    [FOLDER_A, BYTES_A],
    [FOLDER_B, BYTES_B],
  ]);

  const cacheRoot = join(tempDir, "cache");
  async function readAndCacheBelt(beltName, chosenNameForA) {
    const beltText = buildBeltYaml(beltName, [
      {
        name: chosenNameForA,
        repo: provA.origin.repo,
        path: provA.origin.path,
        commit: commitsByFolder.get(provA.origin.path),
        foundOn: provA.foundOn,
      },
      {
        name: provB.name,
        repo: provB.origin.repo,
        path: provB.origin.path,
        commit: commitsByFolder.get(provB.origin.path),
        foundOn: provB.foundOn,
      },
    ]);

    const parsed = readBelt(beltText, "portable");
    assert.equal(
      parsed.ok,
      true,
      JSON.stringify(parsed.ok ? [] : parsed.problems),
    );
    if (!parsed.ok) return new Map();

    assert.deepEqual(
      parsed.belt.items.map((item) => item.path),
      [FOLDER_A, FOLDER_B],
    );
    assert.deepEqual(
      parsed.belt.items.map((item) => item.name),
      [chosenNameForA, "check-beta"],
    );

    const bytesByFolder = new Map();
    for (const item of parsed.belt.items) {
      assert.equal(item.kind, "skill");
      if (item.kind !== "skill") continue;
      const cached = await cacheSkillFolder({
        repository: item.repo,
        folder: item.path,
        commit: item.commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          const snapshot = snapshotsByKey.get(
            JSON.stringify([
              identity.repository,
              identity.folder,
              identity.commit,
            ]),
          );
          assert.ok(snapshot, `missing snapshot for ${identity.folder}`);
          return snapshot;
        },
      });
      assert.deepEqual(cached.identity, {
        repository: CANONICAL_REPO,
        folder: item.path,
        commit: item.commit,
      });
      const content = await readFile(join(cached.path, "SKILL.md"));
      assert.deepEqual(content, expectedBytesByFolder.get(item.path));
      bytesByFolder.set(item.path, content);
    }
    return bytesByFolder;
  }

  const alternateNameA = provA.names.find((entry) => !entry.isCanonical)?.name;
  assert.equal(alternateNameA, "alternate-check");

  const withCanonicalName = await readAndCacheBelt(
    "alternate-name-canonical",
    provA.name,
  );
  const withAlternateName = await readAndCacheBelt(
    "alternate-name-secondary",
    alternateNameA,
  );

  assert.deepEqual(withCanonicalName.get(FOLDER_A), BYTES_A);
  assert.deepEqual(withCanonicalName.get(FOLDER_B), BYTES_B);
  assert.deepEqual(withAlternateName.get(FOLDER_A), BYTES_A);
  assert.deepEqual(withAlternateName.get(FOLDER_B), BYTES_B);
  assert.notDeepEqual(
    withAlternateName.get(FOLDER_A),
    withAlternateName.get(FOLDER_B),
  );
});

test("rejects invalid folder spellings at the belt boundary and before cache access", async (t) => {
  const tempDir = await realpath(
    await mkdtemp(join(tmpdir(), "ct-alternate-name-invalid-")),
  );
  t.after(() => rm(tempDir, { recursive: true, force: true }));

  const commit = "a".repeat(40);

  for (const invalidPath of INVALID_FOLDER_SPELLINGS) {
    const label = invalidPath === "" ? "<empty>" : invalidPath;
    await t.test(`invalid path: ${label}`, async () => {
      const beltText = buildBeltYaml("invalid-folder-belt", [
        {
          name: "check-alpha",
          repo: REPO,
          path: invalidPath,
          commit,
        },
      ]);

      const parsed = readBelt(beltText, "portable");
      assert.equal(parsed.ok, false);
      if (!parsed.ok) {
        assert.ok(
          parsed.problems.some((problem) => problem.field === "items[0].path"),
          `expected items[0].path problem for ${label}`,
        );
      }

      let snapshotCalls = 0;
      let writeCalls = 0;
      await assert.rejects(
        cacheSkillFolder({
          repository: REPO,
          folder: invalidPath,
          commit,
          cacheRoot: tempDir,
          readSnapshot: async () => {
            snapshotCalls += 1;
            throw new Error("readSnapshot must not be called");
          },
          writeFile: async () => {
            writeCalls += 1;
            throw new Error("writeFile must not be called");
          },
        }),
        /Invalid folder identity/,
      );

      assert.equal(snapshotCalls, 0);
      assert.equal(writeCalls, 0);
      assert.deepEqual(await readdir(tempDir), []);
    });
  }
});
