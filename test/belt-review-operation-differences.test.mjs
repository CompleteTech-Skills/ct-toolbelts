import test from "node:test";
import assert from "node:assert/strict";
import { compareBeltReviewOperationDifferences } from "../packages/picker/src/belt-review-operation-differences.ts";

const skill = { kind: "skill", repo: "github.com/acme/belt", path: "one" };
const tool = (server, name) => ({ kind: "tool", server, name });
const decision = (outcome) => ({
  outcome,
  reason: `${outcome} supplied`,
  requiresHumanApproval: ["approval-required", "paused", "unverified"].includes(
    outcome,
  ),
});
const fact = (identity, version, outcome, provider, extras = {}) => ({
  identity,
  version,
  trust: `Trust for ${provider}`,
  flags: [`flag-${provider}`],
  provider,
  decision: decision(outcome),
  ...extras,
});
const belt = {
  format_version: 1,
  name: "review-belt",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "Writer",
      repo: skill.repo,
      path: skill.path,
      commit: "commit-a",
    },
    {
      kind: "tool",
      server: "server-a",
      package: "npm:a@1.0.0",
      tools: [
        { name: "shared", fingerprint: "fp-a" },
        { name: "quiet", fingerprint: "fp-quiet" },
      ],
    },
    {
      kind: "tool",
      server: "server-b",
      url: "https://b.example",
      tools: [{ name: "shared", fingerprint: "fp-b" }],
    },
  ],
};
const downloadFacts = [
  fact(skill, "commit-a", "approval-required", "Alpha"),
  fact(tool("server-a", "shared"), "fp-a", "allowed", "Alpha"),
  fact(tool("server-a", "quiet"), "fp-quiet", "allowed", "Alpha"),
  fact(tool("server-b", "shared"), "fp-b", "approval-required", "Beta"),
];
const loadFacts = [
  fact(tool("server-b", "shared"), "fp-b", "allowed", "Beta"),
  fact(tool("server-a", "shared"), "fp-a", "approval-required", "Alpha"),
  fact(tool("server-a", "quiet"), "fp-quiet", "allowed", "Alpha"),
  fact(skill, "commit-a", "allowed", "Alpha"),
];

test("shows items needing attention for download, load, or both", () => {
  const result = compareBeltReviewOperationDifferences(
    belt,
    "req",
    downloadFacts,
    loadFacts,
  );
  assert.equal(result.readOnly, true);
  assert.deepEqual(
    result.downloadOnly.map((item) => [item.name, item.provider]),
    [
      ["Writer", "Alpha"],
      ["shared", "Beta"],
    ],
  );
  assert.deepEqual(
    result.loadOnly.map((item) => [item.name, item.provider]),
    [["shared", "Alpha"]],
  );
  assert.deepEqual(result.both, []);
  assert.equal(
    result.downloadOnly.some((item) => item.name === "quiet"),
    false,
  );
  assert.equal(result.downloadOnly[0].version, "commit-a");
  assert.equal(result.downloadOnly[0].trust, "Trust for Alpha");
  assert.deepEqual(result.downloadOnly[0].flags, ["flag-Alpha"]);
  assert.equal(result.downloadOnly[1].origin.server, "server-b");
});

test("shows a previously covered operation in the other operation's attention group", () => {
  const result = compareBeltReviewOperationDifferences(
    belt,
    "req",
    downloadFacts,
    loadFacts,
  );
  assert.equal(
    result.downloadOnly.some((item) => item.origin?.server === "server-a"),
    false,
  );
  assert.equal(
    result.loadOnly.some((item) => item.origin?.server === "server-a"),
    true,
  );
});

test("keeps attention in both groups when both operations require review", () => {
  const result = compareBeltReviewOperationDifferences(
    belt,
    "req",
    downloadFacts,
    loadFacts.map((entry) =>
      entry.identity.kind === "skill"
        ? entry
        : entry.identity.server === "server-b"
          ? { ...entry, decision: decision("approval-required") }
          : entry,
    ),
  );
  assert.equal(result.both.length, 1);
  assert.equal(result.both[0].download.provider, "Beta");
  assert.equal(result.both[0].load.provider, "Beta");
});

test("is independent of operation fact order", () => {
  const forward = compareBeltReviewOperationDifferences(
    belt,
    "req",
    downloadFacts,
    loadFacts,
  );
  const reversed = compareBeltReviewOperationDifferences(
    belt,
    "req",
    [...downloadFacts].reverse(),
    [...loadFacts].reverse(),
  );
  assert.deepEqual(reversed, forward);
});

test("preserves fail-closed validation when either operation facts are incomplete", () => {
  const result = compareBeltReviewOperationDifferences(
    belt,
    "req",
    downloadFacts.slice(1),
    loadFacts,
  );
  assert.equal(result.downloadOnly.length + result.both.length, 4);
  assert.equal(result.loadOnly.length, 0);
  assert.ok(
    result.downloadOnly.every((item) => item.decision.outcome === "unverified"),
  );
  assert.ok(
    result.both.every(
      ({ download }) => download.decision.outcome === "unverified",
    ),
  );
  assert.match(result.downloadOnly[0].decision.reason, /unresolved item facts/);
});
