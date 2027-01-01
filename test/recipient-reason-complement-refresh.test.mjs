import test from "node:test";
import assert from "node:assert/strict";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recipientReasonIntersections } from "../packages/picker/src/recipient-reason-intersections.ts";
import {
  recipientRecoveryByReasonView,
  refreshRecipientRecoveryByReason,
  selectRecipientRecoveryReason,
} from "../packages/picker/src/recipient-recovery-by-reason.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP = `sha256:${"1".repeat(64)}`;

const belt = {
  name: "complement-refresh",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "ready-skill",
      repo: "github.com/example/ready",
      path: "skills/ready",
      commit: COMMIT,
    },
    {
      kind: "skill",
      name: "private-alpha",
      repo: "github.com/example/private-a",
      path: "skills/alpha",
      commit: COMMIT,
    },
    {
      kind: "skill",
      name: "private-beta",
      repo: "github.com/example/private-b",
      path: "skills/beta",
      commit: COMMIT,
    },
    {
      kind: "skill",
      name: "unchecked-gamma",
      repo: "github.com/example/unchecked",
      path: "skills/gamma",
      commit: COMMIT,
    },
    {
      kind: "tool",
      server: "local-missing",
      tools: [
        { name: "read_one", fingerprint: FP },
        { name: "read_two", fingerprint: FP },
        { name: "read_three", fingerprint: FP },
      ],
    },
    {
      kind: "tool",
      server: "local-unknown",
      tools: [{ name: "inspect", fingerprint: FP }],
    },
  ],
};

function makeFacts({
  privateAAccess = "no-access",
  privateBAccess = "no-access",
  uncheckedAccess = "unknown",
  missingServer = false,
  unknownServer = "throw",
} = {}) {
  return {
    repoAccess(repo) {
      if (repo.endsWith("/ready")) return "readable";
      if (repo.endsWith("/private-a")) return privateAAccess;
      if (repo.endsWith("/private-b")) return privateBAccess;
      if (repo.endsWith("/unchecked")) return uncheckedAccess;
      return "unknown";
    },
    serverPresent(server) {
      if (server === "local-missing") return missingServer;
      if (server === "local-unknown") {
        if (unknownServer === "throw") {
          throw new Error("offline presence check unavailable");
        }
        return unknownServer === "present";
      }
      return false;
    },
  };
}

function enumerateComplement(availability, excludedReason) {
  const outside = availability.unavailable.filter(
    (entry) => entry.reason !== excludedReason,
  );
  const skills = outside
    .filter((entry) => entry.item.kind === "skill")
    .map((entry) => entry.item.name);
  const servers = outside
    .filter((entry) => entry.item.kind === "tool")
    .map((entry) => ({
      name: entry.item.server,
      tools: [...entry.tools],
    }));
  const tools = servers.reduce((sum, server) => sum + server.tools.length, 0);
  return {
    skills,
    servers,
    counts: {
      skills: skills.length,
      servers: servers.length,
      tools,
    },
  };
}

function flattenRemainder(remainder) {
  const skills = remainder.flatMap((group) => group.skills);
  const servers = remainder.flatMap((group) =>
    group.servers.map((server) => ({
      name: server.name,
      tools: [...server.tools],
    })),
  );
  const tools = servers.reduce((sum, server) => sum + server.tools.length, 0);
  return {
    skills,
    servers,
    counts: {
      skills: skills.length,
      servers: servers.length,
      tools,
    },
  };
}

function choiceValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

