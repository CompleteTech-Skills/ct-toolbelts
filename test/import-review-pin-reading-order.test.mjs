import test from "node:test";
import assert from "node:assert/strict";
import { previewImport } from "../packages/core/src/import-preview.ts";
import {
  IMPORT_REVIEW_CANCEL_ACTION,
  IMPORT_REVIEW_CONTINUE_ACTION,
  importPreviewBinding,
} from "../packages/picker/src/import-review-screen.ts";
import {
  IMPORT_REVIEW_PIN_RUN_JUMP_ACTION,
  IMPORT_REVIEW_PIN_RUN_OVERVIEW_ACTION,
  buildImportPinRuns,
  importReviewPinReadingOrderView,
  readImportReviewPinReadingOrderAction,
} from "../packages/picker/src/import-review-pin-reading-order.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "a".repeat(40);
const COMMIT_B = "b".repeat(40);
const COMMIT_C = "c".repeat(40);
const FP_1 = `sha256:${"1".repeat(64)}`;
const FP_2 = `sha256:${"2".repeat(64)}`;
const FP_3 = `sha256:${"3".repeat(64)}`;
const FP_4 = `sha256:${"4".repeat(64)}`;

function skillItem(name, repo, path, commit) {
  return [
    "  - kind: skill",
    `    name: ${name}`,
    `    repo: ${repo}`,
    `    path: ${path}`,
    `    commit: ${commit}`,
  ].join("\n");
}

function toolItem(server, tools, opts = {}) {
  const lines = ["  - kind: tool", `    server: ${server}`];
  if (opts.package !== undefined) {
    lines.push(`    package: ${opts.package}`);
  }
  if (opts.url !== undefined) {
    lines.push(`    url: ${opts.url}`);
  }
  lines.push("    tools:");
  for (const tool of tools) {
    lines.push(`      - name: ${tool.name}`);
    lines.push(`        fingerprint: ${tool.fingerprint}`);
  }
  return lines.join("\n");
}

async function localPreview(name, itemsYaml, version = "1.0.0") {
  const yaml = [
    "format_version: 1",
    `name: ${name}`,
    `version: ${version}`,
    "description: Synthetic local import preview",
    "items:",
    ...itemsYaml,
  ].join("\n");

  const result = await previewImport(
    { kind: "file", path: `${name}.yaml` },
    {
      openFile: async () => ({
        isFile: true,
        chunks: (async function* () {
          yield Buffer.from(yaml, "utf8");
        })(),
      }),
      fetch: async () => {
        throw new Error("network fetch must not be called for local previews");
      },
    },
  );
  assert.equal(result.status, "preview");
  return result;
}

function snapshot(value) {
  return JSON.stringify(value);
}

test("first and last runs, plus return to an earlier repository starts a new run", async () => {
  const preview = await localPreview("return-origin", [
    skillItem("alpha-one", "github.com/acme/alpha", "skills/one", COMMIT_A),
    skillItem("alpha-two", "github.com/acme/alpha", "skills/two", COMMIT_A),
    skillItem("beta-one", "github.com/acme/beta", "skills/one", COMMIT_B),
    skillItem("alpha-three", "github.com/acme/alpha", "skills/three", COMMIT_A),
    skillItem("alpha-four", "github.com/acme/alpha", "skills/four", COMMIT_A),
  ]);
  const before = snapshot(preview);
  const runs = buildImportPinRuns(preview.rows);

  assert.equal(runs.length, 3);
  assert.equal(new Set(runs.map((run) => run.id)).size, 3);
  assert.deepEqual(
    runs.map((run) => ({
      runNumber: run.runNumber,
      startRow: run.startRow,
      endRow: run.endRow,
      rowCount: run.rowCount,
      origin: run.origin,
      pin: run.pin,
    })),
    [
      {
        runNumber: 1,
        startRow: 1,
        endRow: 2,
        rowCount: 2,
        origin: "github.com/acme/alpha",
        pin: COMMIT_A,
      },
      {
        runNumber: 2,
        startRow: 3,
        endRow: 3,
        rowCount: 1,
        origin: "github.com/acme/beta",
        pin: COMMIT_B,
      },
      {
        runNumber: 3,
        startRow: 4,
        endRow: 5,
        rowCount: 2,
        origin: "github.com/acme/alpha",
        pin: COMMIT_A,
      },
    ],
  );

  const previewId = importPreviewBinding(preview);
  const firstAction = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: [previewId],
      runId: [runs[0].id],
    },
    preview,
  );
  assert.equal(firstAction.status, "selected");
  assert.equal(firstAction.skippedRange, null);
  assert.match(firstAction.view.announcement ?? "", /first run/i);
  assert.match(firstAction.view.announcement ?? "", /rows 1-2 of 5/i);
  const firstHtml = renderNodes(firstAction.view.body);
  assert.doesNotMatch(firstHtml, /id="pin-run-previous"/);
  assert.match(firstHtml, /id="pin-run-next"/);

  const lastFromFirst = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: [previewId],
      runId: [runs[2].id],
      fromRunId: [runs[0].id],
    },
    preview,
  );
  assert.equal(lastFromFirst.status, "selected");
  assert.deepEqual(lastFromFirst.skippedRange, {
    startRow: 1,
    endRow: 3,
    rowCount: 3,
  });
  assert.match(
    lastFromFirst.view.announcement ?? "",
    /Skipped rows 1-3 \(3 rows\)\..*last run.*rows 4-5 of 5/i,
  );
  const lastHtml = renderNodes(lastFromFirst.view.body);
  assert.match(lastHtml, /id="pin-run-previous"/);
  assert.doesNotMatch(lastHtml, /id="pin-run-next"/);

  // Moving backward from last run to run 2 announces the skipped range.
  const backToMiddle = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: [previewId],
      runId: [runs[1].id],
      fromRunId: [runs[2].id],
    },
    preview,
  );
  assert.equal(backToMiddle.status, "selected");
  assert.deepEqual(backToMiddle.skippedRange, {
    startRow: 4,
    endRow: 5,
    rowCount: 2,
  });
  assert.match(
    backToMiddle.view.announcement ?? "",
    /Skipped rows 4-5 \(2 rows\)\..*run 2 of 3, row 3 of 5/i,
  );

  // All 5 individual skills remain available for inspection.
  for (const name of [
    "alpha-one",
    "alpha-two",
    "beta-one",
    "alpha-three",
    "alpha-four",
  ]) {
    assert.ok(lastHtml.includes(name), `Expected ${name} in preview table`);
  }
  assert.equal(snapshot(preview), before);
});

