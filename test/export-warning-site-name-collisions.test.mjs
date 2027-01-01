import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import { crosscheckExportPins } from "../packages/core/src/export-pin-crosscheck.ts";
import {
  computeExportEntryRevision,
  reviewExportPortability,
} from "../packages/picker/src/export-portability-preflight.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import { buildExportWarningManifestOrder } from "../packages/picker/src/export-warning-manifest-order.ts";
import {
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_PRIVATE = "1".repeat(40);
const COMMIT_PUBLIC = "2".repeat(40);
const FP_LOCAL_1 = `sha256:${"a".repeat(64)}`;
const FP_LOCAL_2 = `sha256:${"b".repeat(64)}`;
const FP_REMOTE = `sha256:${"c".repeat(64)}`;

const PRIVATE_REPO = "github.com/owner-private/internal-skills";
const PUBLIC_REPO = "github.com/owner-public/open-skills";

const OMISSION_CONTROL = "omission-control-synthetic-local-field";

const VISIBILITY = Object.freeze({
  [PRIVATE_REPO]: "private",
  [PUBLIC_REPO]: "public",
});

const LABEL_SETS = {
  baseline: {
    privateSkill: ["catalog.example"],
    publicSkill: ["directory.example"],
  },
  colliding: {
    // Labels match the addressless server name, portable server name, other
    // skill name, and repository owner name elsewhere in the same belt.
    privateSkill: [
      "srv-addressless",
      "skill-public",
      "owner-public",
      "srv-portable",
    ],
    publicSkill: [
      "srv-portable",
      "skill-private",
      "owner-private",
      "srv-addressless",
    ],
  },
  moved: {
    // Exact swap between the two skills while all pins stay unchanged.
    privateSkill: [
      "srv-portable",
      "skill-private",
      "owner-private",
      "srv-addressless",
    ],
    publicSkill: [
      "srv-addressless",
      "skill-public",
      "owner-public",
      "srv-portable",
    ],
  },
};

function makeLocalFixture(labelSet) {
  return {
    format_version: 1,
    name: "site-collision-fixture",
    version: "1.0.0",
    description: "Synthetic fixture for discovery-site name collisions.",
    license: "CC-BY-4.0",
    tasks: ["check export warnings"],
    category: "testing-and-quality",
    local_note: OMISSION_CONTROL,
    items: [
      {
        kind: "skill",
        name: "skill-private",
        repo: PRIVATE_REPO,
        path: "skills/private-audit",
        commit: COMMIT_PRIVATE,
        found_on: [...labelSet.privateSkill],
        local_note: OMISSION_CONTROL,
      },
      {
        kind: "tool",
        server: "srv-addressless",
        tools: [
          {
            name: "local_inspect",
            fingerprint: FP_LOCAL_1,
            local_note: OMISSION_CONTROL,
          },
          {
            name: "local_patch",
            fingerprint: FP_LOCAL_2,
            local_note: OMISSION_CONTROL,
          },
        ],
        local_note: OMISSION_CONTROL,
      },
      {
        kind: "skill",
        name: "skill-public",
        repo: PUBLIC_REPO,
        path: "skills/public-guide",
        commit: COMMIT_PUBLIC,
        found_on: [...labelSet.publicSkill],
        local_note: OMISSION_CONTROL,
      },
      {
        kind: "tool",
        server: "srv-portable",
        package: "npm:@owner-public/srv-portable@1.2.3",
        tools: [
          {
            name: "remote_check",
            fingerprint: FP_REMOTE,
            local_note: OMISSION_CONTROL,
          },
        ],
        local_note: OMISSION_CONTROL,
      },
    ],
  };
}

function buildAllowlistedExport(belt) {
  return {
    format_version: belt.format_version,
    name: belt.name,
    version: belt.version,
    ...(belt.description === undefined
      ? {}
      : { description: belt.description }),
    ...(belt.license === undefined ? {} : { license: belt.license }),
    ...(belt.tasks === undefined ? {} : { tasks: [...belt.tasks] }),
    ...(belt.category === undefined ? {} : { category: belt.category }),
    items: belt.items.map((item) => {
      if (item.kind === "skill") {
        return {
          kind: "skill",
          name: item.name,
          repo: item.repo,
          path: item.path,
          commit: item.commit,
          ...(item.found_on === undefined
            ? {}
            : { found_on: [...item.found_on] }),
        };
      }
      return {
        kind: "tool",
        server: item.server,
        ...(item.package === undefined ? {} : { package: item.package }),
        ...(item.url === undefined ? {} : { url: item.url }),
        tools: item.tools.map((tool) => ({
          name: tool.name,
          fingerprint: tool.fingerprint,
        })),
      };
    }),
  };
}

function makeSelectedEntry(belt, extra = {}) {
  return {
    id: "d".repeat(64),
    origin: "saved",
    name: belt.name,
    version: belt.version,
    storedAt: "2026-12-31T00:00:00.000Z",
    belt,
    ...extra,
  };
}

function makeLibraryEntry(text) {
  return {
    id: "d".repeat(64),
    origin: "saved",
    name: "site-collision-fixture",
    version: "1.0.0",
    storedAt: "2026-12-31T00:00:00.000Z",
    text,
  };
}

function makeLibraryReader(entries) {
  return {
    async list() {
      return { entries, unreadable: [] };
    },
  };
}

function roundTripVariant(labelSet) {
  const rawFixture = makeLocalFixture(labelSet);
  const exported = buildAllowlistedExport(rawFixture);
  const exportedText = JSON.stringify(exported, null, 2);
  const parsed = readBelt(exportedText, "local");
  assert.equal(parsed.ok, true);
  if (!parsed.ok) {
    throw new Error(
      `round-trip parse failed: ${JSON.stringify(parsed.problems)}`,
    );
  }
  return { rawFixture, exported, exportedText, belt: parsed.belt };
}

test("colliding and moved discovery labels keep warnings and picker locations on the actual affected items", () => {
  const baseline = roundTripVariant(LABEL_SETS.baseline);
  const colliding = roundTripVariant(LABEL_SETS.colliding);
  const moved = roundTripVariant(LABEL_SETS.moved);

  const variants = [
    ["baseline", baseline, LABEL_SETS.baseline],
    ["colliding", colliding, LABEL_SETS.colliding],
    ["moved", moved, LABEL_SETS.moved],
  ];

  const revisions = [];
  const warningSnapshots = [];

  for (const [label, variant, expectedLabels] of variants) {
    assert.equal(
      variant.exportedText.includes(OMISSION_CONTROL),
      false,
      `${label} exported text must omit extra local field`,
    );
    assert.equal(
      JSON.stringify(variant.belt).includes(OMISSION_CONTROL),
      false,
      `${label} parsed belt must not contain extra local field`,
    );

    // Commits, fingerprints, server origins, and allowed discovery labels survive round trip.
    assert.equal(variant.belt.items.length, 4);
    assert.deepEqual(variant.belt.items[0], {
      kind: "skill",
      name: "skill-private",
      repo: PRIVATE_REPO,
      path: "skills/private-audit",
      commit: COMMIT_PRIVATE,
      found_on: expectedLabels.privateSkill,
    });
    assert.deepEqual(variant.belt.items[1], {
      kind: "tool",
      server: "srv-addressless",
      tools: [
        { name: "local_inspect", fingerprint: FP_LOCAL_1 },
        { name: "local_patch", fingerprint: FP_LOCAL_2 },
      ],
    });
    assert.deepEqual(variant.belt.items[2], {
      kind: "skill",
      name: "skill-public",
      repo: PUBLIC_REPO,
      path: "skills/public-guide",
      commit: COMMIT_PUBLIC,
      found_on: expectedLabels.publicSkill,
    });
    assert.deepEqual(variant.belt.items[3], {
      kind: "tool",
      server: "srv-portable",
      package: "npm:@owner-public/srv-portable@1.2.3",
      tools: [{ name: "remote_check", fingerprint: FP_REMOTE }],
    });

    const entryWithExtra = makeSelectedEntry(variant.rawFixture, {
      local_note: OMISSION_CONTROL,
    });
    const entryRoundTrip = makeSelectedEntry(variant.belt);
    assert.equal(
      computeExportEntryRevision(entryWithExtra),
      computeExportEntryRevision(entryRoundTrip),
      `${label} revision must ignore extra local fields`,
    );

    const review = reviewExportPortability({
      entry: entryWithExtra,
      repositoryVisibility: VISIBILITY,
    });
    assert.equal(review.status, "warnings");
    assert.equal(review.exported, false);
    assert.equal(JSON.stringify(review).includes(OMISSION_CONTROL), false);

    assert.deepEqual(
      review.warnings.map((w) =>
        w.code === "private_repository_skill"
          ? [w.code, w.skillName, w.repo, w.path, w.commit, w.visibility]
          : [w.code, w.server, w.originKind, w.affectedTools],
      ),
      [
        [
          "private_repository_skill",
          "skill-private",
          PRIVATE_REPO,
          "skills/private-audit",
          COMMIT_PRIVATE,
          "private",
        ],
        [
          "non_portable_server_origin",
          "srv-addressless",
          "missing",
          ["local_inspect", "local_patch"],
        ],
      ],
    );

    revisions.push(review.entryRevision);
    warningSnapshots.push(review.warnings);

    const located = locateExportWarningsInSelectedBelt(review, entryRoundTrip);
    assert.equal(located.status, "matched");
    assert.equal(located.exported, false);
    assert.deepEqual(
      located.locations.map((loc) => [
        loc.itemPosition,
        loc.warning.code,
        loc.affectedToolPositions,
      ]),
      [
        [1, "private_repository_skill", []],
        [2, "non_portable_server_origin", [1, 2]],
      ],
    );
    assert.deepEqual(located.locations[0].skill, {
      folder: "skills/private-audit",
      pin: COMMIT_PRIVATE,
      visibility: "private",
    });

    const page = renderPage(renderExportWarningItemLocations(located));
    assert.match(page, /Belt item 1/);
    assert.match(page, /skills\/private-audit/);
    assert.match(page, /visibility: private/);
    assert.match(page, /Belt item 2/);
    assert.match(page, /srv-addressless/);
    assert.match(page, /Affected tool positions: 1, 2/);
    assert.doesNotMatch(page, /skills\/public-guide/);
    assert.doesNotMatch(page, /srv-portable/);
    assert.equal(page.includes(OMISSION_CONTROL), false);

    const manifest = buildExportWarningManifestOrder(entryRoundTrip, review);
    assert.deepEqual(
      manifest.map((row) => [
        row.itemIndex,
        row.kind,
        row.name,
        row.warning?.code ?? null,
      ]),
      [
        [0, "skill", "skill-private", "private_repository_skill"],
        [1, "tool", "local_inspect", "non_portable_server_origin"],
        [1, "tool", "local_patch", "non_portable_server_origin"],
        [2, "skill", "skill-public", null],
        [3, "tool", "remote_check", null],
      ],
    );
  }

  // Varying or moving only found_on preserves revision, warnings, and all pins.
  assert.equal(revisions[0], revisions[1]);
  assert.equal(revisions[1], revisions[2]);
  assert.deepEqual(warningSnapshots[0], warningSnapshots[1]);
  assert.deepEqual(warningSnapshots[1], warningSnapshots[2]);

  for (const [left, right] of [
    [baseline.belt, colliding.belt],
    [colliding.belt, moved.belt],
  ]) {
    const crosscheck = crosscheckExportPins(left, right);
    assert.equal(crosscheck.matches, true);
    assert.deepEqual(crosscheck.localServers, ["srv-addressless"]);
    assert.deepEqual(crosscheck.changedCommits, []);
    assert.deepEqual(crosscheck.changedFingerprints, []);
    assert.deepEqual(crosscheck.changedServerOrigins, []);
  }
});

test("swapping colliding discovery labels between skills reports found_on_changed only on those skills", async () => {
  const colliding = roundTripVariant(LABEL_SETS.colliding);
  const moved = roundTripVariant(LABEL_SETS.moved);

  const started = startExportWarningRevisionReview(
    makeLibraryEntry(colliding.exportedText),
    VISIBILITY,
  );
  assert.equal(started.ok, true);
  if (!started.ok) return;

  const returned = await returnReviewedExportSelection(
    started.review,
    makeLibraryReader([makeLibraryEntry(moved.exportedText)]),
    { repositoryVisibility: VISIBILITY },
  );

  assert.equal(returned.status, "re-review-required");
  assert.equal(returned.completed, false);
  assert.equal(returned.exported, false);
  assert.equal(returned.changes.text, true);
  assert.equal(returned.changes.visibility, false);
  assert.equal(returned.changes.revision, false);

  assert.deepEqual(
    returned.affectedItems.map((item) => [
      item.kind,
      item.kind === "skill" ? item.name : item.server,
      item.reasons,
      item.warningCodes,
    ]),
    [
      [
        "skill",
        "skill-private",
        ["found_on_changed"],
        ["private_repository_skill"],
      ],
      ["skill", "skill-public", ["found_on_changed"], []],
    ],
  );
  assert.deepEqual(
    returned.warnings.map((w) =>
      w.code === "private_repository_skill"
        ? [w.code, w.skillName]
        : [w.code, w.server],
    ),
    [
      ["private_repository_skill", "skill-private"],
      ["non_portable_server_origin", "srv-addressless"],
    ],
  );
});

test("extra local omission-control field is rejected in raw belt text and stripped by allowlisted export", () => {
  const raw = makeLocalFixture(LABEL_SETS.colliding);
  const rawCheck = readBelt(JSON.stringify(raw), "local");
  assert.equal(rawCheck.ok, false);

  const exported = buildAllowlistedExport(raw);
  const roundTrip = readBelt(JSON.stringify(exported), "local");
  assert.equal(roundTrip.ok, true);
  if (!roundTrip.ok) return;

  assert.equal("local_note" in roundTrip.belt, false);
  assert.equal(roundTrip.belt.description, raw.description);
  assert.equal(roundTrip.belt.license, raw.license);
  assert.deepEqual(roundTrip.belt.tasks, raw.tasks);
  assert.equal(roundTrip.belt.category, raw.category);
  for (const item of roundTrip.belt.items) {
    assert.equal("local_note" in item, false);
    if (item.kind === "tool") {
      for (const tool of item.tools) {
        assert.equal("local_note" in tool, false);
      }
    }
  }
});
