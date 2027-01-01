import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createToolChangeNotice } from "../packages/core/src/tool-change-notice.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { bindNoticeReviewChanges } from "../packages/picker/src/notice-review-binding.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const SERVER = "https://tools.example.invalid/mcp";
const SCOPE_ID = "belt:multi-tool-demo";

const fp = (digit) => `sha256:${digit.repeat(64)}`;
const shortFp = (digit) => `sha256:${digit.repeat(12)}`;

const STABLE_FP = fp("1");
const DESCRIBE_OLD_FP = fp("2");
const DESCRIBE_NEW_FP = fp("3");
const SCHEMA_OLD_FP = fp("4");
const SCHEMA_NEW_FP = fp("5");

function makeFacts(name, currentVersion, approvedVersion, overrides = {}) {
  const itemId = `${SERVER}/${name}`;
  return {
    operation: "load",
    scope: "belt",
    scopeId: SCOPE_ID,
    setting: "one-time-plus-updates",
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: SCOPE_ID,
      setting: "one-time-plus-updates",
      operations: ["load"],
      itemId,
      approvedVersion,
    },
    ...overrides,
  };
}

function makeRow(name, version, decision) {
  return {
    id: JSON.stringify(["tool", SERVER, name]),
    kind: "tool",
    name,
    version,
    provider: "Example Tools",
    trust: "Community",
    flags: [],
    decision,
  };
}

function makeBindingEntry(
  name,
  currentFingerprint,
  approvedFingerprint,
  changedFields,
) {
  const itemId = `${SERVER}/${name}`;
  return {
    identity: { kind: "tool", server: SERVER, name },
    facts: makeFacts(name, currentFingerprint, approvedFingerprint),
    item: {
      kind: "tool",
      itemId,
      name,
      server: SERVER,
      currentFingerprint,
      ...(changedFields === undefined ? {} : { changedFields }),
    },
  };
}

function extractSections(html, tag) {
  if (tag === "li") {
    const headings = [...html.matchAll(/<h3>[\s\S]*?<\/h3>/g)];
    return headings.map((heading, index) =>
      html.slice(heading.index, headings[index + 1]?.index ?? html.length),
    );
  }
  return html.match(new RegExp(`<${tag}>[\\s\\S]*?</${tag}>`, "g")) ?? [];
}

function buildReviewFixtures() {
  const stableFacts = makeFacts("stable_tool", STABLE_FP, STABLE_FP);
  const describeFacts = makeFacts(
    "describe_tool",
    DESCRIBE_NEW_FP,
    DESCRIBE_OLD_FP,
  );
  const schemaFacts = makeFacts("schema_tool", SCHEMA_NEW_FP, SCHEMA_OLD_FP);

  const stableDecision = decideApproval(stableFacts);
  const describeDecision = decideApproval(describeFacts);
  const schemaDecision = decideApproval(schemaFacts);

  const stableReview = {
    name: "stable_tool",
    outcome: "load",
    reason: "Exact match.",
    expectedFingerprint: STABLE_FP,
    currentFingerprint: STABLE_FP,
    changes: [],
  };
  const describeReview = {
    name: "describe_tool",
    outcome: "load-with-warning",
    reason: "updated",
    expectedFingerprint: DESCRIBE_OLD_FP,
    currentFingerprint: DESCRIBE_NEW_FP,
    changes: [
      {
        field: "description",
        before: '"SECRET_DESCRIBE_OLD"',
        after: '"SECRET_DESCRIBE_NEW"',
      },
    ],
  };
  const schemaReview = {
    name: "schema_tool",
    outcome: "load-with-warning",
    reason: "updated",
    expectedFingerprint: SCHEMA_OLD_FP,
    currentFingerprint: SCHEMA_NEW_FP,
    changes: [
      {
        field: "inputSchema",
        before: '{"type":"object","title":"SECRET_SCHEMA_OLD"}',
        after: '{"type":"object","title":"SECRET_SCHEMA_NEW"}',
      },
      {
        field: "annotations",
        before: "null",
        after: '{"readOnlyHint":true,"note":"SECRET_ANNOTATION_NEW"}',
      },
    ],
  };

  return {
    stable: {
      facts: stableFacts,
      decision: stableDecision,
      review: stableReview,
      row: makeRow("stable_tool", STABLE_FP, stableDecision),
      entry: makeBindingEntry("stable_tool", STABLE_FP, STABLE_FP),
    },
    describe: {
      facts: describeFacts,
      decision: describeDecision,
      review: describeReview,
      row: makeRow("describe_tool", DESCRIBE_NEW_FP, describeDecision),
      entry: makeBindingEntry(
        "describe_tool",
        DESCRIBE_NEW_FP,
        DESCRIBE_OLD_FP,
        ["description"],
      ),
    },
    schema: {
      facts: schemaFacts,
      decision: schemaDecision,
      review: schemaReview,
      row: makeRow("schema_tool", SCHEMA_NEW_FP, schemaDecision),
      entry: makeBindingEntry("schema_tool", SCHEMA_NEW_FP, SCHEMA_OLD_FP, [
        "inputSchema",
        "annotations",
      ]),
    },
  };
}

