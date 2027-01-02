import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { mergeOriginToBeltDiscovery } from "../packages/core/src/merge-origin-to-belt-discovery.ts";
import { reconcileMergedListingSelection } from "../packages/core/src/merge-selection-continuity.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/merged-site-evidence";
const MIXED_REPO = "GitHub.com/Example-Org/Merged-Site-Evidence";
const REPOSITORY = REPO.slice("github.com/".length);

const ROOT_AND_NESTED_CASES = [
  {
    label: "repository root",
    path: ".",
    primaryName: "root-alpha",
    secondaryName: "root-beta",
    bytes: Buffer.from("root SKILL.md fixture bytes\r\n", "utf8"),
  },
  {
    label: "dotted hidden segment",
    path: ".agents/skills/.hidden",
    primaryName: "hidden-a",
    secondaryName: "hidden-b",
    bytes: Buffer.from("dotted hidden segment bytes\n", "utf8"),
  },
  {
    label: "internal double dot segment",
    path: "skills/v1..0/check",
    primaryName: "double-dot-a",
    secondaryName: "double-dot-b",
    bytes: Buffer.from("internal double dot segment bytes\n", "utf8"),
  },
  {
    label: "nested folder with shared leaf",
    path: "packs/alpha/review",
    primaryName: "alpha-review",
    secondaryName: "review-from-alpha",
    bytes: Buffer.from("packs alpha review leaf bytes\n", "utf8"),
  },
  {
    label: "sibling nested folder with same leaf",
    path: "packs/beta/review",
    primaryName: "beta-review",
    secondaryName: "review-from-beta",
    bytes: Buffer.from("packs beta review leaf bytes\n", "utf8"),
  },
];

// Kept in a separate commit fixture so caching "." never hits portable
// case-collision rejection between sibling folders on case-insensitive hosts.
const CASE_SIBLING_CASES = [
  {
    label: "case-distinct sibling lower",
    path: "skills/case/tool",
    primaryName: "case-lower-a",
    secondaryName: "case-lower-b",
    bytes: Buffer.from("lowercase sibling tool bytes\n", "utf8"),
  },
  {
    label: "case-distinct sibling upper",
    path: "skills/Case/tool",
    primaryName: "case-upper-a",
    secondaryName: "case-upper-b",
    bytes: Buffer.from("capitalized sibling tool bytes\n", "utf8"),
  },
];

const INVALID_BOUNDARY_CASES = [
  { label: "empty path", path: "" },
  { label: "empty repeated separator", path: "skills//tool" },
  { label: "trailing slash", path: "skills/tool/" },
  { label: "root trailing slash", path: "./" },
  { label: "repeated trailing slash", path: "skills/tool//" },
  { label: "leading empty segment", path: "/skills/tool" },
];

function gitObject(type, body) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${body.length}\0`))
    .update(body)
    .digest("hex");
}

function buildRepositoryFixture(cases, message = "fixture commit") {
  const trees = {};
  const saveTree = (entries) => {
    const sorted = [...entries].sort(([aMode, aName], [bMode, bName]) => {
      const aKey = aMode === "40000" ? `${aName}/` : aName;
      const bKey = bMode === "40000" ? `${bName}/` : bName;
      return aKey < bKey ? -1 : aKey > bKey ? 1 : 0;
    });
    const body = Buffer.concat(
      sorted.flatMap(([mode, name, id]) => [
        Buffer.from(`${mode} ${name}\0`),
        Buffer.from(id, "hex"),
      ]),
    );
    const id = gitObject("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const rootNode = { files: new Map(), dirs: new Map() };
  for (const entry of cases) {
    let node = rootNode;
    if (entry.path !== ".") {
      for (const segment of entry.path.split("/")) {
        let child = node.dirs.get(segment);
        if (!child) {
          child = { files: new Map(), dirs: new Map() };
          node.dirs.set(segment, child);
        }
        node = child;
      }
    }
    node.files.set("SKILL.md", entry.bytes);
  }

  const writeTree = (node) => {
    const items = [];
    for (const [name, bytes] of node.files) {
      items.push(["100644", name, gitObject("blob", bytes)]);
    }
    for (const [name, child] of node.dirs) {
      items.push(["40000", name, writeTree(child)]);
    }
    return saveTree(items);
  };

  const rootTree = writeTree(rootNode);
  const commitBody = Buffer.from(
    `tree ${rootTree}\nauthor Fixture <fixture@example.invalid> 1700000000 +0000\ncommitter Fixture <fixture@example.invalid> 1700000000 +0000\n\n${message}\n`,
  );
  const commit = gitObject("commit", commitBody);
  const git = { commit: commitBody.toString("base64"), trees };

  const collectEntries = (node, prefix = "") => {
    const entries = [];
    for (const [name, bytes] of node.files) {
      entries.push({
        path: `${prefix}${name}`,
        kind: "file",
        executable: false,
        bytes,
      });
    }
    for (const [name, child] of node.dirs) {
      entries.push(...collectEntries(child, `${prefix}${name}/`));
    }
    return entries;
  };

  const snapshotFor = (identity) => {
    let node = rootNode;
    if (identity.folder !== ".") {
      for (const segment of identity.folder.split("/")) {
        node = node.dirs.get(segment);
        assert.ok(node, `Missing fixture folder ${identity.folder}`);
      }
    }
    return {
      ...identity,
      complete: true,
      git,
      entries: collectEntries(node),
    };
  };

  return { commit, snapshotFor };
}

function makeListingsForCase(entry, index) {
  return [
    {
      source: "site-a",
      name: entry.primaryName,
      listingUrl: `https://site-a.example/listings/${index}`,
      repo: REPO,
      path: entry.path,
    },
    {
      source: "site-b",
      name: entry.secondaryName,
      listingUrl: `https://site-b.example/catalog/${index}`,
      repo: MIXED_REPO,
      path: entry.path,
    },
  ];
}

