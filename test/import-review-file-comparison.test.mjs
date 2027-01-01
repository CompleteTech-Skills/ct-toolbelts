import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  IMPORT_REVIEW_COMPARE_SELECT_ACTION,
  compareImportPreviewFiles,
  importReviewFileComparisonView,
  readImportReviewFileComparisonAction,
  readImportReviewFileSelection,
} from "../packages/picker/src/import-review-file-comparison.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

function makeFileDeps(text) {
  const bytes = new TextEncoder().encode(text);
  return {
    async openFile() {
      return {
        isFile: true,
        chunks: (async function* () {
          yield bytes;
        })(),
      };
    },
    async fetch() {
      throw new Error("fetch must never be called for local file previews");
    },
  };
}

function makeUnreadableDeps(code = "ENOENT") {
  return {
    async openFile() {
      const error = new Error(`Cannot read file (${code})`);
      error.code = code;
      throw error;
    },
    async fetch() {
      throw new Error("fetch must never be called for local file previews");
    },
  };
}

async function openPreview(filePath, yamlText) {
  const result = await previewImport(
    { kind: "file", path: filePath },
    makeFileDeps(yamlText),
  );
  assert.equal(result.status, "preview");
  return result;
}

const BELT_SAME_VERSION_LEFT = `format_version: 1
name: shared-belt
version: 1.0.0
description: Left candidate belt.
items:
  - kind: skill
    name: check-site
    repo: github.com/org-a/skills
    path: skills/check-site
    commit: ${COMMIT_A}
  - kind: tool
    server: site-tools
    package: npm:@org-a/site-tools@1.0.0
    tools:
      - name: scan_links
        fingerprint: ${FP_1}
`;

const BELT_SAME_VERSION_RIGHT = `format_version: 1
name: shared-belt
version: 1.0.0
description: Right candidate belt.
items:
  - kind: skill
    name: check-site
    repo: github.com/org-b/skills
    path: tools/check-site-alt
    commit: ${COMMIT_B}
  - kind: tool
    server: site-tools
    url: https://tools.org-b.example/mcp
    tools:
      - name: scan_links
        fingerprint: ${FP_2}
`;

const BELT_REORDERED_RIGHT = `format_version: 1
name: shared-belt
version: 1.0.0
description: Left candidate belt.
items:
  - kind: tool
    server: site-tools
    package: npm:@org-a/site-tools@1.0.0
    tools:
      - name: scan_links
        fingerprint: ${FP_1}
  - kind: skill
    name: check-site
    repo: github.com/org-a/skills
    path: skills/check-site
    commit: ${COMMIT_A}
`;