test("associates each tool notice and picker row with its own versions and changes under one server", () => {
  const { stable, describe, schema } = buildReviewFixtures();

  const stableNotice = createToolChangeNotice(
    stable.review,
    SERVER,
    stable.decision,
  );
  const describeNotice = createToolChangeNotice(
    describe.review,
    SERVER,
    describe.decision,
  );
  const schemaNotice = createToolChangeNotice(
    schema.review,
    SERVER,
    schema.decision,
  );

  assert.equal(stableNotice, null);
  assert.ok(describeNotice);
  assert.ok(schemaNotice);
  assert.equal(Object.isFrozen(describeNotice), true);
  assert.equal(Object.isFrozen(schemaNotice), true);

  assert.equal(describeNotice.name, "describe_tool");
  assert.equal(describeNotice.server, SERVER);
  assert.equal(describeNotice.previousVersion, DESCRIBE_OLD_FP);
  assert.equal(describeNotice.currentVersion, DESCRIBE_NEW_FP);
  assert.equal(describeNotice.changesUrl, null);
  assert.deepEqual(describeNotice.changedFields, ["description"]);
  assert.doesNotMatch(
    describeNotice.text,
    /SECRET_|schema_tool|stable_tool|inputSchema|annotations/,
  );

  assert.equal(schemaNotice.name, "schema_tool");
  assert.equal(schemaNotice.server, SERVER);
  assert.equal(schemaNotice.previousVersion, SCHEMA_OLD_FP);
  assert.equal(schemaNotice.currentVersion, SCHEMA_NEW_FP);
  assert.equal(schemaNotice.changesUrl, null);
  assert.deepEqual(schemaNotice.changedFields, ["inputSchema", "annotations"]);
  assert.doesNotMatch(
    schemaNotice.text,
    /SECRET_|describe_tool|stable_tool|description/,
  );

  // Version evidence derivation keeps each tool separate under the same server.
  const stableEvidence = createUpdateNoticeFromEvidence(
    stable.facts,
    stable.entry.item,
  );
  const describeEvidence = createUpdateNoticeFromEvidence(
    describe.facts,
    describe.entry.item,
  );
  const schemaEvidence = createUpdateNoticeFromEvidence(
    schema.facts,
    schema.entry.item,
  );

  assert.equal(stableEvidence.decision.outcome, "allowed");
  assert.equal(stableEvidence.notice, null);
  assert.equal(describeEvidence.decision.outcome, "soft-warning");
  assert.equal(describeEvidence.previousVersion, DESCRIBE_OLD_FP);
  assert.equal(describeEvidence.currentVersion, DESCRIBE_NEW_FP);
  assert.deepEqual(describeEvidence.notice?.changedFields, ["description"]);
  assert.equal(schemaEvidence.decision.outcome, "soft-warning");
  assert.equal(schemaEvidence.previousVersion, SCHEMA_OLD_FP);
  assert.equal(schemaEvidence.currentVersion, SCHEMA_NEW_FP);
  assert.deepEqual(schemaEvidence.notice?.changedFields, [
    "inputSchema",
    "annotations",
  ]);

  // Picker update notices section isolates each row.
  const sectionHtml = renderNodes([
    updateNoticesSection([describeNotice, schemaNotice]),
  ]);
  const listItems = extractSections(sectionHtml, "li");
  assert.equal(listItems.length, 2);
  assert.doesNotMatch(sectionHtml, /<a\b/);

  const [describeLi, schemaLi] = listItems;
  assert.ok(describeLi.includes(`describe_tool on server ${SERVER}`));
  assert.ok(describeLi.includes(DESCRIBE_OLD_FP));
  assert.ok(describeLi.includes(DESCRIBE_NEW_FP));
  assert.ok(describeLi.includes("<li><code>description</code></li>"));
  assert.doesNotMatch(
    describeLi,
    new RegExp(
      `schema_tool|stable_tool|${SCHEMA_OLD_FP}|${SCHEMA_NEW_FP}|inputSchema|annotations|SECRET_`,
    ),
  );

  assert.ok(schemaLi.includes(`schema_tool on server ${SERVER}`));
  assert.ok(schemaLi.includes(SCHEMA_OLD_FP));
  assert.ok(schemaLi.includes(SCHEMA_NEW_FP));
  assert.ok(schemaLi.includes("<li><code>inputSchema</code></li>"));
  assert.ok(schemaLi.includes("<li><code>annotations</code></li>"));
  assert.doesNotMatch(
    schemaLi,
    new RegExp(
      `describe_tool|stable_tool|${DESCRIBE_OLD_FP}|${DESCRIBE_NEW_FP}|description|SECRET_`,
    ),
  );

  // Picker belt approval view binds each row to its own comparison details.
  const approvalHtml = renderNodes(
    beltApprovalView(
      {
        requestId: "req-1",
        belt: "demo",
        items: [stable.row, describe.row, schema.row],
      },
      [],
      {
        operation: "load",
        evidence: [stable.entry, describe.entry, schema.entry],
      },
    ).body,
  );
  assert.match(approvalHtml, /Covered items: 3/);
  assert.doesNotMatch(approvalHtml, /<a\b/);

  const sections = extractSections(approvalHtml, "section");
  assert.equal(sections.length, 3);
  const [stableSection, describeSection, schemaSection] = sections;

  assert.ok(stableSection.includes("<strong>stable_tool</strong>"));
  assert.ok(stableSection.includes(STABLE_FP));
  assert.doesNotMatch(stableSection, /changed from|Changed fields:/);

  assert.ok(describeSection.includes("<strong>describe_tool</strong>"));
  assert.ok(
    describeSection.includes(
      `describe_tool on server ${SERVER} changed from ${shortFp("2")} to ${shortFp("3")}. Changed fields: description.`,
    ),
  );
  assert.doesNotMatch(
    describeSection,
    new RegExp(
      `schema_tool|stable_tool|${shortFp("4")}|${shortFp("5")}|inputSchema|annotations`,
    ),
  );

  assert.ok(schemaSection.includes("<strong>schema_tool</strong>"));
  assert.ok(
    schemaSection.includes(
      `schema_tool on server ${SERVER} changed from ${shortFp("4")} to ${shortFp("5")}. Changed fields: inputSchema, annotations.`,
    ),
  );
  assert.doesNotMatch(
    schemaSection,
    new RegExp(
      `describe_tool|stable_tool|${shortFp("2")}|${shortFp("3")}|description`,
    ),
  );
});

