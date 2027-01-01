import test from "node:test";
import assert from "node:assert/strict";
import { beltReviewIdentityKey } from "../packages/picker/src/belt-review-rows.ts";
import { sortForApproval } from "../packages/picker/src/belt-approval.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  BELT_REVIEW_INSPECT_PROVIDER_ACTION,
  BELT_REVIEW_RETURN_ACTION,
  BELT_REVIEW_SAVE_ANSWERS_ACTION,
  BELT_REVIEW_SUMMARIZE_ACTION,
  answerFieldName,
  createBeltReviewQuestionPage,
} from "../packages/picker/src/belt-review-question-page.ts";

const decision = (outcome, reason = `${outcome} synthetic`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" || outcome === "paused",
});

const skillId = (repo, path) => ({ kind: "skill", repo, path });
const toolId = (server, name) => ({ kind: "tool", server, name });

const makeFact = (identity, version, extra = {}) => ({
  identity,
  version,
  trust: "Synthetic verified trust",
  flags: [],
  provider: "Alpha",
  decision: decision("approval-required"),
  ...extra,
});

const commitA = "a".repeat(40);
const commitB = "b".repeat(40);
const fp1 = `sha256:${"1".repeat(64)}`;
const fp2 = `sha256:${"2".repeat(64)}`;
const fp3 = `sha256:${"3".repeat(64)}`;

const postedItemFields = (page) => ({
  item: sortForApproval(page.state().request.items).ask.map((item) =>
    JSON.stringify([item.id, item.version]),
  ),
});

const mixedBelt = {
  format_version: 1,
  name: "mixed-question-belt",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "helper",
      repo: "github.com/example/one",
      path: "skills/helper",
      commit: commitA,
    },
    {
      kind: "skill",
      name: "helper",
      repo: "github.com/example/two",
      path: "skills/helper",
      commit: commitB,
    },
    {
      kind: "tool",
      server: "server-one",
      package: "npm:@example/server-one@1.0.0",
      tools: [
        { name: "lookup", fingerprint: fp1 },
        { name: "already-approved", fingerprint: fp2 },
        { name: "paused-tool", fingerprint: fp3 },
      ],
    },
  ],
};

function mixedFacts() {
  return [
    makeFact(skillId("github.com/example/one", "skills/helper"), commitA, {
      provider: "Alpha",
      trust: "Trusted publisher",
      flags: ["network"],
    }),
    makeFact(skillId("github.com/example/two", "skills/helper"), commitB, {
      provider: "Beta",
      trust: "Community skill",
      flags: ["exec"],
    }),
    makeFact(toolId("server-one", "lookup"), fp1, {
      provider: "Alpha",
      trust: "Verified tool",
      flags: [],
    }),
    makeFact(toolId("server-one", "already-approved"), fp2, {
      provider: "Alpha",
      trust: "Trusted local",
      flags: ["pinned"],
      decision: decision("allowed", "Approved earlier"),
    }),
    makeFact(toolId("server-one", "paused-tool"), fp3, {
      provider: "Beta",
      trust: "Scan paused",
      flags: ["scan-alert"],
      decision: decision("paused", "Synthetic scan pause"),
    }),
  ];
}

test("mixed belt renders one offline page with grouped questions, covered items, versions, trust, and flags", () => {
  const page = createBeltReviewQuestionPage({
    belt: mixedBelt,
    requestId: "req-mixed-1",
    readFacts: mixedFacts,
  });

  const html = page.renderHtml();
  assert.match(html, /<!doctype html>/);
  assert.match(html, /Covered items: 1/);
  assert.match(html, /Blocked items: 1/);
  assert.match(html, /Items needing approval: 3/);
  assert.match(html, /Alpha/);
  assert.match(html, /Beta/);
  assert.match(html, new RegExp(commitA));
  assert.match(html, new RegExp(commitB));
  assert.match(html, new RegExp(fp1));
  assert.match(html, /Trusted publisher/);
  assert.match(html, /Community skill/);
  assert.match(html, /Verified tool/);
  assert.match(html, /network/);
  assert.match(html, /exec/);
  assert.match(html, /No flags/);

  // Covered item is not asked about again.
  assert.doesNotMatch(html, new RegExp(`name="item" value="[^"]*${fp2}`));
  // Ensure no nested forms were emitted.
  let depth = 0;
  for (const match of html.matchAll(/<\/?form\b/g)) {
    if (match[0] === "<form") {
      depth += 1;
      assert.equal(depth, 1, "forms must not be nested");
    } else {
      depth -= 1;
    }
  }
  assert.equal(depth, 0);

  const state = page.state();
  assert.equal(state.applied, false);
  assert.equal(state.persisted, false);
  assert.equal(state.mode, "group");
  assert.equal(state.groups.length, 2);
});

