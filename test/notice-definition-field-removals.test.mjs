import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createToolChangeNotice } from "../packages/core/src/tool-change-notice.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { reviewTools } from "../packages/core/src/tool-update.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const SERVER = "synthetic-tools";
const TOOL_NAME = "summarize_item";

const BASE_OUTPUT_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string", description: "MARKER_OUTPUT_DETAIL" },
    score: { type: "number" },
  },
  required: ["summary"],
};

const BASE_ANNOTATIONS = {
  title: "MARKER_ANNOTATION_DETAIL",
  readOnlyHint: true,
  openWorldHint: false,
};

function makeFullTool() {
  return {
    name: TOOL_NAME,
    description: "Summarize a synthetic record.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        includeNotes: { type: "boolean" },
      },
      required: ["id"],
    },
    outputSchema: structuredClone(BASE_OUTPUT_SCHEMA),
    annotations: structuredClone(BASE_ANNOTATIONS),
  };
}

function makeEvidence({
  itemId = `${SERVER}/${TOOL_NAME}`,
  approvedVersion,
  setting = "one-time-plus-updates",
}) {
  return {
    valid: true,
    scope: "belt",
    scopeId: "belt:field-removal-check",
    setting,
    operations: ["load"],
    itemId,
    approvedVersion,
  };
}

function extractCodes(html) {
  const versionParagraphs = [
    ...html.matchAll(
      /<p>Previous version: <code>([^<]+)<\/code>; current version: <code>([^<]+)<\/code>\.<\/p>/g,
    ),
  ];
  return versionParagraphs.flatMap((match) => [match[1], match[2]]);
}

async function runToolComparison(
  beforeTool,
  afterTool,
  { setting = "one-time-plus-updates" } = {},
) {
  const beforeFingerprint = await toolFingerprint(beforeTool);
  const afterFingerprint = await toolFingerprint(afterTool);
  const itemId = `${SERVER}/${TOOL_NAME}`;
  const evidence = makeEvidence({
    itemId,
    approvedVersion: beforeFingerprint,
    setting,
  });

  const beforeSnapshot = structuredClone(beforeTool);
  const afterSnapshot = structuredClone(afterTool);
  const evidenceSnapshot = structuredClone(evidence);

  const reviews = await reviewTools({
    server: SERVER,
    expected: [
      {
        name: TOOL_NAME,
        fingerprint: beforeFingerprint,
        previous: beforeTool,
        isNewItem: false,
        evidence,
      },
    ],
    current: [afterTool],
    scope: "belt",
    scopeId: "belt:field-removal-check",
    setting,
    scan: async () => "passed",
  });

  assert.equal(reviews.length, 1);
  const review = reviews[0];
  const decision = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:field-removal-check",
    setting,
    itemId,
    currentVersion: afterFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence,
  });
  const notice = createToolChangeNotice(review, SERVER, decision);

  // Inputs remain unchanged.
  assert.deepEqual(beforeTool, beforeSnapshot);
  assert.deepEqual(afterTool, afterSnapshot);
  assert.deepEqual(evidence, evidenceSnapshot);

  return { beforeFingerprint, afterFingerprint, review, decision, notice };
}

