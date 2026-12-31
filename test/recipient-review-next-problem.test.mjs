import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import {
  RECIPIENT_NEXT_PROBLEM_ACTION,
  RECIPIENT_PREVIOUS_PROBLEM_ACTION,
  createRecipientReviewNextProblem,
  recipientProblemIdentityKey,
} from "../packages/picker/src/recipient-review-next-problem.ts";

const COMMIT_A = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_B = "fedcba9876543210fedcba9876543210fedcba98";
const COMMIT_C = "1111111111111111111111111111111111111111";
const FP_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";

function actionsIn(html) {
  return [...html.matchAll(/name="action" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function choicesIn(html) {
  return [...html.matchAll(/name="choice" value="([^"]+)"/g)].map(
    (match) => match[1],
  );
}

function navValues(action, reviewId) {
  return {
    action: [action],
    reviewId: [reviewId],
  };
}

function assertNoLoadOrSetupAction(html) {
  const allowed = new Set([
    RECIPIENT_PREVIOUS_PROBLEM_ACTION,
    RECIPIENT_NEXT_PROBLEM_ACTION,
    RECIPIENT_CHOICE_ACTION,
  ]);
  for (const action of actionsIn(html)) {
    assert.ok(allowed.has(action), `Unexpected action emitted: ${action}`);
  }
}

function duplicateDisplayNameBelt() {
  return {
    name: "duplicate-names-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "helper",
        repo: "github.com/example-org/alpha-repo",
        path: "skills/helper",
        commit: COMMIT_A,
      },
      {
        kind: "skill",
        name: "helper",
        repo: "github.com/example-org/beta-repo",
        path: "skills/helper",
        commit: COMMIT_B,
      },
      {
        kind: "skill",
        name: "helper",
        repo: "github.com/example-org/gamma-repo",
        path: "skills/helper-alt",
        commit: COMMIT_C,
      },
      {
        kind: "tool",
        server: "helper",
        tools: [
          { name: "list_items", fingerprint: FP_2 },
          { name: "read_item", fingerprint: FP_1 },
        ],
      },
    ],
  };
}

test("steps through several identical display names using actual skill pins and server tool identity", () => {
  const belt = duplicateDisplayNameBelt();
  const review = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });

  const controller = createRecipientReviewNextProblem(review);
  const initialState = controller.state();
  assert.equal(initialState.status, "initial");
  assert.equal(initialState.totalProblems, 4);
  assert.equal(initialState.currentIndex, 0);
  assert.equal(initialState.hasPrevious, false);
  assert.equal(initialState.hasNext, true);
  assert.deepEqual(initialState.choices, ["cancel"]);

  const initialHtml = renderPage(controller.view());
  assert.match(
    initialHtml,
    new RegExp(`github\\.com/example-org/alpha-repo/skills/helper@${COMMIT_A}`),
  );
  assert.deepEqual(choicesIn(initialHtml), ["cancel"]);
  assertNoLoadOrSetupAction(initialHtml);
  assert.ok(actionsIn(initialHtml).includes(RECIPIENT_NEXT_PROBLEM_ACTION));
  assert.ok(
    !actionsIn(initialHtml).includes(RECIPIENT_PREVIOUS_PROBLEM_ACTION),
  );

  // Move to second "helper" skill (different repo and commit)
  const step2 = controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, review.reviewId),
  );
  assert.equal(step2.status, "navigated");
  assert.deepEqual(step2.items, []);
  assert.equal(step2.state.currentIndex, 1);
  assert.equal(step2.state.currentProblem?.identity.kind, "skill");
  assert.equal(
    step2.state.currentProblem?.identity.repo,
    "github.com/example-org/beta-repo",
  );
  assert.equal(step2.state.currentProblem?.identity.commit, COMMIT_B);
  assert.notEqual(
    initialState.currentProblem?.key,
    step2.state.currentProblem?.key,
  );
  assert.match(
    renderPage(step2.view),
    new RegExp(`github\\.com/example-org/beta-repo/skills/helper@${COMMIT_B}`),
  );

  // Move to third "helper" skill
  const step3 = controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, review.reviewId),
  );
  assert.equal(step3.state.currentIndex, 2);
  assert.match(
    renderPage(step3.view),
    new RegExp(
      `github\\.com/example-org/gamma-repo/skills/helper-alt@${COMMIT_C}`,
    ),
  );

  // Move to tool server also named "helper"
  const step4 = controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, review.reviewId),
  );
  assert.equal(step4.state.currentIndex, 3);
  assert.equal(step4.state.hasNext, false);
  assert.equal(step4.state.currentProblem?.identity.kind, "tool");
  assert.deepEqual(step4.state.currentProblem?.identity.tools, [
    { name: "list_items", fingerprint: FP_2 },
    { name: "read_item", fingerprint: FP_1 },
  ]);
  const step4Html = renderPage(step4.view);
  assert.match(step4Html, /list_items/);
  assert.match(step4Html, /read_item/);
  assert.match(step4Html, new RegExp(FP_1));
  assert.match(step4Html, new RegExp(FP_2));
  assertNoLoadOrSetupAction(step4Html);

  // Boundary: next at end stays in place
  const atEnd = controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, review.reviewId),
  );
  assert.equal(atEnd.status, "at-end");
  assert.equal(atEnd.state.currentIndex, 3);
  assert.deepEqual(atEnd.items, []);

  // Identity key distinguishes tool fingerprint differences for the same server
  const sameServerDifferentPin = {
    kind: "tool",
    server: "helper",
    tools: [
      { name: "list_items", fingerprint: FP_2 },
      { name: "read_item", fingerprint: FP_3 },
    ],
  };
  assert.notEqual(
    recipientProblemIdentityKey(belt.items[3]),
    recipientProblemIdentityKey(sameServerDifferentPin),
  );

  // Identity key distinguishes skill commit differences for the same repo/path
  const sameRepoDifferentCommit = {
    ...belt.items[0],
    commit: COMMIT_B,
  };
  assert.notEqual(
    recipientProblemIdentityKey(belt.items[0]),
    recipientProblemIdentityKey(sameRepoDifferentCommit),
  );
});