test("repeated provider labels stay distinct when inspecting publisher evidence", () => {
  const collisionBelt = {
    format_version: 1,
    name: "collision-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "shared",
        repo: "github.com/example/named",
        path: "skills/shared",
        commit: commitA,
      },
      {
        kind: "skill",
        name: "shared",
        repo: "github.com/example/unknown",
        path: "skills/shared",
        commit: commitB,
      },
    ],
  };

  const page = createBeltReviewQuestionPage({
    belt: collisionBelt,
    requestId: "req-collision",
    readFacts: () => [
      makeFact(skillId("github.com/example/named", "skills/shared"), commitA, {
        provider: "Provider not known",
      }),
      makeFact(
        skillId("github.com/example/unknown", "skills/shared"),
        commitB,
        {
          provider: null,
        },
      ),
    ],
  });

  const groups = page.state().groups;
  assert.equal(groups.length, 2);
  assert.notEqual(groups[0].key, groups[1].key);
  assert.notEqual(groups[0].targetId, groups[1].targetId);
  assert.notEqual(groups[0].label, groups[1].label);

  const namedGroup = groups.find(
    (group) => group.provider === "Provider not known",
  );
  const nullGroup = groups.find((group) => group.provider === null);
  assert.ok(namedGroup);
  assert.ok(nullGroup);

  const namedEvidenceHtml = renderNodes(
    page.handle({
      request: ["req-collision"],
      action: [BELT_REVIEW_INSPECT_PROVIDER_ACTION],
      group: [namedGroup.targetId],
    }).body,
  );
  assert.match(namedEvidenceHtml, /github\.com\/example\/named/);
  assert.doesNotMatch(namedEvidenceHtml, /github\.com\/example\/unknown/);

  const returnView = page.handle({
    request: ["req-collision"],
    action: [BELT_REVIEW_RETURN_ACTION],
    group: [namedGroup.targetId],
  });
  assert.equal(page.state().mode, "group");
  assert.equal(page.state().returnGroupKey, namedGroup.key);
  assert.match(renderNodes(returnView.body), /aria-current="true"/);

  const nullEvidenceHtml = renderNodes(
    page.handle({
      request: ["req-collision"],
      action: [BELT_REVIEW_INSPECT_PROVIDER_ACTION],
      group: [nullGroup.targetId],
    }).body,
  );
  assert.match(nullEvidenceHtml, /github\.com\/example\/unknown/);
  assert.doesNotMatch(nullEvidenceHtml, /github\.com\/example\/named/);
});

test("returning to a partially answered group keeps unsent answers for identical items", () => {
  const page = createBeltReviewQuestionPage({
    belt: mixedBelt,
    requestId: "req-partial",
    readFacts: mixedFacts,
  });

  const helperOneId = beltReviewIdentityKey(
    skillId("github.com/example/one", "skills/helper"),
  );
  const lookupId = beltReviewIdentityKey(toolId("server-one", "lookup"));
  const alphaGroup = page.state().groups.find((g) => g.provider === "Alpha");
  assert.ok(alphaGroup);

  // Answer helperOne only; leave lookup and helperTwo unanswered.
  page.handle({
    request: ["req-partial"],
    action: [BELT_REVIEW_INSPECT_PROVIDER_ACTION],
    group: [alphaGroup.targetId],
    ...postedItemFields(page),
    [answerFieldName(helperOneId)]: ["approve"],
  });

  assert.equal(page.state().mode, "evidence");
  const evidenceHtml = renderNodes(page.view().body);
  assert.match(evidenceHtml, /Unsent draft answer: approve/);
  assert.match(evidenceHtml, /No unsent draft answer/);

  // Return to group without fact changes.
  const groupHtml = renderNodes(
    page.handle({
      request: ["req-partial"],
      action: [BELT_REVIEW_RETURN_ACTION],
      group: [alphaGroup.targetId],
    }).body,
  );
  assert.equal(page.state().mode, "group");
  assert.equal(page.state().returnGroupKey, alphaGroup.key);
  assert.deepEqual(
    page.state().draftAnswers.map((entry) => ({
      itemId: entry.itemId,
      answer: entry.answer,
    })),
    [{ itemId: helperOneId, answer: "approve" }],
  );
  assert.match(groupHtml, new RegExp(`value="approve" selected`));

  // Unanswered lookup remains unanswered in summary.
  const summary = page.summarize();
  assert.equal(summary.applied, false);
  assert.equal(summary.persisted, false);
  assert.equal(summary.totalQuestions, 3);
  assert.equal(summary.answeredCount, 1);
  assert.equal(summary.unansweredCount, 2);
  const lookupEntry = summary.proposedAnswers.find(
    (entry) => entry.itemId === lookupId,
  );
  assert.equal(lookupEntry?.proposedAnswer, null);
});

