import test from "node:test";
import assert from "node:assert/strict";
import { calculateLoadScore } from "../packages/core/src/load-score.ts";
import { explainLoadScoreChange } from "../packages/core/src/score-change-attribution.ts";
import { reviewRecipientRemainderProvenance } from "../packages/core/src/recipient-remainder-provenance.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";
import { recheckRecipientChoiceWithDiff } from "../packages/picker/src/recipient-availability-diff.ts";

const COMMIT_ANCHOR = "0000000000000000000000000000000000000001";
const COMMIT_SMALL = "1111111111111111111111111111111111111112";
const COMMIT_LARGE = "2222222222222222222222222222222222222223";
const COMMIT_SHIFT = "3333333333333333333333333333333333333334";

const FP_NORTH_1 =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";
const FP_NORTH_2 =
  "sha256:2222222222222222222222222222222222222222222222222222222222222222";
const FP_SOUTH_1 =
  "sha256:3333333333333333333333333333333333333333333333333333333333333333";
const FP_SOUTH_2 =
  "sha256:4444444444444444444444444444444444444444444444444444444444444444";
const FP_SHIFT_1 =
  "sha256:5555555555555555555555555555555555555555555555555555555555555555";

const ANCHOR_REPO = "github.com/example-org/anchor-skills";
const SMALL_REPO = "github.com/example-org/small-skills";
const LARGE_REPO = "github.com/example-org/large-skills";
const SHIFT_REPO = "github.com/example-org/shift-skills";

const TOTAL_CONTEXT = 10000;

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

