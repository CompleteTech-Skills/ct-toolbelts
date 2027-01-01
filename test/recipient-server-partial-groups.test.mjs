import assert from "node:assert/strict";
import test from "node:test";
import { readBelt } from "../packages/core/src/belt-reader.ts";
import {
  checkAvailability,
  chooseItems,
} from "../packages/core/src/unavailable-items.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const fingerprint = (digit) => `sha256:${digit.repeat(64)}`;

function flatten(items) {
  return items.flatMap((item) =>
    item.kind === "skill"
      ? [{ kind: "skill", name: item.name }]
      : item.tools.map((tool) => ({
          kind: "tool",
          server: item.server,
          name: tool.name,
        })),
  );
}

test("partial server groups preserve imported row order through equal-count recovery", () => {
  const source = {
    format_version: 1,
    name: "partial-server-import",
    version: "1.0.0",
    items: [
      {
        kind: "skill",
        name: "leading-skill",
        repo: "github.com/example/leading-skills",
        path: "skills/leading",
        commit: COMMIT,
      },
      {
        kind: "tool",
        server: "grouped-local",
        tools: [
          { name: "read_first", fingerprint: fingerprint("1") },
          { name: "read_second", fingerprint: fingerprint("2") },
        ],
      },
      {
        kind: "tool",
        server: "addressed-remote",
        package: "npm:@example/remote@1.0.0",
        tools: [{ name: "search", fingerprint: fingerprint("4") }],
      },
      {
        kind: "skill",
        name: "review-skill",
        repo: "github.com/example/review-skills",
        path: "skills/review",
        commit: COMMIT,
      },
      {
        kind: "tool",
        server: "single-local",
        tools: [{ name: "inspect", fingerprint: fingerprint("3") }],
      },
      {
        kind: "skill",
        name: "available-skill",
        repo: "github.com/example/available-skills",
        path: "skills/available",
        commit: COMMIT,
      },
    ],
  };
  const parsed = readBelt(JSON.stringify(source), "local");
  assert.equal(parsed.ok, true, JSON.stringify(parsed.problems));
  const items = parsed.belt.items;
  assert.equal(items[1].kind, "tool");
  assert.deepEqual(
    items[1].tools.map(({ name }) => name),
    ["read_first", "read_second"],
  );

  const initialFacts = {
    repoAccess: (repo) =>
      repo === "github.com/example/leading-skills" ||
      repo === "github.com/example/available-skills"
        ? "readable"
        : "no-access",
    serverPresent: () => false,
  };
  const initialReview = checkAvailability(items, initialFacts);
  const earlierReview = structuredClone(initialReview);
  assert.deepEqual(
    initialReview.unavailable.map(({ reason, tools }) => [reason, tools]),
    [
      ["server-without-address", ["read_first", "read_second"]],
      ["repo-no-access", []],
      ["server-without-address", ["inspect"]],
    ],
  );
  assert.deepEqual(
    chooseItems(initialReview, "load-rest").items.flatMap((item) =>
      flatten([item]),
    ),
    [
      { kind: "skill", name: "leading-skill" },
      { kind: "tool", server: "addressed-remote", name: "search" },
      { kind: "skill", name: "available-skill" },
    ],
  );

  const changedFacts = {
    repoAccess: (repo) =>
      repo === "github.com/example/leading-skills" ? "readable" : "no-access",
    serverPresent: (server) => server === "single-local",
  };
  const changedReview = checkAvailability(items, changedFacts);
  assert.equal(
    flatten(items).length - flatten(initialReview.available).length,
    flatten(items).length - flatten(changedReview.available).length,
    "the count of omitted flattened rows stays constant",
  );
  assert.deepEqual(flatten(changedReview.available), [
    { kind: "skill", name: "leading-skill" },
    { kind: "tool", server: "addressed-remote", name: "search" },
    { kind: "tool", server: "single-local", name: "inspect" },
  ]);
  assert.deepEqual(
    changedReview.unavailable.flatMap(({ item, reason }) =>
      flatten([item]).map((row) => [row, reason]),
    ),
    [
      [
        { kind: "tool", server: "grouped-local", name: "read_first" },
        "server-without-address",
      ],
      [
        { kind: "tool", server: "grouped-local", name: "read_second" },
        "server-without-address",
      ],
      [{ kind: "skill", name: "review-skill" }, "repo-no-access"],
      [{ kind: "skill", name: "available-skill" }, "repo-no-access"],
    ],
  );

  assert.deepEqual(chooseItems(initialReview, "cancel"), {
    status: "cancelled",
    items: [],
  });
  assert.deepEqual(initialReview, earlierReview);
});
