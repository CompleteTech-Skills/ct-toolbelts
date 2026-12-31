import test from "node:test";
import assert from "node:assert/strict";
import {
  orderUpdateNotices,
  updateNoticeOrderSection,
} from "../packages/picker/src/update-notice-order.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function notice({
  kind = "skill",
  name,
  server = null,
  previousVersion,
  currentVersion,
  changesUrl = null,
}) {
  return {
    kind,
    name,
    server,
    previousVersion,
    currentVersion,
    changesUrl,
    changedFields: [],
    text: `${name} changed from ${previousVersion} to ${currentVersion}`,
  };
}

function skillRow(id, name, version) {
  return { id, kind: "skill", name, version };
}

test("reversed arrivals stay beside bound items in review order with full comparison data", () => {
  const oldA = "a".repeat(40);
  const newA = "b".repeat(40);
  const oldB = "c".repeat(40);
  const newB = "d".repeat(40);
  const review = [
    skillRow("repo/first", "same", newA),
    skillRow("repo/second", "same", newB),
  ];
  const first = notice({
    name: "same",
    previousVersion: oldA,
    currentVersion: newA,
    changesUrl: `https://github.com/acme/repo/compare/${oldA}...${newA}`,
  });
  const second = notice({
    name: "same",
    previousVersion: oldB,
    currentVersion: newB,
  });
  const arrivals = [
    { itemId: "repo/second", notice: second },
    { itemId: "repo/first", notice: first },
  ];
  const inputSnapshot = structuredClone(arrivals);

  const result = orderUpdateNotices(review, arrivals);
  assert.deepEqual(
    result.ordered.map(({ item }) => item.id),
    ["repo/first", "repo/second"],
  );
  assert.deepEqual(
    result.ordered.map(({ notice: entry }) => entry),
    [first, second],
  );
  assert.deepEqual(result.unmatched, []);

  const html = renderNodes([updateNoticeOrderSection(review, arrivals)]);
  assert.ok(html.indexOf("repo/first") < html.indexOf("repo/second"));
  assert.ok(html.includes(oldA) && html.includes(newA));
  assert.ok(html.includes(`href="${first.changesUrl}"`));
  assert.ok(html.includes("Compare versions"));
  assert.deepEqual(arrivals, inputSnapshot);
});

test("same-name tools and folders in one repository match only their bound item IDs", () => {
  const review = [
    { id: "server-a/search", kind: "tool", name: "search", version: "v2" },
    { id: "server-b/search", kind: "tool", name: "search", version: "v4" },
    skillRow("acme/skills/folder-one", "helper", "s2"),
    skillRow("acme/skills/folder-two", "helper", "s4"),
  ];
  const arrivals = [
    {
      itemId: "acme/skills/folder-two",
      notice: notice({
        name: "helper",
        previousVersion: "s3",
        currentVersion: "s4",
      }),
    },
    {
      itemId: "server-b/search",
      notice: notice({
        kind: "tool",
        name: "search",
        server: "server-b",
        previousVersion: "v3",
        currentVersion: "v4",
      }),
    },
    {
      itemId: "acme/skills/folder-one",
      notice: notice({
        name: "helper",
        previousVersion: "s1",
        currentVersion: "s2",
      }),
    },
    {
      itemId: "server-a/search",
      notice: notice({
        kind: "tool",
        name: "search",
        server: "server-a",
        previousVersion: "v1",
        currentVersion: "v2",
      }),
    },
  ];

  const result = orderUpdateNotices(review, arrivals);
  assert.deepEqual(
    result.ordered.map(({ item }) => item.id),
    review.map(({ id }) => id),
  );
  assert.deepEqual(result.unmatched, []);
  const html = renderNodes([updateNoticeOrderSection(review, arrivals)]);
  assert.ok(html.indexOf("server-a/search") < html.indexOf("server-b/search"));
  assert.ok(html.indexOf("folder-one") < html.indexOf("folder-two"));
});

test("removed rows and late notices from a replaced review remain unmatched", () => {
  const old = notice({
    name: "helper",
    previousVersion: "old",
    currentVersion: "current",
  });
  const removed = { itemId: "repo/removed", notice: old };
  const replaced = {
    itemId: "repo/replaced",
    notice: notice({
      name: "helper",
      previousVersion: "older",
      currentVersion: "current",
    }),
  };
  const review = [skillRow("repo/replaced", "helper", "new-current")];
  const arrivals = [removed, replaced];

  const result = orderUpdateNotices(review, arrivals);
  assert.deepEqual(result.ordered, []);
  assert.deepEqual(result.unmatched, arrivals);
  const html = renderNodes([updateNoticeOrderSection(review, arrivals)]);
  assert.match(html, /Unmatched update notices/);
  assert.match(html, /repo\/removed/);
  assert.match(html, /repo\/replaced/);
  assert.doesNotMatch(
    html,
    /<li><strong>skill: helper<\/strong> \(repo\/replaced\)<p>/,
  );
});

test("duplicate bound arrivals and identity mismatches never attach", () => {
  const review = [skillRow("repo/a", "helper", "new")];
  const entry = {
    itemId: "repo/a",
    notice: notice({
      name: "helper",
      previousVersion: "old",
      currentVersion: "new",
    }),
  };
  const duplicate = {
    itemId: "repo/a",
    notice: notice({
      name: "helper",
      previousVersion: "older",
      currentVersion: "new",
    }),
  };
  const namesake = {
    itemId: "repo/other",
    notice: notice({
      name: "helper",
      previousVersion: "old",
      currentVersion: "new",
    }),
  };

  const result = orderUpdateNotices(review, [entry, duplicate, namesake]);
  assert.deepEqual(result.ordered, []);
  assert.deepEqual(result.unmatched, [entry, duplicate, namesake]);
});
