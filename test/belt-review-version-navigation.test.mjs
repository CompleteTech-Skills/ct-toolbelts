import test from "node:test";
import assert from "node:assert/strict";
import {
  createBeltReviewVersionNavigation,
  navigateBeltReviewVersionEntry,
} from "../packages/picker/src/belt-review-version-navigation.ts";

const row = (
  id,
  kind,
  name,
  version,
  provider,
  decision,
  origin,
  extra = {},
) => ({
  id,
  kind,
  name,
  version,
  provider,
  trust: "Verified trust",
  flags: [],
  decision: {
    outcome: decision,
    reason: decision,
    requiresHumanApproval: decision === "approval-required",
  },
  origin,
  ...extra,
});

const request = (items, requestId = "review-1") => ({
  requestId,
  belt: "example",
  items,
});

test("directories repeated commits by repository and folder, with distinct row actions", () => {
  const repo = "github.com/acme/tools";
  const version = "a".repeat(40);
  const first = row(
    "skill-one",
    "skill",
    "Lint",
    version,
    "Acme",
    "approval-required",
    { kind: "skill", repo, path: "lint" },
    { flags: ["network"] },
  );
  const second = row(
    "skill-two",
    "skill",
    "Format",
    version,
    "Acme",
    "approval-required",
    { kind: "skill", repo, path: "format" },
  );
  const nav = createBeltReviewVersionNavigation(request([first, second]));

  assert.equal(nav.groups.length, 1);
  assert.equal(nav.groups[0].provider, "Acme");
  assert.deepEqual(
    nav.entries.map(({ scope, version: commit }) => [scope, commit]),
    [
      [`${repo} · format`, version],
      [`${repo} · lint`, version],
    ],
  );
  assert.equal(nav.entries[1].targetId, "skill-one");
  assert.deepEqual(nav.entries[1].flags, ["network"]);
  assert.deepEqual(navigateBeltReviewVersionEntry(nav, nav.entries[0].key), {
    status: "selected",
    item: second,
    focusId: "skill-two",
    pending: true,
  });
});

test("keeps matching prefixes from separate repositories and same-name tools apart", () => {
  const shortPrefix = "sha256:" + "b".repeat(12);
  const first = row(
    "tool-a",
    "tool",
    "search",
    `${shortPrefix}a`,
    "A",
    "approval-required",
    { kind: "tool", server: "server-a" },
  );
  const second = row(
    "tool-b",
    "tool",
    "search",
    `${shortPrefix}b`,
    "B",
    "approval-required",
    { kind: "tool", server: "server-b" },
  );
  const nav = createBeltReviewVersionNavigation(request([first, second]));
  assert.notEqual(nav.entries[0].key, nav.entries[1].key);
  assert.deepEqual(
    nav.entries.map(({ scope }) => scope),
    ["server-a", "server-b"],
  );
  assert.equal(
    navigateBeltReviewVersionEntry(nav, nav.entries[1].key).item,
    second,
  );
});

test("shows covered rows in the directory without including them as questions", () => {
  const covered = row(
    "covered",
    "skill",
    "Already reviewed",
    "c".repeat(40),
    "Acme",
    "allowed",
    { kind: "skill", repo: "github.com/acme/repo", path: "covered" },
    { trust: "Trusted", flags: ["old flag"] },
  );
  const pending = row(
    "pending",
    "skill",
    "New",
    "d".repeat(40),
    "Acme",
    "approval-required",
    { kind: "skill", repo: "github.com/acme/repo", path: "new" },
  );
  const nav = createBeltReviewVersionNavigation(request([covered, pending]));
  assert.equal(nav.entries.length, 2);
  assert.deepEqual(nav.questionIds, ["pending"]);
  assert.equal(nav.entries[0].pending, false);
  assert.equal(nav.entries[0].trust, "Trusted");
  assert.deepEqual(nav.entries[0].flags, ["old flag"]);
  assert.equal(
    navigateBeltReviewVersionEntry(nav, nav.entries[0].key).pending,
    false,
  );
});

test("a refreshed directory only navigates to rows still present", () => {
  const stale = row(
    "stale",
    "skill",
    "Gone",
    "e".repeat(40),
    "Acme",
    "approval-required",
    { kind: "skill", repo: "github.com/acme/repo", path: "gone" },
  );
  const remaining = row(
    "remaining",
    "skill",
    "Still here",
    "f".repeat(40),
    "Acme",
    "approval-required",
    { kind: "skill", repo: "github.com/acme/repo", path: "here" },
  );
  const oldNav = createBeltReviewVersionNavigation(
    request([stale, remaining], "old"),
  );
  const refreshed = createBeltReviewVersionNavigation(
    request([remaining], "new"),
  );
  assert.equal(
    navigateBeltReviewVersionEntry(refreshed, oldNav.entries[0].key).status,
    "stale",
  );
  assert.deepEqual(refreshed.questionIds, ["remaining"]);
  assert.equal(
    navigateBeltReviewVersionEntry(refreshed, refreshed.entries[0].key).focusId,
    "remaining",
  );
});
