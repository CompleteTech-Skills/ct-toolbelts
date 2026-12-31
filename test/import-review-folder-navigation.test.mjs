import test from "node:test";
import assert from "node:assert/strict";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_JUMP_ACTION,
  IMPORT_REVIEW_OVERVIEW_ACTION,
  buildImportFolderDestinations,
  buildImportFolderGroups,
  importReviewFolderNavigationView,
  readImportReviewFolderAction,
} from "../packages/picker/src/import-review-folder-navigation.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FINGERPRINT_A = `sha256:${"1".repeat(64)}`;
const FINGERPRINT_B = `sha256:${"2".repeat(64)}`;

function skillRow(name, repo, path, commit, provider = "example") {
  return { kind: "skill", name, provider, repo, path, commit };
}

function toolRow(
  server,
  tool,
  address = "https://tools.example/mcp",
  fingerprint = FINGERPRINT_A,
) {
  return { kind: "tool", server, tool, address, fingerprint };
}

function makePreview(rows, options = {}) {
  const name = options.name ?? "demo-belt";
  const version = options.version ?? "1.0.0";
  const description =
    options.description === undefined
      ? "Synthetic preview"
      : options.description;
  const text =
    options.text ??
    `name: ${name}\nversion: ${version}\nrows: ${rows.length}\n${JSON.stringify(rows)}`;
  return {
    status: "preview",
    belt: {
      format_version: 1,
      name,
      version,
      items: [],
    },
    text,
    description,
    rows,
  };
}

function snapshot(value) {
  return JSON.stringify(value);
}

test("keeps repeated skill names distinct using ImportRow identities and positions", () => {
  const rows = [
    skillRow("audit", "github.com/acme/one", "skills/alpha", COMMIT_A, "acme"),
    skillRow("audit", "github.com/acme/one", "skills/beta", COMMIT_A, "acme"),
    skillRow("audit", "github.com/acme/two", "skills/alpha", COMMIT_B, "acme"),
  ];
  const preview = makePreview(rows);
  const destinations = buildImportFolderDestinations(preview.rows);
  const groups = buildImportFolderGroups(preview.rows);

  assert.equal(destinations.length, 3);
  assert.equal(new Set(destinations.map((d) => d.id)).size, 3);
  assert.deepEqual(
    destinations.map((d) => ({
      rowPosition: d.rowPosition,
      repo: d.repo,
      path: d.path,
      commit: d.commit,
    })),
    [
      {
        rowPosition: 1,
        repo: "github.com/acme/one",
        path: "skills/alpha",
        commit: COMMIT_A,
      },
      {
        rowPosition: 2,
        repo: "github.com/acme/one",
        path: "skills/beta",
        commit: COMMIT_A,
      },
      {
        rowPosition: 3,
        repo: "github.com/acme/two",
        path: "skills/alpha",
        commit: COMMIT_B,
      },
    ],
  );
  assert.deepEqual(
    groups.map((g) => ({
      repository: g.repository,
      count: g.destinations.length,
    })),
    [
      { repository: "github.com/acme/one", count: 2 },
      { repository: "github.com/acme/two", count: 1 },
    ],
  );
});

test("keeps several commits of the same folder distinct", () => {
  const rows = [
    skillRow("shared", "github.com/acme/repo", "skills/shared", COMMIT_A),
    skillRow("shared", "github.com/acme/repo", "skills/shared", COMMIT_B),
    skillRow("shared", "github.com/acme/repo", "skills/shared", COMMIT_A),
  ];
  const preview = makePreview(rows);
  const destinations = buildImportFolderDestinations(preview.rows);

  assert.equal(destinations.length, 3);
  assert.equal(new Set(destinations.map((d) => d.id)).size, 3);
  assert.deepEqual(
    destinations.map((d) => ({ rowPosition: d.rowPosition, commit: d.commit })),
    [
      { rowPosition: 1, commit: COMMIT_A },
      { rowPosition: 2, commit: COMMIT_B },
      { rowPosition: 3, commit: COMMIT_A },
    ],
  );

  const html = renderNodes(importReviewFolderNavigationView(preview).body);
  assert.match(html, new RegExp(COMMIT_A));
  assert.match(html, new RegExp(COMMIT_B));
});

