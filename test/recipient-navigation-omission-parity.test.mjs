import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientOmissionSummary } from "../packages/picker/src/recipient-omission-summary.ts";
import {
  RECIPIENT_NEXT_PROBLEM_ACTION,
  RECIPIENT_PREVIOUS_PROBLEM_ACTION,
  createRecipientReviewNextProblem,
  recipientProblemIdentityKey,
} from "../packages/picker/src/recipient-review-next-problem.ts";

const COMMIT_PRIVATE = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_PUBLIC = "fedcba9876543210fedcba9876543210fedcba98";
const FP_A1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_A2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_A3 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_B1 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";
const FP_B2 =
  "sha256:5555555555555555555555555555555555555555555555555555555555555555";

function navValues(action, reviewId) {
  return {
    action: [action],
    reviewId: [reviewId],
  };
}

function choiceValues(choice, reviewId) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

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

function findSectionsByHeading(nodes, headingPrefix) {
  const matches = [];
  for (const node of nodes) {
    if (typeof node === "string") continue;
    if (node.tag === "section") {
      const heading = node.children.find(
        (child) => typeof child !== "string" && child.tag === "h3",
      );
      const text = heading ? collectText(heading) : "";
      if (text.startsWith(headingPrefix)) {
        matches.push(node);
      }
    }
    matches.push(...findSectionsByHeading(node.children, headingPrefix));
  }
  return matches;
}

function collectText(node) {
  if (typeof node === "string") return node;
  return node.children.map(collectText).join("");
}

function topLevelListItems(section) {
  const list = section.children.find(
    (child) => typeof child !== "string" && child.tag === "ul",
  );
  if (!list || typeof list === "string") return [];
  return list.children.filter(
    (child) => typeof child !== "string" && child.tag === "li",
  );
}

function listItemTitle(li) {
  const strong = li.children.find(
    (child) => typeof child !== "string" && child.tag === "strong",
  );
  return strong ? collectText(strong) : "";
}

function expectedOmissionSummaryFromVisited(visitedProblems) {
  if (visitedProblems.length === 0) return null;
  const skills = visitedProblems.filter(
    (problem) => problem.identity.kind === "skill",
  );
  const servers = visitedProblems.filter(
    (problem) => problem.identity.kind === "tool",
  );
  const toolCount = servers.reduce(
    (total, problem) => total + problem.entry.tools.length,
    0,
  );
  const skillLabel = skills.length === 1 ? "skill" : "skills";
  const toolLabel = toolCount === 1 ? "tool" : "tools";
  const lines = [
    `Left out ${skills.length} ${skillLabel} and ${toolCount} ${toolLabel}.`,
  ];
  if (skills.length > 0) {
    lines.push("Skills:");
    for (const problem of skills) {
      lines.push(`- ${problem.identity.repo} — ${problem.identity.path}`);
    }
  }
  if (servers.length > 0) {
    lines.push("Servers:");
    for (const problem of servers) {
      const affectedTools =
        problem.entry.tools.length > 0
          ? problem.entry.tools.join(", ")
          : "no affected tools";
      lines.push(
        `- ${problem.identity.server} — ${affectedTools} — ${problem.entry.message}`,
      );
    }
  }
  return lines.join("\n");
}

