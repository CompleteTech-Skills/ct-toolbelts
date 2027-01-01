import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { bindNoticeReviewChanges } from "../packages/picker/src/notice-review-binding.ts";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const SKILL_REPO = "github.com/example/skills";
const SKILL_PATH = "skills/check-links";
const SKILL_ID = `${SKILL_REPO}/${SKILL_PATH}`;
const SKILL_KEY = JSON.stringify(["skill", SKILL_REPO, SKILL_PATH]);
const SKILL_NAME = "check-links";

const TOOL_SERVER = "site-tools";
const TOOL_NAME = "inspect_page";
const TOOL_ID = `${TOOL_SERVER}/${TOOL_NAME}`;
const TOOL_KEY = JSON.stringify(["tool", TOOL_SERVER, TOOL_NAME]);

const UNCHANGED_SKILL_PATH = "skills/unchanged-guide";
const UNCHANGED_SKILL_ID = `${SKILL_REPO}/${UNCHANGED_SKILL_PATH}`;
const UNCHANGED_SKILL_KEY = JSON.stringify([
  "skill",
  SKILL_REPO,
  UNCHANGED_SKILL_PATH,
]);

const NEW_SKILL_PATH = "skills/new-helper";
const NEW_SKILL_KEY = JSON.stringify(["skill", SKILL_REPO, NEW_SKILL_PATH]);

const UNCHANGED_TOOL_NAME = "ping_site";
const UNCHANGED_TOOL_KEY = JSON.stringify([
  "tool",
  TOOL_SERVER,
  UNCHANGED_TOOL_NAME,
]);

const NEW_TOOL_NAME = "audit_headers";
const NEW_TOOL_KEY = JSON.stringify(["tool", TOOL_SERVER, NEW_TOOL_NAME]);

const commit = (hex) => hex.repeat(40);
const fingerprint = (hex) => `sha256:${hex.repeat(64)}`;
const shortCommit = (value) => value.slice(0, 12);
const shortFingerprint = (value) =>
  `sha256:${value.slice("sha256:".length, "sha256:".length + 12)}`;
const compareUrl = (repo, prev, curr) =>
  `https://${repo}/compare/${prev}...${curr}`;

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

function makeSkillItem(
  currentCommit,
  itemId = SKILL_ID,
  name = SKILL_NAME,
  repo = SKILL_REPO,
) {
  return deepFreeze({
    kind: "skill",
    itemId,
    name,
    repository: repo,
    currentCommit,
  });
}

function makeToolItem(
  currentFingerprint,
  changedFields,
  itemId = TOOL_ID,
  name = TOOL_NAME,
  server = TOOL_SERVER,
) {
  return deepFreeze({
    kind: "tool",
    itemId,
    name,
    server,
    currentFingerprint,
    ...(changedFields === undefined ? {} : { changedFields }),
  });
}

function makeFacts({
  operation,
  itemId,
  currentVersion,
  approvedVersion,
  evidenceOperations,
  setting = "one-time-plus-updates",
  isNewItem = false,
  observedVersions,
}) {
  return deepFreeze({
    operation,
    scope: "belt",
    scopeId: "belt:demo-review",
    setting,
    itemId,
    currentVersion,
    isNewItem,
    scan: "passed",
    evidence: {
      valid: true,
      scope: "belt",
      scopeId: "belt:demo-review",
      setting,
      operations: evidenceOperations,
      ...(setting === "never-ask"
        ? { observedVersions }
        : { itemId, approvedVersion }),
    },
  });
}

function makeRow({ id, kind, name, version, decision }) {
  return deepFreeze({
    id,
    kind,
    name,
    version,
    provider: "Example Org",
    trust: "Community",
    flags: [],
    decision,
  });
}

function extractHrefs(html) {
  return [...html.matchAll(/<a\b[^>]*href="([^"]*)"[^>]*>/g)].map((m) => m[1]);
}

function extractHrefAttributes(html) {
  return [...html.matchAll(/<a\b([^>]*)>/g)].map((m) => m[1]);
}

