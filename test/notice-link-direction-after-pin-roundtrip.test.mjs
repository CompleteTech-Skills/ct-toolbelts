import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import {
  analyzeRevertedVersionHistory,
  revertedVersionHistorySection,
} from "../packages/picker/src/notice-reverted-version-history.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

// Synthetic 40-character lowercase commit IDs that all share the same 12-char
// displayed prefix so shortened versions collide across every transition.
const SHARED_PREFIX = "abcdef012345";
const COMMIT_A = `${SHARED_PREFIX}${"0".repeat(28)}`;
const COMMIT_B = `${SHARED_PREFIX}${"1".repeat(28)}`;
const COMMIT_C = `${SHARED_PREFIX}${"2".repeat(28)}`;

const SHARED_NAME = "shared-skill";
const SHARED_FOLDER = "skills/shared-skill";

const PRIMARY_REPO = "github.com/example-org/primary-skills";
const PRIMARY_ITEM_ID = `${PRIMARY_REPO}/${SHARED_FOLDER}`;

const OTHER_REPO = "github.com/other-org/unrelated-skills";
const OTHER_ITEM_ID = `${OTHER_REPO}/${SHARED_FOLDER}`;

function compareUrl(repository, previousCommit, currentCommit) {
  return `https://${repository}/compare/${previousCommit}...${currentCommit}`;
}

function makeSkillItem(repository, itemId, currentCommit) {
  return Object.freeze({
    kind: "skill",
    itemId,
    name: SHARED_NAME,
    repository,
    currentCommit,
  });
}

function makeChangedSkill(repository, previousCommit, currentCommit) {
  return Object.freeze({
    kind: "skill",
    name: SHARED_NAME,
    repository,
    previousCommit,
    currentCommit,
  });
}

function makeFacts({
  itemId,
  approvedVersion,
  currentVersion,
  setting = "one-time-plus-updates",
  scope = setting === "one-time" ? "skill" : "belt",
  scopeId = setting === "one-time" ? itemId : `belt:${SHARED_NAME}`,
}) {
  return Object.freeze({
    operation: "load",
    scope,
    scopeId,
    setting,
    itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence: Object.freeze({
      valid: true,
      scope,
      scopeId,
      setting,
      operations: Object.freeze(["load"]),
      itemId,
      approvedVersion,
    }),
  });
}

function parseCompareLink(linkString) {
  const url = new URL(linkString);
  assert.equal(url.protocol, "https:");
  assert.equal(url.hostname, "github.com");
  assert.equal(url.username, "");
  assert.equal(url.password, "");
  assert.equal(url.port, "");
  assert.equal(url.search, "");
  assert.equal(url.hash, "");
  const match = url.pathname.match(
    /^\/([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)\/compare\/([0-9a-f]{40})\.\.\.([0-9a-f]{40})$/,
  );
  assert.ok(match, `unexpected compare URL path: ${url.pathname}`);
  const [, owner, repo, previous, current] = match;
  return {
    repository: `github.com/${owner}/${repo}`,
    previous,
    current,
  };
}

function extractRenderedRows(html) {
  const headings = [...html.matchAll(/<h3>[\s\S]*?<\/h3>/g)];
  return headings.map((heading, index) => {
    const nextRow = headings[index + 1]
      ? html.lastIndexOf("<li>", headings[index + 1].index)
      : html.indexOf("</ul></section>", heading.index);
    const content = html.slice(
      heading.index,
      nextRow < 0 ? undefined : nextRow,
    );
    const versionParagraph =
      content.match(/<p>Previous version:[\s\S]*?<\/p>/)?.[0] ?? "";
    const versions = [
      ...versionParagraph.matchAll(/<code>([^<]+)<\/code>/g),
    ].map((match) => match[1]);
    const href = content.match(/<a [^>]*href="([^"]+)"/)?.[1] ?? null;
    const ariaLabel =
      content.match(/<a [^>]*aria-label="([^"]+)"/)?.[1] ?? null;
    return { content, versions, href, ariaLabel };
  });
}

