import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_COMPARE_SELECT_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  compareImportPreviewFiles,
  importReviewFileComparisonView,
  readImportReviewFileComparisonAction,
  readImportReviewFileSelection,
} from "../packages/picker/src/import-review-file-comparison.ts";
import {
  CACHE_HIT_DISCLAIMER,
  createImportOfflineAvailabilitySession,
  importReviewOfflineAvailabilityView,
  matchImportPreviewOfflineAvailability,
  readImportReviewOfflineAvailabilityAction,
} from "../packages/picker/src/import-review-offline-availability.ts";
import { importPreviewBinding } from "../packages/picker/src/import-review-screen.ts";
import { renderPage, renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";

const REPO = "github.com/org-a/skills";
const CANONICAL_REPO = "org-a/skills";
const SKILL_PATH = "skills/check-site";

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

async function openPreview(filePath, yamlText) {
  const result = await previewImport(
    { kind: "file", path: filePath },
    makeFileDeps(yamlText),
  );
  assert.equal(result.status, "preview");
  return result;
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function availablePinResult(commit, files = ["SKILL.md"]) {
  return {
    status: "available",
    folder: {
      path: `/synthetic-cache/${SKILL_PATH}/${commit.slice(0, 8)}`,
      files,
      identity: {
        repository: CANONICAL_REPO,
        folder: SKILL_PATH,
        commit,
      },
    },
  };
}

function makeBeltYaml({ commit, reordered = false, description }) {
  const skillBlock = `  - kind: skill
    name: check-site
    repo: ${REPO}
    path: ${SKILL_PATH}
    commit: ${commit}`;
  const toolBlock = `  - kind: tool
    server: site-tools
    package: npm:@org-a/site-tools@1.0.0
    tools:
      - name: scan_links
        fingerprint: ${FP_1}`;

  const items = reordered ? [toolBlock, skillBlock] : [skillBlock, toolBlock];
  return `format_version: 1
name: shared-belt
version: 1.0.0
description: ${description}
items:
${items.join("\n")}
`;
}

const YAML_A = makeBeltYaml({
  commit: COMMIT_A,
  description: "Candidate file A pinning commit A.",
});
const YAML_B = makeBeltYaml({
  commit: COMMIT_B,
  description: "Candidate file B pinning commit B.",
});
const YAML_A_REORDERED = makeBeltYaml({
  commit: COMMIT_A,
  reordered: true,
  description: "Candidate file A with items reordered.",
});

test("switching between same-version files with different commits ignores delayed first inventory and keeps pin, position, and availability consistent", async () => {
  const left = {
    label: "file-a.yaml",
    result: await openPreview("/synthetic/a/file-a.yaml", YAML_A),
  };
  const right = {
    label: "file-b.yaml",
    result: await openPreview("/synthetic/b/file-b.yaml", YAML_B),
  };

  const leftId = importPreviewBinding(left.result);
  const rightId = importPreviewBinding(right.result);
  assert.notEqual(leftId, rightId);

  const comparison = compareImportPreviewFiles(left, right);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.readOnly, true);
  assert.equal(comparison.sameBeltNameAndVersion, true);
  assert.equal(comparison.sameContentBinding, false);
  assert.equal(comparison.itemsEquivalent, false);
  assert.equal(comparison.orderChanged, false);

  const leftSnapshot = structuredClone(left);
  const rightSnapshot = structuredClone(right);

  const session = createImportOfflineAvailabilitySession();
  const delayedA1 = deferred();
  const responseB = deferred();
  const responseA2 = deferred();
  const requestedCommits = [];

  // 1. Select File A and start its offline inventory request (delayed).
  const pickA1 = readImportReviewFileSelection(
    { action: [IMPORT_REVIEW_COMPARE_SELECT_ACTION], side: ["left"] },
    left,
    right,
  );
  assert.deepEqual(pickA1, { ok: true, side: "left" });

  const startA1 = session.start(left.result, async (pins) => {
    assert.equal(pins.length, 1);
    requestedCommits.push(pins[0].commit);
    return delayedA1.promise;
  });
  assert.equal(session.getState().previewId, leftId);
  assert.equal(session.getState().status, "loading");

  const loadingReportA = matchImportPreviewOfflineAvailability(left.result, {
    previewId: leftId,
    inventory: session.getState().inventory,
  });
  assert.equal(loadingReportA.rows[0].rowPosition, 1);
  assert.equal(loadingReportA.rows[0].commit, COMMIT_A);
  assert.equal(loadingReportA.rows[0].status, "not-checked");

  const loadingHtmlA = renderNodes(
    importReviewOfflineAvailabilityView(left.result, {
      previewId: leftId,
      inventory: session.getState().inventory,
    }).body,
  );
  assert.ok(loadingHtmlA.includes(COMMIT_A));
  assert.ok(!loadingHtmlA.includes(COMMIT_B));
  assert.match(loadingHtmlA, /Row 1: check-site/);
  assert.match(loadingHtmlA, /Offline cache not checked/);

  // 2. While File A's inventory is still pending, switch to File B.
  const pickB = readImportReviewFileSelection(
    { action: [IMPORT_REVIEW_COMPARE_SELECT_ACTION], side: ["right"] },
    left,
    right,
  );
  assert.deepEqual(pickB, { ok: true, side: "right" });

  const clearedForB = session.setPreview(right.result);
  assert.equal(clearedForB.previewId, rightId);
  assert.equal(clearedForB.status, "idle");
  assert.equal(clearedForB.inventory, null);

  const startB = session.start(right.result, async (pins) => {
    assert.equal(pins.length, 1);
    requestedCommits.push(pins[0].commit);
    return responseB.promise;
  });
  assert.equal(session.getState().previewId, rightId);
  assert.equal(session.getState().status, "loading");

  // Resolve File B as cached locally with two files.
  responseB.resolve([availablePinResult(COMMIT_B, ["SKILL.md", "guide.md"])]);
  const outcomeB = await startB;
  assert.equal(outcomeB.applied, true);
  assert.equal(outcomeB.state.previewId, rightId);
  assert.equal(outcomeB.state.status, "ready");

  const reportB = matchImportPreviewOfflineAvailability(right.result, {
    previewId: rightId,
    inventory: session.getState().inventory,
  });
  assert.equal(reportB.inventoryState, "applied");
  assert.equal(reportB.rows[0].kind, "skill");
  assert.equal(reportB.rows[0].rowPosition, 1);
  assert.equal(reportB.rows[0].commit, COMMIT_B);
  assert.equal(reportB.rows[0].status, "available");
  assert.equal(reportB.rows[0].fileCount, 2);
  assert.equal(reportB.rows[1].kind, "tool");
  assert.equal(reportB.rows[1].rowPosition, 2);
  assert.equal(reportB.rows[1].status, "not-applicable");

  const htmlB = renderNodes(
    importReviewOfflineAvailabilityView(right.result, {
      previewId: rightId,
      inventory: session.getState().inventory,
    }).body,
  );
  assert.ok(htmlB.includes(COMMIT_B));
  assert.ok(!htmlB.includes(COMMIT_A));
  assert.match(htmlB, /Row 1: check-site/);
  assert.match(htmlB, /Row 2: scan_links/);
  assert.match(htmlB, /Cached locally \(exact revision\)/);
  assert.ok(htmlB.includes(CACHE_HIT_DISCLAIMER));

  // 3. Now resolve the delayed File A response; it must be ignored.
  delayedA1.resolve([availablePinResult(COMMIT_A, ["SKILL.md"])]);
  const outcomeA1 = await startA1;
  assert.equal(outcomeA1.applied, false);
  assert.equal(session.getState().previewId, rightId);
  assert.equal(session.getState().status, "ready");

  const reportBAfterLateA = matchImportPreviewOfflineAvailability(
    right.result,
    {
      previewId: rightId,
      inventory: session.getState().inventory,
    },
  );
  assert.equal(reportBAfterLateA.rows[0].commit, COMMIT_B);
  assert.equal(reportBAfterLateA.rows[0].status, "available");
  assert.equal(reportBAfterLateA.rows[0].fileCount, 2);

  // Even directly supplying File A's inventory for File B marks it stale.
  const staleForB = matchImportPreviewOfflineAvailability(right.result, {
    previewId: rightId,
    inventory: {
      previewId: leftId,
      entries: [
        {
          identity: {
            repository: CANONICAL_REPO,
            folder: SKILL_PATH,
            commit: COMMIT_B,
          },
          result: availablePinResult(COMMIT_B, ["SKILL.md"]),
        },
      ],
    },
  });
  assert.equal(staleForB.inventoryState, "stale-preview");
  assert.equal(staleForB.rows[0].status, "not-checked");
  assert.equal(staleForB.counts.available, 0);

  // 4. Return to File A. Even though File B is cached, File A starts clean and reports missing.
  const pickA2 = readImportReviewFileSelection(
    { action: [IMPORT_REVIEW_COMPARE_SELECT_ACTION], side: ["left"] },
    left,
    right,
  );
  assert.deepEqual(pickA2, { ok: true, side: "left" });

  const clearedForA = session.setPreview(left.result);
  assert.equal(clearedForA.previewId, leftId);
  assert.equal(clearedForA.status, "idle");
  assert.equal(clearedForA.inventory, null);

  const startA2 = session.start(left.result, async (pins) => {
    assert.equal(pins.length, 1);
    requestedCommits.push(pins[0].commit);
    return responseA2.promise;
  });
  responseA2.resolve([{ status: "missing" }]);
  const outcomeA2 = await startA2;
  assert.equal(outcomeA2.applied, true);
  assert.equal(outcomeA2.state.previewId, leftId);
  assert.equal(outcomeA2.state.status, "ready");

  const reportA2 = matchImportPreviewOfflineAvailability(left.result, {
    previewId: leftId,
    inventory: session.getState().inventory,
  });
  assert.equal(reportA2.inventoryState, "applied");
  assert.equal(reportA2.rows[0].kind, "skill");
  assert.equal(reportA2.rows[0].rowPosition, 1);
  assert.equal(reportA2.rows[0].commit, COMMIT_A);
  assert.equal(reportA2.rows[0].status, "missing");
  assert.equal(reportA2.counts.available, 0);
  assert.equal(reportA2.counts.missing, 1);

  const htmlA2 = renderNodes(
    importReviewOfflineAvailabilityView(left.result, {
      previewId: leftId,
      inventory: session.getState().inventory,
    }).body,
  );
  assert.ok(htmlA2.includes(COMMIT_A));
  assert.ok(!htmlA2.includes(COMMIT_B));
  assert.match(htmlA2, /Row 1: check-site/);
  assert.match(htmlA2, /Row 2: scan_links/);
  assert.match(htmlA2, /Not cached locally/);
  assert.doesNotMatch(htmlA2, /Cached locally \(exact revision\)/);

  // Comparison continue action refuses File B's binding while File A is selected.
  const refusedWrongBinding = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["left"],
      previewId: [rightId],
    },
    left,
    right,
    { selectedSide: "left" },
  );
  assert.equal(refusedWrongBinding.status, "refreshed");
  assert.equal(refusedWrongBinding.reason, "invalid-preview-binding");

  const refusedWrongSide = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["right"],
      previewId: [rightId],
    },
    left,
    right,
    { selectedSide: "left" },
  );
  assert.equal(refusedWrongSide.status, "refreshed");
  assert.equal(refusedWrongSide.reason, "invalid-preview-binding");

  // Valid continue matches File A only.
  const continuedA = readImportReviewFileComparisonAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      side: ["left"],
      previewId: [leftId],
    },
    left,
    right,
    { selectedSide: "left" },
  );
  assert.deepEqual(Object.keys(continuedA).sort(), [
    "preview",
    "previewId",
    "status",
  ]);
  assert.equal(continuedA.status, "continue");
  assert.equal(continuedA.previewId, leftId);
  assert.equal(continuedA.preview, left.result);

  assert.deepEqual(requestedCommits, [COMMIT_A, COMMIT_B, COMMIT_A]);
  assert.deepEqual(left, leftSnapshot);
  assert.deepEqual(right, rightSnapshot);
});

