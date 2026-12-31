import assert from "node:assert/strict";
import test from "node:test";
import { decideApproval } from "../packages/core/src/approval-decisions.ts";
import { createUpdateNotice } from "../packages/core/src/update-notice.ts";
import { createUpdateNoticeFromEvidence } from "../packages/core/src/version-notice-evidence.ts";
import {
  OPEN_CHANGE_COMPARISON_ACTION,
  RETURN_TO_CHANGE_LIST_ACTION,
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  refreshNoticeUnreadChanges,
  renderNoticeUnreadChangeReturnUpdate,
} from "../packages/picker/src/notice-unread-change-return.ts";
import { updateNoticesSection } from "../packages/picker/src/picker-update-notices.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const approvedCommit = "b".repeat(40);
const currentCommit = "a".repeat(40);
const changesUrl = `https://github.com/example-org/sample-skills/compare/${approvedCommit}...${currentCommit}`;
const skill = {
  item: {
    kind: "skill",
    itemId: "github.com/example-org/sample-skills/skills/proofread",
    repository: "github.com/example-org/sample-skills",
    name: "proofread",
    currentCommit,
  },
  folder: "skills/proofread",
  approvedVersion: approvedCommit,
  changesUrl,
  text: `proofread changed from bbbbbbbbbbbb to aaaaaaaaaaaa. Changes: ${changesUrl}`,
};

const tool = {
  item: {
    kind: "tool",
    itemId: "site-tools/check_links",
    server: "site-tools",
    name: "check_links",
    currentFingerprint: `sha256:${"2".repeat(64)}`,
    changedFields: ["description", "inputSchema"],
  },
  approvedVersion: `sha256:${"1".repeat(64)}`,
  changesUrl: null,
  text: "check_links on server site-tools changed from sha256:111111111111 to sha256:222222222222. Changed fields: description, inputSchema.",
};

function loadFacts({ item, approvedVersion }) {
  const scope = {
    scope: "belt",
    scopeId: "belt:site-review",
    setting: "one-time-plus-updates",
    itemId: item.itemId,
  };
  return {
    ...scope,
    operation: "load",
    isNewItem: false,
    scan: "passed",
    currentVersion: item.currentCommit ?? item.currentFingerprint,
    evidence: { ...scope, valid: true, operations: ["load"], approvedVersion },
  };
}

function warning(facts, expected) {
  const decision = decideApproval(facts);
  assert.equal(decision.outcome, "soft-warning");
  assert.equal(decision.requiresHumanApproval, false);

  const review = createUpdateNoticeFromEvidence(facts, expected.item);
  assert.deepEqual(review.decision, decision);
  assert.equal(review.versionSource, "exact-item");
  const notice = createUpdateNotice(decision, review.changedItem);
  assert.deepEqual(notice, review.notice);
  assert.equal(notice.previousVersion, expected.approvedVersion);
  assert.equal(notice.currentVersion, facts.currentVersion);
  assert.equal(notice.changesUrl, expected.changesUrl);
  assert.equal(notice.text, expected.text);
  return { decision, changedItem: review.changedItem, folder: expected.folder };
}

function checkVersions(html, previous, current) {
  assert.ok(
    html.includes(
      `Previous version: <code>${previous}</code>; current version: <code>${current}</code>`,
    ),
  );
}

function checkOverview(state, expected) {
  assert.equal(state.mode, "overview");
  assert.deepEqual(
    state.entries.map((entry) => entry.notice.text),
    expected.map((item) => item.text),
  );
  assert.ok(state.entries.every((entry) => entry.reviewed === false));
  const { main } = renderNoticeUnreadChangeReturnUpdate(state);
  const section = renderNodes([
    updateNoticesSection(state.entries.map((entry) => entry.notice)),
  ]);
  assert.equal(
    (main.match(/data-unread="true"/g) ?? []).length,
    expected.length,
  );
  for (const { item, text, approvedVersion } of expected) {
    assert.ok(main.includes(text));
    const identity =
      item.kind === "tool"
        ? `${item.name} on server ${item.server}`
        : item.name;
    assert.ok(section.includes(`${item.kind}: ${identity}`));
    checkVersions(
      section,
      approvedVersion,
      item.currentCommit ?? item.currentFingerprint,
    );
  }
  for (const html of [main, section]) {
    assert.deepEqual(
      [...html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]),
      expected.flatMap((item) => item.changesUrl ?? []),
    );
  }
}

