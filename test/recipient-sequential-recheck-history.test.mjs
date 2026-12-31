import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  createRecipientRecheckHistory,
  recordRecipientRecheck,
  recipientRecheckHistoryView,
  submitRecipientRecheckHistoryChoice,
  summarizeRecipientRecheckHistory,
} from "../packages/picker/src/recipient-recheck-history.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "1111111111111111111111111111111111111111";
const COMMIT_D = "2222222222222222222222222222222222222222";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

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
          : Object.freeze({ ...item }),
      ),
    ),
  });
}

function mixedBelt(version = "1.0.0", name = "shared-belt") {
  return freezeBelt({
    name,
    version,
    items: [
      {
        kind: "skill",
        name: "flaky-skill",
        repo: "github.com/example-org/flaky-skills",
        path: "skills/flaky",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "blocked-skill",
        repo: "github.com/example-org/blocked-skills",
        path: "skills/blocked",
        commit: COMMIT_B,
      },
      {
        kind: "skill",
        name: "steady-skill",
        repo: "github.com/example-org/steady-skills",
        path: "skills/steady",
        commit: COMMIT_C,
      },
      {
        kind: "tool",
        server: "local-index",
        tools: [
          { name: "search_docs", fingerprint: FP_1 },
          { name: "list_entries", fingerprint: FP_2 },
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

test("three successive synthetic checks distinguish came-back-and-failed-again from stayed-unavailable", () => {
  const belt = mixedBelt();
  const snapshot = JSON.stringify(belt);

  // Check 1: flaky-skill, blocked-skill, local-index unavailable; steady-skill available
  const r1 = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/steady-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });
  const h1 = createRecipientRecheckHistory(r1);

  // Check 2: flaky-skill comes back; blocked-skill and local-index stay unavailable
  const r2 = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/blocked-skills") ? "no-access" : "readable",
    serverPresent: () => false,
  });
  const step2 = recordRecipientRecheck(h1, r2);
  assert.equal(step2.reset, false);
  assert.equal(step2.history.reviews.length, 2);

  // Check 3: flaky-skill fails again (different reason); blocked-skill and local-index stay unavailable
  const r3 = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => {
      if (repo.endsWith("/steady-skills")) return "readable";
      if (repo.endsWith("/flaky-skills")) return "unknown";
      return "no-access";
    },
    serverPresent: () => false,
  });
  const step3 = recordRecipientRecheck(step2.history, r3);
  assert.equal(step3.reset, false);
  assert.equal(step3.history.reviews.length, 3);
  assert.equal(step3.summary.reviewCount, 3);
  assert.equal(step3.summary.initialReviewId, r1.reviewId);
  assert.equal(step3.summary.latestReviewId, r3.reviewId);
  assert.equal(step3.summary.stepDiffs.length, 2);
  assert.equal(step3.summary.hasChanges, true);

  assert.deepEqual(
    step3.summary.recoveredAndFailedAgain.map((item) => item.label),
    ["flaky-skill"],
  );
  assert.equal(
    step3.summary.recoveredAndFailedAgain[0].currentReason,
    "repo-not-checked",
  );
  assert.equal(
    step3.summary.recoveredAndFailedAgain[0].currentReasonLabel,
    "Repository access could not be checked",
  );
  assert.deepEqual(
    step3.summary.recoveredAndFailedAgain[0].returnedAtReviews,
    [2],
  );
  assert.deepEqual(
    step3.summary.recoveredAndFailedAgain[0].failedAtReviews,
    [3],
  );

  assert.deepEqual(
    step3.summary.stayedUnavailable.map((item) => item.label),
    ["blocked-skill", "local-index"],
  );
  assert.equal(
    step3.summary.stayedUnavailable[0].currentReason,
    "repo-no-access",
  );
  assert.deepEqual(step3.summary.stayedUnavailable[1].tools, [
    "search_docs",
    "list_entries",
  ]);
  assert.equal(
    step3.summary.stayedUnavailable[1].currentReason,
    "server-without-address",
  );
  assert.deepEqual(step3.summary.newlyUnavailable, []);
  assert.deepEqual(step3.summary.recovered, []);

  const view = recipientRecheckHistoryView(step3.history);
  const html = renderPage(view);
  assert.ok(html.includes("Came back and failed again (1)"));
  assert.ok(html.includes("Stayed unavailable throughout (2)"));
  assert.ok(html.includes("flaky-skill"));
  assert.ok(html.includes("Repository access could not be checked"));
  assert.ok(html.includes("returned at check 2; failed again at check 3"));
  assert.ok(html.includes("blocked-skill"));
  assert.ok(html.includes("local-index"));
  assert.ok(html.includes("search_docs"));
  assert.ok(html.includes("list_entries"));
  assert.ok(html.includes("Local server not present and has no address"));
  assert.deepEqual(offeredChoices(html), ["load-rest", "cancel"]);
  assert.ok(html.includes(`value="${r3.reviewId}"`));

  // Stale review ID from check 1 or check 2 must be rejected with no items.
  const stale = submitRecipientRecheckHistoryChoice(
    formValues(r1.reviewId, "load-rest"),
    step3.history,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);

  // Fresh choice against the latest review returns only latest available items.
  const accepted = submitRecipientRecheckHistoryChoice(
    formValues(r3.reviewId, "load-rest"),
    step3.history,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.reviewId, r3.reviewId);
  assert.equal(accepted.choice, "load-rest");
  assert.deepEqual(
    accepted.items.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["steady-skill"],
  );

  // Source belt is untouched.
  assert.equal(JSON.stringify(belt), snapshot);
});

