import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { openBeltLibrary } from "../packages/core/src/belt-library.ts";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  answerBeltUpdate,
  beltUpdateDestination,
} from "../packages/core/src/belt-update-offer.ts";
import { offerDistinctBeltUpdate } from "../packages/core/src/distinct-belt-update-offer.ts";
import { mergeBeltItems } from "../packages/core/src/merge-belt-items.ts";
import { cacheSkillFolder } from "../packages/core/src/skill-folder-cache.ts";

const REPO = "github.com/example-org/shared-skills";
const CANONICAL_REPO = REPO.slice("github.com/".length);
const FIXED_NOW = () => new Date("2027-01-01T00:00:00.000Z");

function objectId(type, bytes) {
  return createHash("sha1")
    .update(Buffer.from(`${type} ${bytes.length}\0`))
    .update(bytes)
    .digest("hex");
}

function snapshotFor(folder, label) {
  const contents = Buffer.from(`${label}\n`);
  const blob = objectId("blob", contents);
  const fileTree = Buffer.concat([
    Buffer.from("100644 SKILL.md\0"),
    Buffer.from(blob, "hex"),
  ]);
  let tree = objectId("tree", fileTree);
  const trees = { [tree]: fileTree.toString("base64") };

  if (folder !== ".") {
    for (const segment of folder.split("/").reverse()) {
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
    `tree ${tree}\nauthor ${author}\ncommitter ${author}\n\n${label}\n`,
  );
  const commit = objectId("commit", commitBytes);
  return {
    repository: CANONICAL_REPO,
    folder,
    commit,
    complete: true,
    git: { commit: commitBytes.toString("base64"), trees },
    entries: [
      { path: "SKILL.md", kind: "file", executable: false, bytes: contents },
    ],
  };
}

function makeFixture(name, path, label) {
  const snapshot = snapshotFor(path, label);
  const item = {
    kind: "skill",
    name,
    repo: REPO,
    path,
    commit: snapshot.commit,
  };
  return { name, path, label, snapshot, item };
}

function beltText(name, version, items) {
  return JSON.stringify(
    {
      format_version: 1,
      name,
      version,
      items,
    },
    null,
    2,
  );
}

function snapshotMap(fixtures) {
  return new Map(
    fixtures.map(({ snapshot }) => [
      JSON.stringify([snapshot.repository, snapshot.folder, snapshot.commit]),
      snapshot,
    ]),
  );
}

test("gain merge, belt writer, and offline cache preserve exact folder spellings and warm reads", async (t) => {
  const root = makeFixture("root-skill", ".", "root folder fixture");
  const lower = makeFixture(
    "review-lower",
    "skills/review",
    "lowercase review fixture",
  );
  const upper = makeFixture(
    "review-upper",
    "skills/Review",
    "uppercase review fixture",
  );
  const dotted = makeFixture(
    "dotted-skill",
    "skills/review.v2/tools.audit",
    "dotted child fixture",
  );
  const leafTop = makeFixture(
    "check-top",
    "skills/check",
    "top leaf check fixture",
  );
  const leafNested = makeFixture(
    "check-nested",
    "skills/group/check",
    "nested leaf check fixture",
  );

  // Distinct valid commits for the existing folders to verify conflicts do not replace pins.
  const lowerConflict = makeFixture(
    "review-lower-alt",
    "skills/review",
    "conflicting lowercase review fixture",
  );
  assert.notEqual(lowerConflict.item.commit, lower.item.commit);

  const selected = [root, lower, dotted, leafTop, leafNested, upper];
  const expectedLabels = new Map(
    selected.map((fixture) => [
      JSON.stringify([CANONICAL_REPO, fixture.path, fixture.item.commit]),
      `${fixture.label}\n`,
    ]),
  );
  const snapshots = snapshotMap([...selected, lowerConflict]);

  const temp = await realpath(await mkdtemp(join(tmpdir(), "gain-spelling-")));
  t.after(() => rm(temp, { recursive: true, force: true }));

  const library = openBeltLibrary({
    root: join(temp, "library"),
    read: readBelt,
    now: FIXED_NOW,
  });

  const initialText = beltText("shared-repo-belt", "1.0.0", [
    root.item,
    lower.item,
  ]);
  const stored = await library.put(initialText, "saved");
  assert.equal(stored.status, "stored");
  if (stored.status !== "stored") return;

  const initialParsed = readBelt(stored.entry.text, "local");
  assert.equal(initialParsed.ok, true);
  if (!initialParsed.ok) return;

  const added = [
    { ...root.item },
    lowerConflict.item,
    dotted.item,
    leafTop.item,
    leafNested.item,
    upper.item,
  ];

  const merged = mergeBeltItems(initialParsed.belt.items, added);
  assert.deepEqual(merged.gained, [
    dotted.name,
    leafTop.name,
    leafNested.name,
    upper.name,
  ]);
  assert.deepEqual(merged.conflicts, [lower.name]);
  assert.deepEqual(
    merged.items.map(({ repo, path, commit }) => ({ repo, path, commit })),
    selected.map(({ item }) => ({
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    })),
  );

  const offer = offerDistinctBeltUpdate(
    stored.entry,
    initialParsed.belt,
    added,
  );
  assert.ok(offer);
  assert.equal(offer.nextVersion, "1.1.0");
  assert.deepEqual(offer.conflicts, [lower.name]);
  assert.deepEqual(
    offer.gained,
    [dotted, leafTop, leafNested, upper].map(({ name }) => name),
  );

  const preview = beltUpdateDestination(offer, initialParsed.belt);
  const updated = await answerBeltUpdate({
    offer,
    belt: initialParsed.belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updated.status, "updated");
  if (updated.status !== "updated") return;
  assert.equal(updated.entry.text, preview.text);

  const persisted = await library.get(updated.entry.id);
  assert.ok(persisted);
  const parsed = readBelt(persisted.text, "local");
  assert.equal(
    parsed.ok,
    true,
    JSON.stringify(parsed.ok ? [] : parsed.problems),
  );
  if (!parsed.ok) return;

  assert.equal(parsed.belt.version, "1.1.0");
  assert.deepEqual(
    parsed.belt.items.map(({ repo, path, commit }) => ({ repo, path, commit })),
    selected.map(({ item }) => ({
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    })),
  );
  assert.equal(
    parsed.belt.items.some(
      (item) =>
        item.kind === "skill" && item.commit === lowerConflict.item.commit,
    ),
    false,
  );

  const cacheRoot = join(temp, "cache");
  const coldReads = [];
  for (const item of parsed.belt.items) {
    assert.equal(item.kind, "skill");
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async (identity) => {
        coldReads.push(identity);
        return snapshots.get(
          JSON.stringify([
            identity.repository,
            identity.folder,
            identity.commit,
          ]),
        );
      },
    });
    assert.deepEqual(cached.identity, {
      repository: CANONICAL_REPO,
      folder: item.path,
      commit: item.commit,
    });
    const key = JSON.stringify([CANONICAL_REPO, item.path, item.commit]);
    assert.equal(
      await readFile(join(cached.path, "SKILL.md"), "utf8"),
      expectedLabels.get(key),
    );
  }

  assert.deepEqual(
    coldReads,
    selected.map(({ item }) => ({
      repository: CANONICAL_REPO,
      folder: item.path,
      commit: item.commit,
    })),
  );

  let warmReaderHits = 0;
  for (const item of parsed.belt.items) {
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async () => {
        warmReaderHits += 1;
        throw new Error("unexpected reader hit on warm cache");
      },
    });
    assert.deepEqual(cached.identity, {
      repository: CANONICAL_REPO,
      folder: item.path,
      commit: item.commit,
    });
    const key = JSON.stringify([CANONICAL_REPO, item.path, item.commit]);
    assert.equal(
      await readFile(join(cached.path, "SKILL.md"), "utf8"),
      expectedLabels.get(key),
    );
  }
  assert.equal(warmReaderHits, 0);
});

