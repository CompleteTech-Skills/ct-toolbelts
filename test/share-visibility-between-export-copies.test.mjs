import assert from "node:assert/strict";
import test from "node:test";
import { compareCopyExportWarnings } from "../packages/picker/src/export-warning-copy-provenance.ts";

const repo = "github.com/example-org/skills";
const other = "github.com/example-org/checks";
const shared = {
  kind: "skill",
  name: "review",
  repo,
  path: "skills/review",
  commit: "a".repeat(40),
};

function present(origin, items) {
  const belt = {
    format_version: 1,
    name: "site-review",
    version: "1.0.0",
    items,
  };
  return {
    status: "present",
    id: `${origin}-id`,
    origin,
    name: belt.name,
    version: belt.version,
    storedAt: "2026-12-31T00:00:00.000Z",
    text: JSON.stringify(belt),
    belt,
  };
}

function copies(saved, imported) {
  return {
    name: "site-review",
    saved: present("saved", saved),
    imported: present("imported", imported),
  };
}

test("reordered copies share the first visibility per repository but keep each folder and pin", () => {
  const pinned = { ...shared, name: "links", path: "skills/links" };
  const updated = { ...pinned, commit: "b".repeat(40) };
  const layout = {
    ...shared,
    repo: other,
    name: "layout",
    path: "skills/layout",
  };
  const moved = { ...layout, path: "skills/mobile/layout" };
  const local = {
    kind: "tool",
    server: "local-preview",
    tools: [{ name: "preview", fingerprint: `sha256:${"c".repeat(64)}` }],
  };
  const comparison = copies(
    [shared, layout, local, pinned],
    [moved, updated, { ...shared }],
  );
  const original = structuredClone(comparison);
  const facts = new Map([
    [repo, "private"],
    [other, "private"],
  ]);
  const reads = [];
  const repositoryVisibility = {
    has: (key) => facts.has(key),
    get(key) {
      reads.push(key);
      const value = facts.get(key);
      facts.set(key, "public");
      return value;
    },
    entries: () => facts.entries(),
  };

  const first = compareCopyExportWarnings(comparison, { repositoryVisibility });
  assert.equal(first.status, "complete");
  assert.equal(first.exported, false);
  const [review, savedLayout, server, oldPin] = first.savedReview.warnings;
  assert.equal(review.code, "private_repository_skill");
  assert.equal(review.skillName, shared.name);
  assert.deepEqual(first.common, [{ origin: "both", warning: review }]);
  assert.equal(first.savedReview.privateSkills.length, 3);
  assert.equal(first.importedReview.privateSkills.length, 3);
  const [importedLayout, newPin, importedReview] =
    first.importedReview.warnings;
  assert.deepEqual(importedReview, review);
  assert.equal(oldPin.commit, pinned.commit);
  assert.equal(newPin.commit, updated.commit);
  assert.equal(savedLayout.path, layout.path);
  assert.equal(importedLayout.path, moved.path);
  assert.equal(server.code, "non_portable_server_origin");
  assert.deepEqual(first.savedOnly, [
    { origin: "saved", warning: savedLayout },
    { origin: "saved", warning: server },
    { origin: "saved", warning: oldPin },
  ]);
  assert.deepEqual(first.importedOnly, [
    { origin: "imported", warning: importedLayout },
    { origin: "imported", warning: newPin },
  ]);
  assert.deepEqual(reads, [repo, other]);

  const next = compareCopyExportWarnings(comparison, { repositoryVisibility });
  assert.deepEqual(reads, [repo, other, repo, other]);
  assert.deepEqual(next.common, []);
  assert.deepEqual(next.savedOnly, [{ origin: "saved", warning: server }]);
  assert.deepEqual(next.importedOnly, []);
  assert.equal(next.importedReview.status, "clear");
  assert.equal(next.savedReview.entryRevision, first.savedReview.entryRevision);
  assert.equal(
    next.importedReview.entryRevision,
    first.importedReview.entryRevision,
  );
  assert.deepEqual(comparison, original);
});

