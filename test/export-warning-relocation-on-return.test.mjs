import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  locateExportWarningsInSelectedBelt,
  renderExportWarningItemLocations,
} from "../packages/picker/src/export-warning-item-locations.ts";
import {
  cancelExportWarningRevisionReturn,
  returnReviewedExportSelection,
  startExportWarningRevisionReview,
} from "../packages/picker/src/export-warning-revision-return.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 = `sha256:${"a".repeat(64)}`;
const FP_2 = `sha256:${"b".repeat(64)}`;
const FP_3 = `sha256:${"c".repeat(64)}`;
const FP_4 = `sha256:${"d".repeat(64)}`;

const VISIBILITY = {
  "github.com/example-org/alpha-skills": "private",
  "github.com/example-org/beta-skills": "private",
};

const SKILL_ALPHA = {
  kind: "skill",
  name: "site-check",
  repo: "github.com/example-org/alpha-skills",
  path: "skills/site-check",
  commit: COMMIT_A,
};

const SKILL_BETA = {
  kind: "skill",
  name: "site-check-docs",
  repo: "github.com/example-org/beta-skills",
  path: "skills/site-check-docs",
  commit: COMMIT_B,
};

const ADDRESSLESS_SERVER = {
  kind: "tool",
  server: "local-helper",
  tools: [
    { name: "scan_files", fingerprint: FP_1 },
    { name: "lint_links", fingerprint: FP_2 },
    { name: "format_report", fingerprint: FP_3 },
  ],
};

const PORTABLE_SERVER = {
  kind: "tool",
  server: "portable-tools",
  package: "npm:@example-org/portable-tools@1.0.0",
  tools: [{ name: "check_status", fingerprint: FP_4 }],
};

function makeEntry(items, overrides = {}) {
  const version = overrides.version ?? "1.0.0";
  const name = overrides.name ?? "relocation-belt";
  const text = JSON.stringify(
    {
      format_version: 1,
      name,
      version,
      items,
    },
    null,
    2,
  );
  return {
    id: overrides.id ?? `saved:${name}`,
    origin: "saved",
    name,
    version,
    storedAt: overrides.storedAt ?? "2026-12-30T10:00:00.000Z",
    text,
  };
}

function toSelectedEntry(entry) {
  const parsed = readBelt(entry.text, "local");
  assert.equal(parsed.ok, true);
  return {
    id: entry.id,
    origin: entry.origin,
    name: entry.name,
    version: entry.version,
    storedAt: entry.storedAt,
    belt: parsed.belt,
  };
}

function makeLibrary(entries) {
  return {
    async list() {
      return { entries, unreadable: [] };
    },
  };
}

function originalItems() {
  return [SKILL_ALPHA, ADDRESSLESS_SERVER, PORTABLE_SERVER, SKILL_BETA];
}

function reorganizedItems() {
  return [SKILL_BETA, PORTABLE_SERVER, SKILL_ALPHA, ADDRESSLESS_SERVER];
}

function renderedLineForItem(rendered, itemPosition) {
  const line = rendered
    .match(/<p(?:\s[^>]*)?>.*?<\/p>/gs)
    ?.find((candidate) => candidate.includes(`Belt item ${itemPosition}:`));
  assert.ok(line, `expected rendered line for belt item ${itemPosition}`);
  return line;
}

test("reordering skills and moving an addressless server requires renewed review and updates item positions", async () => {
  const original = makeEntry(originalItems());
  const started = startExportWarningRevisionReview(original, VISIBILITY);
  assert.equal(started.ok, true);

  const originalLocated = locateExportWarningsInSelectedBelt(
    started.review.preflight,
    toSelectedEntry(original),
  );
  assert.equal(originalLocated.status, "matched");
  assert.deepEqual(
    originalLocated.locations.map((location) => location.itemPosition),
    [1, 2, 4],
  );

  const reorganized = makeEntry(reorganizedItems(), {
    version: original.version,
  });
  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([reorganized]),
  );

  assert.equal(result.status, "re-review-required");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.exported, false);
  assert.deepEqual(result.actions, ["review-again", "cancel"]);
  assert.equal(result.changes.version, false);
  assert.equal(result.changes.origin, false);
  assert.equal(result.changes.visibility, false);
  assert.equal(result.changes.text, true);
  assert.equal(result.changes.revision, true);
  assert.equal(
    result.currentPreflight.warnings.length,
    result.previousPreflight.warnings.length,
  );
  assert.equal(result.warnings.length, 3);

  const currentSelected = toSelectedEntry(reorganized);

  const stale = locateExportWarningsInSelectedBelt(
    result.previousPreflight,
    currentSelected,
  );
  assert.equal(stale.status, "stale");
  assert.equal(stale.readOnly, true);
  assert.equal(stale.exported, false);
  assert.deepEqual(stale.locations, []);
  assert.doesNotMatch(
    renderPage(renderExportWarningItemLocations(stale)),
    /Belt item [1-4]/,
  );

  const relocated = locateExportWarningsInSelectedBelt(
    result.currentPreflight,
    currentSelected,
  );
  assert.equal(relocated.status, "matched");
  assert.equal(relocated.readOnly, true);
  assert.equal(relocated.exported, false);
  assert.deepEqual(
    relocated.locations.map((location) => [
      location.itemPosition,
      location.warning.code,
      location.warning.code === "non_portable_server_origin"
        ? location.warning.server
        : location.warning.skillName,
      location.warning.code === "non_portable_server_origin"
        ? location.warning.originKind
        : location.warning.repo,
      location.affectedToolPositions,
    ]),
    [
      [
        1,
        "private_repository_skill",
        "site-check-docs",
        "github.com/example-org/beta-skills",
        [],
      ],
      [
        3,
        "private_repository_skill",
        "site-check",
        "github.com/example-org/alpha-skills",
        [],
      ],
      [4, "non_portable_server_origin", "local-helper", "missing", [1, 2, 3]],
    ],
  );

  const rendered = renderPage(renderExportWarningItemLocations(relocated));
  const item1Line = renderedLineForItem(rendered, 1);
  assert.match(item1Line, /site-check-docs/);
  assert.match(item1Line, /github\.com\/example-org\/beta-skills/);
  assert.match(item1Line, /skills\/site-check-docs/);
  assert.ok(item1Line.includes(COMMIT_B));
  assert.match(item1Line, /visibility: private/);

  const item3Line = renderedLineForItem(rendered, 3);
  assert.match(item3Line, /site-check/);
  assert.doesNotMatch(item3Line, /site-check-docs/);
  assert.match(item3Line, /github\.com\/example-org\/alpha-skills/);
  assert.match(item3Line, /skills\/site-check/);
  assert.ok(item3Line.includes(COMMIT_A));
  assert.match(item3Line, /visibility: private/);

  const item4Line = renderedLineForItem(rendered, 4);
  assert.match(item4Line, /local-helper/);
  assert.match(item4Line, /Affected tool positions: 1, 2, 3\./);
  assert.doesNotMatch(rendered, /portable-tools/);
});