test("repeated exact member is ignored while a conflicting commit cannot replace the original pin", async (t) => {
  const root = makeFixture("root-skill", ".", "original root fixture");
  const rootExact = { ...root.item, name: "root-skill-repeated" };
  const rootConflict = makeFixture(
    "root-skill-conflict",
    ".",
    "conflicting root fixture",
  );
  const dotted = makeFixture(
    "dotted-child",
    "skills/app.v1/tools",
    "dotted child addition fixture",
  );
  assert.notEqual(rootConflict.item.commit, root.item.commit);

  const temp = await realpath(await mkdtemp(join(tmpdir(), "gain-conflict-")));
  t.after(() => rm(temp, { recursive: true, force: true }));

  const library = openBeltLibrary({
    root: join(temp, "library"),
    read: readBelt,
    now: FIXED_NOW,
  });
  const stored = await library.put(
    beltText("pin-guard-belt", "1.0.0", [root.item]),
    "saved",
  );
  assert.equal(stored.status, "stored");
  if (stored.status !== "stored") return;

  const parsedInitial = readBelt(stored.entry.text, "local");
  assert.equal(parsedInitial.ok, true);
  if (!parsedInitial.ok) return;

  // Repeating the exact same repo, path, and commit produces no gain and no conflict.
  const exactOnly = mergeBeltItems(parsedInitial.belt.items, [rootExact]);
  assert.deepEqual(exactOnly.gained, []);
  assert.deepEqual(exactOnly.conflicts, []);
  assert.deepEqual(exactOnly.items, [root.item]);
  assert.equal(
    offerDistinctBeltUpdate(stored.entry, parsedInitial.belt, [rootExact]),
    null,
  );

  // Repeating the same folder with a different commit records a conflict without replacing the pin.
  const conflictOnly = mergeBeltItems(parsedInitial.belt.items, [
    rootConflict.item,
  ]);
  assert.deepEqual(conflictOnly.gained, []);
  assert.deepEqual(conflictOnly.conflicts, [root.name]);
  assert.deepEqual(conflictOnly.items, [root.item]);
  assert.equal(
    offerDistinctBeltUpdate(stored.entry, parsedInitial.belt, [
      rootConflict.item,
    ]),
    null,
  );

  // Combining exact repeat, conflicting commit, and a new folder retains the original pin.
  const combinedAdded = [rootExact, rootConflict.item, dotted.item];
  const offer = offerDistinctBeltUpdate(
    stored.entry,
    parsedInitial.belt,
    combinedAdded,
  );
  assert.ok(offer);
  assert.deepEqual(offer.conflicts, [root.name]);
  assert.deepEqual(offer.gained, [dotted.name]);

  const updated = await answerBeltUpdate({
    offer,
    belt: parsedInitial.belt,
    answer: { choice: "update" },
    library,
  });
  assert.equal(updated.status, "updated");
  if (updated.status !== "updated") return;

  const parsedUpdated = readBelt(updated.entry.text, "local");
  assert.equal(parsedUpdated.ok, true);
  if (!parsedUpdated.ok) return;
  assert.deepEqual(
    parsedUpdated.belt.items.map(({ path, commit }) => ({ path, commit })),
    [
      { path: ".", commit: root.item.commit },
      { path: dotted.path, commit: dotted.item.commit },
    ],
  );

  const snapshots = snapshotMap([root, rootConflict, dotted]);
  const cacheRoot = join(temp, "cache");
  for (const item of parsedUpdated.belt.items) {
    const cached = await cacheSkillFolder({
      repository: item.repo,
      folder: item.path,
      commit: item.commit,
      cacheRoot,
      readSnapshot: async (identity) =>
        snapshots.get(
          JSON.stringify([
            identity.repository,
            identity.folder,
            identity.commit,
          ]),
        ),
    });
    const expected = item.path === "." ? root.label : dotted.label;
    assert.equal(
      await readFile(join(cached.path, "SKILL.md"), "utf8"),
      `${expected}\n`,
    );
  }
});
