import test from "node:test";
import assert from "node:assert/strict";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";
import { recipientOmissionSummary } from "../packages/picker/src/recipient-omission-summary.ts";

const belt = {
  name: "recipient-cancel-recheck",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "shared-skill",
      repo: "github.com/example/shared",
      path: "skills/first",
      commit: "0123456789abcdef0123456789abcdef01234567",
    },
    {
      kind: "skill",
      name: "shared-skill",
      repo: "github.com/example/private",
      path: "skills/second",
      commit: "fedcba9876543210fedcba9876543210fedcba98",
    },
    {
      kind: "tool",
      server: "local-review-tools",
      tools: [
        { name: "read_notes", fingerprint: "sha256:read" },
        { name: "write_notes", fingerprint: "sha256:write" },
      ],
    },
  ],
};

function facts(readableRepos, presentServers = []) {
  return {
    repoAccess: (repo) => (readableRepos.has(repo) ? "readable" : "no-access"),
    serverPresent: (server) => presentServers.includes(server),
  };
}

function form(review, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [review.reviewId],
    choice: [choice],
  };
}

test("cancel after availability recheck cannot create an omission receipt", () => {
  const shownReview = reviewRecipientAvailability(
    belt,
    facts(new Set(["github.com/example/shared"])),
  );
  assert.deepEqual(
    shownReview.availability.available.map((item) => item.path),
    ["skills/first"],
  );
  assert.deepEqual(
    shownReview.availability.unavailable.map((entry) => entry.label),
    ["shared-skill", "local-review-tools"],
  );

  const initialChoice = readRecipientChoice(
    form(shownReview, "load-rest"),
    shownReview,
  );
  assert.equal(initialChoice.status, "continue");
  assert.deepEqual(
    initialChoice.items.map((item) => item.path),
    ["skills/first"],
  );

  const changedFacts = facts(new Set(["github.com/example/private"]), [
    "local-review-tools",
  ]);
  const refreshed = recheckRecipientChoice(
    form(shownReview, "load-rest"),
    shownReview,
    belt,
    changedFacts,
  );
  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.reason, "availability-changed");
  assert.deepEqual(refreshed.items, []);
  assert.deepEqual(
    refreshed.review.availability.available.map((item) =>
      item.kind === "skill" ? item.path : item.server,
    ),
    ["skills/second", "local-review-tools"],
  );
  assert.deepEqual(
    refreshed.review.availability.unavailable.map((entry) => entry.item.path),
    ["skills/first"],
  );

  const cancelled = recheckRecipientChoice(
    form(refreshed.review, "cancel"),
    refreshed.review,
    belt,
    {
      repoAccess() {
        throw new Error("cancel must not recheck repository access");
      },
      serverPresent() {
        throw new Error("cancel must not recheck server presence");
      },
    },
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.equal(recipientOmissionSummary(shownReview, cancelled), null);
  assert.equal(recipientOmissionSummary(refreshed.review, cancelled), null);

  const freshReview = reviewRecipientAvailability(
    belt,
    facts(new Set(["github.com/example/private"])),
  );
  assert.notEqual(freshReview.reviewId, shownReview.reviewId);
  assert.deepEqual(
    freshReview.availability.unavailable.map((entry) =>
      entry.item.kind === "skill" ? entry.item.path : entry.item.server,
    ),
    ["skills/first", "local-review-tools"],
  );
  const freshChoice = recheckRecipientChoice(
    form(freshReview, "load-rest"),
    freshReview,
    belt,
    facts(new Set(["github.com/example/private"])),
  );
  assert.equal(freshChoice.status, "continue");
  assert.equal(freshChoice.choice, "load-rest");
  assert.deepEqual(
    freshChoice.items.map((item) => item.path),
    ["skills/second"],
  );

  const receipt = recipientOmissionSummary(freshReview, freshChoice);
  assert.equal(
    receipt,
    [
      "Left out 1 skill and 2 tools.",
      "Skills:",
      "- github.com/example/shared — skills/first",
      "Servers:",
      "- local-review-tools — read_notes, write_notes — The local server “local-review-tools” is not present and has no package or URL address.",
    ].join("\n"),
  );
  assert.doesNotMatch(receipt, /skills\/second|Repository not accessible/);
  assert.equal(recipientOmissionSummary(shownReview, freshChoice), null);
  assert.equal(recipientOmissionSummary(refreshed.review, freshChoice), null);
});
