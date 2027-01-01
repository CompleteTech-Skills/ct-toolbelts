import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { compareLibraryOriginCopies } from "../packages/core/src/library-origin-copy-comparison.ts";
import {
  reviewExportPortability,
  verifyExportPreflightRevision,
} from "../packages/picker/src/export-portability-preflight.ts";
import { compareCopyExportWarnings } from "../packages/picker/src/export-warning-copy-provenance.ts";
import { locateExportWarningsInSelectedBelt } from "../packages/picker/src/export-warning-item-locations.ts";
import {
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";
import { compareExportWarningVersions } from "../packages/picker/src/export-warning-version-comparison.ts";

const name = "draft-review";
const notes = {
  kind: "skill",
  name: "notes",
  repo: "github.com/example-org/notes",
  path: "skills/notes",
  commit: "a".repeat(40),
};
const layout = {
  kind: "skill",
  name: "layout",
  repo: "github.com/example-org/layout",
  path: "skills/layout",
  commit: "b".repeat(40),
};
const drafts = {
  kind: "tool",
  server: "draft-tools",
  tools: [
    { name: "outline", fingerprint: `sha256:${"1".repeat(64)}` },
    { name: "count_words", fingerprint: `sha256:${"2".repeat(64)}` },
  ],
};
const packagedDrafts = {
  ...drafts,
  package: "npm:@example-org/draft-tools@1.2.3",
};
const proofs = {
  kind: "tool",
  server: "proof-tools",
  tools: [{ name: "outline", fingerprint: `sha256:${"3".repeat(64)}` }],
};

const previous = {
  version: "1.0.0",
  repositoryVisibility: { [notes.repo]: "private", [layout.repo]: "public" },
  saved: [drafts, notes, proofs],
  imported: [notes, packagedDrafts, layout],
};
const current = {
  version: "1.1.0",
  repositoryVisibility: { [notes.repo]: "public", [layout.repo]: "private" },
  saved: [
    { ...proofs, package: "npm:@example-org/proof-tools@2.0.0" },
    notes,
    { ...drafts, tools: [...drafts.tools].reverse() },
  ],
  imported: [packagedDrafts, layout, notes],
};

test.beforeEach((t) => {
  const fetch = t.mock.method(globalThis, "fetch", () =>
    assert.fail("Unexpected lookup"),
  );
  t.after(() => assert.equal(fetch.mock.callCount(), 0));
});

const localSettings = {
  approvals: ["local"],
  trust: true,
  overrides: ["local"],
};

async function compareCopies(row) {
  const { version, repositoryVisibility } = row;
  const entries = ["saved", "imported"].map((origin) => ({
    id: createHash("sha256").update(`${origin}\0${name}`).digest("hex"),
    origin,
    name,
    version,
    storedAt: "2026-12-30T12:00:00.000Z",
    text: JSON.stringify({
      format_version: 1,
      name,
      version,
      items: row[origin],
    }),
  }));
  const library = {
    async get(id) {
      return entries.find((entry) => entry.id === id);
    },
    async list() {
      return {
        entries: entries.map((entry) => ({ ...entry, ...localSettings })),
        unreadable: [],
      };
    },
  };
  const copies = await compareLibraryOriginCopies(library, name);
  assert.equal(copies.status, "different");
  assert.equal(copies.sameVersion, true);
  const comparison = compareCopyExportWarnings(copies, {
    repositoryVisibility,
  });
  assert.equal(comparison.status, "complete");
  assert.equal(comparison.exported, false);
  return { row, copies, comparison, library };
}

async function checkCorner(snapshot, origin, expectedLocations) {
  const { row, copies, comparison, library } = snapshot;
  const entry = copies[origin];
  const review = comparison[`${origin}Review`];
  const direct = reviewExportPortability({
    entry,
    repositoryVisibility: row.repositoryVisibility,
  });
  assert.deepEqual(review, direct);
  assert.equal(review.entryOrigin, origin);
  assert.equal(review.entryVersion, row.version);
  assert.equal(review.exported, false);
  const located = locateExportWarningsInSelectedBelt(review, entry);
  assert.equal(located.status, "matched");
  assert.deepEqual(
    located.locations.map(({ warning }) => warning),
    direct.warnings,
  );
  assert.deepEqual(
    located.locations.map(
      ({ itemPosition, warning, affectedToolPositions, skill }) => {
        if (warning.code === "non_portable_server_origin") {
          assert.equal(warning.originKind, "missing");
          assert.ok(warning.message.includes(warning.server));
          assert.equal(warning.toolCount, affectedToolPositions.length);
          return [
            itemPosition,
            warning.server,
            warning.affectedTools,
            affectedToolPositions,
          ];
        }
        assert.equal(warning.code, "private_repository_skill");
        assert.equal(warning.visibility, "private");
        assert.ok(warning.message.includes(warning.skillName));
        assert.deepEqual(affectedToolPositions, []);
        assert.deepEqual(skill, {
          folder: warning.path,
          pin: warning.commit,
          visibility: "private",
        });
        return [
          itemPosition,
          warning.skillName,
          warning.repo,
          warning.path,
          warning.commit,
        ];
      },
    ),
    expectedLocations,
  );

  const stored = await library.get(entry.id);
  const started = startExportWarningRevisionReview(
    { ...stored, ...localSettings },
    row.repositoryVisibility,
  );
  assert.equal(started.ok, true);
  assert.deepEqual(started.review.selected, stored);
  assert.deepEqual(started.review.preflight, direct);
  const result = await returnReviewedExportSelection(started.review, library);
  assert.equal(result.status, "completed");
  assert.equal(result.exported, false);
  assert.deepEqual(result.warnings, direct.warnings);
  assert.deepEqual(result.selection, {
    entry: stored,
    preflight: direct,
    exported: false,
  });

  // The review returns a selection, so check its document before any file write.
  const text = result.selection.entry.text;
  const expected = {
    format_version: 1,
    name,
    version: row.version,
    items: row[origin],
  };
  assert.deepEqual(JSON.parse(text), expected);
  const portable = readBelt(text, "portable");
  if (origin === "imported") {
    assert.deepEqual(portable, { ok: true, belt: expected });
  } else {
    assert.deepEqual(readBelt(text, "local"), { ok: true, belt: expected });
    assert.equal(portable.ok, false);
    assert.deepEqual(
      portable.problems.map(({ field }) => field),
      located.locations
        .filter(({ warning }) => warning.code === "non_portable_server_origin")
        .map(({ itemPosition }) => `items[${itemPosition - 1}]`),
    );
    for (const problem of portable.problems)
      assert.match(problem.message, /origin/i);
  }
}

test("same-version copies retain their own warning names, positions and selected documents", async () => {
  const before = await compareCopies(previous);
  const after = await compareCopies(current);
  const privateNotes = [notes.name, notes.repo, notes.path, notes.commit];
  await checkCorner(before, "saved", [
    [1, "draft-tools", ["outline", "count_words"], [1, 2]],
    [2, ...privateNotes],
    [3, "proof-tools", ["outline"], [1]],
  ]);
  await checkCorner(before, "imported", [[1, ...privateNotes]]);
  await checkCorner(after, "saved", [
    [3, "draft-tools", ["count_words", "outline"], [1, 2]],
  ]);
  await checkCorner(after, "imported", [
    [2, layout.name, layout.repo, layout.path, layout.commit],
  ]);

  const [draftWarning, notesWarning, proofWarning] =
    before.comparison.savedReview.warnings;
  assert.deepEqual(before.comparison.savedOnly, [
    { origin: "saved", warning: draftWarning },
    { origin: "saved", warning: proofWarning },
  ]);
  assert.deepEqual(before.comparison.importedOnly, []);
  assert.deepEqual(before.comparison.common, [
    { origin: "both", warning: notesWarning },
  ]);
  assert.deepEqual(after.comparison.common, []);
  assert.deepEqual(after.comparison.savedOnly, [
    { origin: "saved", warning: after.comparison.savedReview.warnings[0] },
  ]);
  assert.deepEqual(after.comparison.importedOnly, [
    {
      origin: "imported",
      warning: after.comparison.importedReview.warnings[0],
    },
  ]);
});

test("changing only the supplied visibility clears the common skill warning without moving server warnings", async () => {
  const { copies, comparison } = await compareCopies(previous);
  const updated = compareCopyExportWarnings(copies, {
    repositoryVisibility: {
      ...previous.repositoryVisibility,
      [notes.repo]: "public",
    },
  });
  assert.equal(
    updated.savedReview.entryRevision,
    comparison.savedReview.entryRevision,
  );
  assert.equal(
    updated.importedReview.entryRevision,
    comparison.importedReview.entryRevision,
  );
  assert.deepEqual(updated.common, []);
  assert.deepEqual(updated.savedOnly, comparison.savedOnly);
  assert.deepEqual(updated.importedOnly, []);
  assert.equal(updated.importedReview.status, "clear");
  assert.deepEqual(updated.importedReview.warnings, []);
  assert.deepEqual(
    updated.savedReview.warnings,
    comparison.savedOnly.map(({ warning }) => warning),
  );
});

test("each origin tracks its own retained, resolved and introduced warnings across versions", async () => {
  const before = await compareCopies(previous);
  const after = await compareCopies(current);
  const saved = compareExportWarningVersions(
    before.comparison.savedReview,
    after.comparison.savedReview,
  );
  const imported = compareExportWarningVersions(
    before.comparison.importedReview,
    after.comparison.importedReview,
  );
  for (const [origin, diff] of [
    ["saved", saved],
    ["imported", imported],
  ]) {
    assert.equal(diff.status, "comparable");
    assert.equal(diff.exported, false);
    assert.equal(diff.contactedRepositories, false);
    assert.equal(diff.reordered, true);
    assert.deepEqual(diff.changedWarnings, []);
    assert.equal(diff.counts.lostByRemoval, 0);
    for (const [ref, snapshot] of [
      [diff.previous, before],
      [diff.current, after],
    ]) {
      const review = snapshot.comparison[`${origin}Review`];
      assert.equal(ref.entryId, snapshot.copies[origin].id);
      assert.equal(ref.entryVersion, snapshot.copies[origin].version);
      assert.equal(ref.entryRevision, review.entryRevision);
      assert.equal(ref.warningCount, review.warnings.length);
    }
  }
  assert.deepEqual(
    saved.sharedWarnings.map((w) => [w.code, w.server, w.retainedTools]),
    [["non_portable_server_origin", "draft-tools", ["count_words", "outline"]]],
  );
  assert.deepEqual(saved.introducedWarnings, []);
  assert.equal(saved.counts.serversGainedPortableOrigin, 1);
  assert.equal(saved.counts.lostByResolution, 2);
  assert.deepEqual(
    saved.lostWarnings.map((w) => [w.skillName ?? w.server, w.reason]),
    [
      ["notes", "visibility_became_public"],
      ["proof-tools", "origin_became_portable"],
    ],
  );
  assert.equal(saved.lostWarnings[1].currentOriginKind, "package");
  assert.deepEqual(saved.lostWarnings[1].previousAffectedTools, ["outline"]);

  assert.deepEqual(imported.sharedWarnings, []);
  assert.equal(imported.counts.serversGainedPortableOrigin, 0);
  assert.deepEqual(
    imported.lostWarnings.map((w) => [w.code, w.skillName, w.reason]),
    [["private_repository_skill", "notes", "visibility_became_public"]],
  );
  assert.deepEqual(
    imported.introducedWarnings.map((w) => [w.code, w.skillName, w.reason]),
    [["private_repository_skill", "layout", "visibility_became_private"]],
  );
});

test("matching labels cannot transfer a review or its warning locations to the other origin", async () => {
  for (const row of [previous, current]) {
    const { copies, comparison, library } = await compareCopies(row);
    for (const [review, sibling, siblingReview] of [
      [comparison.savedReview, copies.imported, comparison.importedReview],
      [comparison.importedReview, copies.saved, comparison.savedReview],
    ]) {
      assert.equal(review.entryName, sibling.name);
      assert.equal(review.entryVersion, sibling.version);
      const check = verifyExportPreflightRevision(review, sibling);
      assert.equal(check.ok, false);
      assert.equal(check.reason, "entry_replaced");
      const located = locateExportWarningsInSelectedBelt(review, sibling);
      assert.equal(located.status, "stale");
      assert.deepEqual(located.locations, []);
      assert.equal(located.exported, false);

      const started = startExportWarningRevisionReview(
        await library.get(review.entryId),
        row.repositoryVisibility,
      );
      assert.equal(started.ok, true);
      const alternative = await returnReviewedExportSelection(started.review, {
        async list() {
          return { entries: [sibling], unreadable: [] };
        },
      });
      assert.equal(alternative.status, "alternative");
      assert.equal(alternative.selection, null);
      assert.equal(alternative.exported, false);
      assert.deepEqual(alternative.warnings, siblingReview.warnings);
    }
  }
});