test("preserves one-based review positions and tool details with interleaved tool rows", () => {
  const rows = [
    toolRow(
      "alpha-server",
      "check_first",
      "https://alpha.example/mcp",
      FINGERPRINT_A,
    ),
    skillRow("first", "github.com/acme/repo", "skills/first", COMMIT_A),
    toolRow("beta-server", "check_middle", null, FINGERPRINT_B),
    skillRow("second", "github.com/acme/repo", "skills/second", COMMIT_C),
  ];
  const preview = makePreview(rows);
  const before = snapshot(preview);
  const destinations = buildImportFolderDestinations(preview.rows);

  assert.deepEqual(
    destinations.map((d) => ({ rowPosition: d.rowPosition, path: d.path })),
    [
      { rowPosition: 2, path: "skills/first" },
      { rowPosition: 4, path: "skills/second" },
    ],
  );

  const binding = importPreviewBinding(preview);
  const selected = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_JUMP_ACTION],
      previewId: [binding],
      destinationId: [destinations[1].id],
    },
    preview,
  );

  assert.equal(selected.status, "selected");
  assert.equal(selected.destination.rowPosition, 4);
  assert.equal(selected.previewId, binding);
  assert.equal(snapshot(preview), before);

  const page = renderPage(selected.view);
  assert.match(page, /Folder contents/);
  assert.match(page, /Preview row 4 of 4/);
  assert.match(page, /Return to overview/);
  assert.match(page, /Preview items \(4\)/);
  assert.match(page, /check_first/);
  assert.match(page, /alpha-server/);
  assert.match(page, /https:\/\/alpha\.example\/mcp/);
  assert.match(page, /check_middle/);
  assert.match(page, /beta-server/);
  assert.match(page, /Address not provided/);
  assert.match(page, new RegExp(FINGERPRINT_A));
  assert.match(page, new RegExp(FINGERPRINT_B));
  assert.match(page, new RegExp(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(page, new RegExp(IMPORT_REVIEW_CANCEL_ACTION));
  assert.match(page, /aria-current="true"/);

  // Ordering of the complete item list remains unchanged.
  const tableHtml = page.slice(page.indexOf("Preview items (4)"));
  assert.ok(
    tableHtml.indexOf("check_first") < tableHtml.indexOf("skills/first"),
  );
  assert.ok(
    tableHtml.indexOf("skills/first") < tableHtml.indexOf("check_middle"),
  );
  assert.ok(
    tableHtml.indexOf("check_middle") < tableHtml.indexOf("skills/second"),
  );

  // Return to overview keeps complete list, tool details, and controls.
  const overview = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_OVERVIEW_ACTION],
      previewId: [binding],
    },
    preview,
    { selectedDestinationId: destinations[1].id },
  );
  assert.equal(overview.status, "overview");
  const overviewHtml = renderPage(overview.view);
  assert.match(overviewHtml, /Returned to import review overview/);
  assert.doesNotMatch(overviewHtml, /id="selected-folder-position"/);
  assert.match(overviewHtml, /Preview items \(4\)/);
  assert.match(overviewHtml, /check_middle/);
  assert.match(overviewHtml, new RegExp(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(overviewHtml, new RegExp(IMPORT_REVIEW_CANCEL_ACTION));
});

test("omits folder contents for a tools-only file and rejects jump attempts", () => {
  const rows = [
    toolRow(
      "solo-server",
      "run_scan",
      "https://solo.example/mcp",
      FINGERPRINT_A,
    ),
    toolRow("solo-server", "read_log", null, FINGERPRINT_B),
  ];
  const preview = makePreview(rows, { name: "tools-only-belt" });
  const binding = importPreviewBinding(preview);

  assert.deepEqual(buildImportFolderDestinations(preview.rows), []);
  assert.deepEqual(buildImportFolderGroups(preview.rows), []);

  const view = importReviewFolderNavigationView(preview, {
    selectedDestinationId: "nonexistent-id",
  });
  const html = renderPage(view);
  assert.doesNotMatch(html, /Folder contents/);
  assert.doesNotMatch(html, new RegExp(IMPORT_REVIEW_JUMP_ACTION));
  assert.match(html, /Preview items \(2\)/);
  assert.match(html, /run_scan/);
  assert.match(html, /read_log/);
  assert.match(html, /Address not provided/);
  assert.match(html, new RegExp(IMPORT_REVIEW_CONTINUE_ACTION));
  assert.match(html, new RegExp(IMPORT_REVIEW_CANCEL_ACTION));

  const rejected = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_JUMP_ACTION],
      previewId: [binding],
      destinationId: ["nonexistent-id"],
    },
    preview,
  );
  assert.equal(rejected.status, "refreshed");
  assert.equal(rejected.reason, "invalid-destination");
});

