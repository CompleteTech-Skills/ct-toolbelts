import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { mergeListings } from "../packages/core/src/merge-listings.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/dotted-skills";
const CANONICAL_REPO = "github.com/example-org/dotted-skills";
const NAME = "same-skill";
const ROOT = ".";
const NESTED = "skills.v2/same-skill";
const COMMIT_ONE = "1";
const COMMIT_TWO = "2";

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function createCommit(revision, filesByFolder, parent) {
  const trees = {};
  const makeTree = (entries) => {
    const body = Buffer.concat(
      [...entries]
        .sort((a, b) => {
          const left = `${a.name}${a.mode === "40000" ? "/" : ""}`;
          const right = `${b.name}${b.mode === "40000" ? "/" : ""}`;
          return left < right ? -1 : left > right ? 1 : 0;
        })
        .flatMap(({ mode, name, id }) => [
          Buffer.from(`${mode} ${name}\0`),
          Buffer.from(id, "hex"),
        ]),
    );
    const id = objectId("tree", body);
    trees[id] = body.toString("base64");
    return id;
  };

  const root = new Map();
  const addFile = (folder, bytes) => {
    let directory = root;
    const segments = folder === "." ? [] : folder.split("/");
    for (const segment of segments) {
      if (!directory.has(segment)) directory.set(segment, new Map());
      directory = directory.get(segment);
    }
    directory.set("SKILL.md", {
      mode: "100644",
      id: objectId("blob", bytes),
    });
  };
  for (const [folder, bytes] of Object.entries(filesByFolder))
    addFile(folder, bytes);
  const encode = (directory) =>
    makeTree(
      [...directory].map(([name, value]) =>
        value instanceof Map
          ? { mode: "40000", name, id: encode(value) }
          : { mode: value.mode, name, id: value.id },
      ),
    );
  const rootTree = encode(root);
  const author = `Fixture <fixture@example.invalid> ${1700000000 + revision} +0000`;
  const commitBytes = Buffer.from(
    `tree ${rootTree}\n${parent ? `parent ${parent}\n` : ""}author ${author}\ncommitter ${author}\n\nsynthetic revision ${revision}\n`,
  );
  return {
    commit: objectId("commit", commitBytes),
    commitBytes,
    trees,
  };
}

function makeFixture() {
  const versions = [
    {
      root: Buffer.from("root skill at first commit\n"),
      nested: Buffer.from("nested skill at first commit\n"),
    },
    {
      root: Buffer.from("root skill at second commit\n"),
      nested: Buffer.from("nested skill at second commit\n"),
    },
  ];
  const first = createCommit(1, {
    [ROOT]: versions[0].root,
    [NESTED]: versions[0].nested,
  });
  const second = createCommit(
    2,
    { [ROOT]: versions[1].root, [NESTED]: versions[1].nested },
    first.commit,
  );
  const snapshots = new Map();
  for (const [revision, commit] of [first, second].entries()) {
    const value = [first, second][revision];
    const content = versions[revision];
    for (const [folder, bytes] of [
      [ROOT, content.root],
      [NESTED, content.nested],
    ]) {
      snapshots.set(`${folder}@${value.commit}`, {
        repository: CANONICAL_REPO,
        folder,
        commit: value.commit,
        complete: true,
        git: {
          commit: value.commitBytes.toString("base64"),
          trees: value.trees,
        },
        entries: [
          {
            path: "SKILL.md",
            kind: "file",
            executable: false,
            bytes,
          },
          ...(folder === ROOT
            ? [
                {
                  path: `${NESTED}/SKILL.md`,
                  kind: "file",
                  executable: false,
                  bytes: content.nested,
                },
              ]
            : []),
        ],
      });
    }
  }
  return { commits: [first.commit, second.commit], snapshots };
}

function listing(source, path) {
  return {
    source,
    name: NAME,
    listingUrl: `https://${source}.example.invalid/${path ?? "unknown"}`,
    repo: REPO,
    ...(path === undefined ? {} : { path }),
  };
}

