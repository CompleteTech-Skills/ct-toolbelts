import test from "node:test";
import assert from "node:assert/strict";
import {
  CACHE_PIN_ALTERNATIVES_DISCLAIMER,
  analyzeImportCachePinAlternatives,
  importPreviewBinding,
  importReviewCachePinAlternativesView,
  readImportReviewCachePinAlternativesAction,
} from "../packages/picker/src/import-review-cache-pin-alternatives.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
} from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_REQ = "1".repeat(40);
const COMMIT_ALT_A = "a".repeat(40);
const COMMIT_ALT_B = "b".repeat(40);
const FP_1 = `sha256:${"c".repeat(64)}`;

function skill(name, repo, path, commit, provider = "") {
  return {
    kind: "skill",
    name,
    provider: provider || repo.split("/")[1] || "",
    repo,
    path,
    commit,
  };
}

function tool(server, toolName, address, fingerprint = FP_1) {
  return {
    kind: "tool",
    server,
    tool: toolName,
    fingerprint,
    address,
  };
}

function makePreview(rows, name = "sample-belt", version = "1.0.0") {
  return {
    status: "preview",
    belt: {
      format_version: 1,
      name,
      version,
      items: [],
    },
    text: `format_version: 1\nname: ${name}\nversion: ${version}\n`,
    description: "Synthetic preview for cache pin alternatives tests.",
    rows,
  };
}

function availableEntry(repository, folder, commit, files = ["SKILL.md"]) {
  return {
    identity: { repository, folder, commit },
    result: {
      status: "available",
      folder: {
        path: `/fixture-cache/${folder}/${commit.slice(0, 8)}`,
        files,
        identity: { repository, folder, commit },
      },
    },
  };
}

function missingEntry(repository, folder, commit) {
  return {
    identity: { repository, folder, commit },
    result: { status: "missing" },
  };
}

function errorEntry(repository, folder, commit, error) {
  return {
    identity: { repository, folder, commit },
    result: { status: "error", error },
  };
}

test("distinguishes missing imported revision with cached alternatives from having no local copy at all", () => {
  const preview = makePreview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_REQ),
    skill("beta", "github.com/acme/skills", "skills/beta", COMMIT_REQ),
  ]);
  const previewId = importPreviewBinding(preview);

  const inventory = {
    previewId,
    complete: true,
    entries: [
      missingEntry("acme/skills", "skills/alpha", COMMIT_REQ),
      availableEntry("github.com/acme/skills", "skills/alpha", COMMIT_ALT_B, [
        "SKILL.md",
        "guide.md",
      ]),
      availableEntry("acme/skills", "skills/alpha", COMMIT_ALT_A, ["SKILL.md"]),
      missingEntry("acme/skills", "skills/beta", COMMIT_REQ),
    ],
  };

  const report = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory,
  });

  assert.equal(report.readOnly, true);
  assert.equal(report.informationalOnly, true);
  assert.equal(report.neverSubstitutes, true);
  assert.equal(report.inventoryState, "applied");
  assert.deepEqual(report.counts, {
    totalRows: 2,
    skillRows: 2,
    toolRows: 0,
    exactMatch: 0,
    otherRevisionsCached: 1,
    noLocalCopy: 1,
    incompleteInventory: 0,
    inventoryError: 0,
    stalePreview: 0,
    notChecked: 0,
  });

  const alpha = report.rows[0];
  assert.equal(alpha.kind, "skill");
  assert.equal(alpha.status, "other-revisions-cached");
  assert.equal(alpha.requestedCommit, COMMIT_REQ);
  assert.deepEqual(
    alpha.alternatives.map((a) => ({
      commit: a.commit,
      fileCount: a.fileCount,
    })),
    [
      { commit: COMMIT_ALT_A, fileCount: 1 },
      { commit: COMMIT_ALT_B, fileCount: 2 },
    ],
  );
  assert.match(alpha.explanation, /missing/i);
  assert.match(alpha.explanation, /informational alternatives only/i);

  const beta = report.rows[1];
  assert.equal(beta.kind, "skill");
  assert.equal(beta.status, "no-local-copy");
  assert.equal(beta.alternatives.length, 0);
  assert.match(beta.explanation, /no cached revision/i);

  const html = renderNodes(
    importReviewCachePinAlternativesView(preview, { previewId, inventory })
      .body,
  );
  assert.ok(html.includes(CACHE_PIN_ALTERNATIVES_DISCLAIMER));
  assert.match(html, /Requested commit \(required\)/);
  assert.match(html, new RegExp(COMMIT_REQ));
  assert.match(html, new RegExp(COMMIT_ALT_A));
  assert.match(html, new RegExp(COMMIT_ALT_B));
  assert.match(html, /No local copy of this skill folder \(confirmed miss\)/);
  assert.match(
    html,
    /Other cached commits \(informational only — not substituted\)/,
  );
});

