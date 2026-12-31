import test from "node:test";
import assert from "node:assert/strict";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import {
  createUpdateNoticeFromEvidence,
  deriveChangedItemFromEvidence,
} from "../packages/core/src/version-notice-evidence.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const ALPHA_ID = "skill:example-org/alpha-skills:skills/folder-a";
const BETA_ID = "skill:example-org/beta-skills:skills/folder-b";
const GAMMA_ID = "skill:example-org/gamma-skills:skills/folder-c";

const ALPHA_REPO = "github.com/example-org/alpha-skills";
const BETA_REPO = "github.com/example-org/beta-skills";
const GAMMA_REPO = "github.com/example-org/gamma-skills";

const ALPHA_COMMIT_0 = "1".repeat(40);
const ALPHA_COMMIT_1 = "2".repeat(40);
const ALPHA_COMMIT_2 = "3".repeat(40);

const BETA_COMMIT_0 = "a".repeat(40);
const BETA_COMMIT_1 = "b".repeat(40);
const BETA_COMMIT_2 = "c".repeat(40);

const GAMMA_COMMIT_0 = "7".repeat(40);
const GAMMA_COMMIT_1 = "8".repeat(40);

function compareUrl(repository, previousCommit, currentCommit) {
  const path = repository.startsWith("github.com/")
    ? repository.slice("github.com/".length)
    : repository;
  return `https://github.com/${path}/compare/${previousCommit}...${currentCommit}`;
}

function makeSkillItem({ itemId, name, repository, currentCommit }) {
  return {
    kind: "skill",
    itemId,
    name,
    repository,
    currentCommit,
  };
}

function makeSkillFacts({
  itemId,
  currentCommit,
  approvedCommit,
  setting = "one-time-plus-updates",
  scope = "skill",
  scopeId = itemId,
  isNewItem = false,
  scan = "passed",
  observedVersions,
}) {
  const evidence = {
    valid: true,
    scope,
    scopeId,
    setting,
    operations: ["download", "load"],
    ...(setting === "never-ask"
      ? { observedVersions }
      : { itemId, approvedVersion: approvedCommit }),
  };

  return {
    operation: "load",
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion: currentCommit,
    isNewItem,
    scan,
    evidence,
  };
}

function extractRows(html) {
  return [...html.matchAll(/<li>([\s\S]*?)<\/li>/g)].map((match) => match[1]);
}

function extractCodes(rowHtml) {
  return [...rowHtml.matchAll(/<code>([^<]+)<\/code>/g)].map(
    (match) => match[1],
  );
}

function extractLinks(rowHtml) {
  return [...rowHtml.matchAll(/<a href="([^"]+)" aria-label="([^"]+)"/g)].map(
    (match) => ({ href: match[1], ariaLabel: match[2] }),
  );
}

function repoPath(repository) {
  return repository.startsWith("github.com/")
    ? repository.slice("github.com/".length)
    : repository;
}

function assertRowMatchesResult(rowHtml, expected, forbidden = []) {
  const { name, repository, previousCommit, currentCommit } = expected;
  const path = repoPath(repository);
  const url = compareUrl(repository, previousCommit, currentCommit);

  assert.ok(
    rowHtml.includes(`<h3>skill: ${name}</h3>`),
    `Expected heading for ${name} in row: ${rowHtml}`,
  );
  assert.deepEqual(extractCodes(rowHtml), [previousCommit, currentCommit]);
  assert.deepEqual(extractLinks(rowHtml), [
    {
      href: url,
      ariaLabel: `Compare versions for skill ${name} in ${path} from ${previousCommit} to ${currentCommit}`,
    },
  ]);

  for (const token of forbidden) {
    assert.ok(
      !rowHtml.includes(token),
      `Did not expect ${token} in row for ${name}: ${rowHtml}`,
    );
  }
}

