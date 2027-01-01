import test from "node:test";
import assert from "node:assert/strict";
import {
  CACHE_HIT_DISCLAIMER,
  createImportOfflineAvailabilitySession,
  extractSkillInventoryPins,
  importReviewOfflineAvailabilityView,
  matchImportPreviewOfflineAvailability,
  pairOfflineInventoryResults,
  readImportReviewOfflineAvailabilityAction,
} from "../packages/picker/src/import-review-offline-availability.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
  importReviewView,
} from "../packages/picker/src/import-review-screen.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const COMMIT_OLD = "1".repeat(40);
const COMMIT_NEW = "2".repeat(40);
const COMMIT_ALT = "a".repeat(20) + "b".repeat(20);
const FP_1 = `sha256:${"a".repeat(64)}`;
const FP_2 = `sha256:${"b".repeat(64)}`;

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

function makePreview(rows, name = "sample-belt", version = "1.2.3") {
  return {
    status: "preview",
    belt: {
      format_version: 1,
      name,
      version,
      items: [],
    },
    text: `format_version: 1\nname: ${name}\nversion: ${version}\n`,
    description: "Synthetic preview for offline availability tests.",
    rows,
  };
}

function availableEntry(repository, folder, commit, files = ["SKILL.md"]) {
  return {
    identity: { repository, folder, commit },
    result: {
      status: "available",
      folder: {
        path: `/fixture-cache/${folder}`,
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

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("matches repository, folder, and full commit together for two folders at one commit", () => {
  const preview = makePreview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_NEW),
    skill("beta", "github.com/acme/skills", "skills/beta", COMMIT_NEW),
  ]);
  const previewId = importPreviewBinding(preview);

  const inventory = {
    previewId,
    entries: [
      availableEntry("acme/skills", "skills/alpha", COMMIT_NEW, [
        "SKILL.md",
        "guide.md",
      ]),
      missingEntry("github.com/acme/skills", "skills/beta", COMMIT_NEW),
    ],
  };

  const report = matchImportPreviewOfflineAvailability(preview, {
    previewId,
    inventory,
  });

  assert.equal(report.inventoryState, "applied");
  assert.deepEqual(report.counts, {
    totalRows: 2,
    skillRows: 2,
    toolRows: 0,
    available: 1,
    missing: 1,
    error: 0,
    notChecked: 0,
  });

  assert.equal(report.rows[0].kind, "skill");
  assert.equal(report.rows[0].status, "available");
  assert.equal(report.rows[0].rowPosition, 1);
  assert.equal(report.rows[0].fileCount, 2);

  assert.equal(report.rows[1].kind, "skill");
  assert.equal(report.rows[1].status, "missing");
  assert.equal(report.rows[1].rowPosition, 2);

  const view = importReviewOfflineAvailabilityView(preview, {
    previewId,
    inventory,
  });
  const html = renderNodes(view.body);
  assert.match(html, /Cached locally \(exact revision\)/);
  assert.match(html, /Not cached locally/);
  assert.ok(html.includes(CACHE_HIT_DISCLAIMER));
  assert.doesNotMatch(
    html,
    /approved for use|ready to run|permission granted|verified safe/i,
  );
});

test("does not match an older cached version, different repository, folder casing, or prefix commit", () => {
  const preview = makePreview([
    skill("same-folder", "github.com/acme/skills", "skills/alpha", COMMIT_NEW),
    skill("diff-case", "github.com/acme/skills", "skills/Alpha", COMMIT_NEW),
    skill("diff-repo", "github.com/other/skills", "skills/alpha", COMMIT_NEW),
    skill("prefix-only", "github.com/acme/skills", "skills/short", COMMIT_NEW),
  ]);
  const previewId = importPreviewBinding(preview);

  const inventory = {
    previewId,
    entries: [
      availableEntry("acme/skills", "skills/alpha", COMMIT_OLD),
      availableEntry("acme/skills", "skills/alpha", COMMIT_NEW),
      availableEntry("acme/skills", "skills/short", COMMIT_NEW.slice(0, 12)),
    ],
  };

  const report = matchImportPreviewOfflineAvailability(preview, {
    previewId,
    inventory,
  });

  assert.equal(report.rows[0].status, "available");
  assert.equal(report.rows[1].status, "not-checked");
  assert.equal(report.rows[2].status, "not-checked");
  assert.equal(report.rows[3].status, "not-checked");
  assert.deepEqual(report.counts, {
    totalRows: 4,
    skillRows: 4,
    toolRows: 0,
    available: 1,
    missing: 0,
    error: 0,
    notChecked: 3,
  });

  // Only the older commit cached means the newer preview revision is never matched.
  const olderOnlyInventory = {
    previewId,
    entries: [
      availableEntry("acme/skills", "skills/alpha", COMMIT_OLD),
      missingEntry("acme/skills", "skills/alpha", COMMIT_NEW),
    ],
  };
  const olderReport = matchImportPreviewOfflineAvailability(preview, {
    previewId,
    inventory: olderOnlyInventory,
  });
  assert.equal(olderReport.rows[0].status, "missing");
  assert.equal(olderReport.counts.available, 0);
  assert.equal(olderReport.counts.missing, 1);
});

test("preserves complete mixed tool and skill belt in original order with provider, version, and server details", () => {
  const rows = [
    tool("alpha-server", "inspect", "https://tools.example.com/mcp", FP_1),
    skill("first-skill", "github.com/Acme/tools", "skills/first", COMMIT_NEW),
    tool("local-server", "lint", null, FP_2),
    skill("second-skill", "github.com/beta/tools", "skills/second", COMMIT_ALT),
  ];
  const preview = makePreview(rows, "mixed-belt", "2.4.0");
  const previewId = importPreviewBinding(preview);
  const inventory = {
    previewId,
    entries: [
      availableEntry("github.com/acme/tools", "skills/first", COMMIT_NEW),
      errorEntry(
        "github.com/beta/tools",
        "skills/second",
        COMMIT_ALT,
        new Error("Permission denied reading local cache"),
      ),
    ],
  };

  const view = importReviewOfflineAvailabilityView(preview, {
    previewId,
    inventory,
  });
  const html = renderNodes(view.body);

  assert.match(html, /mixed-belt/);
  assert.match(html, /2\.4\.0/);
  assert.match(html, /Preview items \(4\)/);
  assert.match(html, /alpha-server/);
  assert.match(html, /https:\/\/tools\.example\.com\/mcp/);
  assert.match(html, /local-server/);
  assert.match(html, /Address not provided/);
  assert.match(html, new RegExp(FP_1));
  assert.match(html, new RegExp(FP_2));
  assert.match(html, /Acme/);
  assert.match(html, /beta/);

  // Original row order is strictly preserved in the rendered offline availability list.
  const idxInspect = html.indexOf("Row 1: inspect");
  const idxFirst = html.indexOf("Row 2: first-skill");
  const idxLint = html.indexOf("Row 3: lint");
  const idxSecond = html.indexOf("Row 4: second-skill");
  assert.ok(idxInspect > -1);
  assert.ok(idxInspect < idxFirst);
  assert.ok(idxFirst < idxLint);
  assert.ok(idxLint < idxSecond);

  // Base flat table remains present in the combined view.
  const baseHtml = renderNodes(importReviewView(preview, { previewId }).body);
  const baseTable = baseHtml.slice(
    baseHtml.indexOf("<table>"),
    baseHtml.indexOf("</table>") + "</table>".length,
  );
  assert.ok(html.includes(baseTable));
});

test("labels missing snapshots separately from inventory errors and catches mismatched result identities", () => {
  const preview = makePreview([
    skill("ok-skill", "github.com/acme/skills", "skills/ok", COMMIT_NEW),
    skill("missing-skill", "github.com/acme/skills", "skills/miss", COMMIT_NEW),
    skill("err-skill", "github.com/acme/skills", "skills/err", COMMIT_NEW),
    skill("mismatch", "github.com/acme/skills", "skills/mis", COMMIT_NEW),
  ]);
  const previewId = importPreviewBinding(preview);

  const inventory = {
    previewId,
    entries: [
      availableEntry("acme/skills", "skills/ok", COMMIT_NEW),
      missingEntry("acme/skills", "skills/miss", COMMIT_NEW),
      errorEntry(
        "acme/skills",
        "skills/err",
        COMMIT_NEW,
        new Error("Disk I/O failure <bad>\u202e"),
      ),
      {
        identity: {
          repository: "acme/skills",
          folder: "skills/mis",
          commit: COMMIT_NEW,
        },
        result: {
          status: "available",
          folder: {
            path: "/fixture-cache/wrong",
            files: ["SKILL.md"],
            identity: {
              repository: "acme/skills",
              folder: "skills/other",
              commit: COMMIT_OLD,
            },
          },
        },
      },
    ],
  };

  const report = matchImportPreviewOfflineAvailability(preview, {
    previewId,
    inventory,
  });

  assert.deepEqual(report.counts, {
    totalRows: 4,
    skillRows: 4,
    toolRows: 0,
    available: 1,
    missing: 1,
    error: 2,
    notChecked: 0,
  });
  assert.equal(report.rows[0].status, "available");
  assert.equal(report.rows[1].status, "missing");
  assert.equal(report.rows[2].status, "error");
  assert.equal(report.rows[3].status, "error");
  assert.match(report.rows[3].errorMessage ?? "", /does not match/i);

  const html = renderNodes(
    importReviewOfflineAvailabilityView(preview, { previewId, inventory }).body,
  );
  assert.match(html, /Cached locally: 1/);
  assert.match(html, /Missing snapshots: 1/);
  assert.match(html, /Inventory errors: 2/);
  assert.match(html, /Disk I\/O failure &lt;bad&gt;/);
  assert.doesNotMatch(html, /\u202e|<bad>/);
});

test("ignores out-of-order inventory completion and applies only the latest request", async () => {
  const preview = makePreview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_NEW),
  ]);
  const session = createImportOfflineAvailabilitySession();

  const first = deferred();
  const second = deferred();
  let calls = 0;

  const p1 = session.start(preview, async (pins) => {
    calls += 1;
    assert.equal(pins.length, 1);
    return first.promise;
  });
  const p2 = session.start(preview, async () => {
    calls += 1;
    return second.promise;
  });

  assert.equal(calls, 2);
  assert.equal(session.getState().status, "loading");

  // Second request completes first with "available".
  second.resolve([
    {
      status: "available",
      folder: {
        path: "/fixture/alpha",
        files: ["SKILL.md"],
        identity: {
          repository: "acme/skills",
          folder: "skills/alpha",
          commit: COMMIT_NEW,
        },
      },
    },
  ]);
  const r2 = await p2;
  assert.equal(r2.applied, true);
  assert.equal(r2.state.status, "ready");

  // First request completes late with an error; it must be ignored.
  first.reject(new Error("Stale inventory error"));
  const r1 = await p1;
  assert.equal(r1.applied, false);
  assert.equal(session.getState().status, "ready");

  const report = matchImportPreviewOfflineAvailability(preview, {
    inventory: session.getState().inventory,
  });
  assert.equal(report.rows[0].status, "available");
  assert.equal(report.counts.error, 0);
});