function spyFacts(inner) {
  const calls = { repos: [], servers: [] };
  return {
    calls,
    facts: {
      repoAccess(repo) {
        calls.repos.push(repo);
        return inner.repoAccess(repo);
      },
      serverPresent(server) {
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

function skillKey(repo, path) {
  return `skill:${repo}:${path}`;
}

function toolKey(server, name) {
  return `tool:${server}:${name}`;
}

function loadItemsFromRemainder(remainder, sizeByIdentity) {
  const items = [];
  for (const entry of remainder.remaining) {
    if (entry.kind === "skill") {
      const key = skillKey(entry.repo, entry.path);
      assert.ok(sizeByIdentity.has(key), `missing synthetic size for ${key}`);
      items.push({
        kind: "skill",
        tokens: sizeByIdentity.get(key),
        loaded: true,
      });
    } else {
      for (const tool of entry.tools) {
        const key = toolKey(entry.server, tool.name);
        assert.ok(sizeByIdentity.has(key), `missing synthetic size for ${key}`);
        items.push({
          kind: "tool",
          tokens: sizeByIdentity.get(key),
          loaded: true,
        });
      }
    }
  }
  return items;
}

function skillExchangeBelt() {
  return freezeBelt({
    name: "skill-remainder-score-revisions",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "anchor-skill",
        repo: ANCHOR_REPO,
        path: "skills/anchor",
        commit: COMMIT_ANCHOR,
      },
      {
        kind: "skill",
        name: "small-skill",
        repo: SMALL_REPO,
        path: "skills/small",
        commit: COMMIT_SMALL,
      },
      {
        kind: "skill",
        name: "large-skill",
        repo: LARGE_REPO,
        path: "skills/large",
        commit: COMMIT_LARGE,
      },
      {
        kind: "skill",
        name: "shift-skill",
        repo: SHIFT_REPO,
        path: "skills/shift",
        commit: COMMIT_SHIFT,
      },
    ],
  });
}

function toolExchangeBelt() {
  return freezeBelt({
    name: "tool-remainder-score-revisions",
    version: "1.0.0",
    items: [
      {
        kind: "tool",
        server: "north-tools",
        tools: [
          { name: "north_read", fingerprint: FP_NORTH_1 },
          { name: "north_verify", fingerprint: FP_NORTH_2 },
        ],
      },
      {
        kind: "tool",
        server: "south-tools",
        tools: [
          { name: "south_scan", fingerprint: FP_SOUTH_1 },
          { name: "south_diff", fingerprint: FP_SOUTH_2 },
        ],
      },
      {
        kind: "tool",
        server: "shift-tools",
        tools: [{ name: "shift_ping", fingerprint: FP_SHIFT_1 }],
      },
    ],
  });
}

test("exchanging a small unavailable skill for a larger one keeps count equal, binds changed reasons, and updates the remainder estimate", () => {
  const belt = skillExchangeBelt();
  const beltSnapshot = JSON.stringify(belt);
  const sizes = new Map([
    [skillKey(ANCHOR_REPO, "skills/anchor"), 300],
    [skillKey(SMALL_REPO, "skills/small"), 120],
    [skillKey(LARGE_REPO, "skills/large"), 1400],
    [skillKey(SHIFT_REPO, "skills/shift"), 500],
  ]);

  // Revision 1: anchor + large are readable; small is no-access; shift is no-access.
  const firstFacts = {
    repoAccess(repo) {
      if (repo === ANCHOR_REPO || repo === LARGE_REPO) return "readable";
      return "no-access";
    },
    serverPresent() {
      return false;
    },
  };

  // Revision 2: anchor + small are readable; large is no-access; shift changes reason to unknown.
  const secondFacts = {
    repoAccess(repo) {
      if (repo === ANCHOR_REPO || repo === SMALL_REPO) return "readable";
      if (repo === SHIFT_REPO) return "unknown";
      return "no-access";
    },
    serverPresent() {
      return false;
    },
  };

  const firstReview = reviewRecipientAvailability(belt, firstFacts);
  const firstRemainder = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: firstFacts,
    choice: "load-rest",
  });

  assert.equal(firstRemainder.status, "proposed");
  assert.equal(firstRemainder.proposedOnly, true);
  assert.equal(firstRemainder.setupPerformed, false);
  assert.equal(firstRemainder.downloadPerformed, false);
  assert.deepEqual(
    firstRemainder.remaining.map((entry) => ({
      itemIndex: entry.itemIndex,
      name: entry.name,
      repo: entry.repo,
      path: entry.path,
    })),
    [
      {
        itemIndex: 0,
        name: "anchor-skill",
        repo: ANCHOR_REPO,
        path: "skills/anchor",
      },
      {
        itemIndex: 2,
        name: "large-skill",
        repo: LARGE_REPO,
        path: "skills/large",
      },
    ],
  );
  assert.deepEqual(
    firstRemainder.excluded.map((entry) => ({
      itemIndex: entry.itemIndex,
      label: entry.label,
      reason: entry.reason,
    })),
    [
      { itemIndex: 1, label: "small-skill", reason: "repo-no-access" },
      { itemIndex: 3, label: "shift-skill", reason: "repo-no-access" },
    ],
  );

  // Recheck with second facts: prior continue choice must be refused and diff must match each row.
  const secondSpy = spyFacts(secondFacts);
  const refreshed = recheckRecipientChoiceWithDiff(
    formValues(firstReview.reviewId, "load-rest"),
    firstReview,
    belt,
    secondSpy.facts,
  );

  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.reason, "availability-changed");
  assert.deepEqual(refreshed.items, []);
  assert.notEqual(refreshed.review.reviewId, firstReview.reviewId);
  assert.deepEqual(secondSpy.calls.repos, [
    ANCHOR_REPO,
    SMALL_REPO,
    LARGE_REPO,
    SHIFT_REPO,
  ]);
  assert.deepEqual(secondSpy.calls.servers, []);

  assert.equal(refreshed.diff.hasChanges, true);
  assert.equal(refreshed.diff.allUnavailable, false);
  assert.deepEqual(
    refreshed.diff.newlyUnavailable.map((entry) => ({
      label: entry.label,
      repo: entry.identity.repo,
      path: entry.identity.path,
      reason: entry.reason,
    })),
    [
      {
        label: "large-skill",
        repo: LARGE_REPO,
        path: "skills/large",
        reason: "repo-no-access",
      },
    ],
  );
  assert.deepEqual(
    refreshed.diff.returned.map((entry) => ({
      label: entry.label,
      repo: entry.identity.repo,
      path: entry.identity.path,
      previousReason: entry.previousReason,
    })),
    [
      {
        label: "small-skill",
        repo: SMALL_REPO,
        path: "skills/small",
        previousReason: "repo-no-access",
      },
    ],
  );
  assert.deepEqual(
    refreshed.diff.changedReasons.map((entry) => ({
      label: entry.label,
      repo: entry.identity.repo,
      path: entry.identity.path,
      previousReason: entry.previousReason,
      currentReason: entry.currentReason,
    })),
    [
      {
        label: "shift-skill",
        repo: SHIFT_REPO,
        path: "skills/shift",
        previousReason: "repo-no-access",
        currentReason: "repo-not-checked",
      },
    ],
  );

  const refreshedHtml = renderPage(refreshed.view);
  assert.ok(refreshedHtml.includes("Changes since the previous review"));
  assert.ok(refreshedHtml.includes("Reason changed (1)"));
  assert.ok(refreshedHtml.includes("shift-skill"));
  assert.ok(refreshedHtml.includes("Repository access could not be checked"));
  assert.deepEqual(offeredChoices(refreshedHtml), ["load-rest", "cancel"]);
  assert.ok(refreshedHtml.includes(`value="${refreshed.review.reviewId}"`));
  assert.ok(!refreshedHtml.includes(`value="${firstReview.reviewId}"`));

  // Build offered remainder for revision 2 and compare load scores using surviving identities and sizes.
  const secondRemainder = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: secondFacts,
    choice: "load-rest",
  });

  assert.equal(secondRemainder.status, "proposed");
  assert.deepEqual(
    secondRemainder.remaining.map((entry) => ({
      itemIndex: entry.itemIndex,
      name: entry.name,
      repo: entry.repo,
      path: entry.path,
    })),
    [
      {
        itemIndex: 0,
        name: "anchor-skill",
        repo: ANCHOR_REPO,
        path: "skills/anchor",
      },
      {
        itemIndex: 1,
        name: "small-skill",
        repo: SMALL_REPO,
        path: "skills/small",
      },
    ],
  );
  assert.deepEqual(
    secondRemainder.excluded.map((entry) => ({
      itemIndex: entry.itemIndex,
      label: entry.label,
      reason: entry.reason,
    })),
    [
      { itemIndex: 2, label: "large-skill", reason: "repo-no-access" },
      { itemIndex: 3, label: "shift-skill", reason: "repo-not-checked" },
    ],
  );

  const firstInput = {
    items: loadItemsFromRemainder(firstRemainder, sizes),
    totalContext: TOTAL_CONTEXT,
  };
  const secondInput = {
    items: loadItemsFromRemainder(secondRemainder, sizes),
    totalContext: TOTAL_CONTEXT,
  };

  const firstScore = calculateLoadScore(firstInput);
  const secondScore = calculateLoadScore(secondInput);
  assert.equal(firstScore.itemCount, 2);
  assert.equal(secondScore.itemCount, 2);
  assert.equal(firstScore.tokensUsed, 1700);
  assert.equal(secondScore.tokensUsed, 420);
  assert.ok(secondScore.rawScore < firstScore.rawScore);

  // Reverse exchange: small back to unavailable, large back to readable.
  const attribution = explainLoadScoreChange(secondInput, firstInput);
  const byName = new Map(attribution.components.map((c) => [c.name, c]));
  assert.equal(byName.get("item-count").delta, 0);
  assert.equal(byName.get("occupied-tokens").delta, 1280 * 0.025);
  assert.equal(byName.get("available-capacity").delta, 0);
  assert.equal(byName.get("multiplier").delta, 0);

  // Verify reverse recheck returns the original reviewId and restores shift-skill reason.
  const restored = recheckRecipientChoiceWithDiff(
    formValues(refreshed.review.reviewId, "load-rest"),
    refreshed.review,
    belt,
    firstFacts,
  );
  assert.equal(restored.status, "refreshed");
  assert.equal(restored.reason, "availability-changed");
  assert.deepEqual(restored.items, []);
  assert.equal(restored.review.reviewId, firstReview.reviewId);
  assert.deepEqual(
    restored.diff.changedReasons.map((entry) => ({
      label: entry.label,
      repo: entry.identity.repo,
      path: entry.identity.path,
      previousReason: entry.previousReason,
      currentReason: entry.currentReason,
    })),
    [
      {
        label: "shift-skill",
        repo: SHIFT_REPO,
        path: "skills/shift",
        previousReason: "repo-not-checked",
        currentReason: "repo-no-access",
      },
    ],
  );

  // Original belt stays untouched.
  assert.equal(JSON.stringify(belt), beltSnapshot);
});