function assertNoComparisonLink(notice, html) {
  assert.equal(notice.changesUrl, null);
  assert.doesNotMatch(notice.text, /https?:\/\//i);
  assert.doesNotMatch(notice.text, /github\.com/i);
  assert.doesNotMatch(notice.text, /Compare versions/i);
  assert.doesNotMatch(html, /<a\b/i);
  assert.doesNotMatch(html, /https?:\/\//i);
  assert.doesNotMatch(html, /github\.com/i);
  assert.doesNotMatch(html, /Compare versions/i);
}

const removalCases = [
  {
    label: "removes outputSchema",
    drop: (tool) => {
      const copy = structuredClone(tool);
      delete copy.outputSchema;
      return copy;
    },
    expectedFields: ["outputSchema"],
  },
  {
    label: "removes annotations",
    drop: (tool) => {
      const copy = structuredClone(tool);
      delete copy.annotations;
      return copy;
    },
    expectedFields: ["annotations"],
  },
  {
    label: "removes both outputSchema and annotations",
    drop: (tool) => {
      const copy = structuredClone(tool);
      delete copy.outputSchema;
      delete copy.annotations;
      return copy;
    },
    expectedFields: ["outputSchema", "annotations"],
  },
];

for (const item of removalCases) {
  test(`soft warning notice and picker row when an update ${item.label}`, async () => {
    const beforeTool = makeFullTool();
    const afterTool = item.drop(beforeTool);

    const { beforeFingerprint, afterFingerprint, review, decision, notice } =
      await runToolComparison(beforeTool, afterTool);

    assert.notEqual(beforeFingerprint, afterFingerprint);
    assert.equal(review.name, TOOL_NAME);
    assert.equal(review.outcome, "load-with-warning");
    assert.equal(review.expectedFingerprint, beforeFingerprint);
    assert.equal(review.currentFingerprint, afterFingerprint);
    assert.deepEqual(
      review.changes.map((change) => change.field),
      item.expectedFields,
    );
    for (const change of review.changes) {
      assert.equal(typeof change.before, "string");
      assert.equal(change.after, null);
    }

    assert.equal(decision.outcome, "soft-warning");
    assert.equal(decision.requiresHumanApproval, false);

    assert.ok(notice);
    assert.equal(Object.isFrozen(notice), true);
    assert.equal(notice.kind, "tool");
    assert.equal(notice.name, TOOL_NAME);
    assert.equal(notice.server, SERVER);
    assert.equal(notice.previousVersion, beforeFingerprint);
    assert.equal(notice.currentVersion, afterFingerprint);
    assert.deepEqual(notice.changedFields, item.expectedFields);

    const joined = item.expectedFields.join(", ");
    assert.ok(notice.text.includes(`${TOOL_NAME} on server ${SERVER} changed`));
    assert.ok(notice.text.includes(`Changed fields: ${joined}.`));
    assert.doesNotMatch(
      notice.text,
      /MARKER_OUTPUT_DETAIL|MARKER_ANNOTATION_DETAIL/,
    );

    const section = updateNoticesSection([notice]);
    assert.ok(section);
    const html = renderNodes([section]);

    assert.ok(html.includes("Updates covered by your approval"));
    assert.ok(html.includes(`<h3>tool: ${TOOL_NAME} on server ${SERVER}</h3>`));
    assert.deepEqual(extractCodes(html), [beforeFingerprint, afterFingerprint]);
    assert.ok(html.includes(`<p>Changed fields:</p><ul>`));
    for (const field of item.expectedFields)
      assert.ok(html.includes(`<li><code>${field}</code></li>`));
    assert.doesNotMatch(html, /MARKER_OUTPUT_DETAIL|MARKER_ANNOTATION_DETAIL/);
    assertNoComparisonLink(notice, html);
  });

  test(`reversed comparison when an update restores what "${item.label}" dropped`, async () => {
    const fullTool = makeFullTool();
    const trimmedTool = item.drop(fullTool);

    const forwardFingerprint = await toolFingerprint(fullTool);
    const trimmedFingerprint = await toolFingerprint(trimmedTool);

    const { beforeFingerprint, afterFingerprint, review, decision, notice } =
      await runToolComparison(trimmedTool, fullTool);

    assert.equal(beforeFingerprint, trimmedFingerprint);
    assert.equal(afterFingerprint, forwardFingerprint);
    assert.notEqual(beforeFingerprint, afterFingerprint);

    assert.equal(review.name, TOOL_NAME);
    assert.equal(review.outcome, "load-with-warning");
    assert.equal(review.expectedFingerprint, trimmedFingerprint);
    assert.equal(review.currentFingerprint, forwardFingerprint);
    assert.deepEqual(
      review.changes.map((change) => change.field),
      item.expectedFields,
    );
    for (const change of review.changes) {
      assert.equal(change.before, null);
      assert.equal(typeof change.after, "string");
    }

    assert.equal(decision.outcome, "soft-warning");
    assert.equal(decision.requiresHumanApproval, false);

    assert.ok(notice);
    assert.equal(notice.name, TOOL_NAME);
    assert.equal(notice.server, SERVER);
    assert.equal(notice.previousVersion, trimmedFingerprint);
    assert.equal(notice.currentVersion, forwardFingerprint);
    assert.deepEqual(notice.changedFields, item.expectedFields);

    const joined = item.expectedFields.join(", ");
    assert.ok(notice.text.includes(`Changed fields: ${joined}.`));
    assert.doesNotMatch(
      notice.text,
      /MARKER_OUTPUT_DETAIL|MARKER_ANNOTATION_DETAIL/,
    );

    const section = updateNoticesSection([notice]);
    assert.ok(section);
    const html = renderNodes([section]);

    assert.ok(html.includes(`<h3>tool: ${TOOL_NAME} on server ${SERVER}</h3>`));
    assert.deepEqual(extractCodes(html), [
      trimmedFingerprint,
      forwardFingerprint,
    ]);
    assert.ok(html.includes(`<p>Changed fields:</p><ul>`));
    for (const field of item.expectedFields)
      assert.ok(html.includes(`<li><code>${field}</code></li>`));
    assertNoComparisonLink(notice, html);
  });
}

test("unchanged control with reordered object keys produces no warning, notice, or picker section", async () => {
  const beforeTool = {
    name: TOOL_NAME,
    description: "Summarize a synthetic record.",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string" },
        includeNotes: { type: "boolean" },
      },
      required: ["id"],
    },
    outputSchema: {
      type: "object",
      properties: {
        summary: { type: "string", description: "MARKER_OUTPUT_DETAIL" },
        score: { type: "number" },
      },
      required: ["summary"],
    },
    annotations: {
      title: "MARKER_ANNOTATION_DETAIL",
      readOnlyHint: true,
      openWorldHint: false,
    },
  };

  const reorderedTool = {
    annotations: {
      openWorldHint: false,
      readOnlyHint: true,
      title: "MARKER_ANNOTATION_DETAIL",
    },
    outputSchema: {
      required: ["summary"],
      properties: {
        score: { type: "number" },
        summary: { description: "MARKER_OUTPUT_DETAIL", type: "string" },
      },
      type: "object",
    },
    inputSchema: {
      required: ["id"],
      properties: {
        includeNotes: { type: "boolean" },
        id: { type: "string" },
      },
      type: "object",
    },
    description: "Summarize a synthetic record.",
    name: TOOL_NAME,
  };

  const { beforeFingerprint, afterFingerprint, review, decision, notice } =
    await runToolComparison(beforeTool, reorderedTool);

  assert.equal(beforeFingerprint, afterFingerprint);
  assert.equal(review.outcome, "load");
  assert.equal(review.expectedFingerprint, beforeFingerprint);
  assert.equal(review.currentFingerprint, afterFingerprint);
  assert.deepEqual(review.changes, []);
  assert.equal(decision.outcome, "allowed");
  assert.equal(decision.requiresHumanApproval, false);
  assert.equal(notice, null);
  assert.equal(updateNoticesSection([]), null);
});

test("one-time approval does not emit a soft-warning notice when optional fields are removed", async () => {
  const beforeTool = makeFullTool();
  const afterTool = structuredClone(beforeTool);
  delete afterTool.outputSchema;
  delete afterTool.annotations;

  const { review, decision, notice } = await runToolComparison(
    beforeTool,
    afterTool,
    { setting: "one-time" },
  );

  assert.equal(review.outcome, "held");
  assert.deepEqual(
    review.changes.map((change) => change.field),
    ["outputSchema", "annotations"],
  );
  assert.equal(decision.outcome, "approval-required");
  assert.equal(decision.requiresHumanApproval, true);
  assert.equal(notice, null);
});