test("treats an undefined rejection as an inventory error", async () => {
  const preview = makePreview([
    skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_NEW),
  ]);
  const session = createImportOfflineAvailabilitySession();

  const outcome = await session.start(preview, async () => {
    throw undefined;
  });

  assert.equal(outcome.applied, true);
  assert.equal(outcome.state.status, "error");
  assert.equal("error" in (outcome.state.inventory ?? {}), true);

  const report = matchImportPreviewOfflineAvailability(preview, {
    inventory: outcome.state.inventory,
  });
  assert.equal(report.inventoryState, "error");
  assert.equal(report.inventoryError, "Could not read local cache inventory.");
  assert.equal(report.rows[0].status, "error");
  assert.equal(report.counts.error, 1);
  assert.equal(report.counts.notChecked, 0);
});

test("clears and ignores stale inventory when a preview is replaced", async () => {
  const previewA = makePreview(
    [skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_OLD)],
    "belt-a",
    "1.0.0",
  );
  const previewB = makePreview(
    [skill("alpha", "github.com/acme/skills", "skills/alpha", COMMIT_NEW)],
    "belt-b",
    "1.0.0",
  );
  const idA = importPreviewBinding(previewA);
  const idB = importPreviewBinding(previewB);

  const session = createImportOfflineAvailabilitySession();
  const pendingA = deferred();

  const startA = session.start(previewA, async () => pendingA.promise);
  assert.equal(session.getState().previewId, idA);
  assert.equal(session.getState().status, "loading");

  // Replace preview A with preview B before A's inventory finishes.
  const stateB = session.setPreview(previewB);
  assert.equal(stateB.previewId, idB);
  assert.equal(stateB.status, "idle");
  assert.equal(stateB.inventory, null);

  // Preview A's late completion must not apply to preview B.
  pendingA.resolve([
    {
      status: "available",
      folder: {
        path: "/fixture/alpha-old",
        files: ["SKILL.md"],
        identity: {
          repository: "acme/skills",
          folder: "skills/alpha",
          commit: COMMIT_OLD,
        },
      },
    },
  ]);
  const resA = await startA;
  assert.equal(resA.applied, false);
  assert.equal(session.getState().previewId, idB);
  assert.equal(session.getState().inventory, null);

  // Even passing preview A's inventory directly into preview B's view is ignored.
  const reportB = matchImportPreviewOfflineAvailability(previewB, {
    previewId: idB,
    inventory: {
      previewId: idA,
      entries: [availableEntry("acme/skills", "skills/alpha", COMMIT_NEW)],
    },
  });
  assert.equal(reportB.inventoryState, "stale-preview");
  assert.equal(reportB.rows[0].status, "not-checked");
  assert.equal(reportB.counts.available, 0);
  assert.equal(reportB.counts.notChecked, 1);

  const html = renderNodes(
    importReviewOfflineAvailabilityView(previewB, {
      previewId: idB,
      inventory: {
        previewId: idA,
        entries: [availableEntry("acme/skills", "skills/alpha", COMMIT_NEW)],
      },
    }).body,
  );
  assert.match(html, /not available for this preview/i);
  assert.doesNotMatch(html, /Cached locally \(exact revision\)/);
});