function paginate(items, pageSize) {
  const pages = [];
  for (let offset = 0; offset < items.length; offset += pageSize) {
    pages.push(items.slice(offset, offset + pageSize));
  }
  return pages;
}

function buildReviewStep(spec) {
  const facts = makeFacts({
    itemId: spec.itemId,
    approvedVersion: spec.previousCommit,
    currentVersion: spec.currentCommit,
    setting: spec.setting ?? "one-time-plus-updates",
  });
  const item = makeSkillItem(spec.repository, spec.itemId, spec.currentCommit);
  const directDecision = decideApproval(facts);
  const directNotice = createUpdateNotice(
    directDecision,
    makeChangedSkill(spec.repository, spec.previousCommit, spec.currentCommit),
  );
  const evidenceReview = createUpdateNoticeFromEvidence(facts, item);
  return { spec, facts, directDecision, directNotice, evidenceReview };
}

test("roundtrip updates sharing a displayed prefix keep full IDs, link direction, and repository across pagination", () => {
  const interleavedSpecs = [
    {
      repository: PRIMARY_REPO,
      itemId: PRIMARY_ITEM_ID,
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_B,
    },
    {
      repository: OTHER_REPO,
      itemId: OTHER_ITEM_ID,
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_C,
    },
    {
      repository: PRIMARY_REPO,
      itemId: PRIMARY_ITEM_ID,
      previousCommit: COMMIT_B,
      currentCommit: COMMIT_C,
    },
    {
      repository: OTHER_REPO,
      itemId: OTHER_ITEM_ID,
      previousCommit: COMMIT_C,
      currentCommit: COMMIT_B,
    },
    {
      repository: PRIMARY_REPO,
      itemId: PRIMARY_ITEM_ID,
      previousCommit: COMMIT_C,
      currentCommit: COMMIT_A,
    },
    {
      repository: OTHER_REPO,
      itemId: OTHER_ITEM_ID,
      previousCommit: COMMIT_B,
      currentCommit: COMMIT_A,
    },
  ];

  // Confirm all three synthetic commits share the exact 12-char display prefix.
  assert.equal(COMMIT_A.slice(0, 12), SHARED_PREFIX);
  assert.equal(COMMIT_B.slice(0, 12), SHARED_PREFIX);
  assert.equal(COMMIT_C.slice(0, 12), SHARED_PREFIX);

  const steps = interleavedSpecs.map(buildReviewStep);

  for (const { spec, directDecision, directNotice, evidenceReview } of steps) {
    assert.equal(directDecision.outcome, "soft-warning");
    assert.equal(directDecision.requiresHumanApproval, false);
    assert.deepEqual(evidenceReview.decision, directDecision);
    assert.equal(evidenceReview.itemId, spec.itemId);
    assert.equal(evidenceReview.name, SHARED_NAME);
    assert.equal(evidenceReview.repository, spec.repository);
    assert.equal(evidenceReview.previousVersion, spec.previousCommit);
    assert.equal(evidenceReview.currentVersion, spec.currentCommit);
    assert.equal(evidenceReview.versionSource, "exact-item");

    const expectedUrl = compareUrl(
      spec.repository,
      spec.previousCommit,
      spec.currentCommit,
    );
    assert.deepEqual(directNotice, evidenceReview.notice);
    assert.equal(directNotice.previousVersion, spec.previousCommit);
    assert.equal(directNotice.currentVersion, spec.currentCommit);
    assert.equal(directNotice.changesUrl, expectedUrl);

    // Because the 12-character displayed prefixes collide, notice.text must
    // use the full 40-character previous and current commit identifiers.
    assert.ok(
      directNotice.text.includes(
        `${SHARED_NAME} changed from ${spec.previousCommit} to ${spec.currentCommit}. Changes: ${expectedUrl}`,
      ),
      `expected full commit IDs in notice text: ${directNotice.text}`,
    );

    const parsed = parseCompareLink(directNotice.changesUrl);
    assert.deepEqual(parsed, {
      repository: spec.repository,
      previous: spec.previousCommit,
      current: spec.currentCommit,
    });
  }

  // Verify pagination at multiple page sizes preserves row pairing, full IDs,
  // comparison direction, and repository identity without cross-talk.
  for (const pageSize of [1, 2, 3, 4, 6]) {
    const pages = paginate(steps, pageSize);
    const seen = [];
    for (const page of pages) {
      const section = updateNoticesSection(page.map((s) => s.directNotice));
      assert.ok(section !== null);
      const html = renderNodes([section]);
      const rows = extractRenderedRows(html);
      assert.equal(rows.length, page.length);

      for (let i = 0; i < page.length; i += 1) {
        const { spec } = page[i];
        const row = rows[i];
        const expectedUrl = compareUrl(
          spec.repository,
          spec.previousCommit,
          spec.currentCommit,
        );
        const expectedShortRepo = spec.repository.slice("github.com/".length);

        assert.deepEqual(row.versions, [
          spec.previousCommit,
          spec.currentCommit,
        ]);
        assert.equal(row.href, expectedUrl);
        assert.equal(
          row.ariaLabel,
          `Compare versions for skill ${SHARED_NAME} in ${expectedShortRepo} from ${spec.previousCommit} to ${spec.currentCommit}`,
        );

        const parsed = parseCompareLink(row.href);
        assert.deepEqual(parsed, {
          repository: spec.repository,
          previous: spec.previousCommit,
          current: spec.currentCommit,
        });
        seen.push(parsed);
      }
    }

    assert.deepEqual(
      seen,
      interleavedSpecs.map((spec) => ({
        repository: spec.repository,
        previous: spec.previousCommit,
        current: spec.currentCommit,
      })),
    );
  }
});