test("download and load reviews render matching-operation notices for one skill and one tool", () => {
  const scenarios = [
    {
      operation: "download",
      prevCommit: commit("1"),
      currCommit: commit("2"),
      prevFp: fingerprint("a"),
      currFp: fingerprint("b"),
      changedFields: ["description", "inputSchema"],
      expectNoComparison: false,
    },
    {
      operation: "load",
      prevCommit: commit("3"),
      currCommit: commit("4"),
      prevFp: fingerprint("c"),
      currFp: fingerprint("d"),
      changedFields: undefined,
      expectNoComparison: true,
    },
  ];

  for (const scenario of scenarios) {
    const {
      operation,
      prevCommit,
      currCommit,
      prevFp,
      currFp,
      changedFields,
      expectNoComparison,
    } = scenario;
    const skillItem = makeSkillItem(currCommit);
    const toolItem = makeToolItem(currFp, changedFields);

    const skillFacts = makeFacts({
      operation,
      itemId: SKILL_ID,
      currentVersion: currCommit,
      approvedVersion: prevCommit,
      evidenceOperations: [operation],
    });
    const toolFacts = makeFacts({
      operation,
      itemId: TOOL_ID,
      currentVersion: currFp,
      approvedVersion: prevFp,
      evidenceOperations: [operation],
    });

    const skillResult = createUpdateNoticeFromEvidence(skillFacts, skillItem);
    const toolResult = createUpdateNoticeFromEvidence(toolFacts, toolItem);

    assert.equal(skillResult.decision.outcome, "soft-warning");
    assert.equal(skillResult.decision.requiresHumanApproval, false);
    assert.equal(skillResult.previousVersion, prevCommit);
    assert.equal(skillResult.currentVersion, currCommit);
    assert.equal(skillResult.versionSource, "exact-item");
    assert.ok(skillResult.notice);
    assert.equal(
      skillResult.notice.changesUrl,
      compareUrl(SKILL_REPO, prevCommit, currCommit),
    );

    assert.equal(toolResult.decision.outcome, "soft-warning");
    assert.equal(toolResult.decision.requiresHumanApproval, false);
    assert.equal(toolResult.previousVersion, prevFp);
    assert.equal(toolResult.currentVersion, currFp);
    assert.equal(toolResult.versionSource, "exact-item");
    assert.ok(toolResult.notice);
    assert.equal(toolResult.notice.changesUrl, null);
    assert.deepEqual(toolResult.notice.changedFields, changedFields ?? []);

    const rows = [
      makeRow({
        id: SKILL_KEY,
        kind: "skill",
        name: SKILL_NAME,
        version: currCommit,
        decision: skillResult.decision,
      }),
      makeRow({
        id: TOOL_KEY,
        kind: "tool",
        name: TOOL_NAME,
        version: currFp,
        decision: toolResult.decision,
      }),
    ];
    const binding = {
      operation,
      evidence: [
        {
          identity: { kind: "skill", repo: SKILL_REPO, path: SKILL_PATH },
          facts: skillFacts,
          item: skillItem,
        },
        {
          identity: { kind: "tool", server: TOOL_SERVER, name: TOOL_NAME },
          facts: toolFacts,
          item: toolItem,
        },
      ],
    };

    const bound = bindNoticeReviewChanges(rows, binding);
    assert.equal(bound.size, 2);
    assert.ok(bound.has(SKILL_KEY));
    assert.ok(bound.has(TOOL_KEY));

    const approvalHtml = renderNodes(
      beltApprovalView(
        { requestId: `req-${operation}`, belt: "demo-review", items: rows },
        [],
        binding,
      ).body,
    );
    const expectedUrl = compareUrl(SKILL_REPO, prevCommit, currCommit);
    assert.match(approvalHtml, /Covered items: 2/);
    assert.ok(
      approvalHtml.includes(
        `${SKILL_NAME} changed from ${shortCommit(prevCommit)} to ${shortCommit(currCommit)}. Changes: `,
      ),
    );
    assert.ok(
      approvalHtml.includes(
        `${TOOL_NAME} on server ${TOOL_SERVER} changed from ${shortFingerprint(prevFp)} to ${shortFingerprint(currFp)}.`,
      ),
    );
    if (expectNoComparison) {
      assert.ok(approvalHtml.includes("No comparison is available."));
      assert.doesNotMatch(approvalHtml, /Changed fields:/);
    } else {
      assert.ok(
        approvalHtml.includes(`Changed fields: ${changedFields.join(", ")}.`),
      );
    }
    assert.deepEqual(extractHrefs(approvalHtml), [expectedUrl]);
    for (const attrs of extractHrefAttributes(approvalHtml)) {
      assert.match(attrs, /rel="noopener noreferrer"/);
      assert.match(attrs, /target="_blank"/);
    }

    const sectionHtml = renderNodes([
      updateNoticesSection([skillResult.notice, toolResult.notice]),
    ]);
    assert.equal((sectionHtml.match(/<h3>/g) ?? []).length, 2);
    assert.ok(sectionHtml.includes(`skill: ${SKILL_NAME}`));
    assert.ok(
      sectionHtml.includes(`tool: ${TOOL_NAME} on server ${TOOL_SERVER}`),
    );
    assert.ok(sectionHtml.includes(prevCommit));
    assert.ok(sectionHtml.includes(currCommit));
    assert.ok(sectionHtml.includes(prevFp));
    assert.ok(sectionHtml.includes(currFp));
    if (expectNoComparison) {
      assert.match(sectionHtml, /Changed fields: Field evidence unavailable\./);
    } else {
      assert.ok(
        changedFields.every((field) =>
          sectionHtml.includes(`<li><code>${field}</code></li>`),
        ),
      );
    }
    assert.deepEqual(extractHrefs(sectionHtml), [expectedUrl]);
    assert.match(sectionHtml, />Compare versions<\/a>/);
  }
});

