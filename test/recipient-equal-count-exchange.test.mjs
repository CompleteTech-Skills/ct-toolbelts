import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoiceWithDiff } from "../packages/picker/src/recipient-availability-diff.ts";
import { groupRecipientUnavailableReasons } from "../packages/picker/src/recipient-grouped-reasons.ts";
import { recipientOmissionSummary } from "../packages/picker/src/recipient-omission-summary.ts";

const COMMIT_ALPHA = "0123456789abcdef0123456789abcdef01234567";
const COMMIT_BETA = "fedcba9876543210fedcba9876543210fedcba98";
const FP_NORTH_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_NORTH_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_SOUTH_1 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_SOUTH_2 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";

const ALPHA_REPO = "github.com/example-org/alpha-skills";
const BETA_REPO = "github.com/example-org/beta-skills";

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

function twoRepoTwoServerBelt() {
  return freezeBelt({
    name: "equal-count-exchange-belt",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "alpha-skill",
        repo: ALPHA_REPO,
        path: "skills/alpha",
        commit: COMMIT_ALPHA,
      },
      {
        kind: "skill",
        name: "beta-skill",
        repo: BETA_REPO,
        path: "skills/beta",
        commit: COMMIT_BETA,
      },
      {
        kind: "tool",
        server: "north-tools",
        tools: [
          { name: "north_read", fingerprint: FP_NORTH_1 },
          { name: "north_check", fingerprint: FP_NORTH_2 },
        ],
      },
      {
        kind: "tool",
        server: "south-tools",
        tools: [
          { name: "south_read", fingerprint: FP_SOUTH_1 },
          { name: "south_check", fingerprint: FP_SOUTH_2 },
        ],
      },
    ],
  });
}

function originalFacts() {
  return {
    repoAccess: (repo) => (repo === ALPHA_REPO ? "readable" : "no-access"),
    serverPresent: (server) => server === "north-tools",
  };
}

function swappedFacts() {
  return {
    repoAccess: (repo) => (repo === BETA_REPO ? "readable" : "no-access"),
    serverPresent: (server) => server === "south-tools",
  };
}

function spyFacts(inner) {
  const calls = { repos: [], servers: [] };
  return {
    calls,
    facts: {
      repoAccess: (repo) => {
        calls.repos.push(repo);
        return inner.repoAccess(repo);
      },
      serverPresent: (server) => {
        calls.servers.push(server);
        return inner.serverPresent(server);
      },
    },
  };
}