test("reason change with unchanged counts is surfaced with current and initial reasons", () => {
  const belt = mixedBelt();

  // All 3 checks have 1 available and 3 unavailable.
  const r1 = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/steady-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });
  const r2 = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => {
      if (repo.endsWith("/steady-skills")) return "readable";
      if (repo.endsWith("/blocked-skills")) return "unknown";
      return "no-access";
    },
    serverPresent: () => false,
  });
  const r3 = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => {
      if (repo.endsWith("/steady-skills")) return "readable";
      if (repo.endsWith("/blocked-skills")) return "unknown";
      return "no-access";
    },
    serverPresent: () => {
      throw new Error("local server lookup failed");
    },
  });

  assert.equal(r1.availability.available.length, 1);
  assert.equal(r2.availability.available.length, 1);
  assert.equal(r3.availability.available.length, 1);
  assert.equal(r1.availability.unavailable.length, 3);
  assert.equal(r2.availability.unavailable.length, 3);
  assert.equal(r3.availability.unavailable.length, 3);

  let history = createRecipientRecheckHistory(r1);
  history = recordRecipientRecheck(history, r2).history;
  const result = recordRecipientRecheck(history, r3);

  assert.equal(result.reset, false);
  assert.equal(result.summary.hasChanges, true);
  assert.deepEqual(result.summary.recoveredAndFailedAgain, []);
  assert.deepEqual(result.summary.recovered, []);
  assert.deepEqual(result.summary.newlyUnavailable, []);
  assert.equal(result.summary.stayedUnavailable.length, 3);
  assert.equal(result.summary.changedReasonsSinceInitial.length, 2);

  const blocked = result.summary.stayedUnavailable.find(
    (item) => item.label === "blocked-skill",
  );
  assert.equal(blocked.reasonChanged, true);
  assert.equal(blocked.initialReason, "repo-no-access");
  assert.equal(blocked.currentReason, "repo-not-checked");

  const server = result.summary.stayedUnavailable.find(
    (item) => item.label === "local-index",
  );
  assert.equal(server.reasonChanged, true);
  assert.equal(server.initialReason, "server-without-address");
  assert.equal(server.currentReason, "server-presence-not-checked");
  assert.deepEqual(server.tools, ["search_docs", "list_entries"]);

  const html = renderPage(recipientRecheckHistoryView(result.history));
  assert.ok(html.includes("Local server presence could not be checked"));
  assert.ok(html.includes("Local server not present and has no address"));
  assert.ok(html.includes("Repository access could not be checked"));
  assert.ok(html.includes("Repository not accessible"));
  assert.ok(html.includes("search_docs"));
  assert.ok(html.includes("list_entries"));
});

test("recovered server updates authoritative choices to load-all and cancel", () => {
  const belt = freezeBelt({
    name: "server-recovery-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "steady-skill",
        repo: "github.com/example-org/steady-skills",
        path: "skills/steady",
        commit: COMMIT_C,
      },
      {
        kind: "tool",
        server: "local-index",
        tools: [
          { name: "search_docs", fingerprint: FP_1 },
          { name: "list_entries", fingerprint: FP_2 },
        ],
      },
    ],
  });

  const r1 = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const r2 = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => {
      throw new Error("temporarily unreadable");
    },
  });
  const r3 = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });

  let history = createRecipientRecheckHistory(r1);
  history = recordRecipientRecheck(history, r2).history;
  const result = recordRecipientRecheck(history, r3);

  assert.equal(result.reset, false);
  assert.equal(result.summary.recovered.length, 1);
  assert.equal(result.summary.recovered[0].label, "local-index");
  assert.deepEqual(result.summary.recovered[0].tools, [
    "search_docs",
    "list_entries",
  ]);
  assert.equal(
    result.summary.recovered[0].initialReason,
    "server-without-address",
  );
  assert.deepEqual(result.summary.stayedUnavailable, []);
  assert.deepEqual(result.summary.recoveredAndFailedAgain, []);

  const html = renderPage(recipientRecheckHistoryView(result.history));
  assert.ok(html.includes("Recovered since initial review (1)"));
  assert.ok(html.includes("local-index"));
  assert.ok(html.includes("search_docs"));
  assert.ok(html.includes("list_entries"));
  assert.deepEqual(offeredChoices(html), ["load-all", "cancel"]);

  // Prior load-rest choice from r1 is no longer valid on r3.
  const staleLoadRest = submitRecipientRecheckHistoryChoice(
    formValues(r3.reviewId, "load-rest"),
    result.history,
  );
  assert.equal(staleLoadRest.status, "needs-choice");
  assert.equal(staleLoadRest.reason, "invalid-choice");
  assert.deepEqual(staleLoadRest.items, []);

  const accepted = submitRecipientRecheckHistoryChoice(
    formValues(r3.reviewId, "load-all"),
    result.history,
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.items.length, 2);
});