test("reverted history analysis separates interleaved repositories sharing short name and commit prefix", () => {
  const specs = [
    {
      repository: PRIMARY_REPO,
      itemId: PRIMARY_ITEM_ID,
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_B,
    },
    {
      repository: OTHER_REPO,
      itemId: OTHER_ITEM_ID,
      previousCommit: COMMIT_A,
      currentCommit: COMMIT_C,
    },
    {
      repository: PRIMARY_REPO,
      itemId: PRIMARY_ITEM_ID,
      previousCommit: COMMIT_B,
      currentCommit: COMMIT_C,
    },
    {
      repository: OTHER_REPO,
      itemId: OTHER_ITEM_ID,
      previousCommit: COMMIT_C,
      currentCommit: COMMIT_B,
    },
    {
      repository: PRIMARY_REPO,
      itemId: PRIMARY_ITEM_ID,
      previousCommit: COMMIT_C,
      currentCommit: COMMIT_A,
    },
    {
      repository: OTHER_REPO,
      itemId: OTHER_ITEM_ID,
      previousCommit: COMMIT_B,
      currentCommit: COMMIT_A,
    },
  ];

  const observations = specs.map((spec) => {
    const { directNotice } = buildReviewStep(spec);
    return {
      notice: directNotice,
      repository: spec.repository,
      folder: SHARED_FOLDER,
    };
  });

  const history = analyzeRevertedVersionHistory(observations);
  assert.equal(history.entries.length, 6);
  assert.equal(history.returnedCount, 2);
  assert.equal(history.gapCount, 0);
  assert.equal(history.repeatedEdgeCount, 0);

  const expectedStatuses = [
    "initial",
    "initial",
    "new-version",
    "new-version",
    "returned-to-earlier-version",
    "returned-to-earlier-version",
  ];
  for (let i = 0; i < specs.length; i += 1) {
    const entry = history.entries[i];
    const spec = specs[i];
    assert.equal(entry.status, expectedStatuses[i]);
    assert.equal(entry.repository, spec.repository);
    assert.equal(entry.previousVersion, spec.previousCommit);
    assert.equal(entry.currentVersion, spec.currentCommit);
    assert.equal(
      entry.changesUrl,
      compareUrl(spec.repository, spec.previousCommit, spec.currentCommit),
    );
  }

  // Primary return (index 4) links back to primary origin (index 0).
  assert.equal(history.entries[4].previousOccurrence?.index, 0);
  assert.equal(history.entries[4].previousOccurrence?.version, COMMIT_A);
  // Unrelated return (index 5) links back to unrelated origin (index 1).
  assert.equal(history.entries[5].previousOccurrence?.index, 1);
  assert.equal(history.entries[5].previousOccurrence?.version, COMMIT_A);

  const section = revertedVersionHistorySection(observations);
  assert.ok(section !== null);
  const html = renderNodes([section]);
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(
    hrefs,
    specs.map((spec) =>
      compareUrl(spec.repository, spec.previousCommit, spec.currentCommit),
    ),
  );
});