test("keeps existing continue/cancel choices and preview binding unaltered and ignores spoofed trust flags", () => {
  const preview = {
    ...makePreview([
      skill("check", "github.com/acme/skills", "skills/check", COMMIT_NEW),
    ]),
    trusted: true,
    approved: true,
  };
  const previewId = importPreviewBinding(preview);
  const inventory = {
    previewId,
    entries: [availableEntry("acme/skills", "skills/check", COMMIT_NEW)],
  };

  // Mismatched previewId is refused without modifying state.
  const refused = readImportReviewOfflineAvailabilityAction(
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
  assert.match(refusedHtml, /Cached locally \(exact revision\)/);
  assert.match(refusedHtml, /does not match the current preview/i);

  // Valid continue succeeds identically to base review screen.
  const continued = readImportReviewOfflineAvailabilityAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [previewId],
    },
    preview,
    { previewId, inventory },
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.previewId, previewId);
  assert.equal(continued.preview, preview);

  // Cancel preserves offline section and reports no side effects.
  const cancelled = readImportReviewOfflineAvailabilityAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    preview,
    { previewId, inventory },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.match(cancelled.message, /No items were downloaded/i);
  assert.match(
    renderNodes(cancelled.view.body),
    /Cached locally \(exact revision\)/,
  );
});

