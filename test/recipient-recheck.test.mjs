import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "1111111111111111111111111111111111111111";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

function freezeBelt(belt) {
  return Object.freeze({
    ...belt,
    items: Object.freeze(
      belt.items.map((item) =>
        item.kind === "tool"
          ? Object.freeze({
              ...item,
              tools: Object.freeze(
                item.tools.map((tool) => Object.freeze({ ...tool })),
              ),
            })
          : Object.freeze({
              ...item,
              ...(item.found_on
                ? { found_on: Object.freeze([...item.found_on]) }
                : {}),
            }),
      ),
    ),
  });
}

function twoRepoBelt() {
  return freezeBelt({
    name: "two-repo-belt",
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
  });
}

function offeredChoices(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function formValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

test("two repositories exchanging availability require a new choice even when load-rest still exists", () => {
  const belt = twoRepoBelt();
  const before = JSON.stringify(belt);

  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });
  assert.deepEqual(shownReview.availability.choices, ["load-rest", "cancel"]);
  assert.equal(shownReview.availability.available[0].name, "alpha-skill");
  assert.equal(shownReview.availability.unavailable[0].label, "beta-skill");

  // Availability swaps: alpha becomes inaccessible, beta becomes readable.
  const swappedFacts = {
    repoAccess: (repo) =>
      repo.endsWith("/beta-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  };

  const rechecked = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    swappedFacts,
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.notEqual(rechecked.review.reviewId, shownReview.reviewId);
  assert.deepEqual(rechecked.review.availability.choices, [
    "load-rest",
    "cancel",
  ]);
  assert.equal(JSON.stringify(belt), before);

  const html = renderPage(rechecked.view);
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.ok(html.includes("Item availability changed"));
  assert.ok(html.includes("alpha-skill"));
  assert.ok(html.includes("Repository not accessible"));
  assert.ok(html.includes("github.com/example-org/alpha-skills"));
  assert.ok(html.includes("beta-skill"));

  // Submitting against the refreshed review returns only the current remainder (beta-skill).
  const accepted = recheckRecipientChoice(
    formValues(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    swappedFacts,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.choice, "load-rest");
  assert.equal(accepted.reviewId, rechecked.review.reviewId);
  assert.deepEqual(accepted.items, [belt.items[1]]);
  assert.equal(JSON.stringify(belt), before);
});

test("addressless server disappearing shows its name, affected tools, and reason", () => {
  const belt = freezeBelt({
    name: "local-server-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "open-skill",
        repo: "github.com/example-org/open-skills",
        path: "skills/open",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "local-db",
        tools: [
          { name: "query_rows", fingerprint: FP_1 },
          { name: "list_tables", fingerprint: FP_2 },
        ],
      },
      {
        kind: "tool",
        server: "remote-helper",
        package: "npm:@example-org/remote-helper@1.0.0",
        tools: [{ name: "check_remote", fingerprint: FP_3 }],
      },
    ],
  });
  const before = JSON.stringify(belt);

  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: (server) => server === "local-db",
  });
  assert.deepEqual(shownReview.availability.choices, ["load-all", "cancel"]);

  const missingServerFacts = {
    repoAccess: () => "readable",
    serverPresent: () => false,
  };

  const rechecked = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-all"),
    shownReview,
    belt,
    missingServerFacts,
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.deepEqual(rechecked.review.availability.choices, [
    "load-rest",
    "cancel",
  ]);
  assert.equal(JSON.stringify(belt), before);

  const html = renderPage(rechecked.view);
  assert.ok(html.includes("local-db"));
  assert.ok(html.includes("query_rows"));
  assert.ok(html.includes("list_tables"));
  assert.ok(html.includes("Local server not present and has no address"));
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);

  // Choosing load-rest on the revised review returns only open-skill and remote-helper.
  const accepted = recheckRecipientChoice(
    formValues(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    missingServerFacts,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.choice, "load-rest");
  assert.deepEqual(accepted.items, [belt.items[0], belt.items[2]]);
});

test("unknown repo access and failing local server check require a new choice with updated reasons", () => {
  const belt = freezeBelt({
    name: "unknown-access-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "maybe-skill",
        repo: "github.com/example-org/maybe-skills",
        path: "skills/maybe",
        commit: COMMIT_A,
      },
      {
        kind: "tool",
        server: "local-cache",
        tools: [{ name: "read_cache", fingerprint: FP_1 }],
      },
      {
        kind: "skill",
        name: "stable-skill",
        repo: "github.com/example-org/stable-skills",
        path: "skills/stable",
        commit: COMMIT_C,
      },
    ],
  });

  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });

  const unknownFacts = {
    repoAccess: (repo) => {
      if (repo.endsWith("/maybe-skills")) return "unknown";
      return "readable";
    },
    serverPresent: () => {
      throw new Error("local check unavailable");
    },
  };

  const rechecked = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-all"),
    shownReview,
    belt,
    unknownFacts,
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.deepEqual(rechecked.review.availability.choices, [
    "load-rest",
    "cancel",
  ]);

  const html = renderPage(rechecked.view);
  assert.ok(html.includes("maybe-skill"));
  assert.ok(html.includes("Repository access could not be checked"));
  assert.ok(html.includes("local-cache"));
  assert.ok(html.includes("read_cache"));
  assert.ok(html.includes("Local server presence could not be checked"));
  assert.ok(html.includes("stable-skill"));

  const accepted = recheckRecipientChoice(
    formValues(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    unknownFacts,
  );
  assert.equal(accepted.status, "continue");
  assert.deepEqual(accepted.items, [belt.items[2]]);
});