test("updated skill renaming keeps its own comparison link while a different folder reusing the old name does not inherit it", () => {
  const continuingItem = makeSkillItem({
    itemId: ALPHA_ID,
    name: "writer",
    repository: ALPHA_REPO,
    currentCommit: ALPHA_COMMIT_1,
  });
  const continuingFacts = makeSkillFacts({
    itemId: ALPHA_ID,
    currentCommit: ALPHA_COMMIT_1,
    approvedCommit: ALPHA_COMMIT_0,
    setting: "one-time-plus-updates",
    scope: "skill",
    scopeId: ALPHA_ID,
  });

  // A different folder now uses the continuing item's previous display name "helper".
  const siblingItem = makeSkillItem({
    itemId: BETA_ID,
    name: "helper",
    repository: BETA_REPO,
    currentCommit: BETA_COMMIT_0,
  });
  const siblingNewFacts = makeSkillFacts({
    itemId: BETA_ID,
    currentCommit: BETA_COMMIT_0,
    approvedCommit: BETA_COMMIT_0,
    setting: "one-time-plus-updates",
    scope: "skill",
    scopeId: BETA_ID,
    isNewItem: true,
  });

  // Under a never-ask belt grant with only the continuing item in observedVersions,
  // the sibling still cannot inherit alpha's history by reusing "helper".
  const beltEvidence = [{ itemId: ALPHA_ID, version: ALPHA_COMMIT_0 }];
  const siblingBeltFacts = makeSkillFacts({
    itemId: BETA_ID,
    currentCommit: BETA_COMMIT_0,
    setting: "never-ask",
    scope: "belt",
    scopeId: "belt:rename-check",
    isNewItem: false,
    observedVersions: beltEvidence,
  });

  const beforeContinuingFacts = structuredClone(continuingFacts);
  const beforeContinuingItem = structuredClone(continuingItem);
  const beforeSiblingBeltFacts = structuredClone(siblingBeltFacts);
  const beforeSiblingItem = structuredClone(siblingItem);

  const continuingResult = createUpdateNoticeFromEvidence(
    continuingFacts,
    continuingItem,
  );
  const expectedContinuingDecision = decideApproval(continuingFacts);
  assert.deepEqual(continuingResult.decision, expectedContinuingDecision);
  assert.equal(continuingResult.decision.outcome, "soft-warning");
  assert.equal(continuingResult.versionSource, "exact-item");
  assert.equal(continuingResult.itemId, ALPHA_ID);
  assert.equal(continuingResult.name, "writer");
  assert.equal(continuingResult.repository, ALPHA_REPO);
  assert.equal(continuingResult.previousVersion, ALPHA_COMMIT_0);
  assert.equal(continuingResult.currentVersion, ALPHA_COMMIT_1);
  assert.equal(
    continuingResult.notice.changesUrl,
    compareUrl(ALPHA_REPO, ALPHA_COMMIT_0, ALPHA_COMMIT_1),
  );
  assert.deepEqual(
    continuingResult.notice,
    createUpdateNotice(
      expectedContinuingDecision,
      deriveChangedItemFromEvidence(continuingFacts, continuingItem),
    ),
  );
  assert.equal(Object.isFrozen(continuingResult), true);
  assert.equal(Object.isFrozen(continuingResult.notice), true);

  // New sibling has no update warning and never inherits alpha's link.
  const siblingNewResult = createUpdateNoticeFromEvidence(
    siblingNewFacts,
    siblingItem,
  );
  assert.equal(siblingNewResult.decision.outcome, "allowed");
  assert.equal(siblingNewResult.changedItem, null);
  assert.equal(siblingNewResult.notice, null);
  assert.equal(siblingNewResult.previousVersion, null);
  assert.equal(
    deriveChangedItemFromEvidence(siblingNewFacts, siblingItem),
    null,
  );

  // Existing sibling without its own observed version is unverified and gets no notice.
  const siblingBeltResult = createUpdateNoticeFromEvidence(
    siblingBeltFacts,
    siblingItem,
  );
  assert.equal(siblingBeltResult.decision.outcome, "unverified");
  assert.equal(siblingBeltResult.changedItem, null);
  assert.equal(siblingBeltResult.notice, null);
  assert.equal(siblingBeltResult.previousVersion, null);
  assert.equal(
    deriveChangedItemFromEvidence(siblingBeltFacts, siblingItem),
    null,
  );

  // Rendered picker section contains only the continuing identity's warning and link.
  const notices = [continuingResult.notice, siblingBeltResult.notice].filter(
    (notice) => notice !== null,
  );
  const html = renderNodes([updateNoticesSection(notices)]);
  const rows = extractRows(html);
  assert.equal(rows.length, 1);
  assertRowMatchesResult(
    rows[0],
    {
      name: "writer",
      repository: ALPHA_REPO,
      previousCommit: ALPHA_COMMIT_0,
      currentCommit: ALPHA_COMMIT_1,
    },
    ["helper", "beta-skills", BETA_COMMIT_0],
  );

  // No mutation of caller inputs.
  assert.deepEqual(continuingFacts, beforeContinuingFacts);
  assert.deepEqual(continuingItem, beforeContinuingItem);
  assert.deepEqual(siblingBeltFacts, beforeSiblingBeltFacts);
  assert.deepEqual(siblingItem, beforeSiblingItem);
});

