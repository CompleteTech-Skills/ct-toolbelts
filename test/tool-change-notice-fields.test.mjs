import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createToolChangeNotice } from "../packages/core/src/tool-change-notice.ts";
import { toolFingerprint } from "../packages/core/src/tool-fingerprint.ts";
import { reviewTools } from "../packages/core/src/tool-update.ts";

const previousFingerprint = `sha256:${"a".repeat(64)}`;
const currentFingerprint = `sha256:${"b".repeat(64)}`;
const otherPreviousFingerprint = `sha256:${"c".repeat(64)}`;
const otherCurrentFingerprint = `sha256:${"d".repeat(64)}`;

function softWarningDecision(itemId = "alpha/lookup") {
  return decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId,
    currentVersion: currentFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion: previousFingerprint,
    },
  });
}

test("produces a plain-text notice with changed field names and no before/after contents", async () => {
  const beforeTool = {
    name: "lookup",
    description: "SECRET_OLD_DESCRIPTION",
    inputSchema: {
      type: "object",
      properties: { id: { type: "string", description: "SECRET_OLD_SCHEMA" } },
    },
    outputSchema: {
      type: "object",
      properties: { ok: { type: "boolean" } },
    },
    annotations: { title: "SECRET_OLD_TITLE" },
  };
  const afterTool = {
    name: "lookup",
    description: "SECRET_NEW_DESCRIPTION",
    inputSchema: {
      type: "object",
      properties: {
        id: { type: "string", description: "SECRET_NEW_SCHEMA" },
        limit: { type: "number" },
      },
    },
    outputSchema: {
      type: "object",
      properties: { ok: { type: "boolean" }, note: { type: "string" } },
    },
    annotations: { title: "SECRET_NEW_TITLE" },
  };
  const expectedFingerprint = await toolFingerprint(beforeTool);
  const updatedFingerprint = await toolFingerprint(afterTool);
  const reviews = await reviewTools({
    server: "alpha",
    expected: [
      {
        name: "lookup",
        fingerprint: expectedFingerprint,
        previous: beforeTool,
        isNewItem: false,
        evidence: {
          valid: true,
          scope: "belt",
          scopeId: "belt:demo",
          setting: "one-time-plus-updates",
          operations: ["load"],
          itemId: "alpha/lookup",
          approvedVersion: expectedFingerprint,
        },
      },
    ],
    current: [afterTool],
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    scan: async () => "passed",
  });
  const decision = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId: "alpha/lookup",
    currentVersion: updatedFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId: "alpha/lookup",
      approvedVersion: expectedFingerprint,
    },
  });

  const notice = createToolChangeNotice(reviews[0], "alpha", decision);
  assert.ok(notice);
  assert.equal(Object.isFrozen(notice), true);
  assert.equal(notice.kind, "tool");
  assert.equal(notice.name, "lookup");
  assert.equal(notice.server, "alpha");
  assert.equal(notice.previousVersion, expectedFingerprint);
  assert.equal(notice.currentVersion, updatedFingerprint);
  assert.equal(notice.changesUrl, null);
  assert.deepEqual(notice.changedFields, [
    "description",
    "inputSchema",
    "outputSchema",
    "annotations",
  ]);
  assert.match(
    notice.text,
    /Changed fields: description, inputSchema, outputSchema, annotations\./,
  );
  assert.doesNotMatch(notice.text, /SECRET_OLD_|SECRET_NEW_/);
  assert.doesNotMatch(notice.text, /https?:\/\//);
});

test("keeps two servers sharing the same tool name separate", () => {
  const alphaNotice = createToolChangeNotice(
    {
      name: "shared_tool",
      outcome: "load-with-warning",
      reason: "updated",
      expectedFingerprint: previousFingerprint,
      currentFingerprint,
      changes: [{ field: "description", before: '"old-a"', after: '"new-a"' }],
    },
    "server-alpha",
    softWarningDecision("server-alpha/shared_tool"),
  );
  const betaDecision = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId: "server-beta/shared_tool",
    currentVersion: otherCurrentFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId: "server-beta/shared_tool",
      approvedVersion: otherPreviousFingerprint,
    },
  });
  const betaNotice = createToolChangeNotice(
    {
      name: "shared_tool",
      outcome: "load-with-warning",
      reason: "updated",
      expectedFingerprint: otherPreviousFingerprint,
      currentFingerprint: otherCurrentFingerprint,
      changes: [
        { field: "inputSchema", before: '{"a":1}', after: '{"a":2}' },
        { field: "annotations", before: "null", after: '{"readOnly":true}' },
      ],
    },
    "server-beta",
    betaDecision,
  );

  assert.ok(alphaNotice);
  assert.ok(betaNotice);
  assert.equal(alphaNotice.server, "server-alpha");
  assert.equal(betaNotice.server, "server-beta");
  assert.deepEqual(alphaNotice.changedFields, ["description"]);
  assert.deepEqual(betaNotice.changedFields, ["inputSchema", "annotations"]);
  assert.match(alphaNotice.text, /shared_tool on server server-alpha changed/);
  assert.match(betaNotice.text, /shared_tool on server server-beta changed/);
  assert.doesNotMatch(alphaNotice.text, /old-a|new-a|server-beta/);
  assert.doesNotMatch(betaNotice.text, /readOnly|server-alpha/);
});