function makeBeltJson(name, items) {
  return JSON.stringify({
    format_version: 1,
    name,
    version: "1.0.0",
    items,
  });
}

test("merged site evidence preserves exact folder through continuity, belt reader, and byte-for-byte offline cache reuse", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-merged-site-evidence-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");

  const rootFixture = buildRepositoryFixture(
    ROOT_AND_NESTED_CASES,
    "root dotted and shared-leaf fixture",
  );
  const caseFixture = buildRepositoryFixture(
    CASE_SIBLING_CASES,
    "case-distinct sibling fixture",
  );

  const cohorts = [
    {
      label: "root, dotted, and nested same-leaf",
      cases: ROOT_AND_NESTED_CASES,
      fixture: rootFixture,
    },
    {
      label: "case-distinct siblings",
      cases: CASE_SIBLING_CASES,
      fixture: caseFixture,
    },
  ];

  for (const cohort of cohorts) {
    await t.test(cohort.label, async (st) => {
      const forwardListings = cohort.cases.flatMap((entry, index) =>
        makeListingsForCase(entry, index),
      );
      const reversedListings = [...forwardListings].reverse();
      const earlierMerged = mergeListings(forwardListings);
      const currentMerged = mergeListings(reversedListings);

      assert.equal(earlierMerged.length, cohort.cases.length);
      assert.equal(currentMerged.length, cohort.cases.length);

      const expectedByPath = new Map(
        cohort.cases.map((entry) => [entry.path, entry]),
      );
      const seenIdentities = [];
      const convertedItems = [];

      for (const priorGroup of earlierMerged) {
        const continuity = reconcileMergedListingSelection(
          priorGroup,
          currentMerged,
        );
        assert.equal(continuity.status, "resolved", JSON.stringify(continuity));
        assert.equal(continuity.group.origin?.path, priorGroup.origin?.path);
        assert.deepEqual(continuity.group.foundOn, ["site-a", "site-b"]);

        const converted = mergeOriginToBeltDiscovery(
          continuity.group,
          cohort.fixture.commit,
        );
        assert.equal(converted.status, "converted", JSON.stringify(converted));
        assert.equal(converted.item.repo, REPO);
        assert.equal(converted.item.path, priorGroup.origin?.path);
        assert.equal(converted.item.commit, cohort.fixture.commit);
        assert.deepEqual(converted.item.found_on, ["site-a", "site-b"]);
        convertedItems.push(converted.item);
      }

      const belt = readBelt(
        makeBeltJson(`cohort-${cohort.cases.length}`, convertedItems),
        "portable",
      );
      assert.equal(belt.ok, true, JSON.stringify(belt));
      assert.deepEqual(belt.belt.items, convertedItems);

      const cachePaths = new Set();
      for (const item of belt.belt.items) {
        const identity = {
          repository: item.repo.slice("github.com/".length),
          folder: item.path,
          commit: item.commit,
        };
        const cached = await cacheSkillFolder({
          ...identity,
          cacheRoot,
          readSnapshot: async (requested) => {
            seenIdentities.push(requested);
            assert.deepEqual(requested, identity);
            return cohort.fixture.snapshotFor(requested);
          },
        });
        assert.ok(
          !cachePaths.has(cached.path),
          `Folder ${item.path} collided at ${cached.path}`,
        );
        cachePaths.add(cached.path);
        const storedBytes = await readFile(join(cached.path, "SKILL.md"));
        assert.deepEqual(storedBytes, expectedByPath.get(item.path).bytes);
      }

      assert.deepEqual(
        seenIdentities.map((id) => id.folder),
        belt.belt.items.map((item) => item.path),
      );
      assert.ok(seenIdentities.every((id) => id.repository === REPOSITORY));
      assert.ok(
        seenIdentities.every((id) => id.commit === cohort.fixture.commit),
      );

      // Reversing site order must resolve to the exact same cache entries
      // and reuse identical bytes with zero fixture reads.
      const reversedEarlier = mergeListings(reversedListings);
      const reversedCurrent = mergeListings(forwardListings);
      await st.test(
        "offline byte-for-byte reuse after reversing site order",
        async () => {
          for (const priorGroup of reversedEarlier) {
            const continuity = reconcileMergedListingSelection(
              priorGroup,
              reversedCurrent,
            );
            assert.equal(continuity.status, "resolved");
            const converted = mergeOriginToBeltDiscovery(
              continuity.group,
              cohort.fixture.commit,
            );
            assert.equal(converted.status, "converted");

            const reused = await cacheSkillFolder({
              repository: converted.item.repo.slice("github.com/".length),
              folder: converted.item.path,
              commit: converted.item.commit,
              cacheRoot,
              readSnapshot: async () => {
                throw new Error(
                  `offline reuse must not read ${converted.item.path}`,
                );
              },
            });
            assert.equal(reused.identity.repository, REPOSITORY);
            assert.equal(reused.identity.folder, converted.item.path);
            assert.equal(reused.identity.commit, cohort.fixture.commit);
            const reusedBytes = await readFile(join(reused.path, "SKILL.md"));
            assert.deepEqual(
              reusedBytes,
              expectedByPath.get(converted.item.path).bytes,
            );
          }
        },
      );
    });
  }
});