test("deduplicates pins, pairs fixture results safely, and skips reader for non-previewable or tool-only belts", async () => {
  const duplicateRows = [
    skill("one", "github.com/acme/skills", "skills/shared", COMMIT_NEW),
    skill("two", "acme/skills", "skills/shared", COMMIT_NEW.toUpperCase()),
    tool("srv", "run", null, FP_1),
  ];
  const pins = extractSkillInventoryPins(duplicateRows);
  assert.equal(pins.length, 1);
  assert.deepEqual(pins[0], {
    repository: "acme/skills",
    folder: "skills/shared",
    commit: COMMIT_NEW,
  });

  const paired = pairOfflineInventoryResults(pins, [
    { status: "missing" },
    { status: "error", error: new Error("extra entry ignored") },
  ]);
  assert.equal(paired.length, 1);
  assert.equal(paired[0].result.status, "missing");

  const session = createImportOfflineAvailabilitySession();
  let readerCalls = 0;

  const failedResult = {
    status: "failed",
    reason: "timed-out",
    message: "Import timed out.",
  };
  const failedOutcome = await session.start(failedResult, async () => {
    readerCalls += 1;
    return [];
  });
  assert.equal(failedOutcome.applied, true);
  assert.equal(readerCalls, 0);
  assert.deepEqual(
    importReviewOfflineAvailabilityView(failedResult),
    importReviewView(failedResult),
  );

  const toolOnly = makePreview([tool("srv", "run", null, FP_1)]);
  const toolOutcome = await session.start(toolOnly, async () => {
    readerCalls += 1;
    return [];
  });
  assert.equal(toolOutcome.applied, true);
  assert.equal(readerCalls, 0);
  assert.equal(toolOutcome.state.status, "ready");
});
