import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewOriginChangesView,
  compareBeltReviewOrigins,
} from "../packages/picker/src/belt-review-origin-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeItem(id, provider, outcome = "approval-required", extra = {}) {
  return {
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
  };
}

function makeRequest(items, requestId = "request-1", belt = "Sample belt") {
  return { requestId, belt, items };
}

function deepFreeze(value) {
  if (value === null || typeof value !== "object") return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze(value[key]);
  }
  return value;
}

test("detects swapped skill folders with same ID, version, provider, and trust", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("skill-a", "Alpha", "approval-required", {
        name: "lint",
        version: "1.2.3",
        trust: "Verified",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/skills",
          path: "skills/lint-a",
        },
      }),
      makeItem("skill-b", "Alpha", "allowed", {
        name: "format",
        version: "1.2.3",
        trust: "Verified",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/skills",
          path: "skills/lint-b",
        },
      }),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("skill-a", "Alpha", "approval-required", {
        name: "lint",
        version: "1.2.3",
        trust: "Verified",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/skills",
          path: "skills/lint-b",
        },
      }),
      makeItem("skill-b", "Alpha", "allowed", {
        name: "format",
        version: "1.2.3",
        trust: "Verified",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/skills",
          path: "skills/lint-a",
        },
      }),
    ]),
  );

  const result = compareBeltReviewOrigins(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.readOnly, true);
  assert.equal(result.answersCarriedForward, 0);
  assert.equal(result.hasOriginChanges, true);
  assert.equal(result.hasMovedOrigins, true);
  assert.equal(result.hasSameVersionOriginMoves, true);
  assert.equal(result.moved.length, 2);
  assert.equal(result.movedSameVersion.length, 2);
  assert.equal(result.newlySupplied.length, 0);
  assert.equal(result.becameMissing.length, 0);
  assert.equal(result.bothMissing.length, 0);

  for (const entry of result.movedSameVersion) {
    assert.equal(entry.originChange, "moved");
    assert.equal(entry.repoChanged, false);
    assert.equal(entry.pathChanged, true);
    assert.equal(entry.sameVersion, true);
    assert.equal(entry.providerChanged, false);
    assert.equal(entry.trustChanged, false);
    assert.equal(entry.requiresReReview, true);
    assert.equal(entry.carriesPreviousAnswer, false);
  }

  const byId = new Map(
    result.movedSameVersion.map((entry) => [entry.id, entry]),
  );
  assert.equal(byId.get("skill-a").questionStatusLabel, "Needs decision");
  assert.equal(byId.get("skill-b").questionStatusLabel, "Covered");

  const view = beltReviewOriginChangesView(previous, current);
  const html = renderNodes(view.body);
  assert.match(html, /Origin moved with same version: 2/);
  assert.match(
    html,
    /Previous origin: Repository: github\.com\/alpha\/skills, Folder: skills\/lint-a/,
  );
  assert.match(
    html,
    /Current origin: Repository: github\.com\/alpha\/skills, Folder: skills\/lint-b/,
  );
  assert.match(html, /Provider: Alpha/);
  assert.match(html, /Trust: Verified/);
  assert.match(html, /Question status: Needs decision/);
  assert.match(html, /Question status: Covered/);
  assert.match(html, /Version unchanged: 1\.2\.3/);
  assert.match(html, /No previous answers were carried forward/);
  assert.doesNotMatch(html, /\bsafe\b/i);
});