test("cancellation succeeds with latest reviewId and refuses stale reviewId", () => {
  const belt = mixedBelt();
  const r1 = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const r2 = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("/steady-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const step2 = recordRecipientRecheck(createRecipientRecheckHistory(r1), r2);

  // Stale cancel from r1 is refused as stale-review.
  const staleCancel = submitRecipientRecheckHistoryChoice(
    formValues(r1.reviewId, "cancel"),
    step2.history,
  );
  assert.equal(staleCancel.status, "refreshed");
  assert.equal(staleCancel.reason, "stale-review");
  assert.deepEqual(staleCancel.items, []);

  // Fresh cancel from r2 succeeds and preserves history in rendered view.
  const cancelled = submitRecipientRecheckHistoryChoice(
    formValues(r2.reviewId, "cancel"),
    step2.history,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  const html = renderPage(cancelled.view);
  assert.ok(html.includes("Import cancelled. No items were loaded."));
  assert.ok(html.includes("Availability history (initial to latest)"));
});

test("belt revision changes reset comparison history", () => {
  const beltV1 = mixedBelt("1.0.0");
  const r1 = reviewRecipientAvailability(beltV1, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const historyV1 = createRecipientRecheckHistory(r1);

  // Version bump resets.
  const beltV2 = mixedBelt("1.1.0");
  const r2Version = reviewRecipientAvailability(beltV2, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const resetByVersion = recordRecipientRecheck(historyV1, r2Version);
  assert.equal(resetByVersion.reset, true);
  assert.equal(resetByVersion.history.reviews.length, 1);
  assert.equal(resetByVersion.summary.reset, true);
  assert.equal(resetByVersion.summary.initialReviewId, r2Version.reviewId);
  assert.equal(resetByVersion.summary.latestReviewId, r2Version.reviewId);
  const resetHtml = renderPage(
    recipientRecheckHistoryView(resetByVersion.history, { reset: true }),
  );
  assert.ok(
    resetHtml.includes(
      "The belt revision changed. Comparison was reset to start from this review.",
    ),
  );

  // Skill commit change under the same version also resets.
  const beltChangedCommit = freezeBelt({
    name: beltV1.name,
    version: beltV1.version,
    items: beltV1.items.map((item) =>
      item.kind === "skill" && item.name === "flaky-skill"
        ? { ...item, commit: COMMIT_D }
        : item,
    ),
  });
  const rCommit = reviewRecipientAvailability(beltChangedCommit, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const resetByCommit = recordRecipientRecheck(historyV1, rCommit);
  assert.equal(resetByCommit.reset, true);
  assert.equal(resetByCommit.history.reviews.length, 1);
  assert.equal(resetByCommit.summary.reset, true);

  // Belt name change also resets.
  const beltRenamed = mixedBelt("1.0.0", "other-belt");
  const rName = reviewRecipientAvailability(beltRenamed, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const resetByName = recordRecipientRecheck(historyV1, rName);
  assert.equal(resetByName.reset, true);
  assert.equal(resetByName.history.reviews.length, 1);
});

test("all-unavailable latest review allows only cancel and empty history throws", () => {
  const belt = mixedBelt();
  const r1 = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const r2 = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const step2 = recordRecipientRecheck(createRecipientRecheckHistory(r1), r2);
  assert.equal(step2.summary.allUnavailable, true);
  assert.equal(step2.summary.newlyUnavailable.length, 4);

  const html = renderPage(recipientRecheckHistoryView(step2.history));
  assert.deepEqual(offeredChoices(html), ["cancel"]);
  assert.ok(html.includes("Newly unavailable since initial review (4)"));

  const rejectedContinue = submitRecipientRecheckHistoryChoice(
    formValues(r2.reviewId, "load-rest"),
    step2.history,
  );
  assert.equal(rejectedContinue.status, "needs-choice");
  assert.equal(rejectedContinue.reason, "invalid-choice");
  assert.deepEqual(rejectedContinue.items, []);

  assert.throws(
    () =>
      summarizeRecipientRecheckHistory({
        beltName: "shared-belt",
        beltVersion: "1.0.0",
        reviews: [],
      }),
    RangeError,
  );
});

test("duplicate item identities in a review are rejected", () => {
  const duplicateBelt = freezeBelt({
    name: "dup-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "dup-a",
        repo: "github.com/example-org/dup-skills",
        path: "skills/dup",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "dup-b",
        repo: "github.com/example-org/dup-skills",
        path: "skills/dup",
        commit: COMMIT_B,
      },
    ],
  });
  const review = reviewRecipientAvailability(duplicateBelt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  assert.throws(() => createRecipientRecheckHistory(review), RangeError);
  assert.throws(() => recordRecipientRecheck(null, review), RangeError);
});