test("ignores delayed inventory rejection from the first file after switching to the second file", async () => {
  const left = {
    label: "file-a.yaml",
    result: await openPreview("/synthetic/a/file-a.yaml", YAML_A),
  };
  const right = {
    label: "file-b.yaml",
    result: await openPreview("/synthetic/b/file-b.yaml", YAML_B),
  };
  const rightId = importPreviewBinding(right.result);

  const session = createImportOfflineAvailabilitySession();
  const delayedA = deferred();
  const responseB = deferred();

  const startA = session.start(left.result, async () => delayedA.promise);
  session.setPreview(right.result);
  const startB = session.start(right.result, async () => responseB.promise);

  responseB.resolve([availablePinResult(COMMIT_B)]);
  const outcomeB = await startB;
  assert.equal(outcomeB.applied, true);
  assert.equal(outcomeB.state.status, "ready");

  delayedA.reject(new Error("Late File A inventory failure"));
  const outcomeA = await startA;
  assert.equal(outcomeA.applied, false);
  assert.equal(session.getState().previewId, rightId);
  assert.equal(session.getState().status, "ready");
  assert.equal(session.getState().errorMessage, null);

  const reportB = matchImportPreviewOfflineAvailability(right.result, {
    previewId: rightId,
    inventory: session.getState().inventory,
  });
  assert.equal(reportB.inventoryState, "applied");
  assert.equal(reportB.rows[0].commit, COMMIT_B);
  assert.equal(reportB.rows[0].status, "available");
  assert.equal(reportB.counts.error, 0);
});