test("reused listing URL for a different folder stays unresolved and causes zero reads", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-reused-url-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const commit = "b".repeat(40);
  let reads = 0;

  const readSnapshot = async () => {
    reads += 1;
    throw new Error("unresolved selection must never trigger a fixture read");
  };

  const runIfResolved = async (continuity) => {
    if (continuity.status !== "resolved") return;
    const converted = mergeOriginToBeltDiscovery(continuity.group, commit);
    if (converted.status !== "converted") return;
    await cacheSkillFolder({
      repository: converted.item.repo.slice("github.com/".length),
      folder: converted.item.path,
      commit: converted.item.commit,
      cacheRoot,
      readSnapshot,
    });
  };

  await t.test(
    "single site reuses listing URL for a different folder",
    async () => {
      const earlier = mergeListings([
        {
          source: "site-a",
          name: "alpha",
          listingUrl: "https://site-a.example/item/reused",
          repo: REPO,
          path: "packs/alpha/review",
        },
      ]);
      const current = mergeListings([
        {
          source: "site-a",
          name: "alpha",
          listingUrl: "https://site-a.example/item/reused",
          repo: REPO,
          path: "packs/beta/review",
        },
      ]);
      const continuity = reconcileMergedListingSelection(earlier[0], current);
      assert.equal(continuity.status, "unresolved");
      assert.equal(continuity.reason, "conflicting-origin");
      assert.equal(continuity.candidates.length, 1);
      await runIfResolved(continuity);
      assert.equal(reads, 0);
    },
  );

  await t.test(
    "one of two sites reuses listing URL for another folder",
    async () => {
      const earlier = mergeListings([
        {
          source: "site-a",
          name: "alpha-name",
          listingUrl: "https://site-a.example/item/shared",
          repo: REPO,
          path: "skills/case/tool",
        },
        {
          source: "site-b",
          name: "beta-name",
          listingUrl: "https://site-b.example/item/shared",
          repo: MIXED_REPO,
          path: "skills/case/tool",
        },
      ]);
      const current = mergeListings([
        {
          source: "site-a",
          name: "alpha-name",
          listingUrl: "https://site-a.example/item/shared",
          repo: REPO,
          path: "skills/Case/tool",
        },
        {
          source: "site-b",
          name: "beta-name",
          listingUrl: "https://site-b.example/item/shared",
          repo: MIXED_REPO,
          path: "skills/case/tool",
        },
      ]);
      assert.equal(earlier.length, 1);
      assert.equal(current.length, 2);
      const continuity = reconcileMergedListingSelection(earlier[0], current);
      assert.equal(continuity.status, "unresolved");
      assert.equal(continuity.reason, "multiple-current-groups");
      assert.equal(continuity.candidates.length, 2);
      await runIfResolved(continuity);
      assert.equal(reads, 0);
    },
  );

  await t.test(
    "site reuses listing URL from root folder for a nested folder",
    async () => {
      const earlier = mergeListings([
        {
          source: "site-a",
          name: "root-item",
          listingUrl: "https://site-a.example/item/root",
          repo: REPO,
          path: ".",
        },
      ]);
      const current = mergeListings([
        {
          source: "site-a",
          name: "root-item",
          listingUrl: "https://site-a.example/item/root",
          repo: REPO,
          path: ".agents/skills/.hidden",
        },
      ]);
      const continuity = reconcileMergedListingSelection(earlier[0], current);
      assert.equal(continuity.status, "unresolved");
      assert.equal(continuity.reason, "conflicting-origin");
      await runIfResolved(continuity);
      assert.equal(reads, 0);
    },
  );

  assert.equal(reads, 0);
  await assert.rejects(() => readdir(cacheRoot), { code: "ENOENT" });
});

