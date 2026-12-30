import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  diffRecipientAvailability,
  recipientAvailabilityDiffView,
  recheckRecipientChoiceWithDiff,
} from "../packages/picker/src/recipient-availability-diff.ts";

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

function multiToolServerBelt() {
  return freezeBelt({
    name: "multi-tool-belt",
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
          { name: "describe_schema", fingerprint: FP_3 },
        ],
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

test("same-count swap names newly unavailable and returned items without applying prior continue choice", () => {
  const belt = twoRepoBelt();
  const before = JSON.stringify(belt);

  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const swappedFacts = {
    repoAccess: (repo) =>
      repo.endsWith("/beta-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  };

  const rechecked = recheckRecipientChoiceWithDiff(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    swappedFacts,
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.equal(rechecked.diff.hasChanges, true);
  assert.equal(rechecked.diff.allUnavailable, false);
  assert.equal(rechecked.diff.newlyUnavailable.length, 1);
  assert.equal(rechecked.diff.newlyUnavailable[0].label, "alpha-skill");
  assert.equal(rechecked.diff.newlyUnavailable[0].reason, "repo-no-access");
  assert.equal(
    rechecked.diff.newlyUnavailable[0].reasonLabel,
    "Repository not accessible",
  );
  assert.deepEqual(rechecked.diff.newlyUnavailable[0].identity, {
    kind: "skill",
    name: "alpha-skill",
    repo: "github.com/example-org/alpha-skills",
    path: "skills/alpha",
  });
  assert.equal(rechecked.diff.returned.length, 1);
  assert.equal(rechecked.diff.returned[0].label, "beta-skill");
  assert.equal(rechecked.diff.returned[0].previousReason, "repo-no-access");
  assert.deepEqual(rechecked.diff.changedReasons, []);
  assert.equal(JSON.stringify(belt), before);

  const html = renderPage(rechecked.view);
  assert.ok(html.includes("Changes since the previous review"));
  assert.ok(html.includes("Newly unavailable (1)"));
  assert.ok(html.includes("Returned (1)"));
  assert.ok(html.includes("alpha-skill"));
  assert.ok(html.includes("beta-skill"));
  assert.ok(html.includes("Repository not accessible"));
  assert.ok(html.includes("skills/alpha"));
  assert.ok(html.includes("skills/beta"));
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.ok(html.includes(rechecked.review.reviewId));
  assert.ok(!html.includes(`value="${shownReview.reviewId}"`));

  // Accepting the refreshed review returns only the currently available beta-skill.
  const accepted = recheckRecipientChoiceWithDiff(
    formValues(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    swappedFacts,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.choice, "load-rest");
  assert.deepEqual(accepted.items, [belt.items[1]]);
});

test("reason-only change reports previous and current reasons while preserving latest choice screen", () => {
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

  const rechecked = recheckRecipientChoiceWithDiff(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    unknownBetaFacts,
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.equal(rechecked.diff.hasChanges, true);
  assert.equal(rechecked.diff.allUnavailable, false);
  assert.deepEqual(rechecked.diff.newlyUnavailable, []);
  assert.deepEqual(rechecked.diff.returned, []);
  assert.equal(rechecked.diff.changedReasons.length, 1);

  const change = rechecked.diff.changedReasons[0];
  assert.equal(change.label, "beta-skill");
  assert.equal(change.previousReason, "repo-no-access");
  assert.equal(change.previousReasonLabel, "Repository not accessible");
  assert.equal(change.currentReason, "repo-not-checked");
  assert.equal(
    change.currentReasonLabel,
    "Repository access could not be checked",
  );
  assert.match(change.previousMessage, /may be private, deleted or renamed/);
  assert.match(change.currentMessage, /could not be checked/);

  const html = renderPage(rechecked.view);
  assert.ok(html.includes("Reason changed (1)"));
  assert.ok(html.includes("Repository not accessible"));
  assert.ok(html.includes("Repository access could not be checked"));
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.ok(html.includes(rechecked.review.reviewId));
});

test("multiple tools under one server stay grouped under that server identity across transitions", () => {
  const belt = multiToolServerBelt();

  const presentReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const missingReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const uncheckedReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => {
      throw new Error("local check unavailable");
    },
  });

  // Available -> unavailable
  const disappeared = diffRecipientAvailability(presentReview, missingReview);
  assert.equal(disappeared.newlyUnavailable.length, 1);
  assert.deepEqual(disappeared.newlyUnavailable[0].identity, {
    kind: "tool",
    server: "local-db",
    tools: ["query_rows", "list_tables", "describe_schema"],
  });
  assert.deepEqual(disappeared.newlyUnavailable[0].tools, [
    "query_rows",
    "list_tables",
    "describe_schema",
  ]);
  assert.equal(
    disappeared.newlyUnavailable[0].reason,
    "server-without-address",
  );

  const disappearedHtml = renderPage(
    recipientAvailabilityDiffView(presentReview, missingReview),
  );
  assert.ok(disappearedHtml.includes("local-db"));
  assert.ok(disappearedHtml.includes("query_rows"));
  assert.ok(disappearedHtml.includes("list_tables"));
  assert.ok(disappearedHtml.includes("describe_schema"));
  assert.ok(
    disappearedHtml.includes("Local server not present and has no address"),
  );
  assert.deepEqual(offeredChoices(disappearedHtml), ["load-rest", "cancel"]);

  // Unavailable reason change
  const reasonChanged = diffRecipientAvailability(
    missingReview,
    uncheckedReview,
  );
  assert.equal(reasonChanged.changedReasons.length, 1);
  assert.equal(
    reasonChanged.changedReasons[0].previousReason,
    "server-without-address",
  );
  assert.equal(
    reasonChanged.changedReasons[0].currentReason,
    "server-presence-not-checked",
  );
  assert.deepEqual(reasonChanged.changedReasons[0].tools, [
    "query_rows",
    "list_tables",
    "describe_schema",
  ]);

  // Unavailable -> returned
  const returned = diffRecipientAvailability(missingReview, presentReview);
  assert.equal(returned.returned.length, 1);
  assert.equal(returned.returned[0].label, "local-db");
  assert.deepEqual(returned.returned[0].tools, [
    "query_rows",
    "list_tables",
    "describe_schema",
  ]);
  assert.equal(returned.returned[0].previousReason, "server-without-address");
  const returnedHtml = renderPage(
    recipientAvailabilityDiffView(missingReview, presentReview),
  );
  assert.ok(returnedHtml.includes("Returned (1)"));
  assert.deepEqual(offeredChoices(returnedHtml), ["load-all", "cancel"]);
});

test("transition to nothing available offers only cancel and refuses prior load-rest", () => {
  const belt = multiToolServerBelt();
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });

  const noneAvailableFacts = {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  };

  const rechecked = recheckRecipientChoiceWithDiff(
    formValues(shownReview.reviewId, "load-all"),
    shownReview,
    belt,
    noneAvailableFacts,
  );

  assert.equal(rechecked.status, "refreshed");
  assert.equal(rechecked.reason, "availability-changed");
  assert.deepEqual(rechecked.items, []);
  assert.equal(rechecked.diff.allUnavailable, true);
  assert.equal(rechecked.diff.newlyUnavailable.length, 2);
  assert.deepEqual(rechecked.review.availability.available, []);
  assert.deepEqual(rechecked.review.availability.choices, ["cancel"]);
  assert.match(rechecked.message, /No items can currently be loaded/);

  const html = renderPage(rechecked.view);
  assert.ok(html.includes("Newly unavailable (2)"));
  assert.ok(html.includes("open-skill"));
  assert.ok(html.includes("local-db"));
  assert.ok(html.includes("query_rows"));
  assert.ok(html.includes("list_tables"));
  assert.ok(html.includes("describe_schema"));
  assert.ok(html.includes("No items can be loaded from this belt."));
  assert.deepEqual(offeredChoices(html), ["cancel"]);

  // Prior load-rest choice submitted against the empty refreshed review is refused with no second check.
  let checked = false;
  const refused = recheckRecipientChoiceWithDiff(
    formValues(rechecked.review.reviewId, "load-rest"),
    rechecked.review,
    belt,
    {
      repoAccess: () => {
        checked = true;
        return "readable";
      },
      serverPresent: () => {
        checked = true;
        return true;
      },
    },
  );
  assert.equal(checked, false);
  assert.equal(refused.status, "needs-choice");
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
});

test("same skill display name in distinct folders compares by exact repo and path", () => {
  const belt = freezeBelt({
    name: "duplicate-name-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "shared-name",
        repo: "github.com/example-org/repo-one",
        path: "skills/shared-name",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "shared-name",
        repo: "github.com/example-org/repo-two",
        path: "skills/shared-name",
        commit: COMMIT_B,
      },
    ],
  });

  const previous = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/repo-one") ? "readable" : "no-access",
    serverPresent: () => false,
  });
  const current = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => (repo.endsWith("/repo-two") ? "readable" : "unknown"),
    serverPresent: () => false,
  });

  const diff = diffRecipientAvailability(previous, current);
  assert.equal(diff.newlyUnavailable.length, 1);
  assert.deepEqual(diff.newlyUnavailable[0].identity, {
    kind: "skill",
    name: "shared-name",
    repo: "github.com/example-org/repo-one",
    path: "skills/shared-name",
  });
  assert.equal(diff.newlyUnavailable[0].reason, "repo-not-checked");

  assert.equal(diff.returned.length, 1);
  assert.deepEqual(diff.returned[0].identity, {
    kind: "skill",
    name: "shared-name",
    repo: "github.com/example-org/repo-two",
    path: "skills/shared-name",
  });
  assert.equal(diff.returned[0].previousReason, "repo-no-access");
});

