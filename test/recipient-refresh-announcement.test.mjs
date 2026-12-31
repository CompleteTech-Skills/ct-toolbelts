import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";

function formValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

function beltWithTwoSkills() {
  return {
    name: "exchange-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "alpha-skill",
        repo: "github.com/example-org/alpha-skills",
        path: "skills/alpha",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "beta-skill",
        repo: "github.com/example-org/beta-skills",
        path: "skills/beta",
        commit: COMMIT_B,
      },
    ],
  };
}

test("a changed review announces why it refreshed and requires a fresh choice", () => {
  const belt = beltWithTwoSkills();
  const initialFacts = {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  };
  const shownReview = reviewRecipientAvailability(belt, initialFacts);
  const initialView = recipientChoiceView(shownReview);
  assert.match(
    initialView.announcement,
    /Unavailable: 1 skill; remaining: 1 skill for exchange-belt\./,
  );
  assert.doesNotMatch(initialView.announcement, /availability changed/i);

  const freshFacts = {
    repoAccess: (repo) =>
      repo.endsWith("/beta-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  };
  const refreshed = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    freshFacts,
  );

  assert.equal(refreshed.status, "refreshed");
  assert.deepEqual(refreshed.items, []);
  assert.notEqual(refreshed.review.reviewId, shownReview.reviewId);
  const html = renderPage(refreshed.view);
  assert.ok(html.includes(refreshed.message));
  assert.match(refreshed.view.announcement, /availability changed/i);
  assert.match(refreshed.view.announcement, /review.*choose again/i);
  assert.ok(html.includes("alpha-skill"));
  assert.ok(html.includes("beta-skill"));

  const oldChoice = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    refreshed.review,
    belt,
    freshFacts,
  );
  assert.equal(oldChoice.status, "refreshed");
  assert.deepEqual(oldChoice.items, []);

  const newChoice = recheckRecipientChoice(
    formValues(refreshed.review.reviewId, "load-rest"),
    refreshed.review,
    belt,
    freshFacts,
  );
  assert.equal(newChoice.status, "continue");
  assert.deepEqual(newChoice.items, [belt.items[1]]);
});

test("an unchanged unavailable skill with a changed explanation is announced", () => {
  const belt = beltWithTwoSkills();
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });
  const refreshed = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    {
      repoAccess: (repo) =>
        repo.endsWith("/alpha-skills") ? "readable" : "unknown",
      serverPresent: () => false,
    },
  );

  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.review.availability.unavailable.length, 1);
  assert.equal(
    refreshed.review.availability.unavailable[0].label,
    "beta-skill",
  );
  assert.notEqual(
    refreshed.review.availability.unavailable[0].message,
    shownReview.availability.unavailable[0].message,
  );
  assert.match(refreshed.view.announcement, /availability changed/i);
  assert.match(refreshed.view.announcement, /review.*choose again/i);
  assert.deepEqual(refreshed.items, []);
});

test("a server can become unavailable while another skill returns", () => {
  const belt = {
    name: "mixed-exchange-belt",
    version: "1.0.0",
    items: [
      ...beltWithTwoSkills().items,
      {
        kind: "tool",
        server: "local-cache",
        tools: [{ name: "read_cache", fingerprint: FP_1 }],
      },
    ],
  };
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => true,
  });
  const refreshed = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    {
      repoAccess: (repo) =>
        repo.endsWith("/beta-skills") ? "readable" : "no-access",
      serverPresent: () => false,
    },
  );

  assert.equal(refreshed.status, "refreshed");
  assert.deepEqual(refreshed.items, []);
  assert.notEqual(refreshed.review.reviewId, shownReview.reviewId);
  assert.deepEqual(
    refreshed.review.availability.available.map((item) => item.name),
    ["beta-skill"],
  );
  assert.deepEqual(
    refreshed.review.availability.unavailable.map((item) => item.label),
    ["alpha-skill", "local-cache"],
  );
  const html = renderPage(refreshed.view);
  assert.ok(html.includes("Local server not present and has no address"));
  assert.ok(html.includes("read_cache"));
  assert.match(refreshed.view.announcement, /availability changed/i);
  assert.match(refreshed.view.announcement, /review.*choose again/i);

  const accepted = recheckRecipientChoice(
    formValues(refreshed.review.reviewId, "load-rest"),
    refreshed.review,
    belt,
    {
      repoAccess: (repo) =>
        repo.endsWith("/beta-skills") ? "readable" : "no-access",
      serverPresent: () => false,
    },
  );
  assert.equal(accepted.status, "continue");
  assert.deepEqual(accepted.items, [belt.items[1]]);
});
