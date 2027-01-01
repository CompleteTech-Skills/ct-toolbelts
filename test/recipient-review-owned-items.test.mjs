import test from "node:test";
import assert from "node:assert/strict";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A = `sha256:${"a".repeat(64)}`;
const FP_B = `sha256:${"b".repeat(64)}`;

function makeBelt() {
  return {
    name: "recipient-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "available-guide",
        repo: "github.com/example/guide",
        path: "skills/guide",
        commit: COMMIT_A,
        found_on: ["alpha", "beta"],
      },
      {
        kind: "tool",
        server: "missing-local-tools",
        tools: [{ name: "read_file", fingerprint: FP_A }],
      },
      {
        kind: "tool",
        server: "remote-tools",
        package: "npm:example-tools@1.0.0",
        tools: [{ name: "search", fingerprint: FP_B }],
      },
    ],
  };
}

const facts = {
  repoAccess: () => "readable",
  serverPresent: () => false,
};

function submit(review, choice) {
  return readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [review.reviewId],
      choice: [choice],
    },
    review,
  );
}

test("review owns its belt item snapshot through render and load-rest", () => {
  const belt = makeBelt();
  const review = reviewRecipientAvailability(belt, facts);
  const originalId = review.reviewId;
  const originalHtml = renderPage(recipientChoiceView(review));

  belt.items[0].path = "skills/changed-folder";
  belt.items[0].commit = COMMIT_B;
  belt.items[0].found_on.push("gamma");
  belt.items[1].tools[0].name = "changed_tool_name";
  belt.items[1].tools[0].fingerprint = FP_B;
  belt.items.reverse();

  assert.equal(review.reviewId, originalId);
  assert.equal(renderPage(recipientChoiceView(review)), originalHtml);
  const selected = submit(review, "load-rest");
  assert.equal(selected.status, "continue");
  assert.equal(selected.choice, "load-rest");
  assert.deepEqual(selected.items, [
    {
      kind: "skill",
      name: "available-guide",
      repo: "github.com/example/guide",
      path: "skills/guide",
      commit: COMMIT_A,
      found_on: ["alpha", "beta"],
    },
    {
      kind: "tool",
      server: "remote-tools",
      package: "npm:example-tools@1.0.0",
      tools: [{ name: "search", fingerprint: FP_B }],
    },
  ]);

  const freshReview = reviewRecipientAvailability(belt, facts);
  assert.notEqual(freshReview.reviewId, originalId);
  const staleChoice = readRecipientChoice(
    {
      action: [RECIPIENT_CHOICE_ACTION],
      reviewId: [originalId],
      choice: ["load-rest"],
    },
    freshReview,
  );
  assert.equal(staleChoice.status, "refreshed");
  assert.equal(staleChoice.reason, "stale-review");
  assert.deepEqual(staleChoice.items, []);
});

test("recipient review snapshot is independent while core availability retains references", () => {
  const belt = makeBelt();
  const coreAvailability = checkAvailability(belt.items, facts);
  assert.equal(coreAvailability.available[0], belt.items[0]);
  assert.equal(coreAvailability.unavailable[0].item, belt.items[1]);

  const review = reviewRecipientAvailability(belt, facts);
  assert.notEqual(review.availability.available[0], belt.items[0]);
  assert.notEqual(
    review.availability.available[0].found_on,
    belt.items[0].found_on,
  );
  assert.deepEqual(review.availability.available[0].found_on, [
    "alpha",
    "beta",
  ]);
  assert.notEqual(review.availability.unavailable[0].item, belt.items[1]);
  assert.notEqual(
    review.availability.unavailable[0].item.tools,
    belt.items[1].tools,
  );
});

test("cancel returns no proposed items after caller edits", () => {
  const belt = makeBelt();
  const review = reviewRecipientAvailability(belt, facts);
  belt.items[0].name = "renamed-guide";
  belt.items.splice(0, belt.items.length);

  const cancelled = submit(review, "cancel");
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.match(cancelled.message, /Import cancelled/);
});