test("compares two files side by side and distinguishes repos, folder pins, and tool addresses at the same version", async () => {
  const left = {
    label: "candidate-a.yaml",
    result: await openPreview(
      "/tmp/a/candidate-a.yaml",
      BELT_SAME_VERSION_LEFT,
    ),
  };
  const right = {
    label: "candidate-b.yaml",
    result: await openPreview(
      "/tmp/b/candidate-b.yaml",
      BELT_SAME_VERSION_RIGHT,
    ),
  };

  const leftSnapshot = structuredClone(left);
  const rightSnapshot = structuredClone(right);

  const comparison = compareImportPreviewFiles(left, right);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.sameBeltNameAndVersion, true);
  assert.equal(comparison.sameContentBinding, false);
  assert.equal(comparison.itemsEquivalent, false);
  assert.equal(comparison.orderChanged, false);

  assert.deepEqual(comparison.repositories.onlyLeft, [
    "github.com/org-a/skills",
  ]);
  assert.deepEqual(comparison.repositories.onlyRight, [
    "github.com/org-b/skills",
  ]);
  assert.deepEqual(comparison.repositories.shared, []);

  assert.equal(comparison.folderPins.onlyLeft.length, 1);
  assert.equal(comparison.folderPins.onlyRight.length, 1);
  assert.equal(comparison.folderPins.onlyLeft[0].path, "skills/check-site");
  assert.equal(comparison.folderPins.onlyLeft[0].commit, COMMIT_A);
  assert.equal(comparison.folderPins.onlyRight[0].path, "tools/check-site-alt");
  assert.equal(comparison.folderPins.onlyRight[0].commit, COMMIT_B);

  assert.equal(comparison.toolAddresses.onlyLeft.length, 1);
  assert.equal(comparison.toolAddresses.onlyRight.length, 1);
  assert.equal(
    comparison.toolAddresses.onlyLeft[0].address,
    "npm:@org-a/site-tools@1.0.0",
  );
  assert.equal(
    comparison.toolAddresses.onlyRight[0].address,
    "https://tools.org-b.example/mcp",
  );

  // Inputs are never mutated.
  assert.deepEqual(left, leftSnapshot);
  assert.deepEqual(right, rightSnapshot);

  const view = importReviewFileComparisonView(left, right);
  const html = renderPage(view);
  assert.ok(html.includes("candidate-a.yaml"));
  assert.ok(html.includes("candidate-b.yaml"));
  assert.ok(html.includes("shared-belt"));
  assert.ok(html.includes("1.0.0"));
  assert.ok(html.includes("github.com/org-a/skills"));
  assert.ok(html.includes("github.com/org-b/skills"));
  assert.ok(html.includes("skills/check-site"));
  assert.ok(html.includes("tools/check-site-alt"));
  assert.ok(html.includes(COMMIT_A));
  assert.ok(html.includes(COMMIT_B));
  assert.ok(html.includes("npm:@org-a/site-tools@1.0.0"));
  assert.ok(html.includes("https://tools.org-b.example/mcp"));
  assert.match(html, /same belt name and version/i);
  assert.ok(html.includes(IMPORT_REVIEW_COMPARE_SELECT_ACTION));
  assert.ok(html.includes(IMPORT_REVIEW_CANCEL_ACTION));
  // No continue button until a preview is explicitly selected.
  assert.ok(!html.includes(`value="${IMPORT_REVIEW_CONTINUE_ACTION}"`));
});

test("keeps continue action bound to one explicitly selected preview and supports switching", async () => {
  const left = {
    label: "left.yaml",
    result: await openPreview("/tmp/left.yaml", BELT_SAME_VERSION_LEFT),
  };
  const right = {
    label: "right.yaml",
    result: await openPreview("/tmp/right.yaml", BELT_SAME_VERSION_RIGHT),
  };
  const leftBinding = importPreviewBinding(left.result);
  const rightBinding = importPreviewBinding(right.result);
  assert.notEqual(leftBinding, rightBinding);

  // Refuses continue when no preview has been selected yet.
  const unselectedContinue = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["left"],
      previewId: [leftBinding],
    },
    left,
    right,
    { selectedSide: null },
  );
  assert.equal(unselectedContinue.status, "refreshed");
  assert.equal(unselectedContinue.reason, "invalid-preview-binding");

  // Explicitly select left preview.
  const pickLeft = readImportReviewFileSelection(
    {
      action: [IMPORT_REVIEW_COMPARE_SELECT_ACTION],
      side: ["left"],
    },
    left,
    right,
  );
  assert.deepEqual(pickLeft, { ok: true, side: "left" });

  // View shows continue action bound strictly to left preview.
  const leftView = importReviewFileComparisonView(left, right, {
    selectedSide: "left",
  });
  const leftHtml = renderUpdate(leftView).main;
  assert.ok(leftHtml.includes(`value="${IMPORT_REVIEW_CONTINUE_ACTION}"`));
  assert.ok(leftHtml.includes(`name="previewId" value="${leftBinding}"`));
  assert.ok(leftHtml.includes(`name="side" value="left"`));

  // Cross-submitting right's previewId while left is selected is refused.
  const wrongBinding = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["left"],
      previewId: [rightBinding],
    },
    left,
    right,
    { selectedSide: "left" },
  );
  assert.equal(wrongBinding.status, "refreshed");
  assert.equal(wrongBinding.reason, "invalid-preview-binding");

  // Cross-submitting wrong side while left is selected is refused.
  const wrongSide = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["right"],
      previewId: [rightBinding],
    },
    left,
    right,
    { selectedSide: "left" },
  );
  assert.equal(wrongSide.status, "refreshed");
  assert.equal(wrongSide.reason, "invalid-preview-binding");

  // Switch selection to right preview.
  const pickRight = readImportReviewFileSelection(
    {
      action: [IMPORT_REVIEW_COMPARE_SELECT_ACTION],
      side: ["right"],
    },
    left,
    right,
  );
  assert.deepEqual(pickRight, { ok: true, side: "right" });

  // Stale left submission is refused after switching to right.
  const staleLeft = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["left"],
      previewId: [leftBinding],
    },
    left,
    right,
    { selectedSide: "right" },
  );
  assert.equal(staleLeft.status, "refreshed");
  assert.equal(staleLeft.reason, "invalid-preview-binding");

  // Valid continue for right returns the exact existing review action shape only.
  const continued = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["right"],
      previewId: [rightBinding],
    },
    left,
    right,
    { selectedSide: "right" },
  );
  assert.deepEqual(Object.keys(continued).sort(), [
    "preview",
    "previewId",
    "status",
  ]);
  assert.equal(continued.status, "continue");
  assert.equal(continued.previewId, rightBinding);
  assert.equal(continued.preview, right.result);
});