function walkBothDirections(controller, reviewId) {
  const forward = [];
  const start = controller.state();
  if (start.currentProblem !== null) {
    forward.push(start.currentProblem);
    while (controller.state().hasNext) {
      const next = controller.handle(
        navValues(RECIPIENT_NEXT_PROBLEM_ACTION, reviewId),
      );
      assert.equal(next.status, "navigated");
      assert.deepEqual(next.items, []);
      assertNoLoadOrSetupAction(renderPage(next.view));
      assert.ok(next.state.currentProblem !== null);
      forward.push(next.state.currentProblem);
    }
    const atEnd = controller.handle(
      navValues(RECIPIENT_NEXT_PROBLEM_ACTION, reviewId),
    );
    assert.equal(atEnd.status, "at-end");
    assert.deepEqual(atEnd.items, []);
  }

  const backward = [];
  const end = controller.state();
  if (end.currentProblem !== null) {
    backward.push(end.currentProblem);
    while (controller.state().hasPrevious) {
      const prev = controller.handle(
        navValues(RECIPIENT_PREVIOUS_PROBLEM_ACTION, reviewId),
      );
      assert.equal(prev.status, "navigated");
      assert.deepEqual(prev.items, []);
      assertNoLoadOrSetupAction(renderPage(prev.view));
      assert.ok(prev.state.currentProblem !== null);
      backward.push(prev.state.currentProblem);
    }
    const atStart = controller.handle(
      navValues(RECIPIENT_PREVIOUS_PROBLEM_ACTION, reviewId),
    );
    assert.equal(atStart.status, "at-start");
    assert.deepEqual(atStart.items, []);
  }

  assert.deepEqual(
    backward.map((problem) => problem.key),
    [...forward].reverse().map((problem) => problem.key),
  );
  assert.deepEqual(
    backward.map((problem) => [problem.entry.reason, problem.entry.message]),
    [...forward]
      .reverse()
      .map((problem) => [problem.entry.reason, problem.entry.message]),
  );

  return forward;
}

function makeMixedBelt() {
  return {
    name: "navigation-omission-parity-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "private-audit",
        repo: "github.com/example-org/private-skills",
        path: "skills/private-audit",
        commit: COMMIT_PRIVATE,
      },
      {
        kind: "tool",
        server: "alpha-local",
        tools: [
          { name: "read_alpha", fingerprint: FP_A1 },
          { name: "write_alpha", fingerprint: FP_A2 },
          { name: "check_alpha", fingerprint: FP_A3 },
        ],
      },
      {
        kind: "tool",
        server: "beta-local",
        tools: [
          { name: "list_beta", fingerprint: FP_B1 },
          { name: "inspect_beta", fingerprint: FP_B2 },
        ],
      },
      {
        kind: "skill",
        name: "public-docs",
        repo: "github.com/example-org/public-skills",
        path: "skills/public-docs",
        commit: COMMIT_PUBLIC,
      },
    ],
  };
}

function makeNoRemainderBelt() {
  return {
    name: "all-unavailable-belt",
    version: "1.0.0",
    items: makeMixedBelt().items.slice(0, 3),
  };
}

test("initial walk in both directions matches recipientOmissionSummary and surviving remainder", () => {
  const belt = makeMixedBelt();
  const review = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("public-skills") ? "readable" : "no-access",
    serverPresent: () => false,
  });

  const controller = createRecipientReviewNextProblem(review);
  const visited = walkBothDirections(controller, review.reviewId);

  assert.equal(visited.length, 3);
  assert.equal(new Set(visited.map((problem) => problem.key)).size, 3);
  assert.deepEqual(
    visited.map((problem) => problem.key),
    review.availability.unavailable.map((entry) =>
      recipientProblemIdentityKey(entry.item),
    ),
  );
  assert.deepEqual(
    visited.map((problem) => [problem.entry.reason, problem.entry.message]),
    review.availability.unavailable.map((entry) => [
      entry.reason,
      entry.message,
    ]),
  );

  // Check remaining overview lists every unavailable row once and only surviving remainder.
  const view = controller.view();
  const unavailableSections = findSectionsByHeading(
    view.body,
    "Unavailable items (",
  );
  assert.equal(unavailableSections.length, 1);
  assert.deepEqual(
    topLevelListItems(unavailableSections[0]).map(listItemTitle),
    ["private-audit", "alpha-local", "beta-local"],
  );
  const remainingSections = findSectionsByHeading(
    view.body,
    "Items that remain (",
  );
  assert.equal(remainingSections.length, 1);
  assert.deepEqual(topLevelListItems(remainingSections[0]).map(listItemTitle), [
    "public-docs",
  ]);
  assertNoLoadOrSetupAction(renderPage(view));

  // Verify omission summary matches visited identities and reasons/messages.
  const rest = readRecipientChoice(
    choiceValues("load-rest", review.reviewId),
    review,
  );
  assert.equal(rest.status, "continue");
  assert.equal(rest.choice, "load-rest");
  assert.deepEqual(rest.items.map(recipientProblemIdentityKey), [
    recipientProblemIdentityKey(belt.items[3]),
  ]);

  const summary = recipientOmissionSummary(review, rest);
  assert.equal(summary, expectedOmissionSummaryFromVisited(visited));
  assert.match(summary, /^Left out 1 skill and 5 tools\./);
  assert.match(
    summary,
    /- github\.com\/example-org\/private-skills — skills\/private-audit/,
  );
  assert.match(
    summary,
    /- alpha-local — read_alpha, write_alpha, check_alpha — /,
  );
  assert.match(summary, /- beta-local — list_beta, inspect_beta — /);
});

