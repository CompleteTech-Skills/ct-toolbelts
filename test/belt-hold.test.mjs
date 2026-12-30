import assert from "node:assert/strict";
import test from "node:test";
import { decideHold, releaseHold } from "../packages/core/src/belt-hold.ts";

const now = new Date("2026-12-30T12:00:00.000Z");
const belt = {
  format_version: 1,
  name: "sample-belt",
  version: "1.0.0",
  items: [
    {
      kind: "skill",
      name: "sample",
      repo: "org/repo",
      path: "skills/sample",
      commit: "abc123",
    },
  ],
};
const finding = (overrides = {}) => ({
  kind: "finding",
  repo: "org/repo",
  path: "skills/sample",
  commit: "abc123",
  scanner: "scanner-a",
  severity: "high",
  key: "finding-a",
  observedAt: "2026-12-30T11:00:00.000Z",
  ...overrides,
});
const input = (overrides = {}) => ({
  belt,
  evidence: [finding()],
  knownFindingKeys: [],
  holds: [],
  maxHoldsPerDay: 10,
  now,
  ...overrides,
});

test("report words alone and known findings do not hold a belt", () => {
  assert.equal(
    decideHold(input({ evidence: [{ report: "hold this belt" }] })).status,
    "ask-maintainer",
  );
  assert.equal(
    decideHold(input({ knownFindingKeys: ["finding-a"] })).status,
    "ask-maintainer",
  );
  assert.equal(
    decideHold(input({ knownFindingKeys: null })).status,
    "ask-maintainer",
  );
});

test("only exact belt commits and valid evidence are considered", () => {
  for (const evidence of [
    finding({ commit: "different" }),
    finding({ path: "elsewhere" }),
    finding({ severity: "medium" }),
    finding({ observedAt: "invalid" }),
    finding({ observedAt: "2026-12-30T12:00:01.000Z" }),
    {
      kind: "repo-gone",
      repo: "other/repo",
      observedAt: "2026-12-30T11:00:00.000Z",
    },
    {
      kind: "repo-gone",
      repo: "org/repo",
      observedAt: "2026-12-30T11:00:00.000Z",
      report: "text",
    },
  ])
    assert.equal(
      decideHold(input({ evidence: [evidence] })).status,
      "ask-maintainer",
    );
});

test("only real ISO timestamps with an explicit timezone count as evidence", () => {
  for (const observedAt of [
    "2026-02-31T00:00:00Z",
    "2026-12-30T11:00:00",
    "1",
  ]) {
    assert.deepEqual(
      decideHold(
        input({ evidence: [finding({ observedAt })], maxHoldsPerDay: 0 }),
      ),
      {
        status: "ask-maintainer",
        reason: "No checked evidence supports a hold.",
      },
    );
  }
  assert.deepEqual(decideHold(input({ maxHoldsPerDay: 0 })), {
    status: "ask-maintainer",
    reason: "daily-hold-limit",
  });
  assert.deepEqual(
    decideHold(
      input({
        maxHoldsPerDay: 1,
        holds: [
          {
            belt: "another-belt",
            version: "1.0.0",
            at: now.toISOString(),
          },
        ],
      }),
    ),
    { status: "ask-maintainer", reason: "daily-hold-limit" },
  );
});

test("a gone repository is checked but report action refusal asks the maintainer", () => {
  const result = decideHold(
    input({
      evidence: [
        {
          kind: "repo-gone",
          repo: "org/repo",
          observedAt: "2026-12-30T11:00:00.000Z",
        },
      ],
    }),
  );
  assert.deepEqual(result, { status: "ask-maintainer", reason: "no-evidence" });
});

test("the hold daily limit refusal asks the maintainer", () => {
  const result = decideHold(input({ maxHoldsPerDay: 0 }));
  assert.deepEqual(result, {
    status: "ask-maintainer",
    reason: "daily-hold-limit",
  });
});

test("release records the maintainer and time without deleting the hold", async () => {
  const held = {
    belt: belt.name,
    version: belt.version,
    state: "on-hold",
    reason: "Checked evidence: repository unavailable: org/repo.",
    at: "2026-12-30T11:00:00.000Z",
    evidence: [
      {
        kind: "repo-gone",
        repo: "org/repo",
        observedAt: "2026-12-30T11:00:00.000Z",
      },
    ],
    released: null,
  };
  const holds = [held];
  const result = await releaseHold({
    belt: belt.name,
    version: belt.version,
    login: "maintainer",
    isMaintainer: async () => true,
    holds,
    now,
  });
  assert.equal(result.status, "released");
  assert.deepEqual(result.holds[0].released, {
    by: "maintainer",
    at: now.toISOString(),
  });
  assert.equal(holds[0].released, null);
});

test("non-maintainers and maintainer lookup errors are refused", async () => {
  for (const isMaintainer of [
    async () => false,
    async () => {
      throw new Error("offline");
    },
  ]) {
    assert.deepEqual(
      await releaseHold({
        belt: belt.name,
        version: belt.version,
        login: "someone",
        isMaintainer,
        holds: [],
        now,
      }),
      { status: "refused" },
    );
  }
});