test("exchanging display names twice keeps both skill histories and comparison links independent", () => {
  const scopeId = "belt:swap-history";

  // Swap 1: alpha moves helper -> writer (0 -> 1); beta moves writer -> helper (0 -> 1).
  const swap1Observed = [
    { itemId: ALPHA_ID, version: ALPHA_COMMIT_0 },
    { itemId: BETA_ID, version: BETA_COMMIT_0 },
  ];
  const alphaSwap1 = createUpdateNoticeFromEvidence(
    makeSkillFacts({
      itemId: ALPHA_ID,
      currentCommit: ALPHA_COMMIT_1,
      setting: "never-ask",
      scope: "belt",
      scopeId,
      observedVersions: swap1Observed,
    }),
    makeSkillItem({
      itemId: ALPHA_ID,
      name: "writer",
      repository: ALPHA_REPO,
      currentCommit: ALPHA_COMMIT_1,
    }),
  );
  const betaSwap1 = createUpdateNoticeFromEvidence(
    makeSkillFacts({
      itemId: BETA_ID,
      currentCommit: BETA_COMMIT_1,
      setting: "never-ask",
      scope: "belt",
      scopeId,
      observedVersions: swap1Observed,
    }),
    makeSkillItem({
      itemId: BETA_ID,
      name: "helper",
      repository: BETA_REPO,
      currentCommit: BETA_COMMIT_1,
    }),
  );

  assert.equal(alphaSwap1.decision.outcome, "soft-warning");
  assert.equal(betaSwap1.decision.outcome, "soft-warning");
  assert.equal(alphaSwap1.versionSource, "observed-scope");
  assert.equal(betaSwap1.versionSource, "observed-scope");
  assert.equal(alphaSwap1.name, "writer");
  assert.equal(betaSwap1.name, "helper");
  assert.equal(
    alphaSwap1.notice.changesUrl,
    compareUrl(ALPHA_REPO, ALPHA_COMMIT_0, ALPHA_COMMIT_1),
  );
  assert.equal(
    betaSwap1.notice.changesUrl,
    compareUrl(BETA_REPO, BETA_COMMIT_0, BETA_COMMIT_1),
  );

  const swap1Rows = extractRows(
    renderNodes([updateNoticesSection([alphaSwap1.notice, betaSwap1.notice])]),
  );
  assert.equal(swap1Rows.length, 2);
  assertRowMatchesResult(
    swap1Rows[0],
    {
      name: "writer",
      repository: ALPHA_REPO,
      previousCommit: ALPHA_COMMIT_0,
      currentCommit: ALPHA_COMMIT_1,
    },
    ["helper", "beta-skills", BETA_COMMIT_0, BETA_COMMIT_1],
  );
  assertRowMatchesResult(
    swap1Rows[1],
    {
      name: "helper",
      repository: BETA_REPO,
      previousCommit: BETA_COMMIT_0,
      currentCommit: BETA_COMMIT_1,
    },
    ["writer", "alpha-skills", ALPHA_COMMIT_0, ALPHA_COMMIT_1],
  );

  // Swap 2: names exchange back while each commit history advances independently.
  const swap2Observed = [
    { itemId: ALPHA_ID, version: ALPHA_COMMIT_1 },
    { itemId: BETA_ID, version: BETA_COMMIT_1 },
  ];
  const alphaSwap2 = createUpdateNoticeFromEvidence(
    makeSkillFacts({
      itemId: ALPHA_ID,
      currentCommit: ALPHA_COMMIT_2,
      setting: "never-ask",
      scope: "belt",
      scopeId,
      observedVersions: swap2Observed,
    }),
    makeSkillItem({
      itemId: ALPHA_ID,
      name: "helper",
      repository: ALPHA_REPO,
      currentCommit: ALPHA_COMMIT_2,
    }),
  );
  const betaSwap2 = createUpdateNoticeFromEvidence(
    makeSkillFacts({
      itemId: BETA_ID,
      currentCommit: BETA_COMMIT_2,
      setting: "never-ask",
      scope: "belt",
      scopeId,
      observedVersions: swap2Observed,
    }),
    makeSkillItem({
      itemId: BETA_ID,
      name: "writer",
      repository: BETA_REPO,
      currentCommit: BETA_COMMIT_2,
    }),
  );

  assert.equal(alphaSwap2.decision.outcome, "soft-warning");
  assert.equal(betaSwap2.decision.outcome, "soft-warning");
  assert.equal(alphaSwap2.name, "helper");
  assert.equal(betaSwap2.name, "writer");
  assert.equal(alphaSwap2.previousVersion, ALPHA_COMMIT_1);
  assert.equal(alphaSwap2.currentVersion, ALPHA_COMMIT_2);
  assert.equal(betaSwap2.previousVersion, BETA_COMMIT_1);
  assert.equal(betaSwap2.currentVersion, BETA_COMMIT_2);
  assert.equal(
    alphaSwap2.notice.changesUrl,
    compareUrl(ALPHA_REPO, ALPHA_COMMIT_1, ALPHA_COMMIT_2),
  );
  assert.equal(
    betaSwap2.notice.changesUrl,
    compareUrl(BETA_REPO, BETA_COMMIT_1, BETA_COMMIT_2),
  );

  const swap2Rows = extractRows(
    renderNodes([updateNoticesSection([alphaSwap2.notice, betaSwap2.notice])]),
  );
  assert.equal(swap2Rows.length, 2);
  assertRowMatchesResult(
    swap2Rows[0],
    {
      name: "helper",
      repository: ALPHA_REPO,
      previousCommit: ALPHA_COMMIT_1,
      currentCommit: ALPHA_COMMIT_2,
    },
    ["writer", "beta-skills", BETA_COMMIT_1, BETA_COMMIT_2, ALPHA_COMMIT_0],
  );
  assertRowMatchesResult(
    swap2Rows[1],
    {
      name: "writer",
      repository: BETA_REPO,
      previousCommit: BETA_COMMIT_1,
      currentCommit: BETA_COMMIT_2,
    },
    ["helper", "alpha-skills", ALPHA_COMMIT_1, ALPHA_COMMIT_2, BETA_COMMIT_0],
  );
});

