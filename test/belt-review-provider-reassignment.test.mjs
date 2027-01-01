import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewProviderReassignmentView,
  compareBeltReviewProviders,
} from "../packages/picker/src/belt-review-provider-reassignment.ts";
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

function countOccurrences(haystack, needle) {
  return haystack.split(needle).length - 1;
}

test("distinguishes unknown-to-known, known-to-known, and known-to-unknown moves and shows each change once", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("item-unknown-to-known", null, "approval-required", {
        trust: "Unverified",
        flags: ["Flag A"],
      }),
      makeItem("item-known-to-known", "Alpha", "approval-required", {
        version: "v1.0.0",
        trust: "Community",
        flags: ["Flag B"],
      }),
      makeItem("item-known-to-unknown", "Beta", "approval-required", {
        trust: "Community",
        flags: [],
      }),
      makeItem("item-stays", "Alpha", "approval-required"),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("item-unknown-to-known", "Gamma", "approval-required", {
        trust: "Unverified",
        flags: ["Flag A"],
      }),
      makeItem("item-known-to-known", "Beta", "approval-required", {
        version: "v1.2.0",
        trust: "Verified",
        flags: ["Flag B", "Flag C"],
      }),
      makeItem("item-known-to-unknown", null, "approval-required", {
        trust: "Community",
        flags: [],
      }),
      makeItem("item-stays", "Alpha", "approval-required"),
    ]),
  );

  const result = compareBeltReviewProviders(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.readOnly, true);
  assert.equal(result.hasReassignments, true);
  assert.equal(result.requiresFreshView, false);
  assert.equal(result.unchangedProviderCount, 1);

  assert.deepEqual(
    result.unknownToKnown.map((e) => e.id),
    ["item-unknown-to-known"],
  );
  assert.deepEqual(
    result.knownToKnown.map((e) => e.id),
    ["item-known-to-known"],
  );
  assert.deepEqual(
    result.knownToUnknown.map((e) => e.id),
    ["item-known-to-unknown"],
  );
  assert.equal(result.reassignments.length, 3);

  const view = beltReviewProviderReassignmentView(previous, current);
  const html = renderNodes(view.body);
  const summaryEnd = html.indexOf("Review new items in Sample belt.");
  assert.ok(summaryEnd > 0);
  const summaryHtml = html.slice(0, summaryEnd);

  assert.match(summaryHtml, /Unknown provider became known: 1/);
  assert.match(summaryHtml, /Moved between known providers: 1/);
  assert.match(summaryHtml, /Known provider became unknown: 1/);
  assert.match(summaryHtml, /Provider not known → Gamma/);
  assert.match(summaryHtml, /Alpha → Beta/);
  assert.match(summaryHtml, /Beta → Provider not known/);
  assert.match(summaryHtml, /Version: v1\.0\.0 → v1\.2\.0/);
  assert.match(summaryHtml, /Trust: Community → Verified/);
  assert.match(summaryHtml, /Flags: Flag B, Flag C/);
  assert.match(
    summaryHtml,
    /No ownership was inferred, no trust labels were changed, and no answers were submitted\./,
  );

  // Each reassigned item appears exactly once in the summary section.
  assert.equal(countOccurrences(summaryHtml, "(item-unknown-to-known)"), 1);
  assert.equal(countOccurrences(summaryHtml, "(item-known-to-known)"), 1);
  assert.equal(countOccurrences(summaryHtml, "(item-known-to-unknown)"), 1);
  assert.equal(countOccurrences(summaryHtml, "(item-stays)"), 0);

  // Current beltApprovalView remains intact.
  assert.match(html, /Items needing approval: 4/);
  assert.doesNotMatch(html, /\bsafe\b/i);
});

