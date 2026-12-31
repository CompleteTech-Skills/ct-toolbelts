import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { reviewRecipientAvailability } from "../packages/picker/src/recipient-choice-screen.ts";
import {
  recipientSharedBlockerRecoveryView,
  refreshRecipientSharedBlockerRecovery,
} from "../packages/picker/src/recipient-shared-blocker-recovery.ts";

const C = "0123456789abcdef0123456789abcdef01234567";
const FP = `sha256:${"1".repeat(64)}`;
const belt = {
  name: "shared blockers",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "alpha",
      repo: "github.com/x/r",
      path: "a",
      commit: C,
    },
    {
      kind: "skill",
      name: "beta",
      repo: "github.com/x/r",
      path: "b",
      commit: C,
    },
    {
      kind: "skill",
      name: "gamma",
      repo: "github.com/y/r",
      path: "c",
      commit: C,
    },
    {
      kind: "tool",
      server: "local-a",
      tools: [
        { name: "one", fingerprint: FP },
        { name: "two", fingerprint: FP },
      ],
    },
    {
      kind: "tool",
      server: "local-b",
      tools: [{ name: "three", fingerprint: FP }],
    },
    {
      kind: "tool",
      server: "addressed",
      package: "npm:example@1.0.0",
      tools: [{ name: "ready", fingerprint: FP }],
    },
  ],
};

function facts({
  x = "no-access",
  y = "unknown",
  a = false,
  b = "unknown",
} = {}) {
  return {
    repoAccess(repo) {
      return repo.includes("/x/") ? x : y;
    },
    serverPresent(server) {
      if (server === "local-a") return a;
      if (b === "unknown" || b === "throw") throw new Error("offline");
      return b;
    },
  };
}

const review = (localFacts) => reviewRecipientAvailability(belt, localFacts);

test("groups exact shared blockers, separates certainty, counts tools, and preserves choices", () => {
  const state = recipientSharedBlockerRecoveryView(review(facts()));
  assert.deepEqual(
    state.groups.map(({ key, potentialCount, certainty }) => [
      key,
      potentialCount,
      certainty,
    ]),
    [
      ["github.com/x/r", 2, "confirmed"],
      ["github.com/y/r", 1, "incomplete"],
      ["local-a", 2, "confirmed"],
      ["local-b", 1, "incomplete"],
    ],
  );
  const html = renderPage(state.view);
  for (const text of [
    "alpha",
    "beta",
    "gamma",
    "one",
    "two",
    "three",
    "Repository access unavailable",
    "could not be checked",
    "Load remaining items",
    "Cancel import",
  ]) {
    assert.ok(html.includes(text), `expected rendered view to include ${text}`);
  }
  assert.equal(state.groups[0].items.length, 2);
  assert.equal(state.groups[0].items[0].reason, "repo-no-access");
});

test("reconciles a partial recovery against current availability after a failed recheck", () => {
  const initial = recipientSharedBlockerRecoveryView(review(facts()));
  const changed = refreshRecipientSharedBlockerRecovery(
    initial,
    review(facts({ x: "readable", a: true, b: "throw" })),
  );
  assert.deepEqual(
    changed.diff.returned.map(({ label }) => label),
    ["alpha", "beta", "local-a"],
  );
  assert.deepEqual(
    changed.groups.map(({ key, reason, potentialCount }) => [
      key,
      reason,
      potentialCount,
    ]),
    [
      ["github.com/y/r", "repo-not-checked", 1],
      ["local-b", "server-presence-not-checked", 1],
    ],
  );
  assert.equal(changed.groups[0].certainty, "incomplete");
  const html = renderPage(changed.view);
  assert.ok(html.includes("gamma"));
  assert.ok(html.includes("three"));
  assert.ok(html.includes("Load remaining items"));
  assert.ok(html.includes("Cancel import"));
});

test("keeps tied counts distinct and clears groups when all supplied facts recover", () => {
  const tiedBelt = { ...belt, items: [belt.items[0], belt.items[2]] };
  const tied = recipientSharedBlockerRecoveryView(
    reviewRecipientAvailability(tiedBelt, facts()),
  );
  assert.deepEqual(
    tied.groups.map(({ potentialCount }) => potentialCount),
    [1, 1],
  );
  const recovered = refreshRecipientSharedBlockerRecovery(
    tied,
    reviewRecipientAvailability(
      tiedBelt,
      facts({ x: "readable", y: "readable" }),
    ),
  );
  assert.deepEqual(recovered.groups, []);
  assert.equal(recovered.diff.returned.length, 2);
  assert.ok(renderPage(recovered.view).includes("All items are available"));
});