test("recheck recovering focused middle server group preserves parity across both directions and remainder", () => {
  const belt = makeMixedBelt();
  const queriedServers = [];
  const initialReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("public-skills") ? "readable" : "no-access",
    serverPresent: (server) => {
      queriedServers.push(server);
      return false;
    },
  });
  // Availability checks addressless servers by server group, not per tool.
  assert.deepEqual(queriedServers, ["alpha-local", "beta-local"]);

  const controller = createRecipientReviewNextProblem(initialReview);
  // Move focus to middle problem: alpha-local (index 1).
  const focused = controller.handle(
    navValues(RECIPIENT_NEXT_PROBLEM_ACTION, initialReview.reviewId),
  );
  assert.equal(focused.status, "navigated");
  assert.equal(focused.state.currentIndex, 1);
  assert.equal(focused.state.currentProblem?.identity.kind, "tool");
  assert.equal(focused.state.currentProblem?.identity.server, "alpha-local");

  // Recover alpha-local group while focused on it.
  const refreshedReview = reviewRecipientAvailability(belt, {
    repoAccess: (repo) =>
      repo.endsWith("public-skills") ? "readable" : "no-access",
    serverPresent: (server) => server === "alpha-local",
  });
  const afterRecheck = controller.recheck(refreshedReview);
  assert.equal(afterRecheck.status, "cleared-next");
  assert.deepEqual(afterRecheck.items, []);
  assert.equal(afterRecheck.state.clearedProblem?.kind, "tool");
  assert.equal(afterRecheck.state.clearedProblem?.server, "alpha-local");
  assert.equal(afterRecheck.state.totalProblems, 2);
  assert.equal(afterRecheck.state.currentIndex, 1);
  assert.equal(afterRecheck.state.currentProblem?.identity.kind, "tool");
  assert.equal(
    afterRecheck.state.currentProblem?.identity.server,
    "beta-local",
  );
  assert.equal(afterRecheck.state.diff?.returned.length, 1);
  assert.equal(
    recipientProblemIdentityKey(afterRecheck.state.diff.returned[0].item),
    recipientProblemIdentityKey(belt.items[1]),
  );
  assertNoLoadOrSetupAction(renderPage(afterRecheck.view));

  // Stale navigation from the initial review is refused without changing state.
  const stale = controller.handle(
    navValues(RECIPIENT_PREVIOUS_PROBLEM_ACTION, initialReview.reviewId),
  );
  assert.equal(stale.status, "stale-review");
  assert.deepEqual(stale.items, []);
  assert.equal(stale.state.currentIndex, 1);
  assert.equal(stale.state.currentProblem?.identity.server, "beta-local");

  // Rewind to start, then walk forward and backward across surviving problems.
  const backToStart = controller.handle(
    navValues(RECIPIENT_PREVIOUS_PROBLEM_ACTION, refreshedReview.reviewId),
  );
  assert.equal(backToStart.status, "navigated");
  assert.equal(backToStart.state.currentIndex, 0);
  const visited = walkBothDirections(controller, refreshedReview.reviewId);
  assert.deepEqual(
    visited.map((problem) => problem.key),
    [
      recipientProblemIdentityKey(belt.items[0]),
      recipientProblemIdentityKey(belt.items[2]),
    ],
  );

  // Remaining overview accounts for every surviving unavailable row once.
  const view = controller.view();
  const unavailableSections = findSectionsByHeading(
    view.body,
    "Unavailable items (",
  );
  assert.equal(unavailableSections.length, 1);
  assert.deepEqual(
    topLevelListItems(unavailableSections[0]).map(listItemTitle),
    ["private-audit", "beta-local"],
  );
  const remainingSections = findSectionsByHeading(
    view.body,
    "Items that remain (",
  );
  assert.equal(remainingSections.length, 1);
  assert.deepEqual(topLevelListItems(remainingSections[0]).map(listItemTitle), [
    "alpha-local",
    "public-docs",
  ]);
  assertNoLoadOrSetupAction(renderPage(view));

  // Offered remainder contains only surviving identities; omission summary matches visited.
  const rest = readRecipientChoice(
    choiceValues("load-rest", refreshedReview.reviewId),
    refreshedReview,
  );
  assert.equal(rest.status, "continue");
  assert.deepEqual(rest.items.map(recipientProblemIdentityKey), [
    recipientProblemIdentityKey(belt.items[1]),
    recipientProblemIdentityKey(belt.items[3]),
  ]);
  const summary = recipientOmissionSummary(refreshedReview, rest);
  assert.equal(summary, expectedOmissionSummaryFromVisited(visited));
  assert.match(summary, /^Left out 1 skill and 2 tools\./);
  assert.doesNotMatch(summary, /alpha-local/);

  // Stale load-rest against old review produces no omission summary for the new review.
  assert.equal(
    recipientOmissionSummary(
      refreshedReview,
      readRecipientChoice(
        choiceValues("load-rest", initialReview.reviewId),
        initialReview,
      ),
    ),
    null,
  );
});