test("cross-checks reason complements against refreshed recovery-by-reason view", () => {
  const initialReview = reviewRecipientAvailability(belt, makeFacts());
  const initialIntersections = recipientReasonIntersections(
    initialReview.availability,
  );
  const initialNav = recipientRecoveryByReasonView(
    initialReview,
    "repo-not-checked",
  );

  assert.deepEqual(
    initialIntersections.groups.map((group) => group.reason),
    [
      "repo-no-access",
      "repo-not-checked",
      "server-without-address",
      "server-presence-not-checked",
    ],
  );
  assert.deepEqual(
    initialNav.groups.map((group) => group.reason),
    initialIntersections.groups.map((group) => group.reason),
  );
  assert.equal(initialNav.selectedReason, "repo-not-checked");

  const refreshedReview = reviewRecipientAvailability(
    belt,
    makeFacts({
      privateAAccess: "readable",
      uncheckedAccess: "no-access",
      missingServer: false,
      unknownServer: "missing",
    }),
  );
  const refreshedNav = refreshRecipientRecoveryByReason(
    initialNav,
    refreshedReview,
  );
  const refreshedIntersections = recipientReasonIntersections(
    refreshedReview.availability,
  );

  assert.deepEqual(
    refreshedNav.diff.returned.map((item) => item.label),
    ["private-alpha"],
  );
  assert.deepEqual(
    refreshedNav.groups.map((group) => group.reason),
    ["repo-no-access", "server-without-address"],
  );
  assert.deepEqual(
    refreshedIntersections.groups.map((group) => group.reason),
    refreshedNav.groups.map((group) => group.reason),
  );
  assert.equal(refreshedNav.selectedReason, "repo-no-access");

  for (const group of refreshedIntersections.groups) {
    const expected = enumerateComplement(
      refreshedReview.availability,
      group.reason,
    );
    const actual = flattenRemainder(group.remainder);
    assert.deepEqual(actual.skills, expected.skills);
    assert.deepEqual(actual.servers, expected.servers);
    assert.deepEqual(actual.counts, expected.counts);
    assert.deepEqual(group.counts, expected.counts);
  }

  const repoGroup = refreshedIntersections.groups[0];
  assert.equal(repoGroup.reason, "repo-no-access");
  assert.deepEqual(repoGroup.counts, { skills: 0, servers: 2, tools: 4 });
  assert.deepEqual(repoGroup.remainder[0].servers, [
    { name: "local-missing", tools: ["read_one", "read_two", "read_three"] },
    { name: "local-unknown", tools: ["inspect"] },
  ]);

  const serverGroup = refreshedIntersections.groups[1];
  assert.equal(serverGroup.reason, "server-without-address");
  assert.deepEqual(serverGroup.counts, { skills: 2, servers: 0, tools: 0 });
  assert.deepEqual(serverGroup.remainder[0].skills, [
    "private-beta",
    "unchecked-gamma",
  ]);

  const html = renderPage(refreshedNav.view);
  assert.ok(html.includes(refreshedReview.reviewId));
  assert.ok(!html.includes(initialReview.reviewId));
  assert.ok(!html.includes("Repository access could not be checked"));
  assert.ok(!html.includes("Local server presence could not be checked"));
  assert.match(refreshedNav.view.announcement, /Returned items: private-alpha/);
});

test("disappearing reasons cannot leave an obsolete selection and cancellation returns no items", () => {
  const initialReview = reviewRecipientAvailability(belt, makeFacts());
  const startingOnUnknownServer = recipientRecoveryByReasonView(
    initialReview,
    "server-presence-not-checked",
  );
  assert.equal(
    startingOnUnknownServer.selectedReason,
    "server-presence-not-checked",
  );

  const refreshedReview = reviewRecipientAvailability(
    belt,
    makeFacts({
      privateAAccess: "readable",
      uncheckedAccess: "no-access",
      missingServer: false,
      unknownServer: "missing",
    }),
  );
  const refreshedNav = refreshRecipientRecoveryByReason(
    startingOnUnknownServer,
    refreshedReview,
  );
  assert.equal(refreshedNav.selectedReason, "repo-no-access");

  const obsoleteRepo = selectRecipientRecoveryReason(
    refreshedNav,
    refreshedReview.reviewId,
    "repo-not-checked",
  );
  assert.equal(obsoleteRepo.selectedReason, null);

  const obsoleteServer = selectRecipientRecoveryReason(
    refreshedNav,
    refreshedReview.reviewId,
    "server-presence-not-checked",
  );
  assert.equal(obsoleteServer.selectedReason, null);

  const staleReviewChoice = selectRecipientRecoveryReason(
    refreshedNav,
    initialReview.reviewId,
    "server-without-address",
  );
  assert.equal(staleReviewChoice, refreshedNav);

  const cancelled = readRecipientChoice(
    choiceValues(refreshedReview.reviewId, "cancel"),
    refreshedReview,
  );
  assert.equal(cancelled.status, "cancelled");
  assert.deepEqual(cancelled.items, []);

  const loadRest = readRecipientChoice(
    choiceValues(refreshedReview.reviewId, "load-rest"),
    refreshedReview,
  );
  assert.equal(loadRest.status, "continue");
  assert.deepEqual(loadRest.items, [belt.items[0], belt.items[1]]);
});