test("keeps equal display names distinct by stable identity and shows origin when supplied", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("skill-id-1", "Alpha", "approval-required", {
        name: "lint-check",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/tools",
          path: "skills/lint-check",
        },
      }),
      makeItem("skill-id-2", "Beta", "approval-required", {
        name: "lint-check",
        origin: {
          kind: "skill",
          repo: "github.com/beta/tools",
          path: "skills/lint-check",
        },
      }),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("skill-id-1", "Gamma", "approval-required", {
        name: "lint-check",
        origin: {
          kind: "skill",
          repo: "github.com/alpha/tools",
          path: "skills/lint-check",
        },
      }),
      makeItem("skill-id-2", "Beta", "approval-required", {
        name: "lint-check",
        origin: {
          kind: "skill",
          repo: "github.com/beta/tools",
          path: "skills/lint-check",
        },
      }),
    ]),
  );

  const result = compareBeltReviewProviders(previous, current);
  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.reassignments.map((e) => e.id),
    ["skill-id-1"],
  );
  assert.equal(result.unchangedProviderCount, 1);

  const html = renderNodes(
    beltReviewProviderReassignmentView(previous, current).body,
  );
  const summaryHtml = html.slice(
    0,
    html.indexOf("Review new items in Sample belt."),
  );
  assert.match(summaryHtml, /\(skill-id-1\)/);
  assert.doesNotMatch(summaryHtml, /\(skill-id-2\)/);
  assert.match(summaryHtml, /github\.com\/alpha\/tools \(skills\/lint-check\)/);
  assert.match(summaryHtml, /Alpha → Gamma/);
});

test("reports a newly blocked reassigned member without double-listing it", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("item-blocked", "Alpha", "approval-required", {
        trust: "Community",
        flags: ["Flag 1"],
      }),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("item-blocked", "Beta", "paused", {
        trust: "Community",
        flags: ["Flag 1", "Scan failed"],
      }),
    ]),
  );

  const result = compareBeltReviewProviders(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.reassignments.length, 1);
  assert.equal(result.newlyBlockedReassignments.length, 1);
  assert.equal(result.newlyBlockedReassignments[0].id, "item-blocked");
  assert.equal(result.newlyBlockedReassignments[0].newlyBlocked, true);
  assert.equal(result.newlyBlockedReassignments[0].previousBucket, "ask");
  assert.equal(result.newlyBlockedReassignments[0].currentBucket, "blocked");
  assert.deepEqual(result.currentCounts, { ask: 0, covered: 0, blocked: 1 });

  const html = renderNodes(
    beltReviewProviderReassignmentView(previous, current).body,
  );
  const summaryHtml = html.slice(
    0,
    html.indexOf("Review new items in Sample belt."),
  );
  assert.equal(countOccurrences(summaryHtml, "(item-blocked)"), 1);
  assert.match(
    summaryHtml,
    /Category: Blocked items \(newly blocked; was Items needing approval\)/,
  );
  assert.match(summaryHtml, /Flags: Flag 1, Scan failed/);
  assert.match(summaryHtml, /Current decision: paused \(paused reason\)/);
  assert.match(html, /Blocked items: 1/);
  assert.doesNotMatch(html, /Items needing approval:/);
});

test("never asks again about a covered item that changes provider", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("covered-item", null, "allowed", {
        trust: "Verified",
        version: "v2.0.0",
        flags: ["Previously reviewed"],
      }),
      makeItem("ask-item", "Alpha", "approval-required"),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("covered-item", "Alpha", "allowed", {
        trust: "Verified",
        version: "v2.0.0",
        flags: ["Previously reviewed"],
      }),
      makeItem("ask-item", "Alpha", "approval-required"),
    ]),
  );

  const result = compareBeltReviewProviders(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.unknownToKnown.length, 1);
  assert.equal(result.unknownToKnown[0].isCovered, true);
  assert.deepEqual(result.currentCounts, { ask: 1, covered: 1, blocked: 0 });

  const html = renderNodes(
    beltReviewProviderReassignmentView(previous, current).body,
  );
  const summaryHtml = html.slice(
    0,
    html.indexOf("Review new items in Sample belt."),
  );
  assert.equal(countOccurrences(summaryHtml, "(covered-item)"), 1);
  assert.match(summaryHtml, /Category: Covered items \(not asked again\)/);
  assert.match(html, /Covered items: 1/);
  assert.match(html, /Items needing approval: 1/);
  assert.match(html, /Approve these 1 items/);
  assert.doesNotMatch(html, /value="\[&quot;covered-item&quot;/);
});