test("does not match same skill name in sibling folders or forks", () => {
  const preview = makePreview([
    skill("shared-name", "github.com/acme/skills", "skills/alpha", COMMIT_REQ),
  ]);
  const previewId = importPreviewBinding(preview);

  const inventory = {
    previewId,
    complete: true,
    entries: [
      missingEntry("acme/skills", "skills/alpha", COMMIT_REQ),
      // Sibling folder with different path
      availableEntry("acme/skills", "skills/alpha-copy", COMMIT_ALT_A),
      // Different casing in folder path
      availableEntry("acme/skills", "skills/Alpha", COMMIT_ALT_B),
      // Fork repository with identical folder path
      availableEntry("fork-owner/skills", "skills/alpha", COMMIT_ALT_A),
      // Short commit prefix is ignored / malformed
      availableEntry("acme/skills", "skills/alpha", COMMIT_ALT_A.slice(0, 12)),
    ],
  };

  const report = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory,
  });

  // Malformed prefix entry makes the inventory incomplete rather than a false clean miss,
  // and crucially zero sibling/fork/case-variant entries appear as alternatives.
  const row = report.rows[0];
  assert.equal(row.kind, "skill");
  assert.equal(row.alternatives.length, 0);
  assert.equal(row.status, "incomplete-inventory");
  assert.equal(row.requestedCommit, COMMIT_REQ);

  // Without the malformed prefix entry, sibling folders and forks still yield a confirmed no-local-copy.
  const cleanInventory = {
    previewId,
    complete: true,
    entries: inventory.entries.slice(0, 4),
  };
  const cleanReport = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: cleanInventory,
  });
  assert.equal(cleanReport.rows[0].status, "no-local-copy");
  assert.equal(cleanReport.rows[0].alternatives.length, 0);
});

test("handles a repeated pin consistently across duplicate preview rows and deduplicates alternatives", () => {
  const preview = makePreview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_REQ),
    skill("alpha-dup", "acme/skills", "skills/alpha", COMMIT_REQ.toUpperCase()),
  ]);
  const previewId = importPreviewBinding(preview);

  const inventory = {
    previewId,
    complete: true,
    entries: [
      missingEntry("acme/skills", "skills/alpha", COMMIT_REQ),
      availableEntry("acme/skills", "skills/alpha", COMMIT_ALT_A),
      availableEntry("github.com/acme/skills", "skills/alpha", COMMIT_ALT_A),
    ],
  };

  const report = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory,
  });

  assert.equal(report.rows.length, 2);
  assert.equal(report.counts.otherRevisionsCached, 2);
  for (const row of report.rows) {
    assert.equal(row.kind, "skill");
    assert.equal(row.status, "other-revisions-cached");
    assert.equal(row.alternatives.length, 1);
    assert.equal(row.alternatives[0].commit, COMMIT_ALT_A);
  }
  assert.equal(report.rows[0].rowPosition, 1);
  assert.equal(report.rows[1].rowPosition, 2);
});

