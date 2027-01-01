import test from "node:test";
import assert from "node:assert/strict";
import { checkAvailability } from "../packages/core/src/unavailable-items.ts";
import { recipientReasonIntersections } from "../packages/picker/src/recipient-reason-intersections.ts";

const COMMIT = "0123456789abcdef0123456789abcdef01234567";
const FP = `sha256:${"1".repeat(64)}`;
const skill = (name, repo, path) => ({
  kind: "skill",
  name,
  repo,
  path,
  commit: COMMIT,
});
const server = (name, tools) => ({
  kind: "tool",
  server: name,
  tools: tools.map((tool) => ({ name: tool, fingerprint: FP })),
});

function makeAvailability(
  items,
  inaccessible = new Set(),
  missing = new Set(),
) {
  return checkAvailability(items, {
    repoAccess: (repo) => (inaccessible.has(repo) ? "no-access" : "readable"),
    serverPresent: (name) => !missing.has(name),
  });
}

function rowNames(availability, reason) {
  return availability.unavailable
    .filter((entry) => entry.reason !== reason)
    .map((entry) =>
      entry.item.kind === "skill"
        ? { kind: "skill", name: entry.item.name }
        : {
            kind: "server",
            name: entry.item.server,
            tools: entry.tools,
          },
    );
}

test("one recorded reason has an empty remainder and keeps offered choices", () => {
  const availability = makeAvailability(
    [skill("private-guide", "github.com/acme/private", "guide")],
    new Set(["github.com/acme/private"]),
  );
  const choicesBefore = [...availability.choices];
  const result = recipientReasonIntersections(availability);

  assert.equal(result.label, "Breakdown of current evidence");
  assert.deepEqual(result.groups, [
    {
      reason: "repo-no-access",
      label: "Repository access unavailable",
      remainder: [],
      counts: { skills: 0, servers: 0, tools: 0 },
    },
  ]);
  assert.deepEqual(availability.choices, choicesBefore);
});

test("each reason reports every other current row with exact names and kind counts", () => {
  const availability = makeAvailability(
    [
      skill("same", "github.com/acme/private", "one/same"),
      skill("same", "github.com/acme/private", "two/same"),
      server("local-alpha", ["read", "write"]),
      server("local-beta", ["inspect"]),
    ],
    new Set(["github.com/acme/private"]),
    new Set(["local-alpha", "local-beta"]),
  );
  const result = recipientReasonIntersections(availability);

  assert.deepEqual(
    result.groups.map(({ reason }) => reason),
    ["repo-no-access", "server-without-address"],
  );
  const repoGroup = result.groups[0];
  assert.deepEqual(repoGroup.remainder, [
    {
      reason: "server-without-address",
      label: "Local server not present and has no address",
      skills: [],
      servers: [
        { name: "local-alpha", tools: ["read", "write"] },
        { name: "local-beta", tools: ["inspect"] },
      ],
      counts: { skills: 0, servers: 2, tools: 3 },
    },
  ]);
  assert.deepEqual(repoGroup.counts, { skills: 0, servers: 2, tools: 3 });
  assert.deepEqual(result.groups[1].remainder, [
    {
      reason: "repo-no-access",
      label: "Repository access unavailable",
      skills: ["same", "same"],
      servers: [],
      counts: { skills: 2, servers: 0, tools: 0 },
    },
  ]);
  assert.deepEqual(result.groups[1].counts, {
    skills: 2,
    servers: 0,
    tools: 0,
  });

  for (const group of result.groups) {
    const expected = rowNames(availability, group.reason);
    const actual = group.remainder.flatMap((remainder) => [
      ...remainder.skills.map((name) => ({ kind: "skill", name })),
      ...remainder.servers.map(({ name, tools }) => ({
        kind: "server",
        name,
        tools,
      })),
    ]);
    assert.deepEqual(actual, expected);
  }
});

test("a recheck that clears a whole reason group reports only current evidence", () => {
  const items = [
    skill("private-guide", "github.com/acme/private", "guide"),
    server("local-toolbox", ["read", "write"]),
  ];
  const first = makeAvailability(
    items,
    new Set(["github.com/acme/private"]),
    new Set(["local-toolbox"]),
  );
  assert.equal(recipientReasonIntersections(first).groups.length, 2);

  const refreshed = makeAvailability(
    items,
    new Set(),
    new Set(["local-toolbox"]),
  );
  const result = recipientReasonIntersections(refreshed);
  assert.deepEqual(
    result.groups.map(({ reason }) => reason),
    ["server-without-address"],
  );
  assert.deepEqual(result.groups[0].remainder, []);
  assert.deepEqual(result.groups[0].counts, {
    skills: 0,
    servers: 0,
    tools: 0,
  });
  assert.deepEqual(rowNames(refreshed, "server-without-address"), []);
});
