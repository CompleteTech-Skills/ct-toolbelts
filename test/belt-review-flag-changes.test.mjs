import test from "node:test";
import assert from "node:assert/strict";
import {
  beltReviewFlagChangesView,
  compareBeltReviewFlags,
} from "../packages/picker/src/belt-review-flag-changes.ts";
import { renderNodes } from "../packages/picker/src/picker-view.ts";

function makeItem(id, provider, outcome = "blocked", extra = {}) {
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

test("detects added and cleared flags when an item stays in the same blocked bucket", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("blocked-skill", "Alpha", "paused", {
        flags: ["Flag A", "Flag B"],
        origin: {
          kind: "skill",
          repo: "github.com/alpha/repo",
          path: "skills/blocked",
        },
      }),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("blocked-skill", "Alpha", "paused", {
        flags: ["Flag B", "Flag C"],
        origin: {
          kind: "skill",
          repo: "github.com/alpha/repo",
          path: "skills/blocked",
        },
      }),
    ]),
  );

  const result = compareBeltReviewFlags(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.readOnly, true);
  assert.equal(result.hasLabelChanges, true);
  assert.equal(result.hasVersionChanges, false);
  assert.equal(result.hasChanges, true);
  assert.equal(result.reorderedFlagsOnly, false);

  assert.equal(result.flagChanged.length, 1);
  const entry = result.flagChanged[0];
  assert.equal(entry.id, "blocked-skill");
  assert.equal(entry.bucketChanged, false);
  assert.equal(entry.previousBucket, "blocked");
  assert.equal(entry.currentBucket, "blocked");
  assert.deepEqual(entry.addedFlags, ["Flag C"]);
  assert.deepEqual(entry.clearedFlags, ["Flag A"]);
  assert.equal(entry.trustChanged, false);
  assert.equal(entry.versionChanged, false);

  const html = renderNodes(beltReviewFlagChangesView(previous, current).body);
  assert.match(html, /Flag and trust label changes/);
  assert.match(html, /<h3>Alpha<\/h3>/);
  assert.match(html, /Added flags: Flag C/);
  assert.match(html, /Cleared flags: Flag A/);
  assert.match(html, /Current decision: paused \(paused reason\)/);
  assert.match(html, /Review group unchanged: blocked/);
  assert.match(html, /Trust unchanged: Community/);
  assert.match(html, /Version unchanged: v1\.0\.0/);
  assert.match(html, /github\.com\/alpha\/repo \(skills\/blocked\)/);
  assert.match(html, /No decisions were made/);
  assert.doesNotMatch(html, /\bsafe\b/i);
});

test("distinguishes a changed trust label from a changed version", () => {
  const previous = deepFreeze(
    makeRequest([
      makeItem("trust-only", "Alpha", "approval-required", {
        trust: "Community",
        version: "v1.0.0",
      }),
      makeItem("version-only", "Alpha", "approval-required", {
        trust: "Verified",
        version: "v1.0.0",
      }),
      makeItem("both-changed", "Beta", "allowed", {
        trust: "Community",
        version: "v1.0.0",
      }),
    ]),
  );
  const current = deepFreeze(
    makeRequest([
      makeItem("trust-only", "Alpha", "approval-required", {
        trust: "Verified",
        version: "v1.0.0",
      }),
      makeItem("version-only", "Alpha", "approval-required", {
        trust: "Verified",
        version: "v2.0.0",
      }),
      makeItem("both-changed", "Beta", "allowed", {
        trust: "Not verified",
        version: "v1.1.0",
      }),
    ]),
  );

  const result = compareBeltReviewFlags(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.hasLabelChanges, true);
  assert.equal(result.hasVersionChanges, true);
  assert.deepEqual(
    result.trustChanged.map(({ id }) => id),
    ["trust-only", "both-changed"],
  );
  assert.deepEqual(
    result.versionChanged.map(({ id }) => id),
    ["version-only", "both-changed"],
  );

  const html = renderNodes(beltReviewFlagChangesView(previous, current).body);
  assert.match(
    html,
    /trust-only[\s\S]*Trust changed: Community → Verified[\s\S]*Version unchanged: v1\.0\.0/,
  );
  assert.match(
    html,
    /version-only[\s\S]*Trust unchanged: Verified[\s\S]*Version changed: v1\.0\.0 → v2\.0\.0/,
  );
  assert.match(
    html,
    /both-changed[\s\S]*Trust changed: Community → Not verified[\s\S]*Version changed: v1\.0\.0 → v1\.1\.0/,
  );
});