test("recheck with changed reason stays on current problem, announces change, and composes diff view", () => {
  const belt = duplicateDisplayNameBelt();
  const initialReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("alpha-repo") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const controller = createRecipientReviewNextProblem(initialReview);
  // Move to beta-repo helper (index 0 is beta-repo, index 1 is gamma-repo)
  const beforeRecheck = controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, initialReview.reviewId),
  );
  assert.equal(
    beforeRecheck.state.currentProblem?.identity.repo,
    "github.com/example-org/gamma-repo",
  );

  const changedReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => {
      if (repo.endsWith("alpha-repo")) return "readable";
      if (repo.endsWith("gamma-repo")) return "unknown";
      return "no-access";
    },
    serverPresent: () => false,
  });

  const afterRecheck = controller.recheck(changedReview);
  assert.equal(afterRecheck.status, "reason-changed");
  assert.deepEqual(afterRecheck.items, []);
  assert.equal(
    afterRecheck.state.currentProblem?.identity.repo,
    "github.com/example-org/gamma-repo",
  );
  assert.match(afterRecheck.message, /Reason changed/i);
  assert.match(afterRecheck.message, /Repository not accessible/);
  assert.match(afterRecheck.message, /Repository access could not be checked/);
  assert.equal(afterRecheck.state.diff?.changedReasons.length, 1);

  const html = renderPage(afterRecheck.view);
  assert.match(html, /Changes since the previous review/);
  assert.match(html, /Reason changed/);
  assert.deepEqual(choicesIn(html), ["load-rest", "cancel"]);
  assertNoLoadOrSetupAction(html);

  // Stale navigation button from initialReview is refused
  const stale = controller.handle(
    navValues(RECIPIENT_PREVIOUS_PROBLEM_ACTION, initialReview.reviewId),
  );
  assert.equal(stale.status, "stale-review");
  assert.deepEqual(stale.items, []);
  assert.equal(
    stale.state.currentProblem?.identity.repo,
    "github.com/example-org/gamma-repo",
  );
});

test("recheck with reordered review keeps current problem selected by identity", () => {
  const belt = duplicateDisplayNameBelt();
  const initialReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });

  const controller = createRecipientReviewNextProblem(initialReview);
  // Move to beta-repo helper (index 1)
  controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, initialReview.reviewId),
  );
  const targetKey = controller.state().currentProblem?.key;
  assert.equal(controller.state().currentIndex, 1);

  const reorderedBelt = {
    ...belt,
    items: [belt.items[3], belt.items[2], belt.items[0], belt.items[1]],
  };
  const reorderedReview = reviewRecipientAvailability(reorderedBelt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });

  const result = controller.recheck(reorderedReview);
  assert.equal(result.status, "reordered");
  assert.deepEqual(result.items, []);
  assert.equal(result.state.currentProblem?.key, targetKey);
  assert.equal(result.state.currentIndex, 3);
  assert.equal(result.state.hasNext, false);
  assert.equal(result.state.hasPrevious, true);
  assert.match(result.message, /now 4 of 4/);
});