test("reversing tool order and removing one changed tool keeps comparisons bound with no migration", () => {
  const { stable, describe, schema } = buildReviewFixtures();

  // Next review: reversed order (schema_tool before stable_tool) and describe_tool removed.
  const nextRows = [schema.row, stable.row];
  const nextEvidenceWithStaleRemovedTool = [
    stable.entry,
    describe.entry,
    schema.entry,
  ];

  const bound = bindNoticeReviewChanges(nextRows, {
    operation: "load",
    evidence: nextEvidenceWithStaleRemovedTool,
  });
  assert.equal(bound.size, 1);
  assert.equal(bound.has(stable.row.id), false);
  assert.equal(bound.has(describe.row.id), false);
  const schemaBound = bound.get(schema.row.id);
  assert.ok(schemaBound);
  assert.equal(schemaBound.kind, "tool");
  assert.equal(schemaBound.name, "schema_tool");
  assert.equal(schemaBound.server, SERVER);
  assert.equal(schemaBound.previousFingerprint, SCHEMA_OLD_FP);
  assert.equal(schemaBound.currentFingerprint, SCHEMA_NEW_FP);
  assert.deepEqual(schemaBound.changedFields, ["inputSchema", "annotations"]);

  // Direct notice builder output on the reversed review.
  const schemaNotice = createToolChangeNotice(
    schema.review,
    SERVER,
    schema.decision,
  );
  const stableNotice = createToolChangeNotice(
    stable.review,
    SERVER,
    stable.decision,
  );
  assert.equal(stableNotice, null);
  assert.ok(schemaNotice);

  const sectionHtml = renderNodes([updateNoticesSection([schemaNotice])]);
  const listItems = extractSections(sectionHtml, "li");
  assert.equal(listItems.length, 1);
  assert.ok(listItems[0].includes(`schema_tool on server ${SERVER}`));
  assert.ok(listItems[0].includes(SCHEMA_OLD_FP));
  assert.ok(listItems[0].includes(SCHEMA_NEW_FP));
  assert.ok(listItems[0].includes("<li><code>inputSchema</code></li>"));
  assert.ok(listItems[0].includes("<li><code>annotations</code></li>"));
  assert.doesNotMatch(
    sectionHtml,
    new RegExp(
      `describe_tool|stable_tool|${DESCRIBE_OLD_FP}|${DESCRIBE_NEW_FP}|description|<a\\b`,
    ),
  );

  // Picker belt approval view ignores stale evidence from the removed tool.
  const approvalHtml = renderNodes(
    beltApprovalView(
      {
        requestId: "req-2",
        belt: "demo",
        items: nextRows,
      },
      [],
      {
        operation: "load",
        evidence: nextEvidenceWithStaleRemovedTool,
      },
    ).body,
  );
  assert.match(approvalHtml, /Covered items: 2/);
  assert.doesNotMatch(approvalHtml, /describe_tool|<a\b/);

  const sections = extractSections(approvalHtml, "section");
  assert.equal(sections.length, 2);
  const [schemaSection, stableSection] = sections;

  assert.ok(schemaSection.includes("<strong>schema_tool</strong>"));
  assert.ok(
    schemaSection.includes(
      `schema_tool on server ${SERVER} changed from ${shortFp("4")} to ${shortFp("5")}. Changed fields: inputSchema, annotations.`,
    ),
  );
  assert.doesNotMatch(
    schemaSection,
    new RegExp(`${shortFp("2")}|${shortFp("3")}|description`),
  );

  assert.ok(stableSection.includes("<strong>stable_tool</strong>"));
  assert.ok(stableSection.includes(STABLE_FP));
  assert.doesNotMatch(stableSection, /changed from|Changed fields:/);
});