test("diffRecipientAvailability rejects different belts, changed item metadata, and duplicate identities", () => {
  const beltA = twoRepoBelt();
  const beltB = freezeBelt({
    ...beltA,
    name: "other-belt",
  });
  const beltVersionB = freezeBelt({
    ...beltA,
    version: "2.0.0",
  });
  const beltCommitChanged = freezeBelt({
    name: beltA.name,
    version: beltA.version,
    items: [{ ...beltA.items[0], commit: COMMIT_C }, beltA.items[1]],
  });
  const beltShorter = freezeBelt({
    name: beltA.name,
    version: beltA.version,
    items: [beltA.items[0]],
  });
  const beltDuplicateSkill = freezeBelt({
    name: beltA.name,
    version: beltA.version,
    items: [beltA.items[0], { ...beltA.items[0], commit: COMMIT_C }],
  });

  const facts = {
    repoAccess: () => "readable",
    serverPresent: () => false,
  };
  const reviewA = reviewRecipientAvailability(beltA, facts);
  const reviewB = reviewRecipientAvailability(beltB, facts);
  const reviewVersionB = reviewRecipientAvailability(beltVersionB, facts);
  const reviewCommitChanged = reviewRecipientAvailability(
    beltCommitChanged,
    facts,
  );
  const reviewShorter = reviewRecipientAvailability(beltShorter, facts);
  const reviewDuplicateSkill = reviewRecipientAvailability(
    beltDuplicateSkill,
    facts,
  );

  assert.throws(() => diffRecipientAvailability(reviewA, reviewB), RangeError);
  assert.throws(
    () => diffRecipientAvailability(reviewA, reviewVersionB),
    RangeError,
  );
  assert.throws(
    () => diffRecipientAvailability(reviewA, reviewCommitChanged),
    RangeError,
  );
  assert.throws(
    () => diffRecipientAvailability(reviewA, reviewShorter),
    RangeError,
  );
  assert.throws(
    () => diffRecipientAvailability(reviewDuplicateSkill, reviewDuplicateSkill),
    RangeError,
  );
});