test("rendered group form submits answer controls with inspect and summary actions", () => {
  const page = createBeltReviewQuestionPage({
    belt: mixedBelt,
    requestId: "req-rendered-form",
    readFacts: mixedFacts,
  });
  const helperId = beltReviewIdentityKey(
    skillId("github.com/example/one", "skills/helper"),
  );
  const field = answerFieldName(helperId);
  const html = page.renderHtml();
  const form = html
    .match(/<form[\s\S]*?<\/form>/g)
    ?.find((candidate) => candidate.includes(`name="${field}"`));
  assert.ok(form, "answer select is inside a rendered form");
  assert.match(form, /name="page-action" value="summarize-questions"/);
  assert.match(form, /name="page-action" value="inspect-provider:/);
  assert.match(form, /Summarize proposed answers/);
  assert.doesNotMatch(form, /Approve these/);

  const group = page.state().groups[0];
  assert.ok(group);
  page.handle({
    request: ["req-rendered-form"],
    action: [BELT_REVIEW_SUMMARIZE_ACTION],
    "page-action": [`${BELT_REVIEW_INSPECT_PROVIDER_ACTION}:${group.targetId}`],
    ...postedItemFields(page),
    [field]: ["approve"],
  });
  assert.equal(page.state().mode, "evidence");
  assert.equal(page.state().draftAnswers[0]?.answer, "approve");

  page.handle({
    request: ["req-rendered-form"],
    action: [BELT_REVIEW_RETURN_ACTION],
    group: [group.targetId],
  });
  page.handle({
    request: ["req-rendered-form"],
    action: [BELT_REVIEW_SUMMARIZE_ACTION],
    "page-action": [BELT_REVIEW_SUMMARIZE_ACTION],
    ...postedItemFields(page),
    [field]: ["approve"],
  });
  assert.equal(page.state().mode, "summary");
  assert.equal(page.state().lastSummary?.answeredCount, 1);
  assert.equal(
    page
      .state()
      .lastSummary?.proposedAnswers.find((entry) => entry.itemId === helperId)
      ?.proposedAnswer,
    "approve",
  );
});

test("submitting Not answered removes a saved draft from the summary", () => {
  const page = createBeltReviewQuestionPage({
    belt: mixedBelt,
    requestId: "req-clear-draft",
    readFacts: mixedFacts,
  });
  const helperId = beltReviewIdentityKey(
    skillId("github.com/example/one", "skills/helper"),
  );
  const field = answerFieldName(helperId);
  page.handle({
    request: ["req-clear-draft"],
    action: [BELT_REVIEW_SAVE_ANSWERS_ACTION],
    ...postedItemFields(page),
    [field]: ["approve"],
  });
  assert.equal(page.state().draftAnswers.length, 1);

  page.handle({
    request: ["req-clear-draft"],
    action: [BELT_REVIEW_SUMMARIZE_ACTION],
    "page-action": [BELT_REVIEW_SUMMARIZE_ACTION],
    ...postedItemFields(page),
    [field]: [""],
  });
  assert.equal(page.state().draftAnswers.length, 0);
  assert.equal(page.state().lastSummary?.answeredCount, 0);
  assert.equal(
    page
      .state()
      .lastSummary?.proposedAnswers.find((entry) => entry.itemId === helperId)
      ?.proposedAnswer,
    null,
  );
});

test("stale item versions cannot bind an answer to an updated item", () => {
  const currentBelt = {
    format_version: 1,
    name: "stale-version-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "helper",
        repo: "github.com/example/one",
        path: "skills/helper",
        commit: commitA,
      },
    ],
  };
  let currentFacts = [
    makeFact(skillId("github.com/example/one", "skills/helper"), commitA),
  ];
  const page = createBeltReviewQuestionPage({
    belt: currentBelt,
    requestId: "req-stale-version",
    readFacts: () => currentFacts,
  });
  const helperId = beltReviewIdentityKey(
    skillId("github.com/example/one", "skills/helper"),
  );
  const field = answerFieldName(helperId);
  const staleItems = postedItemFields(page);

  currentBelt.items[0].commit = commitB;
  currentFacts = [
    makeFact(skillId("github.com/example/one", "skills/helper"), commitB),
  ];
  page.handle({
    request: ["req-stale-version"],
    action: [BELT_REVIEW_SUMMARIZE_ACTION],
  });
  assert.equal(page.state().request.items[0]?.version, commitB);

  page.handle({
    request: ["req-stale-version"],
    action: [BELT_REVIEW_SUMMARIZE_ACTION],
    "page-action": [BELT_REVIEW_SUMMARIZE_ACTION],
    ...staleItems,
    [field]: ["approve"],
  });
  assert.equal(page.state().draftAnswers.length, 0);
  assert.equal(page.state().lastSummary?.answeredCount, 0);
  assert.equal(page.state().lastSummary?.changedRows[0]?.reasons[0], "version");
  assert.match(page.state().notice ?? "", /list changed.*updated list/i);
});

