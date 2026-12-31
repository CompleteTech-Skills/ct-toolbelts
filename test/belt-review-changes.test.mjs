import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewChangesView,
  compareBeltReviewSnapshots,
} from "../packages/picker/src/belt-review-changes.ts";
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
    requiresHumanApproval:
      outcome === "approval-required" ||
      outcome === "paused" ||
      outcome === "unverified",
  },
  ...extra,
});

const request = (items, requestId = "request-1", belt = "Sample belt") => ({
  requestId,
  belt,
  items,
});

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

test("explains simultaneous transitions and keeps the current provider-grouped review intact", () => {
  const previous = deepFreeze(
    request([
      item("stay-allowed", "Alpha", "allowed"),
      item("covered-to-ask", "Beta", "allowed"),
      item("ask-to-allowed", "Alpha", "approval-required"),
      item("ask-to-soft", "Alpha", "approval-required"),
      item("ask-to-paused", "Beta", "approval-required"),
      item("allowed-to-unverified", "Alpha", "allowed"),
      item("removed-item", "Alpha", "approval-required"),
      item("version-bump", "Alpha", "approval-required", { version: "v1.0.0" }),
      item("version-bump-covered", "Beta", "allowed", { version: "v1.0.0" }),
    ]),
  );
  const current = deepFreeze(
    request([
      item("stay-allowed", "Alpha", "allowed"),
      item("covered-to-ask", "Beta", "approval-required"),
      item("added-ask", "Alpha", "approval-required"),
      item("ask-to-allowed", "Alpha", "allowed"),
      item("ask-to-soft", "Alpha", "soft-warning"),
      item("ask-to-paused", "Beta", "paused"),
      item("allowed-to-unverified", "Alpha", "unverified"),
      item("version-bump", "Alpha", "approval-required", { version: "v2.0.0" }),
      item("version-bump-covered", "Beta", "allowed", { version: "v1.1.0" }),
    ]),
  );

  const result = compareBeltReviewSnapshots(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.readOnly, true);
  assert.equal(result.hasChanges, true);
  assert.equal(result.requiresFreshView, false);

  assert.deepEqual(
    result.newlyAsk.map(({ id }) => id),
    ["added-ask", "covered-to-ask"],
  );
  assert.deepEqual(
    result.newlyCovered.map(({ id }) => id),
    ["ask-to-allowed", "ask-to-soft"],
  );
  assert.deepEqual(
    result.nowPaused.map(({ id }) => id),
    ["ask-to-paused"],
  );
  assert.deepEqual(
    result.newlyBlocked.map(({ id }) => id),
    ["allowed-to-unverified", "ask-to-paused"],
  );
  assert.deepEqual(
    result.removed.map(({ id }) => id),
    ["removed-item"],
  );
  assert.deepEqual(
    result.versionChanged.map(({ id, previousVersion, currentVersion }) => ({
      id,
      previousVersion,
      currentVersion,
    })),
    [
      {
        id: "version-bump",
        previousVersion: "v1.0.0",
        currentVersion: "v2.0.0",
      },
      {
        id: "version-bump-covered",
        previousVersion: "v1.0.0",
        currentVersion: "v1.1.0",
      },
    ],
  );
  assert.equal(result.unchangedCount, 1);
  assert.deepEqual(result.currentCounts, { ask: 3, covered: 4, blocked: 2 });

  const view = beltReviewChangesView(previous, current);
  const html = renderNodes(view.body);
  assert.match(html, /Changes since previous snapshot/);
  assert.match(html, /Newly requiring approval: 2/);
  assert.match(html, /Covered elsewhere: 2/);
  assert.match(html, /Now paused: 1/);
  assert.match(html, /Now blocked \(other\): 1/);
  assert.match(html, /Present at a different version: 2/);
  assert.match(html, /Removed from request: 1/);
  assert.match(html, /v1\.0\.0 → v2\.0\.0/);
  assert.match(html, /v1\.0\.0 → v1\.1\.0/);
  assert.match(html, /Previous version v1\.0\.0/);
  assert.match(
    html,
    /<h3>Alpha<\/h3>[\s\S]*added-ask[\s\S]*version-bump[\s\S]*<h3>Beta<\/h3>[\s\S]*covered-to-ask/,
  );
  assert.equal(
    (html.match(/name="action" value="approve-belt"/g) ?? []).length,
    1,
  );
  assert.equal(
    (html.match(/name="action" value="refuse-belt"/g) ?? []).length,
    1,
  );
  assert.equal((html.match(/name="item"/g) ?? []).length, 3);
  assert.doesNotMatch(html, /name="item" value="\[&quot;removed-item/);
  assert.doesNotMatch(html, /name="item" value="\[&quot;ask-to-paused/);
  assert.match(html, /No previous answers were carried forward/);
  assert.doesNotMatch(html, /\bsafe\b/i);
});

test("treats a pure reorder as no review changes", () => {
  const first = item("a", "Alpha", "approval-required");
  const second = item("b", "Beta", "allowed");
  const third = item("c", null, "paused");

  const previous = request([first, second, third]);
  const current = request([third, first, second]);

  const result = compareBeltReviewSnapshots(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.hasChanges, false);
  assert.equal(result.reordered, true);
  assert.equal(result.unchangedCount, 3);
  assert.deepEqual(result.newlyAsk, []);
  assert.deepEqual(result.newlyCovered, []);
  assert.deepEqual(result.nowPaused, []);
  assert.deepEqual(result.newlyBlocked, []);
  assert.deepEqual(result.versionChanged, []);
  assert.deepEqual(result.added, []);
  assert.deepEqual(result.removed, []);

  const html = renderNodes(beltReviewChangesView(previous, current).body);
  assert.match(html, /Items were only reordered/);
  assert.doesNotMatch(html, /Newly requiring approval/);
  assert.doesNotMatch(html, /Removed from request/);
  assert.doesNotMatch(html, /Present at a different version/);
});

test("reports outcome changes that stay within the same review group", () => {
  const previous = request([
    item("covered-item", "Alpha", "allowed"),
    item("blocked-item", "Beta", "paused"),
  ]);
  const current = request([
    item("covered-item", "Alpha", "soft-warning"),
    item("blocked-item", "Beta", "unverified"),
  ]);

  const result = compareBeltReviewSnapshots(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.hasChanges, true);
  assert.equal(result.unchangedCount, 0);
  assert.deepEqual(
    result.outcomeChanged.map(({ id, previousOutcome, currentOutcome }) => ({
      id,
      previousOutcome,
      currentOutcome,
    })),
    [
      {
        id: "covered-item",
        previousOutcome: "allowed",
        currentOutcome: "soft-warning",
      },
      {
        id: "blocked-item",
        previousOutcome: "paused",
        currentOutcome: "unverified",
      },
    ],
  );

  const html = renderNodes(beltReviewChangesView(previous, current).body);
  assert.match(html, /Outcome changed within the same review group: 2/);
  assert.match(html, /allowed → soft-warning/);
  assert.match(html, /paused → unverified/);
  assert.doesNotMatch(html, /No items changed between the two snapshots/);
});

test("compares stable item identifiers and versions even when names coincide", () => {
  const previous = request([
    item("tool-old-server", "Alpha", "approval-required", {
      kind: "tool",
      name: "shared-tool",
      version: "sha256:aaa",
    }),
    item("tool-same-id", "Alpha", "approval-required", {
      kind: "tool",
      name: "shared-tool",
      version: "sha256:111",
    }),
  ]);
  const current = request([
    item("tool-new-server", "Beta", "approval-required", {
      kind: "tool",
      name: "shared-tool",
      version: "sha256:aaa",
    }),
    item("tool-same-id", "Alpha", "approval-required", {
      kind: "tool",
      name: "shared-tool",
      version: "sha256:222",
    }),
  ]);

  const result = compareBeltReviewSnapshots(previous, current);
  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.removed.map(({ id }) => id),
    ["tool-old-server"],
  );
  assert.deepEqual(
    result.added.map(({ id }) => id),
    ["tool-new-server"],
  );
  assert.deepEqual(
    result.newlyAsk.map(({ id }) => id),
    ["tool-new-server"],
  );
  assert.deepEqual(
    result.versionChanged.map(({ id, previousVersion, currentVersion }) => ({
      id,
      previousVersion,
      currentVersion,
    })),
    [
      {
        id: "tool-same-id",
        previousVersion: "sha256:111",
        currentVersion: "sha256:222",
      },
    ],
  );

  const html = renderNodes(beltReviewChangesView(previous, current).body);
  assert.match(html, /tool-old-server/);
  assert.match(html, /tool-new-server/);
  assert.match(html, /tool-same-id/);
  assert.match(html, /sha256:111 → sha256:222/);
});

test("places unknown providers last in change lists and the review screen", () => {
  const previous = request([
    item("known-prev", "Acme", "allowed"),
    item("unknown-prev", null, "allowed"),
    item("became-unknown", "Beta", "allowed"),
  ]);
  const current = request([
    item("known-prev", "Acme", "approval-required"),
    item("unknown-prev", null, "approval-required"),
    item("became-unknown", null, "approval-required"),
  ]);

  const result = compareBeltReviewSnapshots(previous, current);
  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.newlyAsk.map(({ id, provider }) => [id, provider]),
    [
      ["known-prev", "Acme"],
      ["became-unknown", null],
      ["unknown-prev", null],
    ],
  );

  const html = renderNodes(beltReviewChangesView(previous, current).body);
  assert.ok(
    html.indexOf("<h3>Acme</h3>") < html.indexOf("<h3>Provider not known</h3>"),
  );
  assert.match(html, /Provider: Provider not known/);
});