test("identical reviews report no changes and preserve the complete choice screen", () => {
  const belt = twoRepoBelt();
  const facts = {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  };
  const review = reviewRecipientAvailability(belt, facts);
  const diff = diffRecipientAvailability(review, review);

  assert.equal(diff.hasChanges, false);
  assert.equal(diff.allUnavailable, false);
  assert.deepEqual(diff.newlyUnavailable, []);
  assert.deepEqual(diff.returned, []);
  assert.deepEqual(diff.changedReasons, []);

  const view = recipientAvailabilityDiffView(review, review);
  const latest = recipientChoiceView(review);
  const html = renderPage(view);
  assert.ok(
    html.includes(
      "No items changed availability or reason since the previous review.",
    ),
  );
  assert.deepEqual(offeredChoices(html), offeredChoices(renderPage(latest)));
  assert.ok(html.includes(review.reviewId));
});

test("cancel, missing choice, invalid action, stale reviewId, and unchanged continue pass through unchanged", () => {
  const belt = twoRepoBelt();
  const facts = {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  };
  const shownReview = reviewRecipientAvailability(belt, facts);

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

  assert.equal(
    recheckRecipientChoiceWithDiff(
      formValues(shownReview.reviewId, "cancel"),
      shownReview,
      belt,
      spyFacts,
    ).status,
    "cancelled",
  );
  assert.equal(
    recheckRecipientChoiceWithDiff(
      { action: [RECIPIENT_CHOICE_ACTION], reviewId: [shownReview.reviewId] },
      shownReview,
      belt,
      spyFacts,
    ).reason,
    "missing-choice",
  );
  assert.equal(
    recheckRecipientChoiceWithDiff(
      {
        action: ["other"],
        reviewId: [shownReview.reviewId],
        choice: ["load-rest"],
      },
      shownReview,
      belt,
      spyFacts,
    ).reason,
    "invalid-action",
  );
  assert.equal(
    recheckRecipientChoiceWithDiff(
      formValues("stale-id", "load-rest"),
      shownReview,
      belt,
      spyFacts,
    ).reason,
    "stale-review",
  );
  assert.equal(checkCalls, 0);

  const unchanged = recheckRecipientChoiceWithDiff(
    formValues(shownReview.reviewId, "load-rest"),
    shownReview,
    belt,
    facts,
  );
  assert.equal(unchanged.status, "continue");
  assert.equal(unchanged.choice, "load-rest");
  assert.deepEqual(unchanged.items, [belt.items[0]]);
});

test("explicit reviewId override does not leak into refreshed diff view", () => {
  const belt = twoRepoBelt();
  const shownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/alpha-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const rechecked = recheckRecipientChoiceWithDiff(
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

  const html = renderPage(rechecked.view);
  assert.ok(!html.includes("custom-review-token"));
  assert.ok(html.includes(rechecked.review.reviewId));
});

test("control and bidi characters are stripped from rendered diff output", () => {
  const belt = freezeBelt({
    name: "bidi-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "safe\u202ename",
        repo: "github.com/example-org/repo\u0007",
        path: "skills/path\u200f",
        commit: COMMIT_A,
      },
    ],
  });

  const previous = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const current = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });

  const html = renderPage(recipientAvailabilityDiffView(previous, current));
  assert.ok(!html.includes("\u202e"));
  assert.ok(!html.includes("\u0007"));
  assert.ok(!html.includes("\u200f"));
  assert.ok(html.includes("safename"));
});