test("invalid submitted answers do not partially clear saved drafts", () => {
  const page = createBeltReviewQuestionPage({
    belt: mixedBelt,
    requestId: "req-atomic-clear",
    readFacts: mixedFacts,
  });
  const helperId = beltReviewIdentityKey(
    skillId("github.com/example/one", "skills/helper"),
  );
  const lookupId = beltReviewIdentityKey(toolId("server-one", "lookup"));
  const helperField = answerFieldName(helperId);
  const lookupField = answerFieldName(lookupId);
  page.handle({
    request: ["req-atomic-clear"],
    action: [BELT_REVIEW_SAVE_ANSWERS_ACTION],
    ...postedItemFields(page),
    [helperField]: ["approve"],
    [lookupField]: ["defer"],
  });

  page.handle({
    request: ["req-atomic-clear"],
    action: [BELT_REVIEW_SAVE_ANSWERS_ACTION],
    ...postedItemFields(page),
    [helperField]: [""],
    [lookupField]: ["invalid"],
  });
  assert.deepEqual(
    page.state().draftAnswers.map(({ itemId, answer }) => ({ itemId, answer })),
    [
      { itemId: helperId, answer: "approve" },
      { itemId: lookupId, answer: "defer" },
    ].sort((left, right) => left.itemId.localeCompare(right.itemId)),
  );
  assert.match(page.state().notice ?? "", /must be approve, defer, or refuse/);
});

test("updated flags during inspection drop only the changed item's answer and show why it needs review", () => {
  let facts = mixedFacts();
  const page = createBeltReviewQuestionPage({
    belt: mixedBelt,
    requestId: "req-flag-update",
    readFacts: () => facts,
  });

  const helperOneId = beltReviewIdentityKey(
    skillId("github.com/example/one", "skills/helper"),
  );
  const lookupId = beltReviewIdentityKey(toolId("server-one", "lookup"));
  const alphaGroup = page.state().groups.find((g) => g.provider === "Alpha");
  assert.ok(alphaGroup);

  // Save draft answers for both helperOne and lookup, then inspect Alpha.
  page.handle({
    request: ["req-flag-update"],
    action: [BELT_REVIEW_INSPECT_PROVIDER_ACTION],
    group: [alphaGroup.targetId],
    ...postedItemFields(page),
    [answerFieldName(helperOneId)]: ["approve"],
    [answerFieldName(lookupId)]: ["defer"],
  });

  // Update flags on helperOne during inspection; keep lookup identical.
  facts = facts.map((entry) =>
    beltReviewIdentityKey(entry.identity) === helperOneId
      ? { ...entry, flags: ["network", "shell-exec"] }
      : entry,
  );

  const returnedHtml = renderNodes(
    page.handle({
      request: ["req-flag-update"],
      action: [BELT_REVIEW_RETURN_ACTION],
      group: [alphaGroup.targetId],
    }).body,
  );

  assert.match(returnedHtml, /Rows needing review \(1\)/);
  assert.match(returnedHtml, /needs review \(flag\)/);
  assert.match(returnedHtml, /Dropped unsent answer: approve/);
  assert.match(returnedHtml, /shell-exec/);

  const state = page.state();
  assert.deepEqual(state.lastDiff?.keptDraftIds, [lookupId]);
  assert.deepEqual(
    state.draftAnswers.map((entry) => ({
      itemId: entry.itemId,
      answer: entry.answer,
    })),
    [{ itemId: lookupId, answer: "defer" }],
  );
});

