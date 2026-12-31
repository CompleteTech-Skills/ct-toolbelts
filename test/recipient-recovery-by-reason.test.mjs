import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  recipientRecoveryByReasonView,
  refreshRecipientRecoveryByReason,
  selectRecipientRecoveryReason,
} from "../packages/picker/src/recipient-recovery-by-reason.ts";

const C = "0123456789abcdef0123456789abcdef01234567";
const FP =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";

const belt = {
  name: "recovery",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "private-a",
      repo: "github.com/example/private",
      path: "skills/a",
      commit: C,
    },
    {
      kind: "skill",
      name: "unknown-b",
      repo: "github.com/example/unknown",
      path: "skills/b",
      commit: C,
    },
    {
      kind: "tool",
      server: "missing",
      tools: [
        { name: "read_one", fingerprint: FP },
        { name: "read_two", fingerprint: FP },
      ],
    },
    {
      kind: "tool",
      server: "unchecked",
      tools: [{ name: "inspect", fingerprint: FP }],
    },
  ],
};

function facts({
  privateAccess = "no-access",
  unknownAccess = "unknown",
  missing = false,
  unchecked = "unknown",
} = {}) {
  return {
    repoAccess(repo) {
      return repo.endsWith("/private") ? privateAccess : unknownAccess;
    },
    serverPresent(server) {
      if (server === "missing") return missing;
      if (unchecked === "unknown" || unchecked === "throw")
        throw new Error("offline check unavailable");
      return unchecked === "present";
    },
  };
}

function review(currentBelt, localFacts) {
  return reviewRecipientAvailability(currentBelt, localFacts);
}

function choiceValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

test("lists mixed unavailable folders and named tools under each reason", () => {
  const initial = recipientRecoveryByReasonView(review(belt, facts()));
  assert.deepEqual(
    initial.groups.map((group) => group.reason),
    [
      "repo-no-access",
      "repo-not-checked",
      "server-without-address",
      "server-presence-not-checked",
    ],
  );
  const html = renderPage(initial.view);
  assert.ok(html.includes("private-a"));
  assert.ok(html.includes("github.com/example/private/skills/a"));
  assert.ok(html.includes(initial.review.reviewId));
  const unknown = selectRecipientRecoveryReason(
    initial,
    initial.review.reviewId,
    "repo-not-checked",
  );
  const unknownHtml = renderPage(unknown.view);
  assert.ok(unknownHtml.includes("unknown-b"));
  const local = selectRecipientRecoveryReason(
    unknown,
    initial.review.reviewId,
    "server-without-address",
  );
  const localHtml = renderPage(local.view);
  assert.ok(localHtml.includes("read_one"));
  assert.ok(localHtml.includes("read_two"));
  const unchecked = selectRecipientRecoveryReason(
    local,
    initial.review.reviewId,
    "server-presence-not-checked",
  );
  assert.ok(renderPage(unchecked.view).includes("inspect"));
});

test("successive partial recoveries announce returned items and bind load-rest to latest review", () => {
  const firstReview = review(belt, facts());
  let navigation = recipientRecoveryByReasonView(firstReview);

  const secondReview = review(belt, facts({ privateAccess: "readable" }));
  navigation = refreshRecipientRecoveryByReason(navigation, secondReview);
  assert.deepEqual(
    navigation.diff.returned.map((item) => item.label),
    ["private-a"],
  );
  assert.equal(navigation.selectedReason, "repo-not-checked");
  assert.match(navigation.view.announcement, /Returned items: private-a/);
  assert.ok(
    navigation.view.announcement.includes(
      "Moving to Repository access could not be checked",
    ),
  );

  const thirdReview = review(
    belt,
    facts({ privateAccess: "readable", unknownAccess: "readable" }),
  );
  navigation = refreshRecipientRecoveryByReason(navigation, thirdReview);
  assert.deepEqual(
    navigation.diff.returned.map((item) => item.label),
    ["unknown-b"],
  );
  assert.equal(navigation.selectedReason, "server-without-address");

  const latestReview = review(
    belt,
    facts({
      privateAccess: "readable",
      unknownAccess: "readable",
      missing: true,
    }),
  );
  navigation = refreshRecipientRecoveryByReason(navigation, latestReview);
  assert.deepEqual(
    navigation.diff.returned.map((item) => item.label),
    ["missing"],
  );
  assert.equal(navigation.selectedReason, "server-presence-not-checked");
  const html = renderPage(navigation.view);
  assert.ok(html.includes(latestReview.reviewId));
  assert.ok(!html.includes(firstReview.reviewId));
  const loadRest = readRecipientChoice(
    choiceValues(latestReview.reviewId, "load-rest"),
    latestReview,
  );
  assert.equal(loadRest.status, "continue");
  assert.deepEqual(loadRest.items, [
    belt.items[0],
    belt.items[1],
    belt.items[2],
  ]);
  const cancelled = readRecipientChoice(
    choiceValues(latestReview.reviewId, "cancel"),
    latestReview,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
});

test("tracks identity across changed item order and moves to full review when selected reason disappears", () => {
  const initialReview = review(belt, facts());
  const initial = recipientRecoveryByReasonView(
    initialReview,
    "repo-no-access",
  );
  const reorderedBelt = { ...belt, items: [...belt.items].reverse() };
  const partialReview = review(
    reorderedBelt,
    facts({ privateAccess: "readable" }),
  );
  const partial = refreshRecipientRecoveryByReason(initial, partialReview);
  assert.deepEqual(
    partial.diff.returned.map((item) => item.label),
    ["private-a"],
  );
  assert.equal(partial.selectedReason, "repo-not-checked");

  const clearReview = review(
    reorderedBelt,
    facts({
      privateAccess: "readable",
      unknownAccess: "readable",
      missing: true,
      unchecked: "present",
    }),
  );
  const complete = refreshRecipientRecoveryByReason(partial, clearReview);
  assert.equal(complete.selectedReason, null);
  assert.equal(complete.groups.length, 0);
  assert.match(complete.view.announcement, /All remaining groups cleared/);
  assert.ok(
    renderPage(complete.view).includes(
      "All items are available to check and load.",
    ),
  );
  assert.equal(
    (renderPage(complete.view).match(/name="choice"/g) ?? []).length,
    2,
  );
});

test("a selected reason that disappears routes to the next current group; stale navigation is ignored", () => {
  const initial = recipientRecoveryByReasonView(
    review(belt, facts()),
    "repo-no-access",
  );
  const updatedReview = review(belt, facts({ privateAccess: "readable" }));
  const updated = refreshRecipientRecoveryByReason(initial, updatedReview);
  assert.equal(updated.selectedReason, "repo-not-checked");
  const stale = selectRecipientRecoveryReason(
    updated,
    initial.review.reviewId,
    "server-without-address",
  );
  assert.equal(stale, updated);
  const chosen = selectRecipientRecoveryReason(
    updated,
    updatedReview.reviewId,
    "server-without-address",
  );
  assert.equal(chosen.selectedReason, "server-without-address");
  const full = selectRecipientRecoveryReason(
    chosen,
    updatedReview.reviewId,
    "full-review",
  );
  assert.equal(full.selectedReason, null);
});