test("treats reordered flags and duplicate flag entries as no label change", () => {
  const previous = makeRequest([
    makeItem("same-flags", "Alpha", "approval-required", {
      flags: ["Warn B", "Warn A", "Warn B"],
    }),
  ]);
  const current = makeRequest([
    makeItem("same-flags", "Alpha", "approval-required", {
      flags: ["Warn A", "Warn B"],
    }),
  ]);

  const result = compareBeltReviewFlags(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.hasChanges, false);
  assert.equal(result.hasLabelChanges, false);
  assert.equal(result.reorderedFlagsOnly, true);
  assert.equal(result.unchangedCount, 1);
  assert.deepEqual(result.flagChanged, []);
  assert.deepEqual(
    result.reorderedOnly.map(({ id }) => id),
    ["same-flags"],
  );

  const html = renderNodes(beltReviewFlagChangesView(previous, current).body);
  assert.match(html, /Flags were only reordered/);
  assert.doesNotMatch(html, /Added flags:/);
  assert.doesNotMatch(html, /Cleared flags:/);
});

test("matches duplicate names across providers by stable identity only", () => {
  const previous = makeRequest([
    makeItem("id-alpha", "Alpha", "approval-required", {
      kind: "tool",
      name: "shared-name",
      flags: ["Alpha old"],
      origin: { kind: "tool", server: "alpha-srv" },
    }),
    makeItem("id-beta", "Beta", "approval-required", {
      kind: "tool",
      name: "shared-name",
      flags: ["Beta keep"],
      origin: { kind: "tool", server: "beta-srv" },
    }),
  ]);
  const current = makeRequest([
    makeItem("id-alpha", "Alpha", "approval-required", {
      kind: "tool",
      name: "shared-name",
      flags: ["Alpha new"],
      origin: { kind: "tool", server: "alpha-srv" },
    }),
    makeItem("id-beta", "Beta", "approval-required", {
      kind: "tool",
      name: "shared-name",
      flags: ["Beta keep"],
      origin: { kind: "tool", server: "beta-srv" },
    }),
  ]);

  const result = compareBeltReviewFlags(previous, current);
  assert.equal(result.status, "compared");
  assert.deepEqual(
    result.flagChanged.map(({ id, provider, addedFlags, clearedFlags }) => ({
      id,
      provider,
      addedFlags,
      clearedFlags,
    })),
    [
      {
        id: "id-alpha",
        provider: "Alpha",
        addedFlags: ["Alpha new"],
        clearedFlags: ["Alpha old"],
      },
    ],
  );
  assert.equal(result.unchangedCount, 1);

  const html = renderNodes(beltReviewFlagChangesView(previous, current).body);
  assert.match(
    html,
    /id-alpha[\s\S]*Origin: alpha-srv[\s\S]*Added flags: Alpha new[\s\S]*Cleared flags: Alpha old/,
  );
  assert.doesNotMatch(html, /Cleared flags: Beta keep/);
  assert.doesNotMatch(html, /Added flags: Beta keep/);
});