test("evidence for the other or unrelated operations never supplies the old version or link", () => {
  const prevCommit = commit("5");
  const currCommit = commit("6");
  const prevFp = fingerprint("e");
  const currFp = fingerprint("f");

  const skillItem = makeSkillItem(currCommit);
  const toolItem = makeToolItem(currFp, ["outputSchema"]);

  const cases = [
    { reviewOp: "download", evidenceOp: "load" },
    { reviewOp: "load", evidenceOp: "download" },
    { reviewOp: "download", evidenceOp: "search" },
    { reviewOp: "load", evidenceOp: "search" },
    { reviewOp: "download", evidenceOp: "unload" },
    { reviewOp: "load", evidenceOp: "unload" },
  ];

  const softWarning = {
    outcome: "soft-warning",
    reason:
      "The approved item changed; updates remain covered with a soft warning.",
    requiresHumanApproval: false,
  };

  for (const { reviewOp, evidenceOp } of cases) {
    const skillFacts = makeFacts({
      operation: reviewOp,
      itemId: SKILL_ID,
      currentVersion: currCommit,
      approvedVersion: prevCommit,
      evidenceOperations: [evidenceOp],
    });
    const toolFacts = makeFacts({
      operation: reviewOp,
      itemId: TOOL_ID,
      currentVersion: currFp,
      approvedVersion: prevFp,
      evidenceOperations: [evidenceOp],
    });

    const skillResult = createUpdateNoticeFromEvidence(skillFacts, skillItem);
    const toolResult = createUpdateNoticeFromEvidence(toolFacts, toolItem);

    assert.equal(skillResult.decision.outcome, "approval-required");
    assert.equal(skillResult.decision.requiresHumanApproval, true);
    assert.equal(skillResult.previousVersion, null);
    assert.equal(skillResult.changedItem, null);
    assert.equal(skillResult.notice, null);

    assert.equal(toolResult.decision.outcome, "approval-required");
    assert.equal(toolResult.decision.requiresHumanApproval, true);
    assert.equal(toolResult.previousVersion, null);
    assert.equal(toolResult.changedItem, null);
    assert.equal(toolResult.notice, null);

    // Even if a caller passes soft-warning rows or claims the other operation in facts,
    // bindNoticeReviewChanges must refuse to bind unrelated evidence.
    const claimedWarningRows = [
      makeRow({
        id: SKILL_KEY,
        kind: "skill",
        name: SKILL_NAME,
        version: currCommit,
        decision: softWarning,
      }),
      makeRow({
        id: TOOL_KEY,
        kind: "tool",
        name: TOOL_NAME,
        version: currFp,
        decision: softWarning,
      }),
    ];

    const mismatchedFactsBinding = {
      operation: reviewOp,
      evidence: [
        {
          identity: { kind: "skill", repo: SKILL_REPO, path: SKILL_PATH },
          facts: makeFacts({
            operation: evidenceOp,
            itemId: SKILL_ID,
            currentVersion: currCommit,
            approvedVersion: prevCommit,
            evidenceOperations: [evidenceOp],
          }),
          item: skillItem,
        },
        {
          identity: { kind: "tool", server: TOOL_SERVER, name: TOOL_NAME },
          facts: makeFacts({
            operation: evidenceOp,
            itemId: TOOL_ID,
            currentVersion: currFp,
            approvedVersion: prevFp,
            evidenceOperations: [evidenceOp],
          }),
          item: toolItem,
        },
      ],
    };

    const wrongOperationBinding = {
      operation: reviewOp,
      evidence: [
        {
          identity: { kind: "skill", repo: SKILL_REPO, path: SKILL_PATH },
          facts: skillFacts,
          item: skillItem,
        },
        {
          identity: { kind: "tool", server: TOOL_SERVER, name: TOOL_NAME },
          facts: toolFacts,
          item: toolItem,
        },
      ],
    };

    assert.equal(
      bindNoticeReviewChanges(claimedWarningRows, mismatchedFactsBinding).size,
      0,
    );
    assert.equal(
      bindNoticeReviewChanges(claimedWarningRows, wrongOperationBinding).size,
      0,
    );

    for (const binding of [mismatchedFactsBinding, wrongOperationBinding]) {
      const html = renderNodes(
        beltApprovalView(
          {
            requestId: `req-${reviewOp}-${evidenceOp}`,
            belt: "demo-review",
            items: claimedWarningRows,
          },
          [],
          binding,
        ).body,
      );
      assert.doesNotMatch(html, /compare\/|changed from|Changed fields:/);
      assert.ok(!html.includes(shortCommit(prevCommit)));
      assert.ok(!html.includes(shortFingerprint(prevFp)));
      assert.deepEqual(extractHrefs(html), []);
    }

    assert.equal(
      updateNoticesSection(
        [skillResult.notice, toolResult.notice].filter(Boolean),
      ),
      null,
    );
  }
});