test("transitions from missing revision with alternatives to exact-match when the requested commit becomes newly available", () => {
  const preview = makePreview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_REQ),
  ]);
  const previewId = importPreviewBinding(preview);

  const before = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: {
      previewId,
      complete: true,
      entries: [
        missingEntry("acme/skills", "skills/alpha", COMMIT_REQ),
        availableEntry("acme/skills", "skills/alpha", COMMIT_ALT_A),
      ],
    },
  });
  assert.equal(before.rows[0].status, "other-revisions-cached");
  assert.equal(before.rows[0].alternatives.length, 1);

  const after = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: {
      previewId,
      complete: true,
      entries: [
        availableEntry("acme/skills", "skills/alpha", COMMIT_REQ, [
          "SKILL.md",
          "index.ts",
        ]),
        availableEntry("acme/skills", "skills/alpha", COMMIT_ALT_A),
      ],
    },
  });
  assert.equal(after.rows[0].status, "exact-match");
  assert.equal(after.rows[0].exactFileCount, 2);
  assert.equal(after.rows[0].alternatives.length, 0);
  assert.equal(after.counts.exactMatch, 1);
  assert.equal(after.counts.otherRevisionsCached, 0);
});

test("distinguishes unreadable inventory error and incomplete inventory from a confirmed miss", () => {
  const preview = makePreview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_REQ),
    skill("beta", "github.com/acme/skills", "skills/beta", COMMIT_REQ),
  ]);
  const previewId = importPreviewBinding(preview);

  // Top-level unreadable inventory error
  const topLevelError = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: {
      previewId,
      error: new Error("Permission denied <unsafe>\u202e"),
    },
  });
  assert.equal(topLevelError.inventoryState, "error");
  assert.equal(topLevelError.counts.inventoryError, 2);
  assert.equal(topLevelError.counts.noLocalCopy, 0);
  assert.equal(topLevelError.rows[0].status, "inventory-error");
  assert.match(topLevelError.rows[0].errorMessage ?? "", /Permission denied/);
  assert.doesNotMatch(topLevelError.rows[0].errorMessage ?? "", /\u202e/);

  // Per-pin inventory error + identity mismatch error
  const perPinError = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: {
      previewId,
      complete: true,
      entries: [
        errorEntry(
          "acme/skills",
          "skills/alpha",
          COMMIT_REQ,
          new Error("Disk I/O error"),
        ),
        availableEntry("acme/skills", "skills/alpha", COMMIT_ALT_A),
        {
          identity: {
            repository: "acme/skills",
            folder: "skills/beta",
            commit: COMMIT_REQ,
          },
          result: {
            status: "available",
            folder: {
              path: "/fixture/wrong",
              files: ["SKILL.md"],
              identity: {
                repository: "acme/skills",
                folder: "skills/beta",
                commit: COMMIT_ALT_B,
              },
            },
          },
        },
      ],
    },
  });
  assert.equal(perPinError.rows[0].status, "inventory-error");
  assert.equal(perPinError.rows[0].alternatives.length, 1);
  assert.equal(perPinError.rows[1].status, "inventory-error");
  assert.equal(perPinError.counts.noLocalCopy, 0);

  // Incomplete inventory (complete: false) with missing pin must not claim no-local-copy
  const incompleteFlag = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: {
      previewId,
      complete: false,
      entries: [
        missingEntry("acme/skills", "skills/alpha", COMMIT_REQ),
        // beta omitted completely
      ],
    },
  });
  assert.equal(incompleteFlag.inventoryState, "incomplete");
  assert.equal(incompleteFlag.rows[0].status, "incomplete-inventory");
  assert.equal(incompleteFlag.rows[1].status, "incomplete-inventory");
  assert.equal(incompleteFlag.counts.noLocalCopy, 0);

  // Missing entries array is treated as incomplete
  const missingEntriesArray = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: { previewId },
  });
  assert.equal(missingEntriesArray.inventoryState, "incomplete");
  assert.equal(missingEntriesArray.rows[0].status, "incomplete-inventory");

  // Omitted requested pin when another commit is cached still stays incomplete-inventory
  const omittedWithAlt = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: {
      previewId,
      complete: true,
      entries: [
        availableEntry("acme/skills", "skills/alpha", COMMIT_ALT_A),
        missingEntry("acme/skills", "skills/beta", COMMIT_REQ),
      ],
    },
  });
  assert.equal(omittedWithAlt.rows[0].status, "incomplete-inventory");
  assert.equal(omittedWithAlt.rows[0].alternatives.length, 1);
  assert.equal(omittedWithAlt.rows[1].status, "no-local-copy");

  const html = renderNodes(
    importReviewCachePinAlternativesView(preview, {
      previewId,
      inventory: {
        previewId,
        error: new Error("Permission denied <unsafe>\u202e"),
      },
    }).body,
  );
  assert.match(html, /Inventory error:/);
  assert.match(html, /not a confirmed miss/i);
  assert.doesNotMatch(html, /<unsafe>|\u202e/);
});