test("reports a different requestId or belt as needing a fresh view", () => {
  const previous = request(
    [item("one", "Acme", "allowed")],
    "req-old",
    "Belt A",
  );
  const differentId = request(
    [item("one", "Acme", "approval-required")],
    "req-new",
    "Belt A",
  );
  const differentBelt = request(
    [item("one", "Acme", "approval-required")],
    "req-old",
    "Belt B",
  );

  for (const current of [differentId, differentBelt]) {
    const result = compareBeltReviewSnapshots(previous, current);
    assert.equal(result.status, "different-request");
    assert.equal(result.requiresFreshView, true);
    assert.deepEqual(result.newlyAsk, []);
    assert.deepEqual(result.newlyCovered, []);
    assert.deepEqual(result.nowPaused, []);
    assert.deepEqual(result.removed, []);
    assert.deepEqual(result.versionChanged, []);

    const view = beltReviewChangesView(previous, current);
    const html = renderNodes(view.body);
    assert.match(html, /Fresh review view required/);
    assert.doesNotMatch(html, /Changes since previous snapshot/);
    assert.match(html, /Items needing approval: 1/);
  }
});

test("fails closed when a different request has duplicate current item identifiers", () => {
  const previous = request([item("old", "Acme", "allowed")], "req-old");
  const current = request(
    [
      item("dup", "Acme", "approval-required", { version: "v1" }),
      item("dup", "Acme", "approval-required", { version: "v2" }),
    ],
    "req-new",
  );

  const result = compareBeltReviewSnapshots(previous, current);
  assert.equal(result.status, "ambiguous-snapshot");
  assert.deepEqual(result.duplicateIds, ["dup"]);

  const html = renderNodes(beltReviewChangesView(previous, current).body);
  assert.match(html, /Review comparison unavailable/);
  assert.match(html, /Duplicate item identifiers: dup/);
  assert.doesNotMatch(html, /approve-belt/);
});