test("cancel and empty remainder emit no omission summary and refuse load-rest", () => {
  const emptyRemainderBelt = makeNoRemainderBelt();
  const review = reviewRecipientAvailability(emptyRemainderBelt, {
    repoAccess: () => "no-access",
    serverPresent: () => false,
  });

  const controller = createRecipientReviewNextProblem(review);
  const visited = walkBothDirections(controller, review.reviewId);
  assert.equal(visited.length, 3);
  assert.deepEqual(controller.state().choices, ["cancel"]);

  const html = renderPage(controller.view());
  assert.deepEqual(choicesIn(html), ["cancel"]);
  assert.match(html, /Items that remain \(0\)/);
  assert.match(html, /No items can be loaded from this belt\./);
  assertNoLoadOrSetupAction(html);

  // load-rest is refused when remainder is empty.
  const refused = readRecipientChoice(
    choiceValues("load-rest", review.reviewId),
    review,
  );
  assert.equal(refused.status, "needs-choice");
  assert.equal(refused.reason, "invalid-choice");
  assert.deepEqual(refused.items, []);
  assert.equal(recipientOmissionSummary(review, refused), null);

  // Cancel returns no items and no omission summary.
  const cancelled = readRecipientChoice(
    choiceValues("cancel", review.reviewId),
    review,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.equal(recipientOmissionSummary(review, cancelled), null);

  // Recovering all remaining items leaves zero problems and load-all has no omission summary.
  const allRecoveredReview = reviewRecipientAvailability(emptyRemainderBelt, {
    repoAccess: () => "readable",
    serverPresent: () => true,
  });
  const cleared = controller.recheck(allRecoveredReview);
  assert.equal(cleared.status, "cleared-all");
  assert.deepEqual(cleared.items, []);
  assert.equal(cleared.state.totalProblems, 0);
  assert.equal(cleared.state.currentProblem, null);
  assert.deepEqual(cleared.state.choices, ["load-all", "cancel"]);
  assertNoLoadOrSetupAction(renderPage(cleared.view));

  const loadAll = readRecipientChoice(
    choiceValues("load-all", allRecoveredReview.reviewId),
    allRecoveredReview,
  );
  assert.equal(loadAll.status, "continue");
  assert.equal(loadAll.choice, "load-all");
  assert.deepEqual(
    loadAll.items.map(recipientProblemIdentityKey),
    emptyRemainderBelt.items.map(recipientProblemIdentityKey),
  );
  assert.equal(recipientOmissionSummary(allRecoveredReview, loadAll), null);
});