test("reason changing from no-access to unknown still refreshes the review", () => {
  const belt = twoRepoBelt();
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const unknownBetaFacts = {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "unknown",
    serverPresent: () => false,
  };

  const rechecked = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    unknownBetaFacts,
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.ok(
    renderPage(rechecked.view).includes(
      "Repository access could not be checked",
    ),
  );
});

test("empty remainder after recheck offers only cancel and refuses load-rest", () => {
  const belt = twoRepoBelt();
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const noneAvailableFacts = {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  };

  const rechecked = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    noneAvailableFacts,
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.deepEqual(rechecked.review.availability.available, []);
  assert.deepEqual(rechecked.review.availability.choices, ["cancel"]);
  assert.match(rechecked.message, /No items can currently be loaded/);

  const html = renderPage(rechecked.view);
  assert.deepEqual(offeredChoices(html), ["cancel"]);
  assert.ok(html.includes("No items can be loaded from this belt."));

  // Trying to submit load-rest against the refreshed empty review is refused without a second check.
  let secondCheckCalled = false;
  const refused = recheckRecipientChoice(
    formValues(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    {
      repoAccess: () => {
        secondCheckCalled = true;
        return "readable";
      },
      serverPresent: () => {
        secondCheckCalled = true;
        return true;
      },
    },
  );
  assert.equal(secondCheckCalled, false);
  assert.equal(refused.status, "needs-choice");
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
});

test("cancellation, missing choice, invalid action, and stale reviewId skip the second check", () => {
  const belt = twoRepoBelt();
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  let checkCalls = 0;
  const spyFacts = {
    repoAccess: () => {
      checkCalls += 1;
      return "no-access";
    },
    serverPresent: () => {
      checkCalls += 1;
      return false;
    },
  };

  const cancelled = recheckRecipientChoice(
    formValues(shownReview.reviewId, "cancel"),
    shownReview,
    belt,
    spyFacts,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  const missing = recheckRecipientChoice(
    { action: [RECIPIENT_CHOICE_ACTION], reviewId: [shownReview.reviewId] },
    shownReview,
    belt,
    spyFacts,
  );
  assert.equal(missing.status, "needs-choice");
  assert.equal(missing.reason, "missing-choice");
  assert.deepEqual(missing.items, []);

  const badAction = recheckRecipientChoice(
    {
      action: ["load-now"],
      reviewId: [shownReview.reviewId],
      choice: ["load-rest"],
    },
    shownReview,
    belt,
    spyFacts,
  );
  assert.equal(badAction.status, "refreshed");
  assert.equal(badAction.reason, "invalid-action");
  assert.deepEqual(badAction.items, []);

  const stale = recheckRecipientChoice(
    formValues("stale-review-id", "load-rest"),
    shownReview,
    belt,
    spyFacts,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);

  assert.equal(checkCalls, 0);
});

test("explicit reviewId override does not mask availability change", () => {
  const belt = twoRepoBelt();
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const rechecked = recheckRecipientChoice(
    formValues("custom-review-token", "load-rest"),
    shownReview,
    belt,
    {
      repoAccess: (repo) =>
        repo.endsWith("/beta-skills") ? "readable" : "no-access",
      serverPresent: () => false,
    },
    { reviewId: "custom-review-token" },
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);

  // Refreshed view binds to the new derived reviewId, not the old explicit token.
  const html = renderPage(rechecked.view);
  assert.ok(!html.includes("custom-review-token"));
  assert.ok(html.includes(rechecked.review.reviewId));
});

test("unchanged availability returns the precise candidate items without mutating the preview", () => {
  const belt = freezeBelt({
    name: "stable-belt",
    version: "2.0.0",
    items: [
      {
        kind: "skill",
        name: "alpha-skill",
        repo: "github.com/example-org/alpha-skills",
        path: "skills/alpha",
        commit: COMMIT_A,
        found_on: ["example-index"],
      },
      {
        kind: "skill",
        name: "beta-skill",
        repo: "github.com/example-org/beta-skills",
        path: "skills/beta",
        commit: COMMIT_B,
      },
    ],
  });
  const before = JSON.stringify(belt);
  const facts = {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  };
  const shownReview = reviewRecipientAvailability(belt, facts);

  const result = recheckRecipientChoice(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    facts,
  );
  assert.equal(result.status, "continue");
  assert.equal(result.choice, "load-rest");
  assert.equal(result.reviewId, shownReview.reviewId);
  assert.deepEqual(result.items, [belt.items[0]]);
  assert.equal(JSON.stringify(belt), before);
});