test("fails closed on duplicate item identifiers in either snapshot", () => {
  const previous = request([
    item("dup", "Acme", "allowed", { version: "v1" }),
    item("dup", "Acme", "approval-required", { version: "v2" }),
  ]);
  const current = request([item("dup", "Acme", "approval-required")]);

  const result = compareBeltReviewSnapshots(previous, current);
  assert.equal(result.status, "ambiguous-snapshot");
  assert.equal(result.requiresFreshView, true);
  assert.deepEqual(result.duplicateIds, ["dup"]);

  const view = beltReviewChangesView(previous, current);
  const html = renderNodes(view.body);
  assert.match(html, /Review comparison unavailable/);
  assert.match(html, /dup/);
  assert.doesNotMatch(html, /approve-belt/);
});

test("escapes hostile text in item names, ids, providers, and versions", () => {
  const previous = request([
    item("id-<x>", "<img src=x onerror=alert(1)>", "allowed", {
      name: "<script>alert('a')</script>",
      version: "<b>v1</b>",
    }),
  ]);
  const current = request([
    item("id-<x>", "<img src=x onerror=alert(1)>", "approval-required", {
      name: "<script>alert('a')</script>",
      version: "<b>v2</b>",
    }),
  ]);

  const html = renderNodes(beltReviewChangesView(previous, current).body);
  assert.match(html, /&lt;script&gt;alert\(&#39;a&#39;\)&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;v1&lt;\/b&gt; → &lt;b&gt;v2&lt;\/b&gt;/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.doesNotMatch(html, /<script>|<img|<b>v1/);
});