test("unchanged saved belt completes return with original item positions", async () => {
  const original = makeEntry(originalItems());
  const started = startExportWarningRevisionReview(original, VISIBILITY);
  assert.equal(started.ok, true);

  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([original]),
  );

  assert.equal(result.status, "completed");
  assert.equal(result.completed, true);
  assert.equal(result.exported, false);
  assert.equal(result.selection.exported, false);
  assert.equal(result.selection.entry.id, original.id);
  assert.deepEqual(result.changes, {
    version: false,
    origin: false,
    text: false,
    visibility: false,
    revision: false,
  });
  assert.deepEqual(result.affectedItems, []);
  assert.equal(result.warnings.length, 3);

  const located = locateExportWarningsInSelectedBelt(
    result.selection.preflight,
    toSelectedEntry(result.selection.entry),
  );
  assert.equal(located.status, "matched");
  assert.equal(located.exported, false);
  assert.deepEqual(
    located.locations.map((location) => location.itemPosition),
    [1, 2, 4],
  );
});

test("missing saved copy returns missing without completing selection or exporting", async () => {
  const original = makeEntry(originalItems());
  const started = startExportWarningRevisionReview(original, VISIBILITY);
  assert.equal(started.ok, true);

  const result = await returnReviewedExportSelection(
    started.review,
    makeLibrary([]),
  );

  assert.equal(result.status, "missing");
  assert.equal(result.completed, false);
  assert.equal(result.selection, null);
  assert.equal(result.currentPreflight, null);
  assert.equal(result.exported, false);
  assert.deepEqual(result.actions, ["cancel", "retry"]);
  assert.equal(result.warnings.length, 3);
  assert.deepEqual(result.affectedItems, []);
});

test("cancelled return completes nothing and yields no warning locations", async () => {
  const original = makeEntry(originalItems());
  const started = startExportWarningRevisionReview(original, VISIBILITY);
  assert.equal(started.ok, true);

  const viaOption = await returnReviewedExportSelection(
    started.review,
    makeLibrary([original]),
    { cancel: true },
  );
  assert.equal(viaOption.status, "cancelled");
  assert.equal(viaOption.completed, false);
  assert.equal(viaOption.selection, null);
  assert.equal(viaOption.exported, false);
  assert.deepEqual(viaOption.warnings, []);
  assert.deepEqual(viaOption.affectedItems, []);
  assert.deepEqual(viaOption.actions, []);

  const optionLocated = locateExportWarningsInSelectedBelt(
    viaOption.currentPreflight,
    toSelectedEntry(original),
  );
  assert.equal(optionLocated.status, "cancelled");
  assert.equal(optionLocated.exported, false);
  assert.deepEqual(optionLocated.locations, []);

  const controller = new AbortController();
  controller.abort();
  const viaSignal = await returnReviewedExportSelection(
    started.review,
    makeLibrary([original]),
    { signal: controller.signal },
  );
  assert.equal(viaSignal.status, "cancelled");
  assert.equal(viaSignal.completed, false);
  assert.equal(viaSignal.selection, null);
  assert.equal(viaSignal.exported, false);

  const direct = cancelExportWarningRevisionReturn(started.review);
  assert.equal(direct.status, "cancelled");
  assert.equal(direct.exported, false);
  const directLocated = locateExportWarningsInSelectedBelt(
    direct.currentPreflight,
    toSelectedEntry(original),
  );
  assert.equal(directLocated.status, "cancelled");
  assert.deepEqual(directLocated.locations, []);
});