test("mixed unchanged, newly introduced, and changed rows isolate notices per operation", () => {
  const prevSkillCommit = commit("2");
  const currSkillCommit = commit("7");
  const decoySkillCommit = commit("9");
  const unchangedCommit = commit("8");
  const newSkillCommit = commit("a");

  const prevToolFp = fingerprint("2");
  const currToolFp = fingerprint("7");
  const decoyToolFp = fingerprint("9");
  const unchangedFp = fingerprint("8");
  const newToolFp = fingerprint("a");

  for (const operation of ["download", "load"]) {
    const otherOperation = operation === "download" ? "load" : "download";

    const changedSkillItem = makeSkillItem(currSkillCommit);
    const changedToolItem = makeToolItem(currToolFp, ["inputSchema"]);
    const unchangedSkillItem = makeSkillItem(
      unchangedCommit,
      UNCHANGED_SKILL_ID,
      "unchanged-guide",
    );
    const unchangedToolItem = makeToolItem(
      unchangedFp,
      undefined,
      `${TOOL_SERVER}/${UNCHANGED_TOOL_NAME}`,
      UNCHANGED_TOOL_NAME,
    );

    const changedSkillFacts = makeFacts({
      operation,
      itemId: SKILL_ID,
      currentVersion: currSkillCommit,
      approvedVersion: prevSkillCommit,
      evidenceOperations: [operation],
    });
    const changedToolFacts = makeFacts({
      operation,
      itemId: TOOL_ID,
      currentVersion: currToolFp,
      approvedVersion: prevToolFp,
      evidenceOperations: [operation],
    });
    const unchangedSkillFacts = makeFacts({
      operation,
      itemId: UNCHANGED_SKILL_ID,
      currentVersion: unchangedCommit,
      approvedVersion: unchangedCommit,
      evidenceOperations: [operation],
    });
    const unchangedToolFacts = makeFacts({
      operation,
      itemId: `${TOOL_SERVER}/${UNCHANGED_TOOL_NAME}`,
      currentVersion: unchangedFp,
      approvedVersion: unchangedFp,
      evidenceOperations: [operation],
    });
    const newSkillFacts = makeFacts({
      operation,
      itemId: `${SKILL_REPO}/${NEW_SKILL_PATH}`,
      currentVersion: newSkillCommit,
      approvedVersion: decoySkillCommit,
      evidenceOperations: [operation],
      isNewItem: true,
    });
    const newToolFacts = makeFacts({
      operation,
      itemId: `${TOOL_SERVER}/${NEW_TOOL_NAME}`,
      currentVersion: newToolFp,
      approvedVersion: decoyToolFp,
      evidenceOperations: [operation],
      isNewItem: true,
    });

    const changedSkillResult = createUpdateNoticeFromEvidence(
      changedSkillFacts,
      changedSkillItem,
    );
    const changedToolResult = createUpdateNoticeFromEvidence(
      changedToolFacts,
      changedToolItem,
    );
    const unchangedSkillResult = createUpdateNoticeFromEvidence(
      unchangedSkillFacts,
      unchangedSkillItem,
    );
    const unchangedToolResult = createUpdateNoticeFromEvidence(
      unchangedToolFacts,
      unchangedToolItem,
    );
    const newSkillDecision = decideApproval(newSkillFacts);
    const newToolDecision = decideApproval(newToolFacts);

    assert.equal(unchangedSkillResult.decision.outcome, "allowed");
    assert.equal(unchangedSkillResult.notice, null);
    assert.equal(unchangedToolResult.decision.outcome, "allowed");
    assert.equal(unchangedToolResult.notice, null);
    assert.equal(newSkillDecision.outcome, "approval-required");
    assert.equal(newToolDecision.outcome, "approval-required");

    const rows = [
      makeRow({
        id: SKILL_KEY,
        kind: "skill",
        name: SKILL_NAME,
        version: currSkillCommit,
        decision: changedSkillResult.decision,
      }),
      makeRow({
        id: TOOL_KEY,
        kind: "tool",
        name: TOOL_NAME,
        version: currToolFp,
        decision: changedToolResult.decision,
      }),
      makeRow({
        id: UNCHANGED_SKILL_KEY,
        kind: "skill",
        name: "unchanged-guide",
        version: unchangedCommit,
        decision: unchangedSkillResult.decision,
      }),
      makeRow({
        id: UNCHANGED_TOOL_KEY,
        kind: "tool",
        name: UNCHANGED_TOOL_NAME,
        version: unchangedFp,
        decision: unchangedToolResult.decision,
      }),
      makeRow({
        id: NEW_SKILL_KEY,
        kind: "skill",
        name: "new-helper",
        version: newSkillCommit,
        decision: newSkillDecision,
      }),
      makeRow({
        id: NEW_TOOL_KEY,
        kind: "tool",
        name: NEW_TOOL_NAME,
        version: newToolFp,
        decision: newToolDecision,
      }),
    ];

    const binding = {
      operation,
      evidence: [
        // Matching-operation evidence for changed items
        {
          identity: { kind: "skill", repo: SKILL_REPO, path: SKILL_PATH },
          facts: changedSkillFacts,
          item: changedSkillItem,
        },
        {
          identity: { kind: "tool", server: TOOL_SERVER, name: TOOL_NAME },
          facts: changedToolFacts,
          item: changedToolItem,
        },
        // Unchanged items should never produce change entries
        {
          identity: {
            kind: "skill",
            repo: SKILL_REPO,
            path: UNCHANGED_SKILL_PATH,
          },
          facts: unchangedSkillFacts,
          item: unchangedSkillItem,
        },
        {
          identity: {
            kind: "tool",
            server: TOOL_SERVER,
            name: UNCHANGED_TOOL_NAME,
          },
          facts: unchangedToolFacts,
          item: unchangedToolItem,
        },
        // Unrelated operation decoy evidence for the newly introduced items
        {
          identity: { kind: "skill", repo: SKILL_REPO, path: NEW_SKILL_PATH },
          facts: makeFacts({
            operation: otherOperation,
            itemId: `${SKILL_REPO}/${NEW_SKILL_PATH}`,
            currentVersion: newSkillCommit,
            approvedVersion: decoySkillCommit,
            evidenceOperations: [otherOperation],
          }),
          item: makeSkillItem(
            newSkillCommit,
            `${SKILL_REPO}/${NEW_SKILL_PATH}`,
            "new-helper",
          ),
        },
        {
          identity: { kind: "tool", server: TOOL_SERVER, name: NEW_TOOL_NAME },
          facts: makeFacts({
            operation: "unload",
            itemId: `${TOOL_SERVER}/${NEW_TOOL_NAME}`,
            currentVersion: newToolFp,
            approvedVersion: decoyToolFp,
            evidenceOperations: ["unload"],
          }),
          item: makeToolItem(
            newToolFp,
            ["description"],
            `${TOOL_SERVER}/${NEW_TOOL_NAME}`,
            NEW_TOOL_NAME,
          ),
        },
      ],
    };

    const bound = bindNoticeReviewChanges(rows, binding);
    assert.deepEqual([...bound.keys()].sort(), [SKILL_KEY, TOOL_KEY].sort());

    const approvalView = beltApprovalView(
      { requestId: `mix-${operation}`, belt: "demo-review", items: rows },
      [],
      binding,
    );
    const approvalHtml = renderNodes(approvalView.body);
    const expectedUrl = compareUrl(
      SKILL_REPO,
      prevSkillCommit,
      currSkillCommit,
    );

    assert.equal(approvalView.announcement, "2 items need approval.");
    assert.match(approvalHtml, /Covered items: 4/);
    assert.match(approvalHtml, /Items needing approval: 2/);
    assert.ok(
      approvalHtml.includes(
        `${SKILL_NAME} changed from ${shortCommit(prevSkillCommit)} to ${shortCommit(currSkillCommit)}.`,
      ),
    );
    assert.ok(
      approvalHtml.includes(
        `${TOOL_NAME} on server ${TOOL_SERVER} changed from ${shortFingerprint(prevToolFp)} to ${shortFingerprint(currToolFp)}. Changed fields: inputSchema.`,
      ),
    );
    const approvalNoticeText = [...approvalHtml.matchAll(/<p>(.*?)<\/p>/g)]
      .map(([, paragraph]) => paragraph)
      .filter((paragraph) => paragraph.includes("changed from"))
      .join("\n");
    assert.doesNotMatch(approvalNoticeText, /unchanged-guide|ping_site/);
    assert.ok(!approvalHtml.includes(shortCommit(decoySkillCommit)));
    assert.ok(!approvalHtml.includes(shortFingerprint(decoyToolFp)));
    assert.deepEqual(extractHrefs(approvalHtml), [expectedUrl]);

    const noticesHtml = renderNodes([
      updateNoticesSection(
        [
          changedSkillResult.notice,
          changedToolResult.notice,
          unchangedSkillResult.notice,
          unchangedToolResult.notice,
        ].filter(Boolean),
      ),
    ]);
    assert.equal((noticesHtml.match(/<h3>/g) ?? []).length, 2);
    assert.deepEqual(extractHrefs(noticesHtml), [expectedUrl]);
    assert.ok(!noticesHtml.includes(unchangedCommit));
    assert.ok(!noticesHtml.includes(unchangedFp));
    assert.ok(!noticesHtml.includes(decoySkillCommit));
    assert.ok(!noticesHtml.includes(decoyToolFp));
  }
});