test("exchanging individual tools across two servers keeps count equal, binds changed reasons, and updates the remainder estimate", () => {
  const belt = toolExchangeBelt();
  const beltSnapshot = JSON.stringify(belt);
  const sizes = new Map([
    [toolKey("north-tools", "north_read"), 180],
    [toolKey("north-tools", "north_verify"), 240],
    [toolKey("south-tools", "south_scan"), 900],
    [toolKey("south-tools", "south_diff"), 1100],
    [toolKey("shift-tools", "shift_ping"), 300],
  ]);

  // Revision 1: south-tools present (2000 tokens); north-tools absent; shift-tools absent.
  const southPresentFacts = {
    repoAccess() {
      return "readable";
    },
    serverPresent(server) {
      return server === "south-tools";
    },
  };

  // Revision 2: north-tools present (420 tokens); south-tools absent; shift-tools unknown.
  const northPresentFacts = {
    repoAccess() {
      return "readable";
    },
    serverPresent(server) {
      if (server === "north-tools") return true;
      if (server === "shift-tools") return "unknown";
      return false;
    },
  };

  const firstReview = reviewRecipientAvailability(belt, southPresentFacts);
  const firstRemainder = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: southPresentFacts,
    choice: "load-rest",
  });

  assert.equal(firstRemainder.status, "proposed");
  assert.deepEqual(
    firstRemainder.remaining.map((entry) => ({
      itemIndex: entry.itemIndex,
      server: entry.server,
      tools: entry.tools.map((tool) => tool.name),
    })),
    [
      {
        itemIndex: 1,
        server: "south-tools",
        tools: ["south_scan", "south_diff"],
      },
    ],
  );
  assert.deepEqual(
    firstRemainder.excluded.map((entry) => ({
      itemIndex: entry.itemIndex,
      label: entry.label,
      reason: entry.reason,
      tools: entry.tools.map((tool) => tool.name),
    })),
    [
      {
        itemIndex: 0,
        label: "north-tools",
        reason: "server-without-address",
        tools: ["north_read", "north_verify"],
      },
      {
        itemIndex: 2,
        label: "shift-tools",
        reason: "server-without-address",
        tools: ["shift_ping"],
      },
    ],
  );

  // Recheck with north-tools present and shift-tools unknown.
  const spy = spyFacts(northPresentFacts);
  const refreshed = recheckRecipientChoiceWithDiff(
    formValues(firstReview.reviewId, "load-rest"),
    firstReview,
    belt,
    spy.facts,
  );

  assert.equal(refreshed.status, "refreshed");
  assert.equal(refreshed.reason, "availability-changed");
  assert.deepEqual(refreshed.items, []);
  assert.notEqual(refreshed.review.reviewId, firstReview.reviewId);
  assert.deepEqual(spy.calls.repos, []);
  assert.deepEqual(spy.calls.servers, [
    "north-tools",
    "south-tools",
    "shift-tools",
  ]);

  assert.deepEqual(
    refreshed.diff.newlyUnavailable.map((entry) => ({
      label: entry.label,
      tools: entry.tools,
      reason: entry.reason,
    })),
    [
      {
        label: "south-tools",
        tools: ["south_scan", "south_diff"],
        reason: "server-without-address",
      },
    ],
  );
  assert.deepEqual(
    refreshed.diff.returned.map((entry) => ({
      label: entry.label,
      tools: entry.tools,
      previousReason: entry.previousReason,
    })),
    [
      {
        label: "north-tools",
        tools: ["north_read", "north_verify"],
        previousReason: "server-without-address",
      },
    ],
  );
  assert.deepEqual(
    refreshed.diff.changedReasons.map((entry) => ({
      label: entry.label,
      server: entry.identity.server,
      tools: entry.tools,
      previousReason: entry.previousReason,
      currentReason: entry.currentReason,
    })),
    [
      {
        label: "shift-tools",
        server: "shift-tools",
        tools: ["shift_ping"],
        previousReason: "server-without-address",
        currentReason: "server-presence-not-checked",
      },
    ],
  );

  const secondRemainder = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: northPresentFacts,
    choice: "load-rest",
  });
  assert.equal(secondRemainder.status, "proposed");
  assert.deepEqual(
    secondRemainder.remaining.map((entry) => ({
      itemIndex: entry.itemIndex,
      server: entry.server,
      tools: entry.tools.map((tool) => tool.name),
    })),
    [
      {
        itemIndex: 0,
        server: "north-tools",
        tools: ["north_read", "north_verify"],
      },
    ],
  );
  assert.deepEqual(
    secondRemainder.excluded.map((entry) => ({
      itemIndex: entry.itemIndex,
      label: entry.label,
      reason: entry.reason,
      tools: entry.tools.map((tool) => tool.name),
    })),
    [
      {
        itemIndex: 1,
        label: "south-tools",
        reason: "server-without-address",
        tools: ["south_scan", "south_diff"],
      },
      {
        itemIndex: 2,
        label: "shift-tools",
        reason: "server-presence-not-checked",
        tools: ["shift_ping"],
      },
    ],
  );

  const southInput = {
    items: loadItemsFromRemainder(firstRemainder, sizes),
    totalContext: TOTAL_CONTEXT,
  };
  const northInput = {
    items: loadItemsFromRemainder(secondRemainder, sizes),
    totalContext: TOTAL_CONTEXT,
  };
  const southScore = calculateLoadScore(southInput);
  const northScore = calculateLoadScore(northInput);

  assert.equal(southScore.itemCount, 2);
  assert.equal(northScore.itemCount, 2);
  assert.equal(southScore.tokensUsed, 2000);
  assert.equal(northScore.tokensUsed, 420);

  const attribution = explainLoadScoreChange(southInput, northInput);
  const byName = new Map(attribution.components.map((c) => [c.name, c]));
  assert.equal(byName.get("item-count").delta, 0);
  assert.equal(byName.get("occupied-tokens").delta, -1580 * 0.025);
  assert.equal(byName.get("available-capacity").delta, 0);
  assert.equal(byName.get("multiplier").delta, 0);

  assert.equal(JSON.stringify(belt), beltSnapshot);
});

