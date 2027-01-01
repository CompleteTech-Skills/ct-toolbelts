import assert from "node:assert/strict";
import test from "node:test";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import {
  RECIPIENT_CHOICE_ACTION,
  readRecipientChoice,
  reviewRecipientAvailability,
} from "../packages/picker/src/recipient-choice-screen.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FINGERPRINT =
  "sha256:1111111111111111111111111111111111111111111111111111111111111111";

function skill(name, repo) {
  return {
    kind: "skill",
    name,
    repo: `github.com/example/${repo}`,
    path: `skills/${name}`,
    commit: COMMIT,
  };
}

function server(serverName, toolName, address) {
  return {
    kind: "tool",
    server: serverName,
    ...(address ? { package: address } : {}),
    tools: [{ name: toolName, fingerprint: FINGERPRINT }],
  };
}

function identity(item) {
  return item.kind === "skill"
    ? `skill:${item.repo}:${item.path}`
    : `tool:${item.server}:${item.tools.map((tool) => tool.name).join(",")}`;
}

function choiceValues(reviewId, choice) {
  return {
    action: [RECIPIENT_CHOICE_ACTION],
    reviewId: [reviewId],
    choice: [choice],
  };
}

test("recipient availability and picker choices are stable when a mixed belt is reordered", () => {
  const openA = skill("open-a", "open-a");
  const blockedA = skill("blocked-a", "blocked-a");
  const localA = server("local-a", "read_a");
  const addressed = server(
    "remote",
    "query_remote",
    "npm:@example/remote@1.0.0",
  );
  const openB = skill("open-b", "open-b");
  const blockedB = skill("blocked-b", "blocked-b");
  const localB = server("local-b", "read_b");

  const inventories = [
    [openA, blockedA, localA, addressed, openB, blockedB, localB],
    [localB, blockedB, openB, addressed, localA, blockedA, openA],
  ];
  const facts = {
    repoAccess: (repo) =>
      repo.includes("blocked-a")
        ? "no-access"
        : repo.includes("blocked-b")
          ? "unknown"
          : "readable",
    serverPresent: (name) => {
      if (name === "remote") throw new Error("remote presence is unknown");
      return name === "local-a";
    },
  };

  const summaries = inventories.map((items) => {
    const availability = checkAvailability(items, facts);
    const unavailableByIdentity = new Map(
      availability.unavailable.map((entry) => [
        identity(entry.item),
        { reason: entry.reason, tools: entry.tools },
      ]),
    );

    assert.deepEqual(availability.choices, ["load-rest", "cancel"]);
    assert.deepEqual(
      [...unavailableByIdentity.entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      ),
      [
        [
          "skill:github.com/example/blocked-a:skills/blocked-a",
          { reason: "repo-no-access", tools: [] },
        ],
        [
          "skill:github.com/example/blocked-b:skills/blocked-b",
          { reason: "repo-not-checked", tools: [] },
        ],
        [
          "tool:local-b:read_b",
          { reason: "server-without-address", tools: ["read_b"] },
        ],
      ].sort(([a], [b]) => a.localeCompare(b)),
    );
    assert.deepEqual(
      availability.available,
      items.filter((item) => [openA, localA, addressed, openB].includes(item)),
    );

    const belt = { name: "mixed-recipient-belt", version: "1.0.0", items };
    const review = reviewRecipientAvailability(belt, facts);
    const accepted = readRecipientChoice(
      choiceValues(review.reviewId, "load-rest"),
      review,
    );
    assert.equal(accepted.status, "continue");
    assert.deepEqual(accepted.items, availability.available);

    const cancelled = readRecipientChoice(
      choiceValues(review.reviewId, "cancel"),
      review,
    );
    assert.equal(cancelled.status, "cancelled");
    assert.deepEqual(cancelled.items, []);

    return {
      unavailable: [...unavailableByIdentity.entries()].sort(([a], [b]) =>
        a.localeCompare(b),
      ),
      available: availability.available.map(identity),
    };
  });

  assert.deepEqual(summaries[0].unavailable, summaries[1].unavailable);
  assert.deepEqual(
    summaries[0].available,
    inventories[0]
      .filter((item) => [openA, localA, addressed, openB].includes(item))
      .map(identity),
  );
  assert.deepEqual(
    summaries[1].available,
    inventories[1]
      .filter((item) => [openA, localA, addressed, openB].includes(item))
      .map(identity),
  );
});
