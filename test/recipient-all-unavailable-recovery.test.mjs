import test from "node:test";
import assert from "node:assert/strict";
import {
  renderPage,
  renderUpdate,
} from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  recipientChoiceView,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoice } from "../packages/picker/src/recipient-recheck.ts";

const COMMIT_ALPHA = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_BETA = "fedcba9876543210fedcba9876543210fedcba98";
const FP_READ =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_WRITE =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";

const ALPHA_REPO = "github.com/example-org/alpha-skills";
const BETA_REPO = "github.com/example-org/beta-skills";

function createBelt() {
  return Object.freeze({
    name: "all-unavailable-recovery",
    version: "1.0.0",
    items: Object.freeze([
      Object.freeze({
        kind: "skill",
        name: "shared-helper",
        repo: ALPHA_REPO,
        path: "skills/alpha",
        commit: COMMIT_ALPHA,
      }),
      Object.freeze({
        kind: "skill",
        name: "shared-helper",
        repo: BETA_REPO,
        path: "skills/beta",
        commit: COMMIT_BETA,
      }),
      Object.freeze({
        kind: "tool",
        server: "local-notes",
        tools: Object.freeze([
          Object.freeze({ name: "read_notes", fingerprint: FP_READ }),
          Object.freeze({ name: "write_notes", fingerprint: FP_WRITE }),
        ]),
      }),
    ]),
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

function makeFacts(repoStatuses, presentServers = []) {
  return {
    repoAccess(repo) {
      return repoStatuses[repo] ?? "no-access";
    },
    serverPresent(server) {
      return presentServers.includes(server);
    },
  };
}

function recheckWithoutFactLookups(values, review, belt) {
  const calls = [];
  const result = recheckRecipientChoice(values, review, belt, {
    repoAccess(repo) {
      calls.push(["repoAccess", repo]);
      return "unknown";
    },
    serverPresent(server) {
      calls.push(["serverPresent", server]);
      return false;
    },
  });
  assert.deepEqual(calls, []);
  return result;
}

const partialFacts = () =>
  makeFacts({ [ALPHA_REPO]: "readable", [BETA_REPO]: "no-access" });

const emptyFacts = () =>
  makeFacts({ [ALPHA_REPO]: "unknown", [BETA_REPO]: "no-access" });

const recoveredFacts = () =>
  makeFacts({ [ALPHA_REPO]: "unknown", [BETA_REPO]: "readable" });

function reasonSummary(review) {
  return review.availability.unavailable.map((entry) => [
    entry.item.kind === "skill" ? entry.item.path : entry.item.server,
    entry.reason,
  ]);
}

test("moves from partial review to all unavailable and recovers only the namesake replacement", () => {
  const belt = createBelt();
  const snapshot = JSON.stringify(belt);

  // 1. Open partial review: only alpha-skills is available.
  const partialReview = reviewRecipientAvailability(belt, partialFacts());
  assert.deepEqual(partialReview.availability.choices, ["load-rest", "cancel"]);
  assert.deepEqual(
    partialReview.availability.available.map((item) => item.repo),
    [ALPHA_REPO],
  );
  assert.deepEqual(reasonSummary(partialReview), [
    ["skills/beta", "repo-no-access"],
    ["local-notes", "server-without-address"],
  ]);

  const partialView = recipientChoiceView(partialReview);
  const partialHtml = renderPage(partialView);
  const partialUpdate = renderUpdate(partialView);
  assert.deepEqual(offeredChoices(partialHtml), ["load-rest", "cancel"]);
  assert.ok(partialHtml.includes("shared-helper"));
  assert.ok(partialHtml.includes("skills/alpha"));
  assert.ok(partialHtml.includes("skills/beta"));
  assert.ok(partialHtml.includes("Repository not accessible"));
  assert.ok(partialHtml.includes("local-notes"));
  assert.ok(partialHtml.includes("read_notes"));
  assert.ok(partialHtml.includes("write_notes"));
  assert.ok(
    partialHtml.includes("Local server not present and has no address"),
  );
  assert.match(
    partialUpdate.announcement ?? "",
    /Unavailable: 1 skill and 2 tools in 1 server group; remaining: 1 skill for all-unavailable-recovery\./,
  );

  // 2. Last available entry loses access during review: recheck returns empty state.
  const emptied = recheckRecipientChoice(
    formValues(partialReview.reviewId, "load-rest"),
    partialReview,
    belt,
    emptyFacts(),
  );
  assert.equal(emptied.status, "refreshed");
  assert.equal(emptied.reason, "availability-changed");
  assert.deepEqual(emptied.items, []);
  assert.notEqual(emptied.review.reviewId, partialReview.reviewId);
  assert.deepEqual(emptied.review.availability.available, []);
  assert.deepEqual(emptied.review.availability.choices, ["cancel"]);
  assert.deepEqual(reasonSummary(emptied.review), [
    ["skills/alpha", "repo-not-checked"],
    ["skills/beta", "repo-no-access"],
    ["local-notes", "server-without-address"],
  ]);

  const emptyHtml = renderPage(emptied.view);
  const emptyUpdate = renderUpdate(emptied.view);
  assert.deepEqual(offeredChoices(emptyHtml), ["cancel"]);
  assert.ok(emptyHtml.includes("Item availability changed"));
  assert.ok(emptyHtml.includes("No items can be loaded from this belt."));
  assert.ok(emptyHtml.includes("skills/alpha"));
  assert.ok(emptyHtml.includes("Repository access could not be checked"));
  assert.ok(emptyHtml.includes("skills/beta"));
  assert.ok(emptyHtml.includes("Repository not accessible"));
  assert.ok(emptyHtml.includes("local-notes"));
  assert.ok(emptyHtml.includes("Local server not present and has no address"));
  assert.ok(!emptyHtml.includes("Load remaining items"));
  assert.ok(!emptyHtml.includes("Load all items"));
  assert.match(
    emptyUpdate.announcement ?? "",
    /No items can currently be loaded/,
  );

  // 3. Empty state cannot yield a loadable remainder via either reader or recheck.
  for (const choice of ["load-rest", "load-all"]) {
    const staleAttempt = readRecipientChoice(
      formValues(partialReview.reviewId, choice),
      emptied.review,
    );
    assert.equal(staleAttempt.status, "refreshed");
    assert.equal(staleAttempt.reason, "stale-review");
    assert.deepEqual(staleAttempt.items, []);

    const staleRecheck = recheckWithoutFactLookups(
      formValues(partialReview.reviewId, choice),
      emptied.review,
      belt,
    );
    assert.equal(staleRecheck.status, "refreshed");
    assert.equal(staleRecheck.reason, "stale-review");
    assert.deepEqual(staleRecheck.items, []);

    const emptyReader = readRecipientChoice(
      formValues(emptied.review.reviewId, choice),
      emptied.review,
    );
    assert.equal(emptyReader.status, "needs-choice");
    assert.equal(emptyReader.reason, "invalid-choice");
    assert.deepEqual(emptyReader.items, []);

    const emptyRecheck = recheckWithoutFactLookups(
      formValues(emptied.review.reviewId, choice),
      emptied.review,
      belt,
    );
    assert.equal(emptyRecheck.status, "needs-choice");
    assert.equal(emptyRecheck.reason, "invalid-choice");
    assert.deepEqual(emptyRecheck.items, []);
  }

  // 4. Restore a different entry with the same display name ("shared-helper").
  const recoveredReview = reviewRecipientAvailability(belt, recoveredFacts());
  assert.notEqual(recoveredReview.reviewId, partialReview.reviewId);
  assert.notEqual(recoveredReview.reviewId, emptied.review.reviewId);
  assert.deepEqual(recoveredReview.availability.choices, [
    "load-rest",
    "cancel",
  ]);
  assert.deepEqual(
    recoveredReview.availability.available.map((item) => ({
      name: item.name,
      repo: item.repo,
      path: item.path,
      commit: item.commit,
    })),
    [
      {
        name: "shared-helper",
        repo: BETA_REPO,
        path: "skills/beta",
        commit: COMMIT_BETA,
      },
    ],
  );
  assert.deepEqual(reasonSummary(recoveredReview), [
    ["skills/alpha", "repo-not-checked"],
    ["local-notes", "server-without-address"],
  ]);

  const recoveredView = recipientChoiceView(recoveredReview);
  const recoveredHtml = renderPage(recoveredView);
  assert.deepEqual(offeredChoices(recoveredHtml), ["load-rest", "cancel"]);
  assert.ok(recoveredHtml.includes("skills/alpha"));
  assert.ok(recoveredHtml.includes("Repository access could not be checked"));
  assert.ok(recoveredHtml.includes("local-notes"));
  assert.ok(
    recoveredHtml.includes("Local server not present and has no address"),
  );
  assert.ok(recoveredHtml.includes("skills/beta"));
  assert.ok(!recoveredHtml.includes("Repository not accessible"));

  // 5. Obsolete selections from both earlier reviews cannot carry forward.
  for (const oldReviewId of [partialReview.reviewId, emptied.review.reviewId]) {
    for (const choice of ["load-rest", "load-all"]) {
      const fromReader = readRecipientChoice(
        formValues(oldReviewId, choice),
        recoveredReview,
      );
      assert.equal(fromReader.status, "refreshed");
      assert.equal(fromReader.reason, "stale-review");
      assert.deepEqual(fromReader.items, []);

      const fromRecheck = recheckWithoutFactLookups(
        formValues(oldReviewId, choice),
        recoveredReview,
        belt,
      );
      assert.equal(fromRecheck.status, "refreshed");
      assert.equal(fromRecheck.reason, "stale-review");
      assert.deepEqual(fromRecheck.items, []);
    }
  }

  // load-all is not offered on the recovered partial review.
  const loadAllRefused = recheckWithoutFactLookups(
    formValues(recoveredReview.reviewId, "load-all"),
    recoveredReview,
    belt,
  );
  assert.equal(loadAllRefused.status, "needs-choice");
  assert.equal(loadAllRefused.reason, "invalid-choice");
  assert.deepEqual(loadAllRefused.items, []);

  // 6. Accepting load-rest yields only the recovered beta identity.
  const accepted = recheckRecipientChoice(
    formValues(recoveredReview.reviewId, "load-rest"),
    recoveredReview,
    belt,
    recoveredFacts(),
  );
  assert.equal(accepted.status, "continue");
  assert.equal(accepted.choice, "load-rest");
  assert.equal(accepted.reviewId, recoveredReview.reviewId);
  assert.equal(accepted.items.length, 1);
  assert.deepEqual(accepted.items[0], belt.items[1]);
  assert.equal(accepted.items[0].repo, BETA_REPO);
  assert.equal(accepted.items[0].path, "skills/beta");
  assert.equal(accepted.items[0].commit, COMMIT_BETA);
  assert.notEqual(accepted.items[0].repo, ALPHA_REPO);
  assert.notEqual(accepted.items[0].commit, COMMIT_ALPHA);

  assert.equal(JSON.stringify(belt), snapshot);
});

test("cancel ends the flow at every transition without rechecking availability", () => {
  const belt = createBelt();
  const snapshot = JSON.stringify(belt);

  // Transition 1: initial partial review.
  const partialReview = reviewRecipientAvailability(belt, partialFacts());
  const cancelPartialReader = readRecipientChoice(
    formValues(partialReview.reviewId, "cancel"),
    partialReview,
  );
  assert.equal(cancelPartialReader.status, "cancelled");
  assert.deepEqual(cancelPartialReader.items, []);
  assert.ok(
    renderPage(cancelPartialReader.view).includes(
      "Import cancelled. No items were loaded.",
    ),
  );

  const cancelPartialRecheck = recheckWithoutFactLookups(
    formValues(partialReview.reviewId, "cancel"),
    partialReview,
    belt,
  );
  assert.equal(cancelPartialRecheck.status, "cancelled");
  assert.deepEqual(cancelPartialRecheck.items, []);

  // Transition 2: empty (all-unavailable) review.
  const emptied = recheckRecipientChoice(
    formValues(partialReview.reviewId, "load-rest"),
    partialReview,
    belt,
    emptyFacts(),
  );
  assert.equal(emptied.status, "refreshed");
  assert.equal(emptied.reason, "availability-changed");

  const staleCancelOnEmpty = recheckWithoutFactLookups(
    formValues(partialReview.reviewId, "cancel"),
    emptied.review,
    belt,
  );
  assert.equal(staleCancelOnEmpty.status, "refreshed");
  assert.equal(staleCancelOnEmpty.reason, "stale-review");
  assert.deepEqual(staleCancelOnEmpty.items, []);

  const cancelEmptyReader = readRecipientChoice(
    formValues(emptied.review.reviewId, "cancel"),
    emptied.review,
  );
  assert.equal(cancelEmptyReader.status, "cancelled");
  assert.deepEqual(cancelEmptyReader.items, []);
  assert.ok(
    renderPage(cancelEmptyReader.view).includes(
      "Import cancelled. No items were loaded.",
    ),
  );

  const cancelEmptyRecheck = recheckWithoutFactLookups(
    formValues(emptied.review.reviewId, "cancel"),
    emptied.review,
    belt,
  );
  assert.equal(cancelEmptyRecheck.status, "cancelled");
  assert.deepEqual(cancelEmptyRecheck.items, []);

  // Transition 3: recovered review with namesake member.
  const recoveredReview = reviewRecipientAvailability(belt, recoveredFacts());
  for (const oldReviewId of [partialReview.reviewId, emptied.review.reviewId]) {
    const staleCancel = recheckWithoutFactLookups(
      formValues(oldReviewId, "cancel"),
      recoveredReview,
      belt,
    );
    assert.equal(staleCancel.status, "refreshed");
    assert.equal(staleCancel.reason, "stale-review");
    assert.deepEqual(staleCancel.items, []);
  }

  const cancelRecoveredReader = readRecipientChoice(
    formValues(recoveredReview.reviewId, "cancel"),
    recoveredReview,
  );
  assert.equal(cancelRecoveredReader.status, "cancelled");
  assert.deepEqual(cancelRecoveredReader.items, []);
  assert.ok(
    renderPage(cancelRecoveredReader.view).includes(
      "Import cancelled. No items were loaded.",
    ),
  );

  const cancelRecoveredRecheck = recheckWithoutFactLookups(
    formValues(recoveredReview.reviewId, "cancel"),
    recoveredReview,
    belt,
  );
  assert.equal(cancelRecoveredRecheck.status, "cancelled");
  assert.deepEqual(cancelRecoveredRecheck.items, []);

  assert.equal(JSON.stringify(belt), snapshot);
});