test("pure rename at an unchanged version emits no warning or comparison link", () => {
  const renamedUnchangedItem = makeSkillItem({
    itemId: ALPHA_ID,
    name: "renamed-helper",
    repository: ALPHA_REPO,
    currentCommit: ALPHA_COMMIT_0,
  });

  // Exact-item one-time-plus-updates grant.
  const exactFacts = makeSkillFacts({
    itemId: ALPHA_ID,
    currentCommit: ALPHA_COMMIT_0,
    approvedCommit: ALPHA_COMMIT_0,
    setting: "one-time-plus-updates",
    scope: "skill",
    scopeId: ALPHA_ID,
  });
  const exactResult = createUpdateNoticeFromEvidence(
    exactFacts,
    renamedUnchangedItem,
  );
  assert.equal(exactResult.decision.outcome, "allowed");
  assert.equal(exactResult.name, "renamed-helper");
  assert.equal(exactResult.previousVersion, null);
  assert.equal(exactResult.currentVersion, ALPHA_COMMIT_0);
  assert.equal(exactResult.versionSource, null);
  assert.equal(exactResult.changedItem, null);
  assert.equal(exactResult.notice, null);
  assert.equal(
    deriveChangedItemFromEvidence(exactFacts, renamedUnchangedItem),
    null,
  );

  // Never-ask belt grant with unchanged observed version.
  const observed = [
    { itemId: ALPHA_ID, version: ALPHA_COMMIT_0 },
    { itemId: BETA_ID, version: BETA_COMMIT_0 },
  ];
  const beltUnchangedFacts = makeSkillFacts({
    itemId: ALPHA_ID,
    currentCommit: ALPHA_COMMIT_0,
    setting: "never-ask",
    scope: "belt",
    scopeId: "belt:pure-rename",
    observedVersions: observed,
  });
  const beltUnchangedResult = createUpdateNoticeFromEvidence(
    beltUnchangedFacts,
    renamedUnchangedItem,
  );
  assert.equal(beltUnchangedResult.decision.outcome, "allowed");
  assert.equal(beltUnchangedResult.changedItem, null);
  assert.equal(beltUnchangedResult.notice, null);
  assert.equal(updateNoticesSection([]), null);

  // Sibling reusing the old name at a changed commit still gets only its own link.
  const betaUpdated = createUpdateNoticeFromEvidence(
    makeSkillFacts({
      itemId: BETA_ID,
      currentCommit: BETA_COMMIT_1,
      setting: "never-ask",
      scope: "belt",
      scopeId: "belt:pure-rename",
      observedVersions: observed,
    }),
    makeSkillItem({
      itemId: BETA_ID,
      name: "helper",
      repository: BETA_REPO,
      currentCommit: BETA_COMMIT_1,
    }),
  );
  assert.equal(betaUpdated.decision.outcome, "soft-warning");
  const rows = extractRows(
    renderNodes([
      updateNoticesSection(
        [beltUnchangedResult.notice, betaUpdated.notice].filter(
          (notice) => notice !== null,
        ),
      ),
    ]),
  );
  assert.equal(rows.length, 1);
  assertRowMatchesResult(
    rows[0],
    {
      name: "helper",
      repository: BETA_REPO,
      previousCommit: BETA_COMMIT_0,
      currentCommit: BETA_COMMIT_1,
    },
    ["renamed-helper", "alpha-skills", ALPHA_COMMIT_0],
  );
});