test("requires exhaustive coverage for a confirmed miss and sanitizes the base view", () => {
  const preview = makePreview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_REQ),
  ]);
  const previewId = importPreviewBinding(preview);
  const inventory = {
    previewId,
    entries: [missingEntry("acme/skills", "skills/alpha", COMMIT_REQ)],
  };

  const report = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory,
  });
  assert.equal(report.inventoryState, "incomplete");
  assert.equal(report.rows[0].status, "incomplete-inventory");
  assert.equal(report.counts.noLocalCopy, 0);

  const omittedFlagHtml = renderNodes(
    importReviewCachePinAlternativesView(preview, { previewId, inventory })
      .body,
  );
  assert.doesNotMatch(omittedFlagHtml, /Not cached locally/);
  assert.match(omittedFlagHtml, /Offline cache not checked/);
  assert.match(
    omittedFlagHtml,
    /Inventory incomplete; absence cannot be confirmed/,
  );

  const malformedHtml = renderNodes(
    importReviewCachePinAlternativesView(preview, {
      previewId,
      inventory: {
        previewId,
        complete: true,
        entries: [
          missingEntry("acme/skills", "skills/alpha", COMMIT_REQ),
          null,
        ],
      },
    }).body,
  );
  assert.doesNotMatch(malformedHtml, /Not cached locally/);
  assert.match(malformedHtml, /Offline cache not checked/);
  assert.match(
    malformedHtml,
    /Inventory incomplete; absence cannot be confirmed/,
  );
});

test("ignores stale preview inventory and preserves every existing review action without side effects", () => {
  const preview = {
    ...makePreview([
      skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_REQ),
      tool("srv", "lint", "https://tools.example.com/mcp", FP_1),
    ]),
    trusted: true,
    approved: true,
  };
  const previewId = importPreviewBinding(preview);
  const staleReport = analyzeImportCachePinAlternatives(preview, {
    previewId,
    inventory: {
      previewId: "different-preview-id",
      complete: true,
      entries: [availableEntry("acme/skills", "skills/alpha", COMMIT_REQ)],
    },
  });
  assert.equal(staleReport.inventoryState, "stale-preview");
  assert.equal(staleReport.rows[0].status, "stale-preview");
  assert.equal(staleReport.rows[1].kind, "tool");
  assert.equal(staleReport.rows[1].status, "not-applicable");

  const inventory = {
    previewId,
    complete: true,
    entries: [
      missingEntry("acme/skills", "skills/alpha", COMMIT_REQ),
      availableEntry("acme/skills", "skills/alpha", COMMIT_ALT_A),
    ],
  };

  // Invalid preview binding is refused and keeps companion section visible
  const refused = readImportReviewCachePinAlternativesAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: ["wrong-id"],
    },
    preview,
    { previewId, inventory },
  );
  assert.equal(refused.status, "refreshed");
  assert.equal(refused.reason, "invalid-preview-binding");
  const refusedHtml = renderNodes(refused.view.body);
  assert.match(refusedHtml, /Cached revision alternatives/);
  assert.match(refusedHtml, /does not match the current preview/i);

  // Valid continue succeeds cleanly without substituting versions
  const continued = readImportReviewCachePinAlternativesAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [previewId],
    },
    preview,
    { previewId, inventory },
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.previewId, previewId);
  assert.equal(continued.preview.rows[0].commit, COMMIT_REQ);

  // Cancel preserves companion view and reports no side effects
  const cancelled = readImportReviewCachePinAlternativesAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    preview,
    { previewId, inventory },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(cancelled.message, /No items were downloaded/i);
  assert.match(
    renderNodes(cancelled.view.body),
    /Cached revision alternatives/,
  );

  // Non-preview result passes through unchanged
  const failed = {
    status: "failed",
    reason: "timed-out",
    message: "Import timed out.",
  };
  const failedView = importReviewCachePinAlternativesView(failed);
  assert.doesNotMatch(
    renderNodes(failedView.body),
    /Cached revision alternatives/,
  );
});