for (const [target, other] of [
  [skill, tool],
  [tool, skill],
]) {
  test(`a failed scan withdraws only the ${target.item.kind} warning until the same revision passes again`, () => {
    const facts = loadFacts(target);
    const otherFacts = loadFacts(other);
    const pausedFacts = { ...facts, scan: "failed" };
    const base = target.approvedVersion;
    const approvedFacts = { ...facts, currentVersion: base };
    const approvedItem =
      target.item.kind === "skill"
        ? { ...target.item, currentCommit: base }
        : { ...target.item, currentFingerprint: base };
    const sources = {
      target,
      other,
      approvedItem,
      approvedFacts,
      facts,
      pausedFacts,
      otherFacts,
    };
    const before = structuredClone(sources);

    const approved = createUpdateNoticeFromEvidence(
      approvedFacts,
      approvedItem,
    );
    assert.equal(approved.decision.outcome, "allowed");
    assert.equal(approved.notice, null);

    const sibling = warning(otherFacts, other);
    const initial = createNoticeUnreadChangeReturn([sibling]);
    checkOverview(initial, [other]);

    const changed = warning(facts, target);
    const warned = refreshNoticeUnreadChanges(initial, [changed, sibling]);
    checkOverview(warned, [target, other]);
    const inspect = {
      action: [OPEN_CHANGE_COMPARISON_ACTION],
      change: [warned.entries[0].changeKey],
    };
    const viewing = applyNoticeUnreadChangeReturnAction(warned, inspect);
    assert.equal(viewing.mode, "detail");
    assert.ok(
      renderNoticeUnreadChangeReturnUpdate(viewing).main.includes(target.text),
    );

    // Keep the same change in the refresh so the picker must honor the new decision.
    const decision = decideApproval(pausedFacts);
    assert.equal(decision.outcome, "paused");
    assert.equal(decision.requiresHumanApproval, true);
    assert.match(decision.reason, /security scan failed/i);
    assert.equal(createUpdateNotice(decision, changed.changedItem), null);
    const blocked = createUpdateNoticeFromEvidence(pausedFacts, target.item);
    assert.deepEqual(blocked.decision, decision);
    assert.equal(blocked.previousVersion, null);
    assert.equal(blocked.changedItem, null);
    assert.equal(blocked.notice, null);

    const paused = refreshNoticeUnreadChanges(viewing, [
      { ...changed, decision },
      sibling,
    ]);
    checkOverview(paused, [other]);
    assert.equal(paused.lastOutcome, "disappeared");
    assert.equal(paused.viewed, null);
    assert.equal(paused.activeIndex, null);
    assert.deepEqual(paused.entries, initial.entries);
    const update = renderNoticeUnreadChangeReturnUpdate(paused);
    assert.match(
      update.announcement,
      /no longer present.*1 remaining update warning/,
    );
    assert.ok(!update.main.includes(target.text));
    assert.equal(applyNoticeUnreadChangeReturnAction(paused, inspect), paused);
    assert.deepEqual(sources, before);

    const restored = refreshNoticeUnreadChanges(paused, [
      warning(facts, target),
      sibling,
    ]);
    checkOverview(restored, [target, other]);
    assert.deepEqual(restored.entries, warned.entries);
    const reopened = applyNoticeUnreadChangeReturnAction(restored, inspect);
    assert.equal(reopened.mode, "detail");
    const detail = renderNoticeUnreadChangeReturnUpdate(reopened).main;
    assert.ok(detail.includes(target.text));
    checkVersions(detail, base, facts.currentVersion);
    if (target.item.kind === "skill")
      assert.ok(detail.includes(`href="${changesUrl}"`));
    else assert.doesNotMatch(detail, /<a\b/);

    const returned = applyNoticeUnreadChangeReturnAction(reopened, {
      action: [RETURN_TO_CHANGE_LIST_ACTION],
    });
    assert.equal(returned.lastOutcome, "restored");
    assert.equal(returned.activeIndex, 0);
    checkOverview(returned, [target, other]);
    assert.deepEqual(sources, before);
  });
}