test("swapped, duplicate, or non-warning evidence fails closed without migrating details", () => {
  const { describe, schema } = buildReviewFixtures();

  // Swapped evidence: describe_tool's item and facts placed under schema_tool's identity.
  const swappedBinding = {
    operation: "load",
    evidence: [
      {
        identity: { kind: "tool", server: SERVER, name: "schema_tool" },
        facts: describe.facts,
        item: describe.entry.item,
      },
    ],
  };
  assert.equal(bindNoticeReviewChanges([schema.row], swappedBinding).size, 0);
  const swappedHtml = renderNodes(
    beltApprovalView(
      { requestId: "req-swap", belt: "demo", items: [schema.row] },
      [],
      swappedBinding,
    ).body,
  );
  assert.doesNotMatch(swappedHtml, /changed from|Changed fields:/);

  // Duplicate evidence entries for the same tool on the same server fail closed.
  const duplicateBinding = {
    operation: "load",
    evidence: [describe.entry, describe.entry],
  };
  assert.equal(
    bindNoticeReviewChanges([describe.row], duplicateBinding).size,
    0,
  );

  // Non-warning decision does not emit change details even if evidence exists.
  const approvalRequiredDecision = decideApproval(
    makeFacts("schema_tool", SCHEMA_NEW_FP, SCHEMA_OLD_FP, {
      setting: "one-time",
    }),
  );
  assert.equal(approvalRequiredDecision.outcome, "approval-required");
  assert.equal(
    createToolChangeNotice(schema.review, SERVER, approvalRequiredDecision),
    null,
  );
  const requiredRow = makeRow(
    "schema_tool",
    SCHEMA_NEW_FP,
    approvalRequiredDecision,
  );
  assert.equal(
    bindNoticeReviewChanges([requiredRow], {
      operation: "load",
      evidence: [schema.entry],
    }).size,
    0,
  );
});

test("does not mutate input reviews, rows, or evidence arrays", () => {
  const { describe, schema, stable } = buildReviewFixtures();
  const reviewBefore = structuredClone(schema.review);
  const evidence = [stable.entry, describe.entry, schema.entry];
  const evidenceBefore = structuredClone(evidence);
  const rows = [stable.row, describe.row, schema.row];
  const rowsBefore = structuredClone(rows);

  const notice = createToolChangeNotice(schema.review, SERVER, schema.decision);
  assert.ok(notice);
  assert.deepEqual(schema.review, reviewBefore);

  const view = beltApprovalView(
    { requestId: "req-immut", belt: "demo", items: rows },
    [],
    { operation: "load", evidence },
  );
  assert.ok(view);
  assert.deepEqual(evidence, evidenceBefore);
  assert.deepEqual(rows, rowsBefore);
});