test("cancels cleanly before or after selection with existing cancelled action result", async () => {
  const left = {
    label: "left.yaml",
    result: await openPreview("/tmp/left.yaml", BELT_SAME_VERSION_LEFT),
  };
  const right = {
    label: "right.yaml",
    result: await openPreview("/tmp/right.yaml", BELT_SAME_VERSION_RIGHT),
  };

  for (const selectedSide of [null, "left", "right"]) {
    const cancelled = readImportReviewFileComparisonAction(
      { action: [IMPORT_REVIEW_CANCEL_ACTION] },
      left,
      right,
      { selectedSide },
    );
    assert.deepEqual(Object.keys(cancelled).sort(), [
      "message",
      "status",
      "view",
    ]);
    assert.equal(cancelled.status, "cancelled");
    assert.match(cancelled.message, /No items were downloaded/i);
  }

  const invalidAction = readImportReviewFileComparisonAction(
    { action: ["something-else"] },
    left,
    right,
    { selectedSide: "left" },
  );
  assert.equal(invalidAction.status, "refreshed");
  assert.equal(invalidAction.reason, "invalid-action");
});

test("distinguishes equal filenames in separate folders even with identical content", async () => {
  const folderA = path.join("folder-a", "belt.yaml");
  const folderB = path.join("folder-b", "belt.yaml");
  assert.equal(path.basename(folderA), path.basename(folderB));

  const left = {
    label: path.basename(folderA),
    result: await openPreview(folderA, BELT_SAME_VERSION_LEFT),
  };
  const right = {
    label: path.basename(folderB),
    result: await openPreview(folderB, BELT_SAME_VERSION_RIGHT),
  };

  const comparison = compareImportPreviewFiles(left, right);
  assert.equal(comparison.equalLabels, true);
  assert.equal(comparison.sameContentBinding, false);

  const html = renderPage(importReviewFileComparisonView(left, right));
  assert.ok(html.includes("File A"));
  assert.ok(html.includes("File B"));
  assert.match(html, /same filename or label/i);

  // Even when both files have identical content, cross-side continue is refused.
  const identicalRight = {
    label: path.basename(folderB),
    result: await openPreview(folderB, BELT_SAME_VERSION_LEFT),
  };
  const sharedBinding = importPreviewBinding(left.result);
  const crossSide = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["right"],
      previewId: [sharedBinding],
    },
    left,
    identicalRight,
    { selectedSide: "left" },
  );
  assert.equal(crossSide.status, "refreshed");
  assert.equal(crossSide.reason, "invalid-preview-binding");
});