test("recovery of the last problem announces the change and offers the next remaining problem", () => {
  const belt = duplicateDisplayNameBelt();
  const initialReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("gamma-repo") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const controller = createRecipientReviewNextProblem(initialReview);
  // Unavailable order: alpha (0), beta (1), server helper (2)
  controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, initialReview.reviewId),
  );
  const lastStep = controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, initialReview.reviewId),
  );
  assert.equal(lastStep.state.currentIndex, 2);
  assert.equal(lastStep.state.currentProblem?.identity.kind, "tool");

  // Server helper recovers; alpha and beta remain unavailable
  const recoveredLastReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("gamma-repo") ? "readable" : "no-access",
    serverPresent: () => true,
  });
  const afterRecovery = controller.recheck(recoveredLastReview);
  assert.equal(afterRecovery.status, "cleared-next");
  assert.deepEqual(afterRecovery.items, []);
  assert.equal(afterRecovery.state.clearedProblem?.kind, "tool");
  assert.equal(afterRecovery.state.currentIndex, 0);
  assert.equal(
    afterRecovery.state.currentProblem?.identity.repo,
    "github.com/example-org/alpha-repo",
  );
  assert.match(afterRecovery.message, /cleared and is now available/);
  assert.match(afterRecovery.message, /Next remaining problem \(1 of 2\)/);
  assert.deepEqual(choicesIn(renderPage(afterRecovery.view)), [
    "load-rest",
    "cancel",
  ]);
  assertNoLoadOrSetupAction(renderPage(afterRecovery.view));
});

test("recovery of the only remaining problem clears all problems and permits load-all or cancel", () => {
  const belt = {
    name: "single-problem-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "only-skill",
        repo: "github.com/example-org/only-repo",
        path: "skills/only",
        commit: COMMIT_A,
      },
    ],
  };

  const initialReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const controller = createRecipientReviewNextProblem(initialReview);
  assert.deepEqual(controller.state().choices, ["cancel"]);

  const recoveredReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => false,
  });
  const result = controller.recheck(recoveredReview);
  assert.equal(result.status, "cleared-all");
  assert.deepEqual(result.items, []);
  assert.equal(result.state.totalProblems, 0);
  assert.equal(result.state.currentProblem, null);
  assert.equal(result.state.hasPrevious, false);
  assert.equal(result.state.hasNext, false);
  assert.deepEqual(result.state.choices, ["load-all", "cancel"]);
  assert.match(result.message, /cleared and is now available/);
  assert.match(result.message, /No unavailable items remain/);

  const html = renderPage(result.view);
  assert.deepEqual(choicesIn(html), ["load-all", "cancel"]);
  assertNoLoadOrSetupAction(html);
});

test("newly unavailable item updates choices and either focuses it from empty or preserves place", () => {
  const belt = duplicateDisplayNameBelt();
  // Case 1: starts with zero unavailable items
  const allGoodReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const fromEmpty = createRecipientReviewNextProblem(allGoodReview);
  assert.equal(fromEmpty.state().totalProblems, 0);
  assert.deepEqual(fromEmpty.state().choices, ["load-all", "cancel"]);

  const oneDownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("beta-repo") ? "no-access" : "readable",
    serverPresent: () => true,
  });
  const newly = fromEmpty.recheck(oneDownReview);
  assert.equal(newly.status, "newly-unavailable");
  assert.deepEqual(newly.items, []);
  assert.equal(newly.state.totalProblems, 1);
  assert.equal(
    newly.state.currentProblem?.identity.repo,
    "github.com/example-org/beta-repo",
  );
  assert.deepEqual(newly.state.choices, ["load-rest", "cancel"]);
  assert.match(newly.message, /1 item became unavailable/);
  assert.deepEqual(choicesIn(renderPage(newly.view)), ["load-rest", "cancel"]);
  assertNoLoadOrSetupAction(renderPage(newly.view));

  // Case 2: already focused on beta-repo; alpha-repo becomes newly unavailable before it
  const twoDownReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("alpha-repo") || repo.endsWith("beta-repo")
        ? "no-access"
        : "readable",
    serverPresent: () => true,
  });
  const stayed = fromEmpty.recheck(twoDownReview);
  assert.equal(stayed.status, "reordered");
  assert.deepEqual(stayed.items, []);
  assert.equal(
    stayed.state.currentProblem?.identity.repo,
    "github.com/example-org/beta-repo",
  );
  assert.equal(stayed.state.currentIndex, 1);
  assert.equal(stayed.state.diff?.newlyUnavailable.length, 1);
  assert.match(renderPage(stayed.view), /Newly unavailable \(1\)/);
  assertNoLoadOrSetupAction(renderPage(stayed.view));
});

test("clearing a middle problem offers the next problem that followed it", () => {
  const belt = duplicateDisplayNameBelt();
  const initialReview = reviewRecipientAvailability(belt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });
  const controller = createRecipientReviewNextProblem(initialReview);
  // Move to beta-repo (index 1)
  controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, initialReview.reviewId),
  );

  // beta-repo recovers; next after it was gamma-repo
  const recoveredMiddle = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("beta-repo") ? "readable" : "no-access",
    serverPresent: () => false,
  });
  const result = controller.recheck(recoveredMiddle);
  assert.equal(result.status, "cleared-next");
  assert.deepEqual(result.items, []);
  assert.equal(
    result.state.currentProblem?.identity.repo,
    "github.com/example-org/gamma-repo",
  );
  assert.equal(result.state.currentIndex, 1);
  assert.match(result.message, /beta-repo/);
  assert.match(result.message, /gamma-repo/);
});