test("one-time decision requiring a new question contributes no covered-update message", () => {
  const oneTimeTransitions = [
    [PRIMARY_REPO, PRIMARY_ITEM_ID, COMMIT_A, COMMIT_B],
    [PRIMARY_REPO, PRIMARY_ITEM_ID, COMMIT_B, COMMIT_C],
    [PRIMARY_REPO, PRIMARY_ITEM_ID, COMMIT_C, COMMIT_A],
    [OTHER_REPO, OTHER_ITEM_ID, COMMIT_A, COMMIT_C],
  ];

  const oneTimeNotices = [];
  for (const [
    repository,
    itemId,
    previousCommit,
    currentCommit,
  ] of oneTimeTransitions) {
    const { directDecision, directNotice, evidenceReview } = buildReviewStep({
      repository,
      itemId,
      previousCommit,
      currentCommit,
      setting: "one-time",
    });

    assert.equal(directDecision.outcome, "approval-required");
    assert.equal(directDecision.requiresHumanApproval, true);
    assert.equal(directNotice, null);

    assert.equal(evidenceReview.decision.outcome, "approval-required");
    assert.equal(evidenceReview.decision.requiresHumanApproval, true);
    assert.equal(evidenceReview.previousVersion, null);
    assert.equal(evidenceReview.changedItem, null);
    assert.equal(evidenceReview.notice, null);

    if (directNotice !== null) oneTimeNotices.push(directNotice);
  }

  assert.equal(oneTimeNotices.length, 0);
  assert.equal(updateNoticesSection(oneTimeNotices), null);

  // Even when a covered-update notice is present, a one-time review adds no row.
  const covered = buildReviewStep({
    repository: PRIMARY_REPO,
    itemId: PRIMARY_ITEM_ID,
    previousCommit: COMMIT_A,
    currentCommit: COMMIT_B,
    setting: "one-time-plus-updates",
  });
  const combined = [covered.directNotice, ...oneTimeNotices];
  const html = renderNodes([updateNoticesSection(combined)]);
  const rows = extractRenderedRows(html);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].href, compareUrl(PRIMARY_REPO, COMMIT_A, COMMIT_B));
  assert.doesNotMatch(html, /unrelated-skills/);

  // Returning directly to the already-approved commit under one-time is allowed
  // without producing any covered-update notice.
  const sameCommit = buildReviewStep({
    repository: PRIMARY_REPO,
    itemId: PRIMARY_ITEM_ID,
    previousCommit: COMMIT_A,
    currentCommit: COMMIT_A,
    setting: "one-time",
  });
  assert.equal(sameCommit.directDecision.outcome, "allowed");
  assert.equal(sameCommit.directDecision.requiresHumanApproval, false);
  assert.equal(sameCommit.directNotice, null);
  assert.equal(sameCommit.evidenceReview.notice, null);
});