test("reports removed items and missing origins without fabricating cleared flags", () => {
  const previous = makeRequest([
    makeItem("removed-item", "Beta", "paused", {
      trust: "Community",
      version: "v0.9.0",
      flags: ["Old warning"],
    }),
    makeItem("no-origin", null, "approval-required", {
      flags: ["Needs check"],
    }),
  ]);
  const current = makeRequest([
    makeItem("no-origin", null, "approval-required", {
      flags: ["Needs check", "New warning"],
    }),
  ]);

  const result = compareBeltReviewFlags(previous, current);
  assert.equal(result.status, "compared");
  assert.equal(result.removed.length, 1);
  assert.equal(result.removed[0].id, "removed-item");
  assert.deepEqual(result.removed[0].previousFlags, ["Old warning"]);
  assert.deepEqual(result.removed[0].clearedFlags, []);
  assert.equal(result.removed[0].origin, null);
  assert.equal(result.removed[0].originKnown, false);

  assert.equal(result.flagChanged.length, 1);
  assert.equal(result.flagChanged[0].id, "no-origin");
  assert.equal(result.flagChanged[0].originKnown, false);
  assert.deepEqual(result.flagChanged[0].addedFlags, ["New warning"]);

  assert.deepEqual(
    result.providers.map(({ label }) => label),
    ["Beta", "Provider not known"],
  );

  const html = renderNodes(beltReviewFlagChangesView(previous, current).body);
  assert.ok(
    html.indexOf("<h3>Beta</h3>") < html.indexOf("<h3>Provider not known</h3>"),
  );
  assert.match(html, /Removed from request/);
  assert.match(html, /Previous flags: Old warning/);
  assert.doesNotMatch(html, /Cleared flags: Old warning/);
  assert.match(html, /Origin: Origin not supplied/);
  assert.match(html, /Added flags: New warning/);
});

test("fails closed on duplicate identifiers and flags different requests", () => {
  const previous = makeRequest([makeItem("one", "Alpha", "paused")], "req-1");
  const different = makeRequest(
    [makeItem("one", "Alpha", "approval-required")],
    "req-2",
  );
  const diffResult = compareBeltReviewFlags(previous, different);
  assert.equal(diffResult.status, "different-request");
  assert.equal(diffResult.requiresFreshView, true);
  assert.deepEqual(diffResult.providers, []);

  const diffHtml = renderNodes(
    beltReviewFlagChangesView(previous, different).body,
  );
  assert.match(diffHtml, /Fresh review view required/);
  assert.doesNotMatch(diffHtml, /Flag and trust label changes/);

  const ambiguous = makeRequest([
    makeItem("dup", "Alpha", "paused", { flags: ["A"] }),
    makeItem("dup", "Alpha", "paused", { flags: ["B"] }),
  ]);
  const ambResult = compareBeltReviewFlags(previous, ambiguous);
  assert.equal(ambResult.status, "ambiguous-snapshot");
  assert.deepEqual(ambResult.duplicateIds, ["dup"]);

  const ambHtml = renderNodes(
    beltReviewFlagChangesView(previous, ambiguous).body,
  );
  assert.match(ambHtml, /Review comparison unavailable/);
  assert.doesNotMatch(ambHtml, /approve-belt/);
});

test("preserves the existing approval form and escapes hostile strings", () => {
  const previous = makeRequest([
    makeItem("id-<1>", "<provider>", "approval-required", {
      name: "<script>bad()</script>",
      trust: "<b>old</b>",
      flags: ["<img src=x onerror=1>"],
      version: "v1",
    }),
  ]);
  const current = makeRequest([
    makeItem("id-<1>", "<provider>", "approval-required", {
      name: "<script>bad()</script>",
      trust: "<i>new</i>",
      flags: ["<svg onload=2>"],
      version: "v2",
    }),
  ]);

  const view = beltReviewFlagChangesView(previous, current);
  const html = renderNodes(view.body);
  assert.equal(
    (html.match(/name="action" value="approve-belt"/g) ?? []).length,
    1,
  );
  assert.equal(
    (html.match(/name="action" value="refuse-belt"/g) ?? []).length,
    1,
  );
  assert.match(html, /&lt;script&gt;bad\(\)&lt;\/script&gt;/);
  assert.match(html, /&lt;b&gt;old&lt;\/b&gt; → &lt;i&gt;new&lt;\/i&gt;/);
  assert.match(html, /Added flags: &lt;svg onload=2&gt;/);
  assert.match(html, /Cleared flags: &lt;img src=x onerror=1&gt;/);
  assert.doesNotMatch(html, /<script>|<img|<svg|<b>old/);
});