test("rereading facts before summarizing reports provider/version/flag changes and drops settled questions", () => {
  const versionBelt = {
    format_version: 1,
    name: "reread-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "alpha-skill",
        repo: "github.com/example/a",
        path: "skills/a",
        commit: commitA,
      },
      {
        kind: "tool",
        server: "srv",
        package: "npm:@example/srv@1.0.0",
        tools: [
          { name: "tool-provider-change", fingerprint: fp1 },
          { name: "tool-now-settled", fingerprint: fp2 },
          { name: "tool-unchanged", fingerprint: fp3 },
        ],
      },
    ],
  };

  let currentBelt = versionBelt;
  let facts = [
    makeFact(skillId("github.com/example/a", "skills/a"), commitA, {
      provider: "Alpha",
      flags: ["initial"],
    }),
    makeFact(toolId("srv", "tool-provider-change"), fp1, {
      provider: "Alpha",
    }),
    makeFact(toolId("srv", "tool-now-settled"), fp2, {
      provider: "Beta",
    }),
    makeFact(toolId("srv", "tool-unchanged"), fp3, {
      provider: "Beta",
    }),
  ];

  const page = createBeltReviewQuestionPage({
    belt: currentBelt,
    requestId: "req-reread",
    readFacts: () => facts,
  });

  const skillKey = beltReviewIdentityKey(
    skillId("github.com/example/a", "skills/a"),
  );
  const providerChangeKey = beltReviewIdentityKey(
    toolId("srv", "tool-provider-change"),
  );
  const settledKey = beltReviewIdentityKey(toolId("srv", "tool-now-settled"));
  const unchangedKey = beltReviewIdentityKey(toolId("srv", "tool-unchanged"));

  // Save draft answers for all four questions.
  page.handle({
    request: ["req-reread"],
    action: [BELT_REVIEW_SAVE_ANSWERS_ACTION],
    ...postedItemFields(page),
    [answerFieldName(skillKey)]: ["approve"],
    [answerFieldName(providerChangeKey)]: ["defer"],
    [answerFieldName(settledKey)]: ["refuse"],
    [answerFieldName(unchangedKey)]: ["approve"],
  });

  // Update facts before summarizing:
  // - skill gets a flag change (and mutate belt item commit to test version change check too)
  // - tool-provider-change moves from Alpha to Gamma
  // - tool-now-settled becomes allowed
  // - tool-unchanged stays identical
  currentBelt.items[0].commit = commitB;
  facts = [
    makeFact(skillId("github.com/example/a", "skills/a"), commitB, {
      provider: "Alpha",
      flags: ["initial", "new-flag"],
    }),
    makeFact(toolId("srv", "tool-provider-change"), fp1, {
      provider: "Gamma",
    }),
    makeFact(toolId("srv", "tool-now-settled"), fp2, {
      provider: "Beta",
      decision: decision("allowed", "Settled in policy"),
    }),
    makeFact(toolId("srv", "tool-unchanged"), fp3, {
      provider: "Beta",
    }),
  ];

  const summaryView = page.handle({
    request: ["req-reread"],
    action: [BELT_REVIEW_SUMMARIZE_ACTION],
  });
  const summary = page.state().lastSummary;
  assert.ok(summary);
  assert.equal(summary.applied, false);
  assert.equal(summary.persisted, false);
  assert.equal(summary.totalQuestions, 3);
  assert.equal(summary.answeredCount, 1);
  assert.equal(summary.unansweredCount, 2);

  const skillChange = summary.changedRows.find(
    (row) => row.itemId === skillKey,
  );
  assert.ok(skillChange);
  assert.deepEqual(skillChange.reasons, ["version", "flag"]);
  assert.equal(skillChange.droppedDraftAnswer, "approve");

  const providerChange = summary.changedRows.find(
    (row) => row.itemId === providerChangeKey,
  );
  assert.ok(providerChange);
  assert.deepEqual(providerChange.reasons, ["provider"]);
  assert.equal(providerChange.droppedDraftAnswer, "defer");

  assert.equal(summary.settledRows.length, 1);
  assert.equal(summary.settledRows[0].itemId, settledKey);
  assert.equal(summary.settledRows[0].droppedDraftAnswer, "refuse");
  assert.deepEqual(summary.keptDraftIds, [unchangedKey]);

  const html = renderNodes(summaryView.body);
  assert.match(html, /No decisions are applied or persisted/);
  assert.match(html, /Questions dropped because already settled \(1\)/);
  assert.match(html, /Rows needing review \(2\)/);
  assert.doesNotMatch(
    html,
    /tool-now-settled — approve|tool-now-settled — defer/,
  );
});

