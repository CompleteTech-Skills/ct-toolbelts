import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  cancelExportPortabilityReview,
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { locateExportWarningsInSelectedBelt } from "../packages/picker/src/export-warning-item-locations.ts";

function skill(name, digit) {
  return {
    kind: "skill",
    name,
    repo: `github.com/example-org/${name}-skills`,
    path: `skills/${name}`,
    commit: digit.repeat(40),
  };
}

const drafts = skill("drafts", "a");
const notes = skill("notes", "b");
const glossary = skill("glossary", "c");
const repositoryVisibility = {
  [drafts.repo]: "private",
  [notes.repo]: "unknown",
  [glossary.repo]: "public",
};

const outline = { name: "outline", fingerprint: `sha256:${"1".repeat(64)}` };
const count = { name: "count_words", fingerprint: `sha256:${"2".repeat(64)}` };
const index = { name: "index_terms", fingerprint: `sha256:${"3".repeat(64)}` };
const local = {
  kind: "tool",
  server: "draft-tools",
  tools: [outline, count, index],
};
const rotated = { ...local, tools: [index, outline, count] };
const originalItems = [drafts, local, glossary, notes];
const reorderedItems = [notes, glossary, drafts, rotated];

const matchingPins = {
  matches: true,
  missingSkills: [],
  addedSkills: [],
  changedCommits: [],
  missingTools: [],
  addedTools: [],
  changedFingerprints: [],
  changedServerOrigins: [],
  localServers: [local.server],
};

// Keep the saved entry metadata fixed so only the belt items can invalidate a review.
function selectedEntry(items) {
  const name = "draft-review";
  const version = "1.0.0";
  const parsed = readBelt(
    JSON.stringify({ format_version: 1, name, version, items }),
    "local",
  );
  assert.equal(parsed.ok, true, JSON.stringify(parsed.problems));
  return {
    id: "saved:draft-review",
    origin: "saved",
    name,
    version,
    storedAt: "2026-12-30T10:00:00.000Z",
    belt: parsed.belt,
  };
}

function reviewAtPositions(entry, positions) {
  const review = reviewExportPortability({ entry, repositoryVisibility });
  assert.equal(review.status, "warnings");
  assert.equal(review.exported, false);
  const result = locateExportWarningsInSelectedBelt(review, entry);
  assert.equal(result.status, "matched");
  assert.equal(result.entryRevision, review.entryRevision);
  assert.equal(result.readOnly, true);
  assert.equal(result.exported, false);
  assert.deepEqual(
    result.locations.map((row) => row.itemPosition),
    positions,
  );
  assert.deepEqual(
    result.locations.map((row) => row.warning),
    review.warnings,
  );

  for (const row of result.locations) {
    const item = entry.belt.items[row.itemPosition - 1];
    const { warning, affectedToolPositions } = row;
    if (item.kind === "tool") {
      assert.equal(warning.code, "non_portable_server_origin");
      assert.equal(warning.server, item.server);
      assert.equal(warning.originKind, "missing");
      assert.equal(row.skill, null);
      assert.deepEqual(affectedToolPositions, [1, 2, 3]);
      assert.deepEqual(
        warning.affectedTools,
        affectedToolPositions.map((position) => item.tools[position - 1].name),
      );
    } else {
      const visibility = repositoryVisibility[item.repo];
      assert.equal(
        warning.code,
        visibility === "private"
          ? "private_repository_skill"
          : "unknown_repository_visibility",
      );
      assert.equal(warning.skillName, item.name);
      assert.equal(warning.repo, item.repo);
      assert.equal(warning.path, item.path);
      assert.equal(warning.commit, item.commit);
      assert.equal(warning.visibility, visibility);
      assert.deepEqual(row.skill, {
        folder: item.path,
        pin: item.commit,
        visibility,
      });
      assert.deepEqual(affectedToolPositions, []);
    }
  }
  return review;
}

function assertNoLocations(review, selected, status) {
  const check = verifyExportPreflightRevision(review, selected);
  assert.equal(check.ok, false);
  assert.equal(
    check.reason,
    status === "stale" ? "entry_replaced" : "cancelled",
  );
  assert.equal(check.exported, false);
  const result = locateExportWarningsInSelectedBelt(review, selected);
  assert.equal(result.status, status);
  assert.deepEqual(result.locations, []);
  assert.equal(result.readOnly, true);
  assert.equal(result.exported, false);
}

for (const [change, items, positions] of [
  ["items and tools", reorderedItems, [1, 3, 4]],
  ["items alone", [notes, glossary, drafts, local], [1, 3, 4]],
  ["tools alone", [drafts, rotated, glossary, notes], [1, 2, 4]],
]) {
  test(`reordering ${change} preserves pins and requires fresh warning locations`, () => {
    const original = selectedEntry(originalItems);
    const selected = selectedEntry(items);
    const prior = reviewAtPositions(original, [1, 2, 4]);

    assert.deepEqual(
      crosscheckExportPins(original.belt, selected.belt),
      matchingPins,
    );
    assertNoLocations(prior, selected, "stale");

    const current = reviewAtPositions(selected, positions);
    assert.notEqual(current.entryRevision, prior.entryRevision);
    assert.deepEqual(original.belt.items, originalItems);
    assert.deepEqual(selected.belt.items, items);
  });
}

test("cancelling a fresh review hides all locations even on the matching revision", () => {
  const selected = selectedEntry(reorderedItems);
  const current = reviewAtPositions(selected, [1, 3, 4]);
  const cancelled = cancelExportPortabilityReview(current);
  assert.equal(cancelled.status, "cancelled");
  assert.equal(cancelled.entryRevision, current.entryRevision);
  assert.equal(cancelled.exported, false);
  assert.deepEqual(cancelled.warnings, []);
  assertNoLocations(cancelled, selected, "cancelled");
  assert.deepEqual(selected.belt.items, reorderedItems);
});

test("a changed fingerprint identifies the same tool across both orders", () => {
  const original = selectedEntry(originalItems);
  const selected = selectedEntry(reorderedItems);
  const prior = reviewAtPositions(selected, [1, 3, 4]);
  const changed = structuredClone(selected);
  changed.belt.items[3].tools[1].fingerprint = `sha256:${"4".repeat(64)}`;

  for (const baseline of [original, selected]) {
    assert.deepEqual(crosscheckExportPins(baseline.belt, changed.belt), {
      ...matchingPins,
      matches: false,
      changedFingerprints: [{ server: local.server, tool: outline.name }],
    });
  }

  assertNoLocations(prior, changed, "stale");
  const current = reviewAtPositions(changed, [1, 3, 4]);
  assert.notEqual(current.entryRevision, prior.entryRevision);
  assert.deepEqual(current.warnings, prior.warnings);
});