test("picker rows keep each warning attached to its proper item after reordering", () => {
  const scopeId = "belt:reordered";
  const observed = [
    { itemId: ALPHA_ID, version: ALPHA_COMMIT_0 },
    { itemId: BETA_ID, version: BETA_COMMIT_0 },
    { itemId: GAMMA_ID, version: GAMMA_COMMIT_0 },
  ];

  const entries = [
    {
      id: "alpha",
      name: "writer",
      repository: ALPHA_REPO,
      previousCommit: ALPHA_COMMIT_0,
      currentCommit: ALPHA_COMMIT_1,
    },
    {
      id: "beta",
      name: "helper",
      repository: BETA_REPO,
      previousCommit: BETA_COMMIT_0,
      currentCommit: BETA_COMMIT_1,
    },
    {
      id: "gamma",
      name: "reviewer",
      repository: GAMMA_REPO,
      previousCommit: GAMMA_COMMIT_0,
      currentCommit: GAMMA_COMMIT_1,
    },
  ].map((spec) => {
    const itemId =
      spec.id === "alpha" ? ALPHA_ID : spec.id === "beta" ? BETA_ID : GAMMA_ID;
    const result = createUpdateNoticeFromEvidence(
      makeSkillFacts({
        itemId,
        currentCommit: spec.currentCommit,
        setting: "never-ask",
        scope: "belt",
        scopeId,
        observedVersions: observed,
      }),
      makeSkillItem({
        itemId,
        name: spec.name,
        repository: spec.repository,
        currentCommit: spec.currentCommit,
      }),
    );
    assert.equal(result.decision.outcome, "soft-warning");
    assert.ok(result.notice);
    return { ...spec, result };
  });

  const orderings = [
    [0, 1, 2],
    [2, 1, 0],
    [1, 2, 0],
  ];

  for (const order of orderings) {
    const ordered = order.map((index) => entries[index]);
    const html = renderNodes([
      updateNoticesSection(ordered.map((entry) => entry.result.notice)),
    ]);
    const rows = extractRows(html);
    assert.equal(rows.length, ordered.length);

    for (let i = 0; i < ordered.length; i += 1) {
      const target = ordered[i];
      const forbidden = ordered
        .filter((other) => other.id !== target.id)
        .flatMap((other) => [
          other.name,
          repoPath(other.repository),
          other.previousCommit,
          other.currentCommit,
        ]);
      assertRowMatchesResult(rows[i], target, forbidden);
    }
  }
});