test("unresolved listing paths stay distinct from explicit root evidence", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-root-vs-unresolved-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const rootFixture = buildRepositoryFixture([ROOT_AND_NESTED_CASES[0]]);

  const explicitRoot = mergeListings([
    {
      source: "site-a",
      name: "root-one",
      listingUrl: "https://site-a.example/root",
      repo: REPO,
      path: ".",
    },
    {
      source: "site-b",
      name: "root-two",
      listingUrl: "https://site-b.example/root",
      repo: MIXED_REPO,
      path: ".",
    },
  ]);
  const missingPath = mergeListings([
    {
      source: "site-a",
      name: "no-path-one",
      listingUrl: "https://site-a.example/no-path",
      repo: REPO,
    },
  ]);
  const unresolvedBranchRef = mergeListings([
    {
      source: "site-a",
      name: "branch-only",
      listingUrl: "https://site-a.example/branch",
      repo: REPO,
      refAndPath: "main/skills/unknown",
    },
  ]);

  assert.equal(explicitRoot[0].origin?.path, ".");
  assert.equal(missingPath[0].origin?.path, undefined);
  assert.equal(unresolvedBranchRef[0].origin?.path, undefined);

  const rootDiscovery = mergeOriginToBeltDiscovery(
    explicitRoot[0],
    rootFixture.commit,
  );
  assert.equal(rootDiscovery.status, "converted");
  assert.equal(rootDiscovery.item.path, ".");

  assert.deepEqual(
    mergeOriginToBeltDiscovery(missingPath[0], rootFixture.commit),
    {
      status: "unresolved",
      reason: "no-explicit-folder",
      foundOn: ["site-a"],
    },
  );
  assert.deepEqual(
    mergeOriginToBeltDiscovery(unresolvedBranchRef[0], rootFixture.commit),
    {
      status: "unresolved",
      reason: "unresolved-branch-path",
      foundOn: ["site-a"],
    },
  );

  let reads = 0;
  const cachedRoot = await cacheSkillFolder({
    repository: REPOSITORY,
    folder: rootDiscovery.item.path,
    commit: rootDiscovery.item.commit,
    cacheRoot,
    readSnapshot: async (requested) => {
      reads += 1;
      assert.equal(requested.folder, ".");
      return rootFixture.snapshotFor(requested);
    },
  });
  assert.equal(reads, 1);
  assert.deepEqual(
    await readFile(join(cachedRoot.path, "SKILL.md")),
    ROOT_AND_NESTED_CASES[0].bytes,
  );
});

test("empty, repeated, and trailing segments are rejected separately at belt and cache boundaries", async (t) => {
  const temporary = await realpath(
    await mkdtemp(join(tmpdir(), "folder-invalid-boundaries-")),
  );
  t.after(() => rm(temporary, { recursive: true, force: true }));
  const cacheRoot = join(temporary, "cache");
  const commit = "c".repeat(40);

  for (const entry of INVALID_BOUNDARY_CASES) {
    await t.test(entry.label, async () => {
      const beltResult = readBelt(
        makeBeltJson("invalid-path", [
          {
            kind: "skill",
            name: "bad-skill",
            repo: REPO,
            path: entry.path,
            commit,
          },
        ]),
        "portable",
      );
      assert.equal(
        beltResult.ok,
        false,
        `belt reader must reject ${JSON.stringify(entry.path)}`,
      );
      assert.ok(
        beltResult.problems.some((problem) => problem.field.endsWith(".path")),
        JSON.stringify(beltResult.problems),
      );

      let reads = 0;
      await assert.rejects(
        () =>
          cacheSkillFolder({
            repository: REPOSITORY,
            folder: entry.path,
            commit,
            cacheRoot,
            readSnapshot: async () => {
              reads += 1;
              throw new Error("cache must reject invalid path before reading");
            },
          }),
        /Invalid folder identity/,
      );
      assert.equal(reads, 0);
    });
  }

  await assert.rejects(() => readdir(cacheRoot), { code: "ENOENT" });
});