test("detects same-named tools moving between different servers while keeping provider and trust constant", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("tool-1", "Beta", "approval-required", {
        kind: "tool",
        name: "search_docs",
        version: "2.0.0",
        trust: "Community",
        origin: { kind: "tool", server: "docs-primary" },
      }),
      makeItem("tool-2", "Beta", "paused", {
        kind: "tool",
        name: "search_docs",
        version: "2.0.0",
        trust: "Community",
        origin: { kind: "tool", server: "docs-archive" },
      }),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("tool-1", "Beta", "approval-required", {
        kind: "tool",
        name: "search_docs",
        version: "2.0.0",
        trust: "Community",
        origin: { kind: "tool", server: "docs-mirror" },
      }),
      makeItem("tool-2", "Beta", "paused", {
        kind: "tool",
        name: "search_docs",
        version: "2.0.0",
        trust: "Community",
        origin: { kind: "tool", server: "docs-archive" },
      }),
    ]),
  );

  const result = compareBeltReviewOrigins(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.moved.length, 1);
  assert.equal(result.movedSameVersion.length, 1);
  assert.equal(result.unchangedOrigin.length, 1);
  assert.equal(result.unchangedCount, 1);

  const entry = result.moved[0];
  assert.equal(entry.id, "tool-1");
  assert.equal(entry.serverChanged, true);
  assert.equal(entry.previousOrigin.label, "Server: docs-primary");
  assert.equal(entry.currentOrigin.label, "Server: docs-mirror");
  assert.equal(entry.providerChanged, false);
  assert.equal(entry.trustChanged, false);
  assert.equal(entry.questionStatus, "ask");
  assert.equal(entry.questionStatusLabel, "Needs decision");
  assert.equal(entry.carriesPreviousAnswer, false);

  const html = renderNodes(beltReviewOriginChangesView(previous, current).body);
  assert.match(html, /Origin moved with same version: 1/);
  assert.match(html, /Previous origin: Server: docs-primary/);
  assert.match(html, /Current origin: Server: docs-mirror/);
  assert.match(html, /Provider: Beta/);
  assert.match(html, /Trust: Community/);
  assert.match(html, /tool-1/);
});

test("separates actual moves from newly supplied, missing, and absent origin evidence", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("moved-repo", "Alpha", "approval-required", {
        origin: {
          kind: "skill",
          repo: "github.com/alpha/old",
          path: "skills/one",
        },
      }),
      makeItem("moved-with-version", "Alpha", "approval-required", {
        version: "1.0.0",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/old",
          path: "skills/two",
        },
      }),
      makeItem("newly-supplied", "Alpha", "approval-required"),
      makeItem("became-missing", "Alpha", "approval-required", {
        origin: {
          kind: "skill",
          repo: "github.com/alpha/repo",
          path: "skills/gone",
        },
      }),
      makeItem("both-missing", "Alpha", "approval-required"),
      makeItem("bad-kind", "Alpha", "approval-required", {
        kind: "tool",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/repo",
          path: "skills/wrong",
        },
      }),
      makeItem("blank-server", "Alpha", "approval-required", {
        kind: "tool",
        origin: { kind: "tool", server: "   " },
      }),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("moved-repo", "Alpha", "approval-required", {
        origin: {
          kind: "skill",
          repo: "github.com/alpha/new",
          path: "skills/one",
        },
      }),
      makeItem("moved-with-version", "Alpha", "approval-required", {
        version: "2.0.0",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/new",
          path: "skills/two",
        },
      }),
      makeItem("newly-supplied", "Alpha", "approval-required", {
        origin: {
          kind: "skill",
          repo: "github.com/alpha/repo",
          path: "skills/now-known",
        },
      }),
      makeItem("became-missing", "Alpha", "approval-required"),
      makeItem("both-missing", "Alpha", "approval-required"),
      makeItem("bad-kind", "Alpha", "approval-required", {
        kind: "tool",
        origin: { kind: "tool", server: "fixed-server" },
      }),
      makeItem("blank-server", "Alpha", "approval-required", {
        kind: "tool",
        origin: { kind: "tool", server: "   " },
      }),
    ]),
  );

  const result = compareBeltReviewOrigins(previous, current);
  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.movedSameVersion.map((entry) => entry.id),
    ["moved-repo"],
  );
  assert.deepEqual(
    result.moved.map((entry) => entry.id),
    ["moved-repo", "moved-with-version"],
  );
  assert.equal(result.moved[0].repoChanged, true);
  assert.equal(result.moved[0].pathChanged, false);
  assert.deepEqual(
    result.newlySupplied.map((entry) => entry.id),
    ["bad-kind", "newly-supplied"],
  );
  assert.deepEqual(
    result.becameMissing.map((entry) => entry.id),
    ["became-missing"],
  );
  assert.deepEqual(
    result.bothMissing.map((entry) => entry.id),
    ["blank-server", "both-missing"],
  );

  const html = renderNodes(beltReviewOriginChangesView(previous, current).body);
  assert.match(html, /Origin moved with same version: 1/);
  assert.match(html, /Origin moved with version change: 1/);
  assert.match(html, /Origin details newly supplied: 2/);
  assert.match(html, /Origin details missing: 1/);
  assert.match(html, /Origin details absent in both snapshots: 2/);
  assert.match(html, /Origin details do not match item kind/);
  assert.match(html, /Tool origin is missing server name/);
});