test("rebuilds destinations and enforces importPreviewBinding when preview is replaced during review", () => {
  const firstPreview = makePreview(
    [
      skillRow("one", "github.com/acme/repo", "skills/one", COMMIT_A),
      skillRow("two", "github.com/acme/repo", "skills/two", COMMIT_A),
    ],
    { name: "belt-v1", version: "1.0.0" },
  );
  const replacedPreview = makePreview(
    [
      skillRow("one", "github.com/acme/repo", "skills/one", COMMIT_B),
      skillRow("three", "github.com/other/repo", "skills/three", COMMIT_C),
    ],
    { name: "belt-v2", version: "2.0.0" },
  );

  const firstBinding = importPreviewBinding(firstPreview);
  const replacedBinding = importPreviewBinding(replacedPreview);
  assert.notEqual(firstBinding, replacedBinding);

  const firstDestinations = buildImportFolderDestinations(firstPreview.rows);
  const replacedDestinations = buildImportFolderDestinations(
    replacedPreview.rows,
  );
  assert.notEqual(firstDestinations[0].id, replacedDestinations[0].id);

  // Stale jump action from first preview is refused against replaced preview.
  const staleJump = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_JUMP_ACTION],
      previewId: [firstBinding],
      destinationId: [firstDestinations[0].id],
    },
    replacedPreview,
  );
  assert.equal(staleJump.status, "refreshed");
  assert.equal(staleJump.reason, "invalid-preview-binding");
  const staleJumpHtml = renderPage(staleJump.view);
  assert.match(staleJumpHtml, /belt-v2/);
  assert.match(staleJumpHtml, /skills\/three/);
  assert.doesNotMatch(staleJumpHtml, /skills\/two/);

  // New binding with stale destination ID is also refused.
  const staleDestination = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_JUMP_ACTION],
      previewId: [replacedBinding],
      destinationId: [firstDestinations[1].id],
    },
    replacedPreview,
  );
  assert.equal(staleDestination.status, "refreshed");
  assert.equal(staleDestination.reason, "invalid-destination");

  // Stale continue action is refused and retains importPreviewBinding checks.
  const staleContinue = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [firstBinding],
    },
    replacedPreview,
  );
  assert.equal(staleContinue.status, "refreshed");
  assert.equal(staleContinue.reason, "invalid-preview-binding");

  // Valid continue action for the replaced preview still succeeds unchanged.
  const validContinue = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [replacedBinding],
    },
    replacedPreview,
  );
  assert.equal(validContinue.status, "continue");
  assert.equal(validContinue.previewId, replacedBinding);
  assert.equal(validContinue.preview, replacedPreview);

  // Valid cancel action still cancels cleanly.
  const cancelled = readImportReviewFolderAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    replacedPreview,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(renderPage(cancelled.view), /Import cancelled/);
});

test("rejects malformed actions, duplicate parameters, and non-preview results", () => {
  const preview = makePreview([
    skillRow("one", "github.com/acme/repo", "skills/one", COMMIT_A),
  ]);
  const binding = importPreviewBinding(preview);
  const destination = buildImportFolderDestinations(preview.rows)[0];

  assert.equal(
    readImportReviewFolderAction(null, preview).reason,
    "invalid-action",
  );
  assert.equal(
    readImportReviewFolderAction(
      { action: ["unknown-action"], previewId: [binding] },
      preview,
    ).reason,
    "invalid-action",
  );
  assert.equal(
    readImportReviewFolderAction(
      {
        action: [IMPORT_REVIEW_JUMP_ACTION],
        previewId: [binding, binding],
        destinationId: [destination.id],
      },
      preview,
    ).reason,
    "invalid-preview-binding",
  );
  assert.equal(
    readImportReviewFolderAction(
      {
        action: [IMPORT_REVIEW_JUMP_ACTION],
        previewId: [binding],
        destinationId: [destination.id, destination.id],
      },
      preview,
    ).reason,
    "invalid-destination",
  );

  const failed = {
    status: "failed",
    reason: "unreachable",
    message: "Offline.",
  };
  const failedJump = readImportReviewFolderAction(
    {
      action: [IMPORT_REVIEW_JUMP_ACTION],
      previewId: [binding],
      destinationId: [destination.id],
    },
    failed,
  );
  assert.equal(failedJump.status, "refreshed");
  assert.equal(failedJump.reason, "not-previewable");
  assert.match(renderPage(failedJump.view), /Offline\./);
});
