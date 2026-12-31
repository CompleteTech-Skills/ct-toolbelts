import assert from "node:assert/strict";
import test from "node:test";
import {
  applyNoticeUnreadChangeReturnAction,
  createNoticeUnreadChangeReturn,
  OPEN_CHANGE_COMPARISON_ACTION,
  refreshNoticeUnreadChanges,
  RETURN_TO_CHANGE_LIST_ACTION,
} from "../packages/picker/src/notice-unread-change-return.ts";
import {
  applyNoticeVersionFindAction,
  FIND_NOTICE_VERSION_ACTION,
  findNoticeVersions,
  renderNoticeVersionFindView,
} from "../packages/picker/src/notice-version-find.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const SOFT_WARNING = Object.freeze({
  outcome: "soft-warning",
  reason: "already-approved-updated-version",
  requiresHumanApproval: false,
});
const ALLOWED = Object.freeze({
  outcome: "allowed",
  reason: "exact-match",
  requiresHumanApproval: false,
});
const A = "a".repeat(40);
const B = "b".repeat(40);
const C = "c".repeat(40);

function skill(
  name,
  folder,
  previousCommit,
  currentCommit,
  decision = SOFT_WARNING,
) {
  return {
    decision,
    folder,
    changedItem: {
      kind: "skill",
      name,
      repository: "github.com/example/skills",
      previousCommit,
      currentCommit,
    },
  };
}

function tool(name, server, previous, current, decision = SOFT_WARNING) {
  return {
    decision,
    changedItem: {
      kind: "tool",
      name,
      server,
      previousFingerprint: `sha256:${previous.repeat(64)}`,
      currentFingerprint: `sha256:${current.repeat(64)}`,
      changedFields: ["description"],
    },
  };
}

test("finds exact full versions on both sides and preserves distinct targets", () => {
  const entries = [
    skill("alpha", "skills/alpha", A, B),
    skill("beta", "skills/beta", A, B),
    tool("inspect", "server-one", "1", "2"),
    tool("inspect", "server-two", "1", "2"),
  ];
  const state = createNoticeUnreadChangeReturn(entries);
  const previous = findNoticeVersions(state, A);
  const current = findNoticeVersions(state, B);

  assert.equal(previous.length, 2);
  assert.ok(previous.every((result) => result.sides.includes("previous")));
  assert.equal(current.length, 2);
  assert.ok(current.every((result) => result.sides.includes("current")));
  assert.equal(new Set(previous.map((result) => result.entry.itemKey)).size, 2);
  assert.equal(
    new Set(
      findNoticeVersions(state, `sha256:${"1".repeat(64)}`).map(
        (result) => result.entry.server,
      ),
    ).size,
    2,
  );
  assert.ok(state.entries.every((entry) => entry.reviewed === false));
});

test("rollback match labels both sides and does not match a partial version", () => {
  const state = createNoticeUnreadChangeReturn([
    skill("reverted", "skills/forward", A, B),
    skill("reverted", "skills/rollback", B, A),
  ]);
  const match = findNoticeVersions(state, A);

  assert.equal(match.length, 2);
  assert.deepEqual(
    match.map((result) => result.sides),
    [["previous"], ["current"]],
  );
  assert.equal(findNoticeVersions(state, A.slice(0, 20)).length, 0);
});

test("omits removed and non-soft warnings and supports detail return without reading", () => {
  const entries = [
    skill("kept", "skills/kept", A, B),
    skill("not-soft", "skills/not-soft", A, C, ALLOWED),
  ];
  let state = createNoticeUnreadChangeReturn(entries);
  assert.equal(findNoticeVersions(state, A).length, 1);
  state = refreshNoticeUnreadChanges(state, [
    skill("kept", "skills/kept", A, B),
  ]);
  assert.equal(findNoticeVersions(state, C).length, 0);
  const result = findNoticeVersions(state, B)[0];
  const view = renderNoticeVersionFindView([result]);
  const html = renderNodes(view.body);
  assert.match(html, /kept/);
  assert.ok(html.includes(A));
  assert.ok(html.includes(B));
  assert.match(html, /previous version/i);
  assert.match(html, /current version/i);

  const detail = applyNoticeUnreadChangeReturnAction(state, {
    action: [OPEN_CHANGE_COMPARISON_ACTION],
    change: [result.entry.changeKey],
  });
  assert.equal(detail.mode, "detail");
  const returned = applyNoticeUnreadChangeReturnAction(detail, {
    action: [RETURN_TO_CHANGE_LIST_ACTION],
  });
  assert.equal(returned.lastOutcome, "restored");
  assert.equal(returned.entries[0].reviewed, false);
});

test("renders navigable exact matches without approval controls or comparison fetch", () => {
  const state = createNoticeUnreadChangeReturn([
    skill("deploy", "skills/deploy", A, B),
  ]);
  const results = findNoticeVersions(state, A);
  const view = renderNoticeVersionFindView(results);
  const html = renderNodes(view.body);

  const submitted = applyNoticeVersionFindAction(state, {
    action: [FIND_NOTICE_VERSION_ACTION],
    version: [A],
  });
  assert.equal(submitted?.results.length, 1);
  assert.equal(
    applyNoticeVersionFindAction(state, {
      action: [FIND_NOTICE_VERSION_ACTION],
      version: [A.slice(0, 20)],
    })?.results.length,
    0,
  );
  assert.equal(
    applyNoticeVersionFindAction(state, { action: ["approve"] }),
    null,
  );
  assert.match(html, /Inspect comparison/);
  assert.match(html, /name="version"/);
  assert.match(html, /open-change-comparison/);
  assert.doesNotMatch(html, /approve|reject|dismiss|mark-reviewed/i);
  assert.equal(state.entries[0].reviewed, false);
});