test("single server with many tools collapses to one run while keeping every tool inspectable", async () => {
  const preview = await localPreview("single-server", [
    toolItem(
      "many-tools",
      [
        { name: "tool_alpha", fingerprint: FP_1 },
        { name: "tool_beta", fingerprint: FP_2 },
        { name: "tool_gamma", fingerprint: FP_3 },
        { name: "tool_delta", fingerprint: FP_4 },
      ],
      { package: "npm:@example/many-tools@1.2.3" },
    ),
  ]);
  const runs = buildImportPinRuns(preview.rows);

  assert.equal(runs.length, 1);
  assert.equal(runs[0].startRow, 1);
  assert.equal(runs[0].endRow, 4);
  assert.equal(runs[0].rowCount, 4);
  assert.equal(runs[0].kind, "tool");
  assert.equal(runs[0].origin, "many-tools");
  assert.equal(runs[0].pin, "npm:@example/many-tools@1.2.3");

  const view = importReviewPinReadingOrderView(preview, {
    selectedRunId: runs[0].id,
  });
  const html = renderPage(view);
  assert.match(html, /single origin and pin \(1 run\)/i);
  assert.doesNotMatch(html, /id="pin-run-previous"/);
  assert.doesNotMatch(html, /id="pin-run-next"/);
  for (const tool of ["tool_alpha", "tool_beta", "tool_gamma", "tool_delta"]) {
    assert.ok(html.includes(tool), `Expected ${tool} in preview table`);
  }
});

test("consecutive commits of one repository each start their own run", async () => {
  const preview = await localPreview("consecutive-commits", [
    skillItem("one", "github.com/acme/repo", "skills/one", COMMIT_A),
    skillItem("two", "github.com/acme/repo", "skills/two", COMMIT_A),
    skillItem("three", "github.com/acme/repo", "skills/three", COMMIT_B),
    skillItem("four", "github.com/acme/repo", "skills/four", COMMIT_C),
  ]);
  const runs = buildImportPinRuns(preview.rows);

  assert.equal(runs.length, 3);
  assert.deepEqual(
    runs.map((run) => ({
      range: `${run.startRow}-${run.endRow}`,
      pin: run.pin,
    })),
    [
      { range: "1-2", pin: COMMIT_A },
      { range: "3-3", pin: COMMIT_B },
      { range: "4-4", pin: COMMIT_C },
    ],
  );

  const previewId = importPreviewBinding(preview);
  const jump = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: [previewId],
      runId: [runs[1].id],
      fromRunId: [runs[0].id],
    },
    preview,
  );
  assert.equal(jump.status, "selected");
  assert.deepEqual(jump.skippedRange, {
    startRow: 1,
    endRow: 2,
    rowCount: 2,
  });
  assert.match(jump.view.announcement ?? "", /Skipped rows 1-2 \(2 rows\)/i);
  assert.ok((jump.view.announcement ?? "").includes(COMMIT_B));
});