test("handles unreadable or invalid second file without blocking review of the readable first file", async () => {
  const left = {
    label: "readable.yaml",
    result: await openPreview("/tmp/readable.yaml", BELT_SAME_VERSION_LEFT),
  };
  const unreadableRight = {
    label: "missing.yaml",
    result: await previewImport(
      { kind: "file", path: "/tmp/missing.yaml" },
      makeUnreadableDeps("ENOENT"),
    ),
  };
  assert.equal(unreadableRight.result.status, "failed");

  const comparison = compareImportPreviewFiles(left, unreadableRight);
  assert.equal(comparison.status, "unavailable");
  assert.equal(comparison.itemsEquivalent, false);
  assert.equal(comparison.left.status, "preview");
  assert.equal(comparison.right.status, "failed");

  const html = renderPage(
    importReviewFileComparisonView(left, unreadableRight, {
      selectedSide: "left",
    }),
  );
  assert.ok(html.includes("readable.yaml"));
  assert.ok(html.includes("missing.yaml"));
  assert.match(html, /Belt file was not found/i);
  assert.ok(html.includes(`name="side" value="left"`));
  // Unreadable right side must not offer a select button.
  assert.ok(!html.includes(`name="side" value="right"`));

  // Attempting to select the unreadable side is refused.
  const pickRight = readImportReviewFileSelection(
    {
      action: [IMPORT_REVIEW_COMPARE_SELECT_ACTION],
      side: ["right"],
    },
    left,
    unreadableRight,
  );
  assert.equal(pickRight.ok, false);
  assert.equal(pickRight.reason, "not-previewable");

  // Attempting to continue with the unreadable side is refused.
  const continueRight = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["right"],
      previewId: [importPreviewBinding(left.result)],
    },
    left,
    unreadableRight,
    { selectedSide: "right" },
  );
  assert.equal(continueRight.status, "refreshed");
  assert.equal(continueRight.reason, "not-previewable");

  // Selecting and continuing the readable first file still works.
  const continueLeft = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["left"],
      previewId: [importPreviewBinding(left.result)],
    },
    left,
    unreadableRight,
    { selectedSide: "left" },
  );
  assert.equal(continueLeft.status, "continue");
  assert.equal(continueLeft.preview, left.result);
});

test("treats reordered equivalent items as equivalent without collapsing duplicates", async () => {
  const left = {
    label: "first-order.yaml",
    result: await openPreview("/tmp/first-order.yaml", BELT_SAME_VERSION_LEFT),
  };
  const right = {
    label: "reordered.yaml",
    result: await openPreview("/tmp/reordered.yaml", BELT_REORDERED_RIGHT),
  };

  const reordered = compareImportPreviewFiles(left, right);
  assert.equal(reordered.status, "compared");
  assert.equal(reordered.itemsEquivalent, true);
  assert.equal(reordered.orderChanged, true);
  assert.deepEqual(reordered.repositories.onlyLeft, []);
  assert.deepEqual(reordered.repositories.onlyRight, []);
  assert.deepEqual(reordered.folderPins.onlyLeft, []);
  assert.deepEqual(reordered.folderPins.onlyRight, []);
  assert.deepEqual(reordered.toolAddresses.onlyLeft, []);
  assert.deepEqual(reordered.toolAddresses.onlyRight, []);

  const html = renderPage(importReviewFileComparisonView(left, right));
  assert.match(html, /same items in a different order/i);

  // Duplicate entries in one preview snapshot must NOT be treated as equivalent to a single entry.
  const withDup = {
    label: "duplicate.yaml",
    result: {
      ...left.result,
      rows: [left.result.rows[0], ...left.result.rows],
    },
  };
  const dupComparison = compareImportPreviewFiles(left, withDup);
  assert.equal(dupComparison.status, "compared");
  assert.equal(dupComparison.itemsEquivalent, false);
  assert.equal(dupComparison.folderPins.onlyRight.length, 1);
  assert.equal(dupComparison.folderPins.onlyLeft.length, 0);
});

test("escapes unsafe labels and cleans control/bidi characters", async () => {
  const left = {
    label: "<script>alert(1)</script>\u202ebelt-a.yaml",
    result: await openPreview("/tmp/a.yaml", BELT_SAME_VERSION_LEFT),
  };
  const right = {
    label: "belt-b.yaml\u0000",
    result: await openPreview(
      "/tmp/b.yaml",
      `format_version: 1
name: shared-belt
version: 1.0.0
items:
  - kind: tool
    server: s
    package: npm:@org/t@1.0.0
    tools:
      - name: t
        fingerprint: ${FP_3}
`,
    ),
  };

  const html = renderPage(importReviewFileComparisonView(left, right));
  assert.ok(!html.includes("<script>alert(1)</script>"));
  assert.ok(html.includes("&lt;script&gt;alert(1)&lt;/script&gt;belt-a.yaml"));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u0000"));
});