test("never-ask load grant covers download with observedVersions, but download never covers load", () => {
  const prevCommit = commit("4");
  const currCommit = commit("5");
  const prevFp = fingerprint("4");
  const currFp = fingerprint("5");

  const skillItem = makeSkillItem(currCommit);
  const toolItem = makeToolItem(currFp, ["description"]);
  const observedVersions = deepFreeze([
    { itemId: SKILL_ID, version: prevCommit },
    { itemId: TOOL_ID, version: prevFp },
  ]);

  // load grant covers download review
  const downloadSkillFacts = makeFacts({
    operation: "download",
    itemId: SKILL_ID,
    currentVersion: currCommit,
    evidenceOperations: ["load"],
    setting: "never-ask",
    observedVersions,
  });
  const downloadToolFacts = makeFacts({
    operation: "download",
    itemId: TOOL_ID,
    currentVersion: currFp,
    evidenceOperations: ["load"],
    setting: "never-ask",
    observedVersions,
  });

  const downloadSkill = createUpdateNoticeFromEvidence(
    downloadSkillFacts,
    skillItem,
  );
  const downloadTool = createUpdateNoticeFromEvidence(
    downloadToolFacts,
    toolItem,
  );

  assert.equal(downloadSkill.decision.outcome, "soft-warning");
  assert.equal(downloadSkill.versionSource, "observed-scope");
  assert.equal(downloadSkill.previousVersion, prevCommit);
  assert.equal(
    downloadSkill.notice?.changesUrl,
    compareUrl(SKILL_REPO, prevCommit, currCommit),
  );
  assert.equal(downloadTool.decision.outcome, "soft-warning");
  assert.equal(downloadTool.versionSource, "observed-scope");
  assert.equal(downloadTool.previousVersion, prevFp);
  assert.equal(downloadTool.notice?.changesUrl, null);

  // download grant must NOT cover load review
  const loadSkillFacts = makeFacts({
    operation: "load",
    itemId: SKILL_ID,
    currentVersion: currCommit,
    evidenceOperations: ["download"],
    setting: "never-ask",
    observedVersions,
  });
  const loadToolFacts = makeFacts({
    operation: "load",
    itemId: TOOL_ID,
    currentVersion: currFp,
    evidenceOperations: ["download"],
    setting: "never-ask",
    observedVersions,
  });

  const loadSkill = createUpdateNoticeFromEvidence(loadSkillFacts, skillItem);
  const loadTool = createUpdateNoticeFromEvidence(loadToolFacts, toolItem);

  assert.equal(loadSkill.decision.outcome, "approval-required");
  assert.equal(loadSkill.previousVersion, null);
  assert.equal(loadSkill.notice, null);
  assert.equal(loadTool.decision.outcome, "approval-required");
  assert.equal(loadTool.previousVersion, null);
  assert.equal(loadTool.notice, null);

  // unrelated search/unload grants must not cover download or load
  for (const op of ["search", "unload"]) {
    const unrelated = createUpdateNoticeFromEvidence(
      makeFacts({
        operation: "download",
        itemId: SKILL_ID,
        currentVersion: currCommit,
        evidenceOperations: [op],
        setting: "never-ask",
        observedVersions,
      }),
      skillItem,
    );
    assert.equal(unrelated.decision.outcome, "approval-required");
    assert.equal(unrelated.previousVersion, null);
    assert.equal(unrelated.notice, null);
  }
});