test("addressless servers group by server name and stay distinct from addressed servers and each other", () => {
  const syntheticPreview = {
    status: "preview",
    belt: {
      format_version: 1,
      name: "addressless-demo",
      version: "1.0.0",
      items: [],
    },
    text: "synthetic-addressless",
    description: "Addressless server rows",
    rows: [
      {
        kind: "tool",
        server: "local-alpha",
        tool: "alpha_one",
        fingerprint: FP_1,
        address: null,
      },
      {
        kind: "tool",
        server: "local-alpha",
        tool: "alpha_two",
        fingerprint: FP_2,
        address: null,
      },
      {
        kind: "tool",
        server: "local-beta",
        tool: "beta_one",
        fingerprint: FP_3,
        address: null,
      },
      {
        kind: "tool",
        server: "local-alpha",
        tool: "alpha_remote",
        fingerprint: FP_4,
        address: "https://tools.example/mcp",
      },
    ],
  };

  const runs = buildImportPinRuns(syntheticPreview.rows);
  assert.equal(runs.length, 3);
  assert.deepEqual(
    runs.map((run) => ({
      startRow: run.startRow,
      endRow: run.endRow,
      origin: run.origin,
      pin: run.pin,
    })),
    [
      { startRow: 1, endRow: 2, origin: "local-alpha", pin: null },
      { startRow: 3, endRow: 3, origin: "local-beta", pin: null },
      {
        startRow: 4,
        endRow: 4,
        origin: "local-alpha",
        pin: "https://tools.example/mcp",
      },
    ],
  );

  const previewId = importPreviewBinding(syntheticPreview);
  const jump = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: [previewId],
      runId: [runs[1].id],
      fromRunId: [runs[0].id],
    },
    syntheticPreview,
  );
  assert.equal(jump.status, "selected");
  assert.match(jump.view.announcement ?? "", /Skipped rows 1-2 \(2 rows\)/i);
  assert.match(jump.view.announcement ?? "", /address not provided/i);
});

test("replaced preview rejects stale previewId, stale runId, and stale fromRunId with no side effects", async () => {
  const original = await localPreview("preview-belt", [
    skillItem("a", "github.com/acme/one", "skills/a", COMMIT_A),
    skillItem("b", "github.com/acme/two", "skills/b", COMMIT_B),
  ]);
  const replaced = await localPreview(
    "preview-belt",
    [
      skillItem("a", "github.com/acme/one", "skills/a", COMMIT_A),
      skillItem("c", "github.com/acme/three", "skills/c", COMMIT_C),
    ],
    "1.0.1",
  );
  const originalRuns = buildImportPinRuns(original.rows);
  const replacedRuns = buildImportPinRuns(replaced.rows);
  const originalId = importPreviewBinding(original);
  const replacedId = importPreviewBinding(replaced);
  assert.notEqual(originalId, replacedId);
  assert.notEqual(originalRuns[1].id, replacedRuns[1].id);

  const beforeReplaced = snapshot(replaced);

  // Stale previewId refused.
  const stalePreview = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: [originalId],
      runId: [replacedRuns[1].id],
    },
    replaced,
  );
  assert.equal(stalePreview.status, "refreshed");
  assert.equal(stalePreview.reason, "invalid-preview-binding");
  assert.match(renderNodes(stalePreview.view.body), /does not match/i);

  // Valid previewId with stale runId from previous preview refused.
  const staleRun = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: [replacedId],
      runId: [originalRuns[1].id],
    },
    replaced,
  );
  assert.equal(staleRun.status, "refreshed");
  assert.equal(staleRun.reason, "invalid-run");

  // Valid previewId and runId with stale fromRunId refused.
  const staleFrom = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: [replacedId],
      runId: [replacedRuns[1].id],
      fromRunId: [originalRuns[1].id],
    },
    replaced,
  );
  assert.equal(staleFrom.status, "refreshed");
  assert.equal(staleFrom.reason, "invalid-run");

  // Stale continue action refused by delegated binding check.
  const staleContinue = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [originalId],
    },
    replaced,
  );
  assert.equal(staleContinue.status, "refreshed");
  assert.equal(staleContinue.reason, "invalid-preview-binding");

  // Overview, continue, and cancel with current binding succeed cleanly.
  const overview = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_OVERVIEW_ACTION],
      previewId: [replacedId],
    },
    replaced,
  );
  assert.equal(overview.status, "overview");
  assert.equal(overview.runs.length, 2);

  const cancelled = readImportReviewPinReadingOrderAction(
    { action: [IMPORT_REVIEW_CANCEL_ACTION] },
    replaced,
  );
  assert.equal(cancelled.status, "cancelled");

  const continued = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_CONTINUE_ACTION],
      previewId: [replacedId],
    },
    replaced,
  );
  assert.equal(continued.status, "continue");
  assert.equal(continued.previewId, replacedId);

  assert.equal(snapshot(replaced), beforeReplaced);
});

test("rejects unknown actions and non-previewable results cleanly", () => {
  const failed = {
    status: "failed",
    reason: "not-found",
    message: "Belt file was not found.",
  };

  const onFailed = readImportReviewPinReadingOrderAction(
    {
      action: [IMPORT_REVIEW_PIN_RUN_JUMP_ACTION],
      previewId: ["any"],
      runId: ["any"],
    },
    failed,
  );
  assert.equal(onFailed.status, "refreshed");
  assert.equal(onFailed.reason, "not-previewable");

  const unknown = readImportReviewPinReadingOrderAction(
    { action: ["something-else"] },
    failed,
  );
  assert.equal(unknown.status, "refreshed");
  assert.equal(unknown.reason, "invalid-action");

  const invalidPayload = readImportReviewPinReadingOrderAction(null, failed);
  assert.equal(invalidPayload.status, "refreshed");
  assert.equal(invalidPayload.reason, "invalid-action");
});