test("cancelling after a revised availability review produces no load selection and skips rechecking facts", () => {
  const belt = skillExchangeBelt();
  const beltSnapshot = JSON.stringify(belt);
  const initialFacts = {
    repoAccess(repo) {
      return repo === ANCHOR_REPO || repo === LARGE_REPO
        ? "readable"
        : "no-access";
    },
    serverPresent() {
      return false;
    },
  };
  const revisedFacts = {
    repoAccess(repo) {
      if (repo === ANCHOR_REPO || repo === SMALL_REPO) return "readable";
      if (repo === SHIFT_REPO) return "unknown";
      return "no-access";
    },
    serverPresent() {
      return false;
    },
  };

  const initialReview = reviewRecipientAvailability(belt, initialFacts);
  const refreshed = recheckRecipientChoiceWithDiff(
    formValues(initialReview.reviewId, "load-rest"),
    initialReview,
    belt,
    revisedFacts,
  );
  assert.equal(refreshed.status, "refreshed");

  const forbiddenSpy = spyFacts(initialFacts);
  const cancelledRecheck = recheckRecipientChoiceWithDiff(
    formValues(refreshed.review.reviewId, "cancel"),
    refreshed.review,
    belt,
    forbiddenSpy.facts,
  );
  assert.equal(cancelledRecheck.status, "cancelled");
  assert.deepEqual(cancelledRecheck.items, []);
  assert.deepEqual(forbiddenSpy.calls.repos, []);
  assert.deepEqual(forbiddenSpy.calls.servers, []);

  const staleRecheck = recheckRecipientChoiceWithDiff(
    formValues(initialReview.reviewId, "load-rest"),
    refreshed.review,
    belt,
    forbiddenSpy.facts,
  );
  assert.equal(staleRecheck.status, "refreshed");
  assert.equal(staleRecheck.reason, "stale-review");
  assert.deepEqual(staleRecheck.items, []);
  assert.deepEqual(forbiddenSpy.calls.repos, []);
  assert.deepEqual(forbiddenSpy.calls.servers, []);

  const cancelledRemainder = reviewRecipientRemainderProvenance({
    items: belt.items,
    facts: revisedFacts,
    choice: "cancel",
  });
  assert.equal(cancelledRemainder.status, "cancelled");
  assert.equal(cancelledRemainder.choice, "cancel");
  assert.deepEqual(cancelledRemainder.proposedItems, []);
  assert.deepEqual(cancelledRemainder.remaining, []);
  assert.deepEqual(
    cancelledRemainder.excluded.map((entry) => ({
      itemIndex: entry.itemIndex,
      label: entry.label,
      reason: entry.reason,
    })),
    [
      { itemIndex: 2, label: "large-skill", reason: "repo-no-access" },
      { itemIndex: 3, label: "shift-skill", reason: "repo-not-checked" },
    ],
  );

  assert.equal(JSON.stringify(belt), beltSnapshot);
});
