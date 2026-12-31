import test from "node:test";
import assert from "node:assert/strict";
import {
  BELT_REVIEW_PROVIDER_FOCUS_ACTION,
  BELT_REVIEW_PROVIDER_NEXT_ACTION,
  BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
  createBeltReviewProviderNavigation,
  deriveBeltReviewProviderGroups,
} from "../packages/picker/src/belt-review-provider-navigation.ts";
import { renderNodes, renderPage } from "../packages/picker/src/picker-view.ts";

const decision = (outcome, reason = `${outcome} from supplied facts`) => ({
  outcome,
  reason,
  requiresHumanApproval:
    outcome === "approval-required" ||
    outcome === "paused" ||
    outcome === "unverified",
});

const item = (overrides) => ({
  id: overrides.id,
  kind: overrides.kind ?? "skill",
  name: overrides.name ?? overrides.id,
  version: overrides.version ?? "1.0.0",
  provider: "provider" in overrides ? overrides.provider : "Acme",
  trust: overrides.trust ?? "Trusted",
  flags: overrides.flags ?? [],
  decision: overrides.decision ?? decision("approval-required"),
  ...(overrides.origin === undefined ? {} : { origin: overrides.origin }),
});

function extractHeadingIds(html) {
  return [...html.matchAll(/<h3\b[^>]*\bid="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function extractHiddenValues(html, name) {
  const pattern = new RegExp(
    `<input[^>]*\\bname="${name}"[^>]*\\bvalue="([^"]*)"`,
    "g",
  );
  return [...html.matchAll(pattern)].map((match) => match[1]);
}

test("mixed belt derives compact provider groups, keeps outstanding rows visible, and omits previously approved items", () => {
  const request = {
    requestId: "req-mixed",
    belt: "website-check",
    items: [
      item({
        id: "covered-skill",
        name: "already-approved-skill",
        version: "commit-covered",
        provider: "Beta",
        trust: "Verified",
        flags: ["covered-flag"],
        decision: decision("allowed"),
      }),
      item({
        id: "soft-skill",
        name: "soft-covered-skill",
        version: "commit-soft",
        provider: "Beta",
        trust: "Verified",
        flags: ["soft-flag"],
        decision: decision("soft-warning", "Covered by prior approval."),
      }),
      item({
        id: "paused-tool",
        kind: "tool",
        name: "paused_check",
        version: "sha256:paused",
        provider: "Alpha",
        trust: "Blocked",
        flags: ["scan-failed"],
        decision: decision("paused", "Security scan failed."),
      }),
      item({
        id: "alpha-skill",
        kind: "skill",
        name: "link-check",
        version: "commit-alpha-1",
        provider: "Alpha",
        trust: "Not verified",
        flags: ["needs-review", "network"],
        origin: {
          kind: "skill",
          repo: "github.com/alpha/skills",
          path: "skills/link-check",
        },
      }),
      item({
        id: "beta-tool",
        kind: "tool",
        name: "read_html",
        version: "sha256:beta-1",
        provider: "Beta",
        trust: "Verified trust",
        flags: [],
        origin: { kind: "tool", server: "beta-server" },
      }),
      item({
        id: "alpha-tool",
        kind: "tool",
        name: "check_css",
        version: "sha256:alpha-2",
        provider: "Alpha",
        trust: "Known publisher",
        flags: ["writes-files"],
        origin: { kind: "tool", server: "alpha-server" },
      }),
    ],
  };

  const groups = deriveBeltReviewProviderGroups(request);
  assert.deepEqual(
    groups.map((group) => ({
      provider: group.provider,
      label: group.label,
      count: group.count,
      ids: group.items.map((entry) => entry.id),
    })),
    [
      {
        provider: "Alpha",
        label: "Alpha",
        count: 2,
        ids: ["alpha-tool", "alpha-skill"],
      },
      {
        provider: "Beta",
        label: "Beta",
        count: 1,
        ids: ["beta-tool"],
      },
    ],
  );

  const navigation = createBeltReviewProviderNavigation(request);
  const view = navigation.view();
  const html = renderPage(view);

  // Compact provider list with counts and distinct heading targets.
  const headingIds = extractHeadingIds(html);
  assert.equal(headingIds.length, 2);
  assert.equal(new Set(headingIds).size, 2);
  assert.match(html, /Alpha \(2\)/);
  assert.match(html, /Beta \(1\)/);

  // All outstanding rows remain visible with version, trust, and supplied flags.
  assert.match(html, /link-check/);
  assert.match(html, /commit-alpha-1/);
  assert.match(html, /Not verified/);
  assert.match(html, /needs-review, network/);
  assert.match(html, /check_css/);
  assert.match(html, /sha256:alpha-2/);
  assert.match(html, /Known publisher/);
  assert.match(html, /writes-files/);
  assert.match(html, /read_html/);
  assert.match(html, /sha256:beta-1/);
  assert.match(html, /Verified trust/);
  assert.match(html, /No flags/);

  // Previously approved and non-question items are omitted.
  assert.doesNotMatch(html, /already-approved-skill/);
  assert.doesNotMatch(html, /commit-covered/);
  assert.doesNotMatch(html, /covered-flag/);
  assert.doesNotMatch(html, /soft-covered-skill/);
  assert.doesNotMatch(html, /commit-soft/);
  assert.doesNotMatch(html, /soft-flag/);
  assert.doesNotMatch(html, /paused_check/);
  assert.doesNotMatch(html, /sha256:paused/);

  // Uses native form actions without fragment links or approval actions.
  const bodyHtml = renderNodes(view.body);
  assert.doesNotMatch(bodyHtml, /href="/);
  assert.doesNotMatch(bodyHtml, /<a\b/);
  assert.doesNotMatch(html, /href="#/);
  assert.doesNotMatch(html, /approve-belt|refuse-belt/);
  const actions = extractHiddenValues(html, "action");
  assert.ok(actions.includes(BELT_REVIEW_PROVIDER_FOCUS_ACTION));
  assert.ok(actions.includes(BELT_REVIEW_PROVIDER_NEXT_ACTION));
});

test("unresolved publisher sorts last and receives a distinct target from a named provider sharing the fallback label", () => {
  const request = {
    requestId: "req-shared-names",
    belt: "shared-belt",
    items: [
      item({
        id: "unknown-1",
        name: "shared-name",
        version: "1.0.0",
        provider: null,
        trust: "Unknown trust",
        flags: ["unverified-publisher"],
        origin: {
          kind: "skill",
          repo: "github.com/unknown/skills",
          path: "one",
        },
      }),
      item({
        id: "named-fallback-1",
        name: "shared-name",
        version: "1.0.0",
        provider: "Provider not known",
        trust: "Claimed",
        flags: ["name-collision"],
        origin: {
          kind: "skill",
          repo: "github.com/named/skills",
          path: "one",
        },
      }),
      item({
        id: "acme-space",
        name: "shared-name",
        version: "1.0.0",
        provider: "Acme Tools",
        trust: "Verified",
        flags: [],
        origin: { kind: "tool", server: "acme-space-server" },
      }),
      item({
        id: "acme-dash",
        name: "shared-name",
        version: "1.0.0",
        provider: "Acme-Tools",
        trust: "Verified",
        flags: [],
        origin: { kind: "tool", server: "acme-dash-server" },
      }),
    ],
  };

  const groups = deriveBeltReviewProviderGroups(request);
  assert.equal(groups.length, 4);
  assert.equal(groups[3].provider, null);
  assert.equal(
    new Set(groups.map((group) => group.key)).size,
    groups.length,
    "group keys must be unique",
  );
  assert.equal(
    new Set(groups.map((group) => group.targetId)).size,
    groups.length,
    "heading target IDs must be unique",
  );
  assert.equal(
    new Set(groups.map((group) => group.label)).size,
    groups.length,
    "display labels must distinguish fallback collisions",
  );

  const navigation = createBeltReviewProviderNavigation(request);
  const html = renderPage(navigation.view());
  const headingIds = extractHeadingIds(html);
  assert.equal(headingIds.length, 4);
  assert.equal(new Set(headingIds).size, 4);

  // Move keyboard focus directly to the unresolved publisher and back.
  const unknownGroup = groups[3];
  const submittedGroup = extractHiddenValues(html, "group")[3].replaceAll(
    "\0",
    "\uFFFD",
  );
  assert.equal(submittedGroup, unknownGroup.targetId);
  const focusedHtml = renderPage(
    navigation.handle({
      action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
      request: ["req-shared-names"],
      group: [submittedGroup],
    }),
  );
  assert.equal(navigation.state().focusedKey, unknownGroup.key);
  assert.equal(navigation.state().focusedTargetId, unknownGroup.targetId);
  assert.match(focusedHtml, /unverified-publisher/);
  assert.match(focusedHtml, /name-collision/);
  assert.ok(
    extractHiddenValues(focusedHtml, "action").includes(
      BELT_REVIEW_PROVIDER_PREVIOUS_ACTION,
    ),
  );
});

test("repeated item names with the same provider and version include origin details", () => {
  const request = {
    requestId: "req-repeated-items",
    belt: "repeated-belt",
    items: [
      item({
        id: "skill-a",
        kind: "skill",
        name: "lint",
        version: "commit-same",
        provider: "Acme",
        origin: {
          kind: "skill",
          repo: "github.com/acme/repo-one",
          path: "skills/lint",
        },
      }),
      item({
        id: "skill-b",
        kind: "skill",
        name: "lint",
        version: "commit-same",
        provider: "Acme",
        origin: {
          kind: "skill",
          repo: "github.com/acme/repo-two",
          path: "skills/lint",
        },
      }),
    ],
  };

  const html = renderPage(createBeltReviewProviderNavigation(request).view());
  assert.match(html, /github\.com\/acme\/repo-one/);
  assert.match(html, /github\.com\/acme\/repo-two/);
  assert.match(html, /skills\/lint/);
});

test("refresh removing the focused group reaches the next outstanding group and disappears when nothing remains", () => {
  const initialRequest = {
    requestId: "req-1",
    belt: "refresh-belt",
    items: [
      item({ id: "a", name: "alpha-item", provider: "Alpha", version: "1.0" }),
      item({ id: "b", name: "beta-item", provider: "Beta", version: "1.0" }),
      item({ id: "c", name: "gamma-item", provider: "Gamma", version: "1.0" }),
    ],
  };

  const navigation = createBeltReviewProviderNavigation(initialRequest);
  const initialGroups = navigation.state().groups;
  assert.deepEqual(
    initialGroups.map((group) => group.label),
    ["Alpha", "Beta", "Gamma"],
  );

  // Move focus to Beta via Next action.
  navigation.handle({
    action: [BELT_REVIEW_PROVIDER_NEXT_ACTION],
    request: ["req-1"],
  });
  assert.equal(navigation.state().focusedKey, initialGroups[1].key);

  // Refresh removes Beta (its item is now approved/covered). Focus moves to Gamma.
  const afterBetaApproved = {
    requestId: "req-2",
    belt: "refresh-belt",
    items: [
      item({ id: "a", name: "alpha-item", provider: "Alpha", version: "1.0" }),
      item({
        id: "b",
        name: "beta-item",
        provider: "Beta",
        version: "1.0",
        decision: decision("allowed"),
      }),
      item({ id: "c", name: "gamma-item", provider: "Gamma", version: "1.0" }),
    ],
  };
  const afterFirstRefreshHtml = renderPage(
    navigation.refresh(afterBetaApproved),
  );
  assert.equal(navigation.state().groups.length, 2);
  assert.equal(navigation.state().focusedKey, initialGroups[2].key);
  assert.match(afterFirstRefreshHtml, /Gamma \(1\)/);
  assert.doesNotMatch(afterFirstRefreshHtml, /beta-item/);

  // Refresh removes Gamma (the last group). Focus clamps to Alpha.
  const afterGammaApproved = {
    requestId: "req-3",
    belt: "refresh-belt",
    items: [
      item({ id: "a", name: "alpha-item", provider: "Alpha", version: "1.0" }),
      item({
        id: "b",
        name: "beta-item",
        provider: "Beta",
        version: "1.0",
        decision: decision("allowed"),
      }),
      item({
        id: "c",
        name: "gamma-item",
        provider: "Gamma",
        version: "1.0",
        decision: decision("allowed"),
      }),
    ],
  };
  navigation.refresh(afterGammaApproved);
  assert.equal(navigation.state().groups.length, 1);
  assert.equal(navigation.state().focusedKey, initialGroups[0].key);

  // Refresh removes the last remaining outstanding item. Navigation disappears.
  const nothingRemains = {
    requestId: "req-4",
    belt: "refresh-belt",
    items: afterGammaApproved.items.map((entry) => ({
      ...entry,
      decision: decision("allowed"),
    })),
  };
  const emptyHtml = renderPage(navigation.refresh(nothingRemains));
  assert.equal(navigation.state().groups.length, 0);
  assert.equal(navigation.state().focusedKey, null);
  assert.equal(navigation.state().focusedTargetId, null);
  assert.equal(navigation.state().totalOutstanding, 0);
  assert.doesNotMatch(emptyHtml, /<form\b/);
  assert.doesNotMatch(emptyHtml, /aria-label="Provider groups"/);
  assert.match(emptyHtml, /No items need approval/);
});

test("refresh skips earlier removed groups when choosing the next remaining group", () => {
  const initialRequest = {
    requestId: "req-ordered-1",
    belt: "refresh-belt",
    items: [
      item({ id: "a", provider: "Alpha" }),
      item({ id: "b", provider: "Beta" }),
      item({ id: "d", provider: "Delta" }),
      item({ id: "g", provider: "Gamma" }),
    ],
  };
  const navigation = createBeltReviewProviderNavigation(initialRequest);
  const initialGroups = navigation.state().groups;
  assert.deepEqual(
    initialGroups.map((group) => group.label),
    ["Alpha", "Beta", "Delta", "Gamma"],
  );
  navigation.handle({
    action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
    request: ["req-ordered-1"],
    group: [initialGroups[1].targetId],
  });
  assert.equal(navigation.state().focusedKey, initialGroups[1].key);

  navigation.refresh({
    requestId: "req-ordered-2",
    belt: "refresh-belt",
    items: [
      item({ id: "a", provider: "Alpha", decision: decision("allowed") }),
      item({ id: "b", provider: "Beta", decision: decision("allowed") }),
      item({ id: "d", provider: "Delta" }),
      item({ id: "g", provider: "Gamma" }),
    ],
  });
  assert.equal(navigation.state().focusedKey, initialGroups[2].key);
  assert.equal(
    navigation.state().groups[navigation.state().focusedIndex].label,
    "Delta",
  );
});

test("ignores stale request IDs, invalid actions, and unknown group targets without side effects", () => {
  const request = {
    requestId: "req-current",
    belt: "guard-belt",
    items: [
      item({ id: "a", provider: "Alpha" }),
      item({ id: "b", provider: "Beta" }),
    ],
  };
  const navigation = createBeltReviewProviderNavigation(request);
  const initial = navigation.state();

  // Stale request ID.
  navigation.handle({
    action: [BELT_REVIEW_PROVIDER_NEXT_ACTION],
    request: ["req-old"],
  });
  assert.deepEqual(navigation.state(), initial);

  // Unknown group target.
  navigation.handle({
    action: [BELT_REVIEW_PROVIDER_FOCUS_ACTION],
    request: ["req-current"],
    group: ["p:Missing"],
  });
  assert.deepEqual(navigation.state(), initial);

  // Unsupported action (e.g., attempted approval).
  navigation.handle({
    action: ["approve-belt"],
    request: ["req-current"],
  });
  assert.deepEqual(navigation.state(), initial);

  // Previous at index 0 does not wrap or underflow.
  navigation.handle({
    action: [BELT_REVIEW_PROVIDER_PREVIOUS_ACTION],
    request: ["req-current"],
  });
  assert.deepEqual(navigation.state(), initial);
});

test("rejects duplicate item IDs in a review request", () => {
  assert.throws(
    () =>
      deriveBeltReviewProviderGroups({
        requestId: "req-dup",
        belt: "dup-belt",
        items: [item({ id: "same" }), item({ id: "same" })],
      }),
    TypeError,
  );
});