test("cancellation works before selection, while loading, and after returning with no side effects", async () => {
  const left = {
    label: "file-a.yaml",
    result: await openPreview("/synthetic/a/file-a.yaml", YAML_A),
  };
  const right = {
    label: "file-b.yaml",
    result: await openPreview("/synthetic/b/file-b.yaml", YAML_B),
  };
  const leftId = importPreviewBinding(left.result);
  const session = createImportOfflineAvailabilitySession();

  // Cancel before any selection.
  const cancelUnselected = readImportReviewFileComparisonAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    left,
    right,
    { selectedSide: null },
  );
  assert.equal(cancelUnselected.status, "cancelled");
  assert.match(cancelUnselected.message, /No items were downloaded/i);

  // Cancel while File A's inventory request is still loading.
  const delayedA = deferred();
  const startA = session.start(left.result, async () => delayedA.promise);
  assert.equal(session.getState().status, "loading");

  const cancelLoading = readImportReviewOfflineAvailabilityAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    left.result,
    { previewId: leftId, inventory: session.getState().inventory },
  );
  assert.equal(cancelLoading.status, "cancelled");
  assert.match(cancelLoading.message, /No items were downloaded/i);
  const cancelLoadingHtml = renderNodes(cancelLoading.view.body);
  assert.ok(cancelLoadingHtml.includes(COMMIT_A));
  assert.match(cancelLoadingHtml, /Offline cache not checked/);

  // Clear preview on cancellation so late response cannot apply.
  session.setPreview(right.result);
  delayedA.resolve([availablePinResult(COMMIT_A)]);
  const lateA = await startA;
  assert.equal(lateA.applied, false);

  // Cancel on the comparison view after switching to File B and back to File A.
  const cancelAfterSwitch = readImportReviewFileComparisonAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    left,
    right,
    { selectedSide: "left" },
  );
  assert.equal(cancelAfterSwitch.status, "cancelled");
  assert.match(cancelAfterSwitch.message, /No items were downloaded/i);
  const comparisonHtml = renderPage(
    importReviewFileComparisonView(left, right, { selectedSide: "left" }),
  );
  assert.ok(comparisonHtml.includes(COMMIT_A));
  assert.ok(comparisonHtml.includes(COMMIT_B));
});

