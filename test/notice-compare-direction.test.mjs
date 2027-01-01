import test from "node:test";
import assert from "node:assert/strict";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const revisionA = "a".repeat(40);
const revisionB = "b".repeat(40);
const toolBefore = `sha256:${"c".repeat(64)}`;
const toolAfter = `sha256:${"d".repeat(64)}`;

const sharedSkill = {
  kind: "skill",
  itemId: "skill:shared-check",
  name: "shared-check",
  repository: "github.com/example-org/check-skills",
};
const unchangedSkill = {
  kind: "skill",
  itemId: "skill:steady-check",
  name: "steady-check",
  repository: "github.com/example-org/check-skills",
  currentCommit: revisionA,
};
const localTool = {
  kind: "tool",
  itemId: "tool:local-server:inspect",
  name: "inspect",
  server: "local-server",
  currentFingerprint: toolAfter,
  changedFields: ["description"],
};

function beltEvidence(scopeId, observedVersions) {
  return {
    valid: true,
    scope: "belt",
    scopeId,
    setting: "never-ask",
    operations: ["load"],
    observedVersions,
  };
}

function facts(item, scopeId, setting, evidence, currentVersion) {
  return {
    operation: "load",
    scope: "belt",
    scopeId,
    setting,
    itemId: item.itemId,
    currentVersion,
    isNewItem: false,
    scan: "passed",
    evidence,
  };
}

function deriveSkill(scopeId, observed, current) {
  const item = { ...sharedSkill, currentCommit: current };
  return createUpdateNoticeFromEvidence(
    facts(
      item,
      scopeId,
      "never-ask",
      beltEvidence(scopeId, [
        { itemId: sharedSkill.itemId, version: observed },
      ]),
      current,
    ),
    item,
  );
}

function render(notices) {
  const section = updateNoticesSection(
    notices.flatMap((notice) => (notice === null ? [] : [notice])),
  );
  return renderNodes(section === null ? [] : [section]);
}

function renderedRows(html) {
  const headings = [...html.matchAll(/<h3>[\s\S]*?<\/h3>/g)];
  return headings.map((heading, index) => {
    const nextRow = headings[index + 1]
      ? html.lastIndexOf("<li>", headings[index + 1].index)
      : html.indexOf("</ul></section>", heading.index);
    const content = html.slice(
      heading.index,
      nextRow < 0 ? undefined : nextRow,
    );
    return {
      content,
      versions: [
        ...(
          content.match(/<p>Previous version:[\s\S]*?<\/p>/)?.[0] ?? ""
        ).matchAll(/<code>([^<]+)<\/code>/g),
      ].map((code) => code[1]),
      href: content.match(/<a [^>]*href="([^"]+)"/)?.[1] ?? null,
    };
  });
}

test("interleaved belt renders keep each synthetic history's comparison direction", () => {
  const beltAId = "belt:local-a";
  const beltBId = "belt:local-b";
  const forward = deriveSkill(beltAId, revisionA, revisionB);
  const reverse = deriveSkill(beltBId, revisionB, revisionA);

  assert.equal(forward.decision.outcome, "soft-warning");
  assert.equal(reverse.decision.outcome, "soft-warning");
  assert.equal(forward.notice.previousVersion, revisionA);
  assert.equal(forward.notice.currentVersion, revisionB);
  assert.equal(reverse.notice.previousVersion, revisionB);
  assert.equal(reverse.notice.currentVersion, revisionA);

  const unchanged = createUpdateNoticeFromEvidence(
    facts(
      unchangedSkill,
      beltAId,
      "never-ask",
      beltEvidence(beltAId, [
        { itemId: unchangedSkill.itemId, version: revisionA },
      ]),
      revisionA,
    ),
    unchangedSkill,
  );
  assert.equal(unchanged.decision.outcome, "allowed");
  assert.equal(unchanged.notice, null);

  const oneTimeEvidence = {
    valid: true,
    scope: "belt",
    scopeId: beltAId,
    setting: "one-time",
    operations: ["load"],
    itemId: sharedSkill.itemId,
    approvedVersion: revisionA,
  };
  const oneTimeItem = { ...sharedSkill, currentCommit: revisionB };
  const oneTime = createUpdateNoticeFromEvidence(
    facts(oneTimeItem, beltAId, "one-time", oneTimeEvidence, revisionB),
    oneTimeItem,
  );
  assert.equal(oneTime.decision.outcome, "approval-required");
  assert.equal(oneTime.notice, null);

  const toolResult = createUpdateNoticeFromEvidence(
    facts(
      localTool,
      beltAId,
      "never-ask",
      beltEvidence(beltAId, [
        { itemId: localTool.itemId, version: toolBefore },
      ]),
      toolAfter,
    ),
    localTool,
  );
  assert.equal(toolResult.decision.outcome, "soft-warning");
  assert.equal(toolResult.notice.changesUrl, null);

  // Alternate independent render calls so one belt cannot leave a stale direction behind.
  const renders = [
    render([forward.notice, toolResult.notice]),
    render([reverse.notice]),
    render([reverse.notice, toolResult.notice]),
    render([forward.notice]),
  ];
  const expected = [
    [revisionA, revisionB],
    [revisionB, revisionA],
    [revisionB, revisionA],
    [revisionA, revisionB],
  ];
  for (let index = 0; index < renders.length; index += 1) {
    const rows = renderedRows(renders[index]);
    const skillRow = rows.find((row) => row.href !== null);
    assert.deepEqual(skillRow.versions, expected[index]);
    assert.equal(
      skillRow.href,
      `https://github.com/example-org/check-skills/compare/${expected[index][0]}...${expected[index][1]}`,
    );
    assert.equal(rows.filter((row) => row.href !== null).length, 1);
    if (rows.length === 2) {
      const toolRow = rows.find((row) => row.href === null);
      assert.deepEqual(toolRow.versions, [toolBefore, toolAfter]);
    }
  }

  // Reversing notice order preserves every row's version and destination pairing.
  const ordered = renderedRows(render([forward.notice, reverse.notice]));
  const reversed = renderedRows(render([reverse.notice, forward.notice]));
  assert.deepEqual(reversed, [...ordered].reverse());
  assert.deepEqual(
    ordered.map(({ versions, href }) => ({ versions, href })),
    [
      {
        versions: [revisionA, revisionB],
        href: `https://github.com/example-org/check-skills/compare/${revisionA}...${revisionB}`,
      },
      {
        versions: [revisionB, revisionA],
        href: `https://github.com/example-org/check-skills/compare/${revisionB}...${revisionA}`,
      },
    ],
  );
});
