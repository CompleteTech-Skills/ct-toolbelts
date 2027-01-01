import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";
import { chooseItems } from "../packages/core/src/unavailable-items.ts";
import { reviewRecipientAvailability } from "../packages/picker/src/recipient-choice-screen.ts";

const ITEMS = [
  {
    repo: "github.com/example-org/root-skills",
    name: "root-skill",
    path: ".",
    label: "root instructions",
  },
  {
    repo: "github.com/example-org/lower-skills",
    name: "review-skill",
    path: "skills/review",
    label: "lowercase review instructions",
  },
  {
    repo: "github.com/example-org/dotted-skills",
    name: "dotted-skill",
    path: "skills/review.v2/tools.audit",
    label: "dotted nested instructions",
  },
  {
    repo: "github.com/example-org/upper-skills",
    name: "case-skill",
    path: "skills/Review",
    label: "uppercase review instructions",
  },
];

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function snapshotFor(item) {
  const contents = Buffer.from(`${item.label}\n`);
  const blob = objectId("blob", contents);
  let tree = objectId(
    "tree",
    Buffer.concat([Buffer.from("100644 SKILL.md\0"), Buffer.from(blob, "hex")]),
  );
  const trees = {};
  const fileTree = Buffer.concat([
    Buffer.from("100644 SKILL.md\0"),
    Buffer.from(blob, "hex"),
  ]);
  trees[tree] = fileTree.toString("base64");
  if (item.path !== ".") {
    for (const segment of item.path.split("/").reverse()) {
      const body = Buffer.concat([
        Buffer.from(`40000 ${segment}\0`),
        Buffer.from(tree, "hex"),
      ]);
      tree = objectId("tree", body);
      trees[tree] = body.toString("base64");
    }
  }
  const author = "Fixture <fixture@example.invalid> 1700000000 +0000";
  const commitBytes = Buffer.from(
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\n${item.label}\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    repository: item.repo.slice("github.com/".length),
    folder: item.path,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: [
      { path: "SKILL.md", kind: "file", executable: false, bytes: contents },
    ],
  };
}

const SNAPSHOTS = ITEMS.map(snapshotFor);

function beltText(paths = ITEMS.map(({ path }) => path)) {
  return [
    "format_version: 1",
    "name: folder-spelling-flow",
    "version: 1.0.0",
    "items:",
    ...paths.flatMap((path, position) => {
      const foundIndex = ITEMS.findIndex((item) => item.path === path);
      const index = foundIndex < 0 ? 0 : foundIndex;
      const item = ITEMS[index];
      return [
        "  - kind: skill",
        `    name: ${foundIndex < 0 ? `invalid-${position}` : item.name}`,
        `    repo: ${item.repo}`,
        `    path: ${path}`,
        `    commit: ${SNAPSHOTS[index].commit}`,
      ];
    }),
    "",
  ].join("\n");
}

function facts(unavailableRepo) {
  return {
    repoAccess: (repo) => (repo === unavailableRepo ? "no-access" : "readable"),
    serverPresent: () => false,
  };
}

test("parsed folder spellings survive recipient omission, restoration, and exact cache reads", async (t) => {
  const parsed = readBelt(beltText(), "portable");
  assert.equal(
    parsed.ok,
    true,
    JSON.stringify(parsed.ok ? [] : parsed.problems),
  );
  if (!parsed.ok) return;
  assert.deepEqual(
    parsed.belt.items.map((item) => item.path),
    ITEMS.map(({ path }) => path),
  );
  assert.deepEqual(
    parsed.belt.items.map((item) => item.commit),
    SNAPSHOTS.map(({ commit }) => commit),
  );

  const omitted = ITEMS[2];
  const shownReview = reviewRecipientAvailability(
    parsed.belt,
    facts(omitted.repo),
  );
  assert.deepEqual(
    shownReview.availability.unavailable.map(({ item }) => [
      item.repo,
      item.path,
    ]),
    [[omitted.repo, omitted.path]],
  );
  const proposed = chooseItems(shownReview.availability, "load-rest");
  assert.equal(proposed.status, "continue");
  if (proposed.status !== "continue") return;
  assert.deepEqual(
    proposed.items.map(({ repo, path, commit }) => ({ repo, path, commit })),
    ITEMS.flatMap((item, index) =>
      index === 2
        ? []
        : [
            {
              repo: item.repo,
              path: item.path,
              commit: SNAPSHOTS[index].commit,
            },
          ],
    ),
  );

  const temp = await realpath(
    await mkdtemp(join(tmpdir(), "folder-recipient-")),
  );
  t.after(() => rm(temp, { recursive: true, force: true }));
  const cacheRoot = join(temp, "cache");
  const snapshotByIdentity = new Map(
    SNAPSHOTS.map((snapshot) => [
      JSON.stringify([snapshot.repository, snapshot.folder, snapshot.commit]),
      snapshot,
    ]),
  );
  const readCached = async (item) =>
    cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async (identity) =>
        snapshotByIdentity.get(
          JSON.stringify([
            identity.repository,
            identity.folder,
            identity.commit,
          ]),
        ),
    });
  for (const item of proposed.items) {
    if (item.kind !== "skill") continue;
    const cached = await readCached(item);
    assert.deepEqual(cached.identity, {
      repository: item.repo.slice("github.com/".length),
      folder: item.path,
      commit: item.commit,
    });
    assert.equal(
      await readFile(join(cached.path, "SKILL.md"), "utf8"),
      ITEMS.find((entry) => entry.repo === item.repo).label + "\n",
    );
  }

  const restoredReview = reviewRecipientAvailability(parsed.belt, facts(null));
  assert.deepEqual(restoredReview.availability.unavailable, []);
  assert.deepEqual(
    restoredReview.availability.available.map(({ path }) => path),
    ITEMS.map(({ path }) => path),
  );
  const restored = chooseItems(restoredReview.availability, "load-all");
  assert.equal(restored.status, "continue");
  if (restored.status !== "continue") return;
  const restoredMiddle = restored.items.find(
    (item) => item.kind === "skill" && item.path === omitted.path,
  );
  assert.ok(restoredMiddle);
  if (restoredMiddle?.kind !== "skill") return;
  const cachedMiddle = await readCached(restoredMiddle);
  assert.deepEqual(cachedMiddle.identity, {
    repository: omitted.repo.slice("github.com/".length),
    folder: omitted.path,
    commit: SNAPSHOTS[2].commit,
  });
  assert.equal(
    await readFile(join(cachedMiddle.path, "SKILL.md"), "utf8"),
    `${omitted.label}\n`,
  );
});

test("rejects unsupported folder spellings at readBelt without normalizing them", () => {
  for (const path of [
    "skills\\review",
    "skills//review",
    "skills/./review",
    "skills/../review",
    "/skills/review",
    "skills/review/",
  ]) {
    const result = readBelt(beltText([path]), "portable");
    assert.equal(result.ok, false, `expected ${JSON.stringify(path)} to fail`);
    assert.equal(
      result.problems.some(({ field }) => field === "items[0].path"),
      true,
    );
  }
});
