import assert from "node:assert/strict";
import test from "node:test";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";

const COMMIT_1 = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_2 = "fedcba9876543210fedcba9876543210fedcba98";
const FINGERPRINT_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FINGERPRINT_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

function deepFreeze(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function beltRevision({ remainingCommit, remainingFingerprint, missingRepo }) {
  return deepFreeze({
    name: "recipient-revision-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "Shared label",
        repo: "github.com/example-org/remaining-skills",
        path: "skills/shared",
        commit: remainingCommit,
      },
      {
        kind: "skill",
        name: "Shared label",
        repo: missingRepo,
        path: "skills/shared",
        commit: COMMIT_1,
      },
      {
        kind: "tool",
        server: "shared-tools",
        package: "npm:@example-org/shared-tools@1.0.0",
        tools: [{ name: "read_shared", fingerprint: remainingFingerprint }],
      },
      {
        kind: "tool",
        server: "shared-tools",
        tools: [{ name: "read_shared", fingerprint: FINGERPRINT_1 }],
      },
    ],
  });
}

const facts = Object.freeze({
  repoAccess: (repo) =>
    repo === "github.com/example-org/remaining-skills"
      ? "readable"
      : "no-access",
  serverPresent: () => false,
});

function choiceValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function assertMatchingRows(review) {
  assert.equal(review.availability.available.length, 2);
  assert.equal(review.availability.unavailable.length, 2);
  assert.deepEqual(
    review.availability.available.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["Shared label", "shared-tools"],
  );
  assert.deepEqual(
    review.availability.unavailable.map((entry) => entry.label),
    ["Shared label", "shared-tools"],
  );
}

test("recipient forms cannot carry load-rest across equal-label belt revisions", () => {
  const original = beltRevision({
    remainingCommit: COMMIT_1,
    remainingFingerprint: FINGERPRINT_1,
    missingRepo: "github.com/example-org/missing-skills",
  });
  const revised = beltRevision({
    remainingCommit: COMMIT_2,
    remainingFingerprint: FINGERPRINT_2,
    missingRepo: "github.com/example-org/missing-skills",
  });
  const missingIdentityChanged = beltRevision({
    remainingCommit: COMMIT_1,
    remainingFingerprint: FINGERPRINT_1,
    missingRepo: "github.com/example-org/renamed-missing-skills",
  });
  const originalSnapshot = JSON.stringify(original);
  const revisedSnapshot = JSON.stringify(revised);
  const missingIdentitySnapshot = JSON.stringify(missingIdentityChanged);

  const originalReview = reviewRecipientAvailability(original, facts);
  const revisedReview = reviewRecipientAvailability(revised, facts);
  assertMatchingRows(originalReview);
  assertMatchingRows(revisedReview);
  assert.deepEqual(originalReview.availability.available, [
    original.items[0],
    original.items[2],
  ]);
  assert.deepEqual(
    originalReview.availability.unavailable.map((entry) => entry.item),
    [original.items[1], original.items[3]],
  );
  assert.deepEqual(revisedReview.availability.available, [
    revised.items[0],
    revised.items[2],
  ]);
  assert.deepEqual(originalReview.availability.choices, [
    "load-rest",
    "cancel",
  ]);
  assert.deepEqual(revisedReview.availability.choices, ["load-rest", "cancel"]);

  const originalHtml = renderPage(recipientChoiceView(originalReview));
  const revisedHtml = renderPage(recipientChoiceView(revisedReview));
  assert.deepEqual(offeredChoices(originalHtml), ["load-rest", "cancel"]);
  assert.deepEqual(offeredChoices(revisedHtml), ["load-rest", "cancel"]);
  assert.equal((originalHtml.match(/Shared label/g) ?? []).length >= 2, true);
  assert.equal((originalHtml.match(/shared-tools/g) ?? []).length >= 2, true);

  const staleAgainstRevised = readRecipientChoice(
    choiceValues(originalReview.reviewId, "load-rest"),
    revisedReview,
  );
  assert.equal(staleAgainstRevised.status, "refreshed");
  assert.equal(staleAgainstRevised.reason, "stale-review");
  assert.deepEqual(staleAgainstRevised.items, []);

  const freshRemainder = readRecipientChoice(
    choiceValues(revisedReview.reviewId, "load-rest"),
    revisedReview,
  );
  assert.equal(freshRemainder.status, "continue");
  assert.deepEqual(freshRemainder.items, [revised.items[0], revised.items[2]]);
  assert.deepEqual(
    freshRemainder.items.map((item) =>
      item.kind === "skill" ? item.commit : item.tools[0].fingerprint,
    ),
    [COMMIT_2, FINGERPRINT_2],
  );

  const changedMissingReview = reviewRecipientAvailability(
    missingIdentityChanged,
    facts,
  );
  assertMatchingRows(changedMissingReview);
  assert.deepEqual(changedMissingReview.availability.unavailable[0].item, {
    ...missingIdentityChanged.items[1],
  });
  assert.notEqual(changedMissingReview.reviewId, originalReview.reviewId);
  const staleMissingIdentity = readRecipientChoice(
    choiceValues(originalReview.reviewId, "load-rest"),
    changedMissingReview,
  );
  assert.equal(staleMissingIdentity.status, "refreshed");
  assert.equal(staleMissingIdentity.reason, "stale-review");
  assert.deepEqual(staleMissingIdentity.items, []);

  const cancelled = readRecipientChoice(
    choiceValues(revisedReview.reviewId, "cancel"),
    revisedReview,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  assert.equal(JSON.stringify(original), originalSnapshot);
  assert.equal(JSON.stringify(revised), revisedSnapshot);
  assert.equal(JSON.stringify(missingIdentityChanged), missingIdentitySnapshot);
});
