import assert from "node:assert/strict";
import test from "node:test";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";

const skill = (name, repo, path) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: `commit-${name}`,
});

const server = (name, tools, address = {}) => ({
  kind: "tool",
  server: name,
  tools: tools.map((tool) => ({
    name: tool,
    fingerprint: `sha256:${name}-${tool}`,
  })),
  ...address,
});

const identity = (item) =>
  item.kind === "skill"
    ? ["skill", item.repo, item.path]
    : ["tool", item.server];

const facts = Object.freeze({
  repoAccess(repo) {
    if (repo === "github.com/example/shared") return "readable";
    if (repo === "github.com/example/unknown") return "unknown";
    return "no-access";
  },
  serverPresent(name) {
    return name === "local-present";
  },
});

test("reviewing every selected subset preserves recipient availability and choices", () => {
  const items = Object.freeze([
    skill("alpha", "github.com/example/shared", "skills/alpha"),
    skill("beta", "github.com/example/shared", "skills/beta"),
    skill("mystery", "github.com/example/unknown", "skills/mystery"),
    server("local-present", ["inspect"]),
    server("local-absent", ["search", "read", "write"]),
    server("remote-tools", ["lookup"], { package: "npm:remote-tools@1.2.3" }),
  ]);
  const snapshot = JSON.stringify(items);
  const full = checkAvailability(items, facts);
  const expectedChoices = (availableCount, unavailableCount) =>
    unavailableCount === 0
      ? ["load-all", "cancel"]
      : availableCount > 0
        ? ["load-rest", "cancel"]
        : ["cancel"];

  for (let mask = 0; mask < 1 << items.length; mask += 1) {
    const subset = items.filter((_, index) => (mask & (1 << index)) !== 0);
    const reviewed = checkAvailability(subset, facts);
    const filteredAvailable = full.available.filter((item) =>
      subset.includes(item),
    );
    const filteredUnavailable = full.unavailable.filter((entry) =>
      subset.includes(entry.item),
    );

    assert.deepEqual(
      reviewed.available.map(identity),
      filteredAvailable.map(identity),
      `available identity order differs for subset mask ${mask}`,
    );
    assert.deepEqual(
      reviewed.unavailable.map(({ item, label, tools, reason }) => ({
        identity: identity(item),
        label,
        tools,
        reason,
      })),
      filteredUnavailable.map(({ item, label, tools, reason }) => ({
        identity: identity(item),
        label,
        tools,
        reason,
      })),
      `unavailable details differ for subset mask ${mask}`,
    );

    const choices = expectedChoices(
      filteredAvailable.length,
      filteredUnavailable.length,
    );
    assert.deepEqual(
      reviewed.choices,
      choices,
      `choices differ for subset mask ${mask}`,
    );
    for (const choice of choices) {
      const selected = chooseItems(reviewed, choice);
      if (choice === "cancel") {
        assert.deepEqual(selected, { status: "cancelled", items: [] });
      } else {
        assert.deepEqual(selected, {
          status: "continue",
          items: filteredAvailable,
        });
      }
    }

    const repeated = checkAvailability(subset, facts);
    assert.deepEqual(
      repeated,
      reviewed,
      `repeated review differs for subset mask ${mask}`,
    );
  }

  assert.deepEqual(
    full.unavailable.map(({ reason }) => reason),
    ["repo-not-checked", "server-without-address"],
  );
  assert.deepEqual(full.unavailable[1].tools, ["search", "read", "write"]);
  assert.deepEqual(JSON.stringify(items), snapshot);
});
