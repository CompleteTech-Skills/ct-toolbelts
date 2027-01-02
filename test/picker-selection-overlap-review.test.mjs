import assert from "node:assert/strict";
import test from "node:test";
import { renderNodes } from "../packages/picker/src/picker-view.ts";
import {
  createSelectionOverlapReviewOrder,
  pickerSelectionOverlapReviewView,
  reviewSelectionOverlap,
} from "../packages/picker/src/picker-selection-overlap-review.ts";

function makeWarning(
  score,
  level = "good",
  label = "Good",
  symbol = "+",
  overrides = {},
) {
  return {
    score,
    level,
    label,
    symbol,
    message: null,
    note: null,
    confirm: "none",
    ...overrides,
  };
}

function makeItem(id, kind, name, overrides = {}) {
  return {
    id,
    kind,
    name,
    provider: "example-org",
    trust: "Trust not known",
    tokens: 120,
    ...overrides,
  };
}

function makePreview(requestId, name, items, warning, overrides = {}) {
  return {
    requestId,
    name,
    items,
    warning,
    ...overrides,
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

test("compares shared, unique, exact-match, changed-revision, and unknown-revision items without combining or inferring trust", () => {
  const beltPreview = makePreview(
    "req-belt",
    "Site check belt",
    [
      makeItem("b1", "skill", "lint", { trust: "Maintainer signed" }),
      makeItem("b2", "skill", "audit", { trust: "Trust not known" }),
      makeItem("b3", "tool", "check_links", { trust: "Local config" }),
      makeItem("b4", "skill", "belt-only", { trust: "Trust not known" }),
    ],
    makeWarning("42", "warning", "Warning", "!", {
      note: "Estimate: item sizes are estimated.",
    }),
  );

  const itemsPreview = makePreview(
    "req-items",
    "Selected search hits",
    [
      makeItem("i1", "skill", "lint", { trust: "Trust not known" }),
      makeItem("i2", "skill", "audit", { trust: "Trust not known" }),
      makeItem("i3", "tool", "check_links", { trust: "Local config" }),
      makeItem("i4", "skill", "hit-only", { trust: "Trust not known" }),
      // Duplicate identity inside the same option should still show shared item once.
      makeItem("i1-dup", "skill", "lint", { trust: "Trust not known" }),
    ],
    makeWarning("28", "good", "Good", "+"),
  );

  const input = {
    belt: {
      label: "Whole belt",
      selectionKey: "belt:site-check@1",
      preview: beltPreview,
      identities: new Map([
        [
          "b1",
          {
            identity: "skill:github.com/example-org/tools/skills/lint",
            revision: "aaa111",
          },
        ],
        [
          "b2",
          {
            identity: "skill:github.com/example-org/tools/skills/audit",
            revision: "bbb111",
          },
        ],
        [
          "b3",
          {
            identity: "tool:npm:@example-org/site@1.0.0#check_links",
            revision: null,
          },
        ],
        [
          "b4",
          {
            identity: "skill:github.com/example-org/tools/skills/belt-only",
            revision: "ddd111",
          },
        ],
      ]),
    },
    items: {
      label: "Individual hits",
      selectionKey: "items:hit-set-1",
      preview: itemsPreview,
      identities: new Map([
        [
          "i1",
          {
            identity: "skill:github.com/example-org/tools/skills/lint",
            revision: "aaa111",
          },
        ],
        [
          "i1-dup",
          {
            identity: "skill:github.com/example-org/tools/skills/lint",
            revision: "aaa111",
          },
        ],
        [
          "i2",
          {
            identity: "skill:github.com/example-org/tools/skills/audit",
            revision: "bbb222",
          },
        ],
        [
          "i3",
          {
            identity: "tool:npm:@example-org/site@1.0.0#check_links",
            revision: null,
          },
        ],
        [
          "i4",
          {
            identity: "skill:github.com/example-org/tools/skills/hit-only",
            revision: "eee111",
          },
        ],
      ]),
    },
  };

  const before = structuredClone({
    beltName: beltPreview.name,
    beltItems: beltPreview.items,
    beltWarning: beltPreview.warning,
    itemsName: itemsPreview.name,
    itemsItems: itemsPreview.items,
    itemsWarning: itemsPreview.warning,
  });

  const { summary, section } = pickerSelectionOverlapReviewView(input);

  assert.equal(summary.status, "resolved");
  assert.equal(summary.combined, false);
  assert.equal(summary.trustInferred, false);
  assert.equal(summary.loadInvoked, false);
  assert.equal(summary.beltPartial, false);
  assert.deepEqual(summary.beltScore, beltPreview.warning);
  assert.deepEqual(summary.itemsScore, itemsPreview.warning);

  // Each shared identity appears exactly once.
  assert.equal(summary.shared.length, 3);
  const byIdentity = new Map(
    summary.shared.map((entry) => [entry.identity, entry]),
  );
  assert.equal(
    byIdentity.get("skill:github.com/example-org/tools/skills/lint")?.match,
    "exact-match",
  );
  assert.deepEqual(
    byIdentity.get("skill:github.com/example-org/tools/skills/lint")
      ?.itemsItemIds,
    ["i1", "i1-dup"],
  );
  assert.equal(
    byIdentity.get("skill:github.com/example-org/tools/skills/audit")?.match,
    "changed-revision",
  );
  assert.equal(
    byIdentity.get("skill:github.com/example-org/tools/skills/audit")
      ?.beltRevision,
    "bbb111",
  );
  assert.equal(
    byIdentity.get("skill:github.com/example-org/tools/skills/audit")
      ?.itemsRevision,
    "bbb222",
  );
  assert.equal(
    byIdentity.get("tool:npm:@example-org/site@1.0.0#check_links")?.match,
    "unknown-revision",
  );

  assert.deepEqual(
    summary.onlyInBelt.map((entry) => entry.identity),
    ["skill:github.com/example-org/tools/skills/belt-only"],
  );
  assert.deepEqual(
    summary.onlyInItems.map((entry) => entry.identity),
    ["skill:github.com/example-org/tools/skills/hit-only"],
  );
  assert.equal(summary.unresolvedItems.length, 0);

  const html = renderNodes([section]);
  assert.match(html, /not combined/i);
  assert.match(html, /no trust is inferred/i);
  assert.match(html, /! Warning: 42/);
  assert.match(html, /\+ Good: 28/);
  assert.match(html, /Estimate: item sizes are estimated\./);
  assert.match(html, /Exact match/);
  assert.match(html, /Changed revision/);
  assert.match(html, /bbb111/);
  assert.match(html, /bbb222/);
  assert.match(html, /Revision unknown/);
  assert.match(html, /belt-only/);
  assert.match(html, /hit-only/);
  assert.doesNotMatch(html, /<form|<input|<button/);

  assert.deepEqual(
    {
      beltName: beltPreview.name,
      beltItems: beltPreview.items,
      beltWarning: beltPreview.warning,
      itemsName: itemsPreview.name,
      itemsItems: itemsPreview.items,
      itemsWarning: itemsPreview.warning,
    },
    before,
  );
});

test("keeps same-name skills in different folders separate when resolver identities differ", () => {
  const beltPreview = makePreview(
    "req-belt",
    "Docs belt",
    [makeItem("b1", "skill", "review", { description: "Folder A review" })],
    makeWarning("15"),
  );
  const itemsPreview = makePreview(
    "req-items",
    "Individual hits",
    [makeItem("i1", "skill", "review", { description: "Folder B review" })],
    makeWarning("18"),
  );

  const { summary, section } = pickerSelectionOverlapReviewView({
    belt: {
      label: "Whole belt",
      selectionKey: "belt:docs",
      preview: beltPreview,
      identities: new Map([
        [
          "b1",
          {
            identity: "github.com/org/repo/skills/frontend/review",
            revision: "rev-1",
          },
        ],
      ]),
    },
    items: {
      label: "Individual hits",
      selectionKey: "items:review-hit",
      preview: itemsPreview,
      identities: new Map([
        [
          "i1",
          {
            identity: "github.com/org/repo/skills/backend/review",
            revision: "rev-1",
          },
        ],
      ]),
    },
  });

  assert.equal(summary.status, "resolved");
  assert.equal(summary.shared.length, 0);
  assert.equal(summary.onlyInBelt.length, 1);
  assert.equal(summary.onlyInItems.length, 1);
  assert.equal(
    summary.onlyInBelt[0].identity,
    "github.com/org/repo/skills/frontend/review",
  );
  assert.equal(
    summary.onlyInItems[0].identity,
    "github.com/org/repo/skills/backend/review",
  );

  const html = renderNodes([section]);
  assert.match(html, /frontend\/review/);
  assert.match(html, /backend\/review/);
});

test("keeps identically named tools on two different servers separate", () => {
  const beltPreview = makePreview(
    "req-belt",
    "Ops belt",
    [makeItem("b1", "tool", "search", { provider: "server-alpha" })],
    makeWarning("20"),
  );
  const itemsPreview = makePreview(
    "req-items",
    "Individual hits",
    [makeItem("i1", "tool", "search", { provider: "server-beta" })],
    makeWarning("22"),
  );

  const { summary, section } = pickerSelectionOverlapReviewView({
    belt: {
      label: "Whole belt",
      selectionKey: "belt:ops",
      preview: beltPreview,
      identities: new Map([
        [
          "b1",
          {
            identity: "npm:@alpha/tools@1.0.0#search",
            revision: "sha256:1111",
          },
        ],
      ]),
    },
    items: {
      label: "Individual hits",
      selectionKey: "items:search-hit",
      preview: itemsPreview,
      identities: new Map([
        [
          "i1",
          { identity: "npm:@beta/tools@1.0.0#search", revision: "sha256:1111" },
        ],
      ]),
    },
  });

  assert.equal(summary.status, "resolved");
  assert.equal(summary.shared.length, 0);
  assert.equal(summary.onlyInBelt.length, 1);
  assert.equal(summary.onlyInItems.length, 1);
  assert.equal(summary.onlyInBelt[0].identity, "npm:@alpha/tools@1.0.0#search");
  assert.equal(summary.onlyInItems[0].identity, "npm:@beta/tools@1.0.0#search");

  const html = renderNodes([section]);
  assert.match(html, /npm:@alpha\/tools@1\.0\.0#search/);
  assert.match(html, /npm:@beta\/tools@1\.0\.0#search/);
});

test("marks a partial belt clearly and reports unavailable belt members", () => {
  const beltPreview = makePreview(
    "req-belt",
    "Release belt",
    [
      makeItem("b1", "skill", "check-links"),
      makeItem("b2", "skill", "deploy-notes", {
        unavailable: "Source offline",
      }),
    ],
    makeWarning("31", "warning", "Warning", "!"),
  );
  const itemsPreview = makePreview(
    "req-items",
    "Individual hits",
    [
      makeItem("i1", "skill", "check-links"),
      makeItem("i2", "skill", "deploy-notes"),
    ],
    makeWarning("35", "warning", "Warning", "!"),
  );

  const { summary, section } = pickerSelectionOverlapReviewView({
    belt: {
      label: "Whole belt",
      selectionKey: "belt:release",
      preview: beltPreview,
      partial: true,
      identities: new Map([
        ["b1", { identity: "skill:org/repo/check-links", revision: "c1" }],
        ["b2", { identity: "skill:org/repo/deploy-notes", revision: "c2" }],
      ]),
    },
    items: {
      label: "Individual hits",
      selectionKey: "items:release-hits",
      preview: itemsPreview,
      identities: new Map([
        ["i1", { identity: "skill:org/repo/check-links", revision: "c1" }],
        ["i2", { identity: "skill:org/repo/deploy-notes", revision: "c3" }],
      ]),
    },
  });

  assert.equal(summary.status, "resolved");
  assert.equal(summary.beltPartial, true);
  assert.equal(summary.shared.length, 2);
  const deploy = summary.shared.find(
    (entry) => entry.identity === "skill:org/repo/deploy-notes",
  );
  assert.equal(deploy?.match, "changed-revision");
  assert.equal(deploy?.beltUnavailable, "Source offline");

  const html = renderNodes([section]);
  assert.match(html, /Partial belt/i);
  assert.match(html, /Source offline/);
});

test("marks comparison unresolved when resolver identities are missing or a preview is pending/failed", () => {
  const resolvedPreview = makePreview(
    "req-belt",
    "Belt",
    [makeItem("b1", "skill", "helper")],
    makeWarning("10"),
  );

  const pendingReview = pickerSelectionOverlapReviewView({
    belt: {
      label: "Whole belt",
      selectionKey: "belt:a",
      preview: resolvedPreview,
      identities: new Map([
        ["b1", { identity: "skill:org/repo/helper", revision: "r1" }],
      ]),
    },
    items: {
      label: "Individual hits",
      selectionKey: "items:a",
      preview: null,
      status: "pending",
      reason: "Resolving selected hits.",
      identities: new Map(),
    },
  });

  assert.equal(pendingReview.summary.status, "unresolved");
  assert.deepEqual(pendingReview.summary.beltScore, resolvedPreview.warning);
  assert.equal(pendingReview.summary.itemsScore, null);
  assert.equal(pendingReview.summary.shared.length, 0);
  const pendingHtml = renderNodes([pendingReview.section]);
  assert.match(pendingHtml, /Comparison unresolved/i);
  assert.match(pendingHtml, /Resolving selected hits\./);

  const missingIdentityReview = reviewSelectionOverlap({
    belt: {
      label: "Whole belt",
      selectionKey: "belt:a",
      preview: resolvedPreview,
      identities: new Map(),
    },
    items: {
      label: "Individual hits",
      selectionKey: "items:a",
      preview: makePreview(
        "req-items",
        "Items",
        [makeItem("i1", "skill", "helper")],
        makeWarning("12"),
      ),
      identities: new Map([
        ["i1", { identity: "skill:org/repo/helper", revision: "r1" }],
      ]),
    },
  });

  assert.equal(missingIdentityReview.status, "unresolved");
  assert.equal(missingIdentityReview.shared.length, 0);
  assert.equal(missingIdentityReview.unresolvedItems.length, 1);
  assert.equal(missingIdentityReview.unresolvedItems[0].itemId, "b1");
  assert.equal(missingIdentityReview.unresolvedItems[0].side, "belt");
});

test("marks comparison unresolved and discards stale results when selection changes while the other preview is pending", async () => {
  const order = createSelectionOverlapReviewOrder();
  const pendingItems1 = deferred();
  const pendingItems2 = deferred();

  const belt1 = makePreview(
    "req-belt-1",
    "Belt 1",
    [makeItem("b1", "skill", "shared")],
    makeWarning("10"),
  );
  const belt2 = makePreview(
    "req-belt-2",
    "Belt 2",
    [makeItem("b2", "skill", "other")],
    makeWarning("40", "warning", "Warning", "!"),
  );
  const items1 = makePreview(
    "req-items-1",
    "Items 1",
    [makeItem("i1", "skill", "shared")],
    makeWarning("12"),
  );
  const items2 = makePreview(
    "req-items-2",
    "Items 2",
    [makeItem("i2", "skill", "other")],
    makeWarning("38", "warning", "Warning", "!"),
  );

  // Start resolving items-1 while belt-1 resolves immediately.
  const belt1Promise = order.resolveBelt("belt-1", async () => ({
    label: "Whole belt",
    selectionKey: "belt-1",
    preview: belt1,
    identities: new Map([
      ["b1", { identity: "skill:org/repo/shared", revision: "r1" }],
    ]),
  }));
  const items1Promise = order.resolveItems(
    "items-1",
    () => pendingItems1.promise,
  );

  await belt1Promise;
  const midReview = order.review();
  assert.equal(midReview.status, "unresolved");
  assert.equal(midReview.shared.length, 0);

  // User changes selection on the belt side while items-1 is still pending.
  await order.resolveBelt("belt-2", async () => ({
    label: "Whole belt",
    selectionKey: "belt-2",
    preview: belt2,
    identities: new Map([
      ["b2", { identity: "skill:org/repo/other", revision: "r2" }],
    ]),
  }));

  // Now the user also starts resolving items-2.
  const items2Promise = order.resolveItems(
    "items-2",
    () => pendingItems2.promise,
  );

  // Old pending items-1 resolves late — must be ignored!
  pendingItems1.resolve({
    label: "Individual hits",
    selectionKey: "items-1",
    preview: items1,
    identities: new Map([
      ["i1", { identity: "skill:org/repo/shared", revision: "r1" }],
    ]),
  });
  const staleResult = await items1Promise;
  assert.equal(staleResult, null);

  const stillPending = order.review();
  assert.equal(stillPending.status, "unresolved");
  assert.equal(stillPending.shared.length, 0);
  assert.deepEqual(stillPending.beltScore, belt2.warning);
  assert.equal(stillPending.itemsScore, null);

  // Current items-2 resolves — now comparison is cleanly resolved for (belt-2, items-2).
  pendingItems2.resolve({
    label: "Individual hits",
    selectionKey: "items-2",
    preview: items2,
    identities: new Map([
      ["i2", { identity: "skill:org/repo/other", revision: "r2" }],
    ]),
  });
  const freshResult = await items2Promise;
  assert.equal(freshResult?.status, "resolved");
  assert.equal(freshResult?.shared.length, 1);
  assert.equal(freshResult?.shared[0].identity, "skill:org/repo/other");
  assert.equal(freshResult?.shared[0].match, "exact-match");
  assert.deepEqual(freshResult?.beltScore, belt2.warning);
  assert.deepEqual(freshResult?.itemsScore, items2.warning);
});

test("escapes untrusted skill names, descriptions, and identities as plain text", () => {
  const xss = '<script>alert("xss")</script>';
  const { section } = pickerSelectionOverlapReviewView({
    belt: {
      label: "Whole belt",
      selectionKey: "belt:xss",
      preview: makePreview(
        "req-belt",
        xss,
        [makeItem("b1", "skill", xss, { description: xss })],
        makeWarning("5"),
      ),
      identities: new Map([["b1", { identity: `id:${xss}`, revision: "r1" }]]),
    },
    items: {
      label: "Individual hits",
      selectionKey: "items:xss",
      preview: makePreview(
        "req-items",
        xss,
        [makeItem("i1", "skill", xss, { description: xss })],
        makeWarning("5"),
      ),
      identities: new Map([["i1", { identity: `id:${xss}`, revision: "r1" }]]),
    },
  });

  const html = renderNodes([section]);
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
});

test("marks comparison unresolved when activeSelectionKey does not match a supplied preview", () => {
  const summary = reviewSelectionOverlap({
    belt: {
      label: "Whole belt",
      selectionKey: "belt-old",
      preview: makePreview(
        "req-belt",
        "Belt old",
        [makeItem("b1", "skill", "a")],
        makeWarning("10"),
      ),
      identities: new Map([
        ["b1", { identity: "skill:org/a", revision: "r1" }],
      ]),
    },
    items: {
      label: "Individual hits",
      selectionKey: "items-current",
      preview: makePreview(
        "req-items",
        "Items current",
        [makeItem("i1", "skill", "a")],
        makeWarning("10"),
      ),
      identities: new Map([
        ["i1", { identity: "skill:org/a", revision: "r1" }],
      ]),
    },
    activeSelectionKey: {
      belt: "belt-new",
      items: "items-current",
    },
  });

  assert.equal(summary.status, "unresolved");
  assert.equal(summary.beltScore, null);
  assert.deepEqual(summary.itemsScore, makeWarning("10"));
  assert.equal(summary.shared.length, 0);
  assert.match(summary.unresolvedReasons.join(" "), /changed/i);
});