function formValues(reviewId, choice) {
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

function reasonCounts(grouped) {
  const counts = {};
  for (const group of grouped.unavailable) {
    counts[group.reason] =
      group.kind === "repository"
        ? group.repositories.reduce(
            (total, repo) => total + repo.folders.length,
            0,
          )
        : group.servers.length;
  }
  return counts;
}

function usableToolCount(availability) {
  return availability.available.reduce(
    (total, item) => total + (item.kind === "tool" ? item.tools.length : 0),
    0,
  );
}

function groupedMemberEntries(grouped) {
  const entries = [];
  for (const group of grouped.unavailable) {
    if (group.kind === "repository") {
      for (const repo of group.repositories) {
        for (const folder of repo.folders) {
          entries.push({
            reason: group.reason,
            kind: "skill",
            name: folder.name,
            repo: repo.repo,
            path: folder.path,
          });
        }
      }
    } else {
      for (const server of group.servers) {
        entries.push({
          reason: group.reason,
          kind: "tool",
          server: server.server,
          tools: [...server.tools],
        });
      }
    }
  }
  return entries;
}

function diffNewlyUnavailableEntries(diff) {
  return diff.newlyUnavailable.map((change) =>
    change.identity.kind === "skill"
      ? {
          reason: change.reason,
          kind: "skill",
          name: change.identity.name,
          repo: change.identity.repo,
          path: change.identity.path,
        }
      : {
          reason: change.reason,
          kind: "tool",
          server: change.identity.server,
          tools: [...change.identity.tools],
        },
  );
}

test("equal-count identity swap and restore refuse prior continue choice and match grouped reasons", () => {
  const belt = twoRepoTwoServerBelt();
  const beltSnapshot = JSON.stringify(belt);

  const initialSpy = spyFacts(originalFacts());
  const initialReview = reviewRecipientAvailability(belt, initialSpy.facts);
  const initialGrouped = groupRecipientUnavailableReasons(
    initialReview.availability,
  );

  assert.equal(initialGrouped.availableCount, 2);
  assert.equal(initialGrouped.unavailableCount, 2);
  assert.deepEqual(reasonCounts(initialGrouped), {
    "repo-no-access": 1,
    "server-without-address": 1,
  });
  assert.equal(usableToolCount(initialReview.availability), 2);
  assert.deepEqual(initialGrouped.choices, ["load-rest", "cancel"]);
  assert.deepEqual(initialSpy.calls.repos, [ALPHA_REPO, BETA_REPO]);
  assert.deepEqual(initialSpy.calls.servers, ["north-tools", "south-tools"]);

  // First recheck: swap readable repo and present addressless server while keeping every count equal.
  const swapSpy = spyFacts(swappedFacts());
  const swapped = recheckRecipientChoiceWithDiff(
    formValues(initialReview.reviewId, "load-rest"),
    initialReview,
    belt,
    swapSpy.facts,
  );

  assert.equal(swapped.status, "refreshed");
  assert.equal(swapped.reason, "availability-changed");
  assert.deepEqual(swapped.items, []);
  assert.notEqual(swapped.review.reviewId, initialReview.reviewId);
  assert.equal(recipientOmissionSummary(initialReview, swapped), null);
  assert.deepEqual(swapSpy.calls.repos, [ALPHA_REPO, BETA_REPO]);
  assert.deepEqual(swapSpy.calls.servers, ["north-tools", "south-tools"]);

  const swappedGrouped = groupRecipientUnavailableReasons(
    swapped.review.availability,
  );
  assert.equal(swappedGrouped.availableCount, initialGrouped.availableCount);
  assert.equal(
    swappedGrouped.unavailableCount,
    initialGrouped.unavailableCount,
  );
  assert.deepEqual(reasonCounts(swappedGrouped), reasonCounts(initialGrouped));
  assert.equal(
    usableToolCount(swapped.review.availability),
    usableToolCount(initialReview.availability),
  );
  assert.deepEqual(swappedGrouped.choices, ["load-rest", "cancel"]);

  // Diff newly unavailable entries must match the newly grouped unavailable reasons exactly.
  assert.equal(swapped.diff.hasChanges, true);
  assert.equal(swapped.diff.allUnavailable, false);
  assert.deepEqual(swapped.diff.changedReasons, []);
  assert.deepEqual(
    diffNewlyUnavailableEntries(swapped.diff),
    groupedMemberEntries(swappedGrouped),
  );
  assert.deepEqual(
    swapped.diff.newlyUnavailable.map((entry) => entry.label),
    ["alpha-skill", "north-tools"],
  );
  assert.deepEqual(
    swapped.diff.returned.map((entry) => entry.label),
    ["beta-skill", "south-tools"],
  );
  assert.deepEqual(
    swapped.diff.returned.map((entry) => entry.identity),
    [
      {
        kind: "skill",
        name: "beta-skill",
        repo: BETA_REPO,
        path: "skills/beta",
      },
      {
        kind: "tool",
        server: "south-tools",
        tools: ["south_read", "south_check"],
      },
    ],
  );
  assert.deepEqual(
    swapped.diff.returned.map((entry) => entry.previousReason),
    ["repo-no-access", "server-without-address"],
  );
  assert.deepEqual(
    swapped.review.availability.available.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["beta-skill", "south-tools"],
  );

  const swappedHtml = renderPage(swapped.view);
  assert.ok(swappedHtml.includes("Changes since the previous review"));
  assert.ok(swappedHtml.includes("Newly unavailable (2)"));
  assert.ok(swappedHtml.includes("Returned (2)"));
  for (const name of [
    "alpha-skill",
    "beta-skill",
    ALPHA_REPO,
    BETA_REPO,
    "skills/alpha",
    "skills/beta",
    "north-tools",
    "north_read",
    "north_check",
    "south-tools",
    "south_read",
    "south_check",
    "Repository not accessible",
    "Local server not present and has no address",
  ]) {
    assert.ok(
      swappedHtml.includes(name),
      `expected swapped view to include ${name}`,
    );
  }
  assert.deepEqual(offeredChoices(swappedHtml), ["load-rest", "cancel"]);
  assert.ok(swappedHtml.includes(`value="${swapped.review.reviewId}"`));
  assert.ok(!swappedHtml.includes(`value="${initialReview.reviewId}"`));

  // Second recheck: restore original facts and confirm the reverse swap is explained and not auto-accepted.
  const restoreSpy = spyFacts(originalFacts());
  const restored = recheckRecipientChoiceWithDiff(
    formValues(swapped.review.reviewId, "load-rest"),
    swapped.review,
    belt,
    restoreSpy.facts,
  );

  assert.equal(restored.status, "refreshed");
  assert.equal(restored.reason, "availability-changed");
  assert.deepEqual(restored.items, []);
  assert.equal(restored.review.reviewId, initialReview.reviewId);
  assert.notEqual(restored.review.reviewId, swapped.review.reviewId);
  assert.equal(recipientOmissionSummary(swapped.review, restored), null);
  assert.deepEqual(restoreSpy.calls.repos, [ALPHA_REPO, BETA_REPO]);
  assert.deepEqual(restoreSpy.calls.servers, ["north-tools", "south-tools"]);

  const restoredGrouped = groupRecipientUnavailableReasons(
    restored.review.availability,
  );
  assert.deepEqual(restoredGrouped, initialGrouped);
  assert.equal(
    usableToolCount(restored.review.availability),
    usableToolCount(initialReview.availability),
  );
  assert.deepEqual(restoredGrouped.choices, ["load-rest", "cancel"]);

  assert.equal(restored.diff.hasChanges, true);
  assert.equal(restored.diff.allUnavailable, false);
  assert.deepEqual(restored.diff.changedReasons, []);
  assert.deepEqual(
    diffNewlyUnavailableEntries(restored.diff),
    groupedMemberEntries(restoredGrouped),
  );
  assert.deepEqual(
    restored.diff.newlyUnavailable.map((entry) => entry.label),
    ["beta-skill", "south-tools"],
  );
  assert.deepEqual(
    restored.diff.returned.map((entry) => entry.label),
    ["alpha-skill", "north-tools"],
  );
  assert.deepEqual(
    restored.diff.returned.map((entry) => entry.identity),
    [
      {
        kind: "skill",
        name: "alpha-skill",
        repo: ALPHA_REPO,
        path: "skills/alpha",
      },
      {
        kind: "tool",
        server: "north-tools",
        tools: ["north_read", "north_check"],
      },
    ],
  );
  assert.deepEqual(
    restored.review.availability.available.map((item) =>
      item.kind === "skill" ? item.name : item.server,
    ),
    ["alpha-skill", "north-tools"],
  );

  const restoredHtml = renderPage(restored.view);
  assert.ok(restoredHtml.includes("Changes since the previous review"));
  assert.ok(restoredHtml.includes("Newly unavailable (2)"));
  assert.ok(restoredHtml.includes("Returned (2)"));
  assert.deepEqual(offeredChoices(restoredHtml), ["load-rest", "cancel"]);
  assert.ok(restoredHtml.includes(`value="${restored.review.reviewId}"`));
  assert.ok(!restoredHtml.includes(`value="${swapped.review.reviewId}"`));

  // Original belt preview is never mutated.
  assert.equal(JSON.stringify(belt), beltSnapshot);
});

test("cancel and stale submissions after an equal-count exchange do not re-check availability", () => {
  const belt = twoRepoTwoServerBelt();
  const initialReview = reviewRecipientAvailability(belt, originalFacts());
  const swapped = recheckRecipientChoiceWithDiff(
    formValues(initialReview.reviewId, "load-rest"),
    initialReview,
    belt,
    swappedFacts(),
  );
  assert.equal(swapped.status, "refreshed");

  const forbiddenSpy = spyFacts(originalFacts());
  const cancelled = recheckRecipientChoiceWithDiff(
    formValues(swapped.review.reviewId, "cancel"),
    swapped.review,
    belt,
    forbiddenSpy.facts,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);
  assert.deepEqual(forbiddenSpy.calls.repos, []);
  assert.deepEqual(forbiddenSpy.calls.servers, []);

  const stale = recheckRecipientChoiceWithDiff(
    formValues(initialReview.reviewId, "load-rest"),
    swapped.review,
    belt,
    forbiddenSpy.facts,
  );
  assert.equal(stale.status, "refreshed");
  assert.equal(stale.reason, "stale-review");
  assert.deepEqual(stale.items, []);
  assert.deepEqual(forbiddenSpy.calls.repos, []);
  assert.deepEqual(forbiddenSpy.calls.servers, []);
});