test("treats reordered rows with identical origins as unchanged", () => {
  const first = makeItem("item-1", "Alpha", "approval-required", {
    origin: {
      kind: "skill",
      repo: "github.com/alpha/repo",
      path: "skills/one",
    },
  });
  const second = makeItem("item-2", "Beta", "allowed", {
    kind: "tool",
    origin: { kind: "tool", server: "beta-tools" },
  });

  const previous = deepFreeze(makeRequest([first, second]));
  const current = deepFreeze(makeRequest([second, first]));

  const result = compareBeltReviewOrigins(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.reordered, true);
  assert.equal(result.hasOriginChanges, false);
  assert.equal(result.hasMovedOrigins, false);
  assert.equal(result.unchangedCount, 2);

  const html = renderNodes(beltReviewOriginChangesView(previous, current).body);
  assert.match(html, /Items were only reordered\. No supplied origins changed/);
});

test("still detects an origin move when rows are reordered", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("item-1", "Alpha", "approval-required", {
        origin: {
          kind: "skill",
          repo: "github.com/alpha/repo",
          path: "skills/one",
        },
      }),
      makeItem("item-2", "Beta", "approval-required", {
        kind: "tool",
        origin: { kind: "tool", server: "server-a" },
      }),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("item-2", "Beta", "approval-required", {
        kind: "tool",
        origin: { kind: "tool", server: "server-b" },
      }),
      makeItem("item-1", "Alpha", "approval-required", {
        origin: {
          kind: "skill",
          repo: "github.com/alpha/repo",
          path: "skills/one",
        },
      }),
    ]),
  );

  const result = compareBeltReviewOrigins(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.reordered, true);
  assert.equal(result.hasSameVersionOriginMoves, true);
  assert.deepEqual(
    result.movedSameVersion.map((entry) => entry.id),
    ["item-2"],
  );
});

test("reuses compareBeltReviewSnapshots for different requests, duplicate IDs, additions, and removals", () => {
  const previousDiff = deepFreeze(
    makeRequest([makeItem("item-1", "Alpha")], "req-1", "Belt A"),
  );
  const currentDiff = deepFreeze(
    makeRequest([makeItem("item-1", "Alpha")], "req-2", "Belt A"),
  );
  const diffResult = compareBeltReviewOrigins(previousDiff, currentDiff);
  assert.equal(diffResult.status, "different-request");
  assert.equal(diffResult.readOnly, true);
  assert.equal(diffResult.answersCarriedForward, 0);
  assert.equal(diffResult.requiresFreshView, true);

  const diffView = beltReviewOriginChangesView(previousDiff, currentDiff);
  assert.match(renderNodes(diffView.body), /Fresh review view required/);
  assert.match(diffView.announcement ?? "", /different approval requests/);

  const previousDup = deepFreeze(
    makeRequest([makeItem("dup-1", "Alpha"), makeItem("dup-1", "Beta")]),
  );
  const currentOk = deepFreeze(makeRequest([makeItem("dup-1", "Alpha")]));
  const dupResult = compareBeltReviewOrigins(previousDup, currentOk);
  assert.equal(dupResult.status, "ambiguous-snapshot");
  assert.equal(dupResult.requiresFreshView, true);
  assert.deepEqual(dupResult.duplicateIds, ["dup-1"]);

  const dupView = beltReviewOriginChangesView(previousDup, currentOk);
  const dupHtml = renderNodes(dupView.body);
  assert.match(dupHtml, /Origin comparison unavailable/);
  assert.match(dupHtml, /dup-1/);
  assert.doesNotMatch(dupHtml, /Review new items in Sample belt/);

  const prevAddRem = deepFreeze(
    makeRequest([makeItem("removed-item", "Alpha")]),
  );
  const currAddRem = deepFreeze(makeRequest([makeItem("added-item", "Beta")]));
  const addRemResult = compareBeltReviewOrigins(prevAddRem, currAddRem);
  assert.equal(addRemResult.status, "compared");
  assert.deepEqual(
    addRemResult.added.map((entry) => entry.id),
    ["added-item"],
  );
  assert.deepEqual(
    addRemResult.removed.map((entry) => entry.id),
    ["removed-item"],
  );

  const addRemHtml = renderNodes(
    beltReviewOriginChangesView(prevAddRem, currAddRem).body,
  );
  assert.match(addRemHtml, /Added to request: 1/);
  assert.match(addRemHtml, /Removed from request: 1/);
});