test("records keep exact own keys, normalized aliases and unknown values across both reviews", () => {
  const mixed = repo.toUpperCase();
  const missing = "github.com/example-org/missing";
  const invalid = "github.com/example-org/invalid";
  const items = [
    shared,
    { ...shared, repo: mixed },
    { ...shared, repo: other },
    { ...shared, repo: missing },
    { ...shared, repo: invalid },
  ];
  let reads = 0;
  const facts = Object.create({ [missing]: "public" });
  facts[repo] = "public";
  Object.defineProperty(facts, mixed, {
    get: () => (++reads === 1 ? "private" : "public"),
  });
  facts[`  ${other.toUpperCase()}  `] = "private";
  facts[` ${other} `] = "public";
  facts[invalid] = "invalid";
  const result = compareCopyExportWarnings(
    copies(items, [...items].reverse()),
    {
      repositoryVisibility: facts,
    },
  );
  assert.equal(reads, 1);
  assert.deepEqual(
    result.savedReview.skills.map((skill) => skill.visibility),
    ["public", "private", "private", "unknown", "unknown"],
  );
  assert.deepEqual(
    result.common.map(({ warning }) => warning.repo),
    [mixed, other, missing, invalid],
  );
  assert.deepEqual(result.savedOnly, []);
  assert.deepEqual(result.importedOnly, []);
});

test("an exact non-enumerable fact is unavailable to an alias search", () => {
  const mixed = repo.toUpperCase();
  const facts = Object.defineProperty({}, mixed, { value: "private" });
  const result = compareCopyExportWarnings(
    copies([{ ...shared, repo: mixed }], [shared]),
    {
      repositoryVisibility: facts,
    },
  );
  assert.equal(result.savedOnly[0].warning.code, "private_repository_skill");
  assert.equal(
    result.importedOnly[0].warning.code,
    "unknown_repository_visibility",
  );
});

test("a map uses the normalized key before scanning aliases and shares missing facts", () => {
  const alias = "github.com/example-org/alias";
  const items = [
    shared,
    { ...shared, repo: other.toUpperCase() },
    { ...shared, repo: alias },
  ];
  const facts = new Map([
    [` ${other} `, "private"],
    [other, "public"],
    [` ${alias.toUpperCase()} `, "private"],
  ]);
  let scans = 0;
  const result = compareCopyExportWarnings(copies(items, items), {
    repositoryVisibility: {
      has: (key) => facts.has(key),
      get: (key) => facts.get(key),
      entries() {
        scans++;
        const snapshot = new Map(facts);
        facts.set(repo, "public");
        return snapshot.entries();
      },
    },
  });
  assert.equal(scans, 1);
  assert.equal(result.common.length, 2);
  assert.equal(result.common[0].warning.code, "unknown_repository_visibility");
  assert.equal(result.common[0].warning.repo, repo);
  assert.equal(result.common[1].warning.code, "private_repository_skill");
  assert.equal(result.common[1].warning.repo, alias);
  assert.deepEqual(result.savedOnly, []);
  assert.deepEqual(result.importedOnly, []);
});

test("an unreadable saved copy leaves the imported review and its map alias intact", () => {
  const comparison = copies([shared], [shared]);
  comparison.saved = {
    status: "unreadable",
    origin: "saved",
    id: "saved-id",
    reason: "read-failed",
  };
  const result = compareCopyExportWarnings(comparison, {
    repositoryVisibility: new Map([[`  ${repo.toUpperCase()}  `, "private"]]),
  });
  assert.equal(result.status, "incomplete");
  assert.deepEqual(result.incomplete, { saved: "unreadable" });
  assert.equal(result.savedReview, undefined);
  assert.deepEqual(result.common, []);
  assert.equal(result.importedOnly[0].warning.code, "private_repository_skill");
});
