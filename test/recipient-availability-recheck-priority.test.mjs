import assert from "node:assert/strict";
import test from "node:test";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import { renderPage } from "../packages/picker/src/picker-view.ts";
import { reviewRecipientAvailability } from "../packages/picker/src/recipient-choice-screen.ts";
import {
  buildRecipientAvailabilityRecheckPriority,
  recipientAvailabilityRecheckPriorityView,
} from "../packages/picker/src/recipient-availability-recheck-priority.ts";

const repoA = "github.com/example/a";
const repoB = "github.com/example/b";

function skill(name, repo, path) {
  return { kind: "skill", name, repo, path, commit: "a".repeat(40) };
}

function server(serverName, ...tools) {
  return {
    kind: "tool",
    server: serverName,
    tools: tools.map((name) => ({
      name,
      fingerprint: `sha256:${"b".repeat(64)}`,
    })),
  };
}

const unknownFacts = {
  repoAccess: () => "unknown",
  serverPresent: () => undefined,
};

test("prioritizes unknown exact sources by missing entries and named tools, with original positions", () => {
  const items = [
    skill("first", repoA, "one"),
    server("local-z", "alpha", "beta", "gamma"),
    skill("second", repoA, "two"),
    server("local-z", "delta"),
    skill("third", repoB, "three"),
    server("local-y", "one", "two", "three", "four"),
  ];
  const availability = checkAvailability(items, unknownFacts);
  const priority = buildRecipientAvailabilityRecheckPriority(
    items,
    availability,
  );

  assert.deepEqual(
    priority.checks.map(({ source, count, positions }) => ({
      source,
      count,
      positions,
    })),
    [
      {
        source: { kind: "server", server: "local-z" },
        count: 4,
        positions: [2, 4],
      },
      {
        source: { kind: "server", server: "local-y" },
        count: 4,
        positions: [6],
      },
      {
        source: { kind: "repository", repo: repoA },
        count: 2,
        positions: [1, 3],
      },
      { source: { kind: "repository", repo: repoB }, count: 1, positions: [5] },
    ],
  );
  assert.deepEqual(priority.checks[0].tools, [
    "alpha",
    "beta",
    "gamma",
    "delta",
  ]);
  assert.deepEqual(priority.checks[2].skills, [
    { name: "first", path: "one", position: 1 },
    { name: "second", path: "two", position: 3 },
  ]);
  assert.deepEqual(priority.choices, ["cancel"]);
});

test("confirmed omissions and current remainder stay separate from unknown checks", () => {
  const items = [
    skill("unknown", repoA, "unknown"),
    skill("denied", repoB, "private"),
    server("missing-local", "publish", "remove"),
    server("ready-local", "inspect"),
    { ...server("addressed", "read"), package: "npm:example@1.0.0" },
  ];
  const availability = checkAvailability(items, {
    repoAccess: (repo) => (repo === repoA ? "unknown" : "no-access"),
    serverPresent: (name) => name === "ready-local",
  });
  const priority = buildRecipientAvailabilityRecheckPriority(
    items,
    availability,
  );

  assert.equal(priority.checks.length, 1);
  assert.deepEqual(
    priority.confirmedUnavailable.map(({ reason, positions }) => ({
      reason,
      positions,
    })),
    [
      { reason: "repo-no-access", positions: [2] },
      { reason: "server-without-address", positions: [3] },
    ],
  );
  assert.deepEqual(priority.remainder, [items[3], items[4]]);
  assert.deepEqual(priority.choices, ["load-rest", "cancel"]);
});

test("a refreshed review removes checks that became confirmed omissions and retains choice controls", () => {
  const items = [skill("one", repoA, "one"), skill("two", repoB, "two")];
  const belt = { name: "sample", version: "1.0.0", items };
  const first = reviewRecipientAvailability(belt, unknownFacts);
  assert.equal(
    buildRecipientAvailabilityRecheckPriority(items, first.availability).checks
      .length,
    2,
  );

  const refreshed = reviewRecipientAvailability(belt, {
    repoAccess: (repo) => (repo === repoA ? "no-access" : "unknown"),
    serverPresent: () => false,
  });
  const priority = buildRecipientAvailabilityRecheckPriority(
    items,
    refreshed.availability,
  );
  const view = recipientAvailabilityRecheckPriorityView(items, refreshed);
  const html = renderPage(view);

  assert.deepEqual(
    priority.checks.map(({ source }) => source),
    [{ kind: "repository", repo: repoB }],
  );
  assert.deepEqual(
    priority.confirmedUnavailable.map(({ reason }) => reason),
    ["repo-no-access"],
  );
  assert.match(html, /Checks that could clarify missing items/);
  assert.match(html, /Confirmed unavailable/);
  assert.match(html, /Cancel import/);
  assert.equal((html.match(/name="choice"/g) ?? []).length, 1);
  assert.doesNotMatch(html, /could clarify 2 skills/);
});