test("handles provider order changes without reassignment", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("alpha-1", "Alpha", "approval-required"),
      makeItem("beta-1", "Beta", "approval-required"),
      makeItem("gamma-1", null, "allowed"),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("gamma-1", null, "allowed"),
      makeItem("beta-1", "Beta", "approval-required"),
      makeItem("alpha-1", "Alpha", "approval-required"),
    ]),
  );

  const result = compareBeltReviewProviders(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.hasReassignments, false);
  assert.equal(result.providerOrderChanged, true);
  assert.equal(result.reassignments.length, 0);
  assert.equal(result.unchangedProviderCount, 3);

  const html = renderNodes(
    beltReviewProviderReassignmentView(previous, current).body,
  );
  assert.match(
    html,
    /Provider order changed without any item moving between provider groups\./,
  );
  assert.doesNotMatch(html, /Unknown provider became known/);
  assert.doesNotMatch(html, /Moved between known providers/);
});

test("refuses to compare an unrelated request and requires a fresh review view", () => {
  const previous = deepFreeze(
    makeRequest(
      [makeItem("shared-id", "Alpha", "approval-required")],
      "request-1",
      "Belt One",
    ),
  );
  const current = deepFreeze(
    makeRequest(
      [makeItem("shared-id", "Beta", "approval-required")],
      "request-2",
      "Belt Two",
    ),
  );

  const result = compareBeltReviewProviders(previous, current);
  assert.equal(result.status, "different-request");
  assert.equal(result.readOnly, true);
  assert.equal(result.requiresFreshView, true);
  assert.equal(result.previousRequestId, "request-1");
  assert.equal(result.currentRequestId, "request-2");
  assert.equal(result.reassignments.length, 0);

  const view = beltReviewProviderReassignmentView(previous, current);
  const html = renderNodes(view.body);
  assert.match(html, /Fresh review view required/);
  assert.match(html, /Belt One \(request-1\)/);
  assert.match(html, /Belt Two \(request-2\)/);
  assert.match(view.announcement ?? "", /different approval requests/);
  assert.match(html, /Review new items in Belt Two\./);
});

test("fails closed on duplicate item identifiers", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("dup-id", "Alpha", "approval-required"),
      makeItem("dup-id", "Beta", "approval-required"),
    ]),
  );
  const current = deepFreeze(
    makeRequest([makeItem("dup-id", "Alpha", "approval-required")]),
  );

  const result = compareBeltReviewProviders(previous, current);
  assert.equal(result.status, "ambiguous-snapshot");
  assert.equal(result.requiresFreshView, true);
  assert.deepEqual(result.duplicateIds, ["dup-id"]);

  const view = beltReviewProviderReassignmentView(previous, current);
  const html = renderNodes(view.body);
  assert.match(html, /Provider reassignment review unavailable/);
  assert.match(html, /Duplicate item identifiers: dup-id\./);
  assert.doesNotMatch(html, /Approve these/);
});

test("disambiguates a supplied provider literally named 'Provider not known'", () => {
  const previous = deepFreeze(
    makeRequest([makeItem("collision-item", null, "approval-required")]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("collision-item", "Provider not known", "approval-required"),
      makeItem("still-unknown", null, "allowed"),
    ]),
  );

  const result = compareBeltReviewProviders(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.unknownToKnown.length, 1);
  assert.equal(
    result.unknownToKnown[0].previousProviderLabel,
    "Provider not known",
  );
  assert.match(
    result.unknownToKnown[0].currentProviderLabel,
    /Provider not known \(named provider\)/,
  );
});