test("uses the existing no-comparison message when change details are unavailable", () => {
  const notice = createToolChangeNotice(
    {
      name: "lookup",
      outcome: "load-with-warning",
      reason: "The old definition is unavailable.",
      expectedFingerprint: previousFingerprint,
      currentFingerprint,
      changes: [],
    },
    "alpha",
    softWarningDecision(),
  );

  assert.ok(notice);
  assert.deepEqual(notice.changedFields, []);
  assert.equal(notice.changesUrl, null);
  assert.match(notice.text, /No comparison is available\./);
});

test("returns null for missing tools, held results, unchanged versions, and non-warning decisions", () => {
  const warning = softWarningDecision();
  const allowed = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    itemId: "alpha/lookup",
    currentVersion: previousFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time",
      operations: ["load"],
      itemId: "alpha/lookup",
      approvedVersion: previousFingerprint,
    },
  });
  const required = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time",
    itemId: "alpha/lookup",
    currentVersion: currentFingerprint,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo",
      setting: "one-time",
      operations: ["load"],
      itemId: "alpha/lookup",
      approvedVersion: previousFingerprint,
    },
  });
  const paused = decideApproval({
    operation: "load",
    scope: "belt",
    scopeId: "belt:demo",
    setting: "one-time-plus-updates",
    itemId: "alpha/lookup",
    currentVersion: currentFingerprint,
    isNewItem: false,
    scan: "failed",
  });

  // Missing tool
  assert.equal(
    createToolChangeNotice(
      {
        name: "lookup",
        outcome: "missing",
        reason: "Tool lookup is missing from the server.",
        expectedFingerprint: previousFingerprint,
        currentFingerprint: null,
        changes: [],
      },
      "alpha",
      warning,
    ),
    null,
  );

  // Held result
  assert.equal(
    createToolChangeNotice(
      {
        name: "lookup",
        outcome: "held",
        reason: "Held for review.",
        expectedFingerprint: previousFingerprint,
        currentFingerprint,
        changes: [{ field: "description", before: '"a"', after: '"b"' }],
      },
      "alpha",
      warning,
    ),
    null,
  );

  // Load without warning
  assert.equal(
    createToolChangeNotice(
      {
        name: "lookup",
        outcome: "load",
        reason: "Exact match.",
        expectedFingerprint: previousFingerprint,
        currentFingerprint: previousFingerprint,
        changes: [],
      },
      "alpha",
      warning,
    ),
    null,
  );

  // Unchanged fingerprints even with warning outcome/decision
  assert.equal(
    createToolChangeNotice(
      {
        name: "lookup",
        outcome: "load-with-warning",
        reason: "unchanged",
        expectedFingerprint: previousFingerprint,
        currentFingerprint: previousFingerprint,
        changes: [],
      },
      "alpha",
      warning,
    ),
    null,
  );

  // Null or invalid fingerprints
  for (const [expectedFingerprint, current] of [
    [previousFingerprint, null],
    ["unknown", currentFingerprint],
    [previousFingerprint, "sha256:" + "B".repeat(64)],
  ]) {
    assert.equal(
      createToolChangeNotice(
        {
          name: "lookup",
          outcome: "load-with-warning",
          reason: "invalid",
          expectedFingerprint,
          currentFingerprint: current,
          changes: [],
        },
        "alpha",
        warning,
      ),
      null,
    );
  }

  // Non-warning decisions
  const validWarningReview = {
    name: "lookup",
    outcome: "load-with-warning",
    reason: "updated",
    expectedFingerprint: previousFingerprint,
    currentFingerprint,
    changes: [{ field: "description", before: '"a"', after: '"b"' }],
  };
  for (const decision of [allowed, required, paused]) {
    assert.equal(
      createToolChangeNotice(validWarningReview, "alpha", decision),
      null,
    );
  }

  // Blank server identity
  assert.equal(
    createToolChangeNotice(validWarningReview, "   ", warning),
    null,
  );
});

test("deduplicates valid field names and ignores unknown fields without leaking contents", () => {
  const notice = createToolChangeNotice(
    {
      name: "lookup",
      outcome: "load-with-warning",
      reason: "updated",
      expectedFingerprint: previousFingerprint,
      currentFingerprint,
      changes: [
        { field: "description", before: '"SECRET_1"', after: '"SECRET_2"' },
        { field: "description", before: '"SECRET_3"', after: '"SECRET_4"' },
        { field: "inputSchema", before: '"SECRET_5"', after: '"SECRET_6"' },
        {
          field: "unexpected",
          before: '"SECRET_7"',
          after: '"SECRET_8"',
        },
      ],
    },
    "alpha",
    softWarningDecision(),
  );

  assert.ok(notice);
  assert.deepEqual(notice.changedFields, ["description", "inputSchema"]);
  assert.doesNotMatch(notice.text, /SECRET_|unexpected/);
});

test("does not mutate the supplied review or changes array", () => {
  const changes = [
    { field: "description", before: '"old"', after: '"new"' },
    { field: "annotations", before: "null", after: "{}" },
  ];
  const review = {
    name: "lookup",
    outcome: "load-with-warning",
    reason: "updated",
    expectedFingerprint: previousFingerprint,
    currentFingerprint,
    changes,
  };
  const before = structuredClone(review);
  const notice = createToolChangeNotice(review, "alpha", softWarningDecision());
  assert.ok(notice);
  assert.deepEqual(review, before);
});