function beltText(path, commit) {
  return JSON.stringify({
    format_version: 1,
    name: "source-ambiguity-path-check",
    version: "1.0.0",
    items: [{ kind: "skill", name: NAME, repo: REPO, path, commit }],
  });
}

test("source ambiguity never substitutes the root for an unresolved skill path", async (t) => {
  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "path-identity-source-ambiguity-")),
  );
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cacheRoot = join(temp, "cache");
  const fixture = makeFixture();
  const rootListing = listing("root-source", ROOT);
  const nestedListing = listing("nested-source", NESTED);
  const pathlessListing = listing("pathless-source");

  const ambiguous = mergeListings([
    pathlessListing,
    rootListing,
    nestedListing,
  ]);
  assert.equal(ambiguous.length, 3);
  const ambiguousGroup = ambiguous.find((group) =>
    group.listings.some((item) => item.source === "pathless-source"),
  );
  assert.ok(ambiguousGroup);
  assert.deepEqual(ambiguousGroup.origin, { repo: CANONICAL_REPO });
  const resolved = ambiguous.filter(
    (group) => typeof group.origin?.path === "string",
  );
  assert.deepEqual(
    resolved.map((group) => group.origin.path).sort(),
    [ROOT, NESTED].sort(),
  );
  assert.equal(
    resolved.some((group) => group.listings.includes(pathlessListing)),
    false,
    "ambiguous pathless evidence must not be assigned to the root candidate",
  );

  const afterWithdrawal = mergeListings([pathlessListing, rootListing]);
  assert.equal(afterWithdrawal.length, 1);
  assert.deepEqual(afterWithdrawal[0].origin, {
    repo: CANONICAL_REPO,
    path: ROOT,
  });
  assert.equal(afterWithdrawal[0].listings.includes(pathlessListing), true);

  const restored = mergeListings([nestedListing, pathlessListing, rootListing]);
  assert.deepEqual(
    restored,
    ambiguous,
    "restoring the candidate is order stable",
  );
  assert.equal(
    restored.find((group) => group.listings.includes(pathlessListing)).origin
      .path,
    undefined,
  );

  const resolvedPaths = resolved.map((group) => group.origin.path).sort();
  const expectedBytes = new Map([
    [
      ROOT,
      [
        Buffer.from("root skill at first commit\n"),
        Buffer.from("root skill at second commit\n"),
      ],
    ],
    [
      NESTED,
      [
        Buffer.from("nested skill at first commit\n"),
        Buffer.from("nested skill at second commit\n"),
      ],
    ],
  ]);
  for (const [commitIndex, commit] of fixture.commits.entries()) {
    for (const path of resolvedPaths) {
      const parsed = readBelt(beltText(path, commit), "portable");
      assert.equal(parsed.ok, true, `belt reader accepts exact path ${path}`);
      const cached = await cacheSkillFolder({
        repository: CANONICAL_REPO,
        folder: parsed.belt.items[0].path,
        commit: parsed.belt.items[0].commit,
        cacheRoot,
        readSnapshot: async (identity) => {
          assert.equal(identity.folder, path);
          assert.equal(identity.commit, commit);
          const snapshot = fixture.snapshots.get(
            `${identity.folder}@${identity.commit}`,
          );
          assert.ok(
            snapshot,
            "fixture lookup must use exact folder and commit",
          );
          return snapshot;
        },
      });
      assert.equal(cached.identity.folder, path);
      assert.equal(cached.identity.commit, commit);
      assert.deepEqual(
        await readFile(join(cached.path, "SKILL.md")),
        expectedBytes.get(path)[commitIndex],
      );

      const reopened = await cacheSkillFolder({
        repository: CANONICAL_REPO,
        folder: path,
        commit,
        cacheRoot,
        readSnapshot: async () => {
          throw new Error("exact cached folder should reopen offline");
        },
      });
      assert.deepEqual(
        await readFile(join(reopened.path, "SKILL.md")),
        expectedBytes.get(path)[commitIndex],
      );
    }
  }
});