test("reordered file with the same rows updates displayed item positions and ignores delayed response from original order", async () => {
  const left = {
    label: "order-a.yaml",
    result: await openPreview("/synthetic/a/order-a.yaml", YAML_A),
  };
  const reordered = {
    label: "order-b.yaml",
    result: await openPreview("/synthetic/b/order-b.yaml", YAML_A_REORDERED),
  };

  const leftId = importPreviewBinding(left.result);
  const reorderedId = importPreviewBinding(reordered.result);
  assert.notEqual(leftId, reorderedId);

  const comparison = compareImportPreviewFiles(left, reordered);
  assert.equal(comparison.status, "compared");
  assert.equal(comparison.sameBeltNameAndVersion, true);
  assert.equal(comparison.itemsEquivalent, true);
  assert.equal(comparison.orderChanged, true);
  assert.equal(comparison.sameContentBinding, false);

  const comparisonHtml = renderPage(
    importReviewFileComparisonView(left, reordered),
  );
  assert.match(comparisonHtml, /same items in a different order/i);

  const session = createImportOfflineAvailabilitySession();
  const delayedLeft = deferred();
  const responseReordered = deferred();
  const responseLeftReturn = deferred();

  // Start original order (skill at Row 1, tool at Row 2).
  const startLeft = session.start(left.result, async () => delayedLeft.promise);

  // Switch to reordered file (tool at Row 1, skill at Row 2).
  const pickReordered = readImportReviewFileSelection(
    { action: [IMPORT_REVIEW_COMPARE_SELECT_ACTION], side: ["right"] },
    left,
    reordered,
  );
  assert.deepEqual(pickReordered, { ok: true, side: "right" });

  session.setPreview(reordered.result);
  const startReordered = session.start(
    reordered.result,
    async () => responseReordered.promise,
  );
  responseReordered.resolve([availablePinResult(COMMIT_A, ["SKILL.md"])]);
  const outcomeReordered = await startReordered;
  assert.equal(outcomeReordered.applied, true);

  // Resolve delayed original order with missing; must not overwrite reordered.
  delayedLeft.resolve([{ status: "missing" }]);
  const outcomeLeft = await startLeft;
  assert.equal(outcomeLeft.applied, false);

  const reorderedReport = matchImportPreviewOfflineAvailability(
    reordered.result,
    {
      previewId: reorderedId,
      inventory: session.getState().inventory,
    },
  );
  assert.equal(reorderedReport.rows[0].kind, "tool");
  assert.equal(reorderedReport.rows[0].rowPosition, 1);
  assert.equal(reorderedReport.rows[1].kind, "skill");
  assert.equal(reorderedReport.rows[1].rowPosition, 2);
  assert.equal(reorderedReport.rows[1].commit, COMMIT_A);
  assert.equal(reorderedReport.rows[1].status, "available");

  const reorderedHtml = renderNodes(
    importReviewOfflineAvailabilityView(reordered.result, {
      previewId: reorderedId,
      inventory: session.getState().inventory,
    }).body,
  );
  const toolIdxReordered = reorderedHtml.indexOf("Row 1: scan_links");
  const skillIdxReordered = reorderedHtml.indexOf("Row 2: check-site");
  assert.ok(toolIdxReordered > -1);
  assert.ok(skillIdxReordered > toolIdxReordered);
  assert.match(reorderedHtml, /Cached locally \(exact revision\)/);

  // Return to original order and verify positions flip back cleanly.
  session.setPreview(left.result);
  const startLeftReturn = session.start(
    left.result,
    async () => responseLeftReturn.promise,
  );
  responseLeftReturn.resolve([{ status: "missing" }]);
  const outcomeLeftReturn = await startLeftReturn;
  assert.equal(outcomeLeftReturn.applied, true);

  const leftReport = matchImportPreviewOfflineAvailability(left.result, {
    previewId: leftId,
    inventory: session.getState().inventory,
  });
  assert.equal(leftReport.rows[0].kind, "skill");
  assert.equal(leftReport.rows[0].rowPosition, 1);
  assert.equal(leftReport.rows[0].commit, COMMIT_A);
  assert.equal(leftReport.rows[0].status, "missing");
  assert.equal(leftReport.rows[1].kind, "tool");
  assert.equal(leftReport.rows[1].rowPosition, 2);

  const leftHtml = renderNodes(
    importReviewOfflineAvailabilityView(left.result, {
      previewId: leftId,
      inventory: session.getState().inventory,
    }).body,
  );
  const skillIdxLeft = leftHtml.indexOf("Row 1: check-site");
  const toolIdxLeft = leftHtml.indexOf("Row 2: scan_links");
  assert.ok(skillIdxLeft > -1);
  assert.ok(toolIdxLeft > skillIdxLeft);
  assert.match(leftHtml, /Not cached locally/);
  assert.doesNotMatch(leftHtml, /Cached locally \(exact revision\)/);
});