test("empty question set renders cleanly and returns an empty proposed summary", () => {
  const emptyBelt = {
    format_version: 1,
    name: "empty-belt",
    version: "1.0.0",
    items: [],
  };

  const page = createBeltReviewQuestionPage({
    belt: emptyBelt,
    requestId: "req-empty",
    readFacts: () => [],
  });

  const html = page.renderHtml();
  assert.match(html, /No open approval questions remain/);
  assert.doesNotMatch(html, /approve-belt/);

  const summary = page.summarize();
  assert.equal(summary.applied, false);
  assert.equal(summary.persisted, false);
  assert.equal(summary.totalQuestions, 0);
  assert.equal(summary.answeredCount, 0);
  assert.equal(summary.unansweredCount, 0);
  assert.deepEqual(summary.proposedAnswers, []);
});

test("refused requests and invalid actions produce no side effects and incomplete facts fail closed", () => {
  const page = createBeltReviewQuestionPage({
    belt: mixedBelt,
    requestId: "req-guard",
    readFacts: mixedFacts,
  });
  const helperOneId = beltReviewIdentityKey(
    skillId("github.com/example/one", "skills/helper"),
  );
  const alphaGroup = page.state().groups.find((g) => g.provider === "Alpha");
  assert.ok(alphaGroup);

  // Mismatched requestId is refused with no state change.
  page.handle({
    request: ["wrong-request"],
    action: [BELT_REVIEW_INSPECT_PROVIDER_ACTION],
    group: [alphaGroup.targetId],
    ...postedItemFields(page),
    [answerFieldName(helperOneId)]: ["approve"],
  });
  assert.equal(page.state().mode, "group");
  assert.equal(page.state().draftAnswers.length, 0);
  assert.match(page.state().notice ?? "", /did not match/);

  // Unknown provider group is refused with no draft mutation.
  page.handle({
    request: ["req-guard"],
    action: [BELT_REVIEW_INSPECT_PROVIDER_ACTION],
    group: ["provider-group-nonexistent"],
    ...postedItemFields(page),
    [answerFieldName(helperOneId)]: ["approve"],
  });
  assert.equal(page.state().mode, "group");
  assert.equal(page.state().draftAnswers.length, 0);
  assert.match(page.state().notice ?? "", /Unknown provider group/);

  // Invalid proposed answer value is refused with no draft mutation.
  page.handle({
    request: ["req-guard"],
    action: [BELT_REVIEW_SAVE_ANSWERS_ACTION],
    ...postedItemFields(page),
    [answerFieldName(helperOneId)]: ["auto-allow-forever"],
  });
  assert.equal(page.state().draftAnswers.length, 0);
  assert.match(page.state().notice ?? "", /approve, defer, or refuse/);

  // Unknown action is refused with no side effects.
  page.handle({
    request: ["req-guard"],
    action: ["unknown-action"],
  });
  assert.equal(page.state().mode, "group");
  assert.equal(page.state().draftAnswers.length, 0);
  assert.match(page.state().notice ?? "", /Unsupported action/);

  // Incomplete facts fail closed: all rows become unverified and approve-belt is absent.
  const incompletePage = createBeltReviewQuestionPage({
    belt: mixedBelt,
    requestId: "req-incomplete",
    readFacts: () => mixedFacts().slice(0, 2),
  });
  const incompleteHtml = incompletePage.renderHtml();
  assert.match(incompleteHtml, /Blocked items: 5/);
  assert.doesNotMatch(incompleteHtml, /approve-belt/);
  assert.equal(incompletePage.state().groups.length, 0);
});
