import test from "node:test";
import assert from "node:assert/strict";
import { beltApprovalView } from "../packages/picker/src/belt-approval.ts";
import { beltReviewActionMap } from "../packages/picker/src/belt-review-action-loop.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

const item = (id, provider, outcome = "approval-required", extra = {}) => ({
  id,
  kind: "skill",
  name: id,
  version: "v1.0.0",
  provider,
  trust: "Community",
  flags: [],
  decision: {
    outcome,
    reason: `${outcome} reason`,
    requiresHumanApproval: false,
  },
  ...extra,
});

const request = (items, requestId = "r1") => ({
  requestId,
  belt: "Demo",
  items,
});
const values = (action, items, requestId = "r1") => ({
  action: [action],
  request: [requestId],
  item: items.map(({ id, version }) => JSON.stringify([id, version])),
});

test("shows mixed covered, paused, and new rows together; proposes only current asks", () => {
  let current = request([
    item("covered", "North", "allowed"),
    item("paused", "South", "paused"),
    item("new", "South"),
  ]);
  const map = beltReviewActionMap(() => current);
  const html = renderNodes(map.view().body);
  assert.match(html, /Covered items: 1/);
  assert.match(html, /Blocked items: 1/);
  assert.match(html, /Provider: North/);
  assert.match(html, /Version: v1\.0\.0/);
  assert.match(html, /Trust: Community/);
  assert.match(html, /No flags/);
  assert.deepEqual(
    map.actions["approve-belt"](values("approve-belt", [item("new", "South")]))
      .answers,
    [{ id: "new", version: "v1.0.0" }],
  );
});

test("cancel does not call the supplier and creates no answer", () => {
  let calls = 0;
  const map = beltReviewActionMap(() => {
    calls += 1;
    return request([item("new", "P")]);
  });
  assert.equal(
    map.actions["refuse-belt"](values("refuse-belt", [])).status,
    "cancelled",
  );
  assert.equal(calls, 0);
});

test("a changed ask set refreshes and names current attention without repeating covered rows", () => {
  let current = request([item("old", "A")]);
  const map = beltReviewActionMap(() => current);
  const shown = values("approve-belt", [item("old", "A")]);
  current = request([
    item("old", "A", "allowed"),
    item("covered", "B", "allowed"),
    item("added", "C"),
    item("paused", "D", "paused"),
  ]);
  const result = map.actions["approve-belt"](shown);
  assert.equal(result.status, "refreshed");
  assert.deepEqual(
    result.needsAttention.map(({ id }) => id),
    ["added"],
  );
  assert.match(renderNodes(result.view.body), /added/);
  assert.doesNotMatch(renderNodes(result.view.body), /Approve these 2 items/);
});

test("request replacement refreshes against replacement and empty ask set says nothing remains", () => {
  let current = request([item("old", "A")]);
  const map = beltReviewActionMap(() => current);
  const shown = values("approve-belt", [item("old", "A")]);
  current = request([item("done", "B", "allowed")], "r2");
  const result = map.actions["approve-belt"](shown);
  assert.equal(result.status, "refreshed");
  assert.deepEqual(result.needsAttention, []);
  assert.match(result.message, /no items currently need approval/i);
  assert.doesNotMatch(renderNodes(result.view.body), /approve-belt/);
});

test("invalid or altered submissions never emit proposed answers", () => {
  const map = beltReviewActionMap(() => request([item("new", "P")]));
  const result = map.actions["approve-belt"]({
    action: ["approve-belt"],
    request: ["r1"],
    item: [],
  });
  assert.equal(result.status, "refreshed");
  assert.equal("answers" in result, false);
});

test("view composes the grouped belt approval view", () => {
  const current = request([item("new", "P")]);
  assert.deepEqual(
    beltReviewActionMap(() => current).view(),
    beltApprovalView(current, []),
  );
});
