import test from "node:test";
import assert from "node:assert/strict";
import { estimatePairedAgentSpread } from "../packages/core/src/estimate-paired-agent-spread.ts";
import { estimateItemSize } from "../packages/core/src/item-size.ts";

// Synthetic fixture helper. Fixtures test calculations only.
const makeObservation = (agent, id, context, measuredTokens, extra = {}) => ({
  agent,
  id,
  context,
  measuredTokens,
  source: `synthetic:${agent}`,
  stage: "loaded",
  textKind: "tool-definition",
  ...extra,
});

function compareText(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

// Simple reference implementation for small synthetic cases.
function referencePairedAgentSpread(observations) {
  const groups = new Map();
  for (const obs of observations) {
    const key = JSON.stringify([obs.id, obs.stage, obs.textKind]);
    let group = groups.get(key);
    if (!group) {
      group = {
        id: obs.id,
        stage: obs.stage,
        textKind: obs.textKind,
        rows: [],
        contexts: new Set(),
      };
      groups.set(key, group);
    }
    group.contexts.add(obs.context);
    const estimatedTokens = estimateItemSize(obs.context);
    const missing =
      obs.measuredTokens === null || obs.measuredTokens === undefined;
    const measuredTokens = missing
      ? null
      : obs.measuredTokens === 0
        ? 0
        : obs.measuredTokens;
    const signedError = missing
      ? null
      : estimatedTokens - measuredTokens === 0
        ? 0
        : estimatedTokens - measuredTokens;
    group.rows.push({
      agent: obs.agent,
      status: missing ? "missing-measurement" : "measured",
      observationCount: 1,
      estimatedTokens,
      measuredTokens,
      signedError,
    });
  }

  return [...groups.values()]
    .sort(
      (a, b) =>
        compareText(a.id, b.id) ||
        compareText(a.stage, b.stage) ||
        compareText(a.textKind, b.textKind),
    )
    .map((group) => {
      const byAgent = new Map();
      for (const row of group.rows) {
        const list = byAgent.get(row.agent) ?? [];
        list.push(row);
        byAgent.set(row.agent, list);
      }
      const duplicates = [...byAgent.values()].some((list) => list.length > 1);
      const unmatchedText = group.contexts.size > 1;
      const shared = !duplicates && !unmatchedText;
      const agents = [...byAgent.entries()]
        .sort(([a], [b]) => compareText(a, b))
        .map(([agent, list]) =>
          list.length > 1
            ? {
                agent,
                status: "ambiguous-duplicate",
                observationCount: list.length,
                estimatedTokens: null,
                measuredTokens: null,
                signedError: null,
              }
            : list[0],
        );
      const counts = shared
        ? agents
            .filter((agent) => agent.status === "measured")
            .map((agent) => agent.measuredTokens)
        : [];
      const status = duplicates
        ? "ambiguous-duplicate"
        : unmatchedText
          ? "unmatched-text"
          : agents.some((agent) => agent.status === "missing-measurement")
            ? "missing-measurement"
            : "comparable";
      return {
        id: group.id,
        stage: group.stage,
        textKind: group.textKind,
        status,
        sharedEstimatedTokens: shared
          ? (group.rows[0]?.estimatedTokens ?? null)
          : null,
        agents,
        observedRange:
          counts.length < 2
            ? null
            : { min: Math.min(...counts), max: Math.max(...counts) },
      };
    });
}

test("matches simple reference across small synthetic cases and reordered input", () => {
  const cases = [
    { name: "empty", rows: [] },
    {
      name: "single measured agent has no range",
      rows: [makeObservation("agent-a", "solo", "abcd", 2)],
    },
    {
      name: "zero and positive measured counts",
      rows: [
        makeObservation("agent-b", "zero-tool", "abcd", 0),
        makeObservation("agent-a", "zero-tool", "abcd", 4),
      ],
    },
    {
      name: "differing text with identical estimates is unmatched",
      rows: [
        makeObservation("agent-a", "same-est", "abcd", 1),
        makeObservation("agent-b", "same-est", "wxyz", 2),
      ],
    },
    {
      name: "differing Unicode text with identical code-point estimates",
      rows: [
        makeObservation("agent-a", "uni-same-est", "a\u{1F600}bc", 1),
        makeObservation("agent-b", "uni-same-est", "a\u{10437}bc", 3),
      ],
    },
    {
      name: "missing null and undefined readings",
      rows: [
        makeObservation("agent-a", "miss", "a\u{10437}bcde", 0),
        makeObservation("agent-b", "miss", "a\u{10437}bcde", null),
        makeObservation("agent-c", "miss", "a\u{10437}bcde", undefined),
      ],
    },
    {
      name: "status precedence: duplicate beats unmatched and missing",
      rows: [
        makeObservation("agent-a", "prec", "abcd", null),
        makeObservation("agent-b", "prec", "wxyz", 2),
        makeObservation("agent-a", "prec", "abcd", 1),
      ],
    },
    {
      name: "status precedence: unmatched beats missing",
      rows: [
        makeObservation("agent-a", "unmatched-miss", "abcd", null),
        makeObservation("agent-b", "unmatched-miss", "efgh", 2),
      ],
    },
    {
      name: "separate stages and text kinds sorted deterministically",
      rows: [
        makeObservation("agent-b", "item-2", "alpha", 1, {
          stage: "used",
          textKind: "skill-summary",
        }),
        makeObservation("agent-a", "item-1", "beta", 2, {
          stage: "loaded",
          textKind: "tool-definition",
        }),
        makeObservation("agent-a", "item-2", "alpha", 3, {
          stage: "used",
          textKind: "skill-instructions",
        }),
      ],
    },
  ];

  for (const { name, rows } of cases) {
    const expected = referencePairedAgentSpread(rows);
    const actual = estimatePairedAgentSpread(rows);
    const reversed = estimatePairedAgentSpread([...rows].reverse());

    assert.deepEqual(actual, expected, name);
    assert.deepEqual(reversed, expected, `${name} (reversed)`);

    const serialized = JSON.stringify(actual);
    for (const row of rows) {
      assert.equal(
        serialized.includes(row.context),
        false,
        `${name} leaks context`,
      );
      assert.equal(
        serialized.includes('"context"'),
        false,
        `${name} leaks context key`,
      );
    }
  }
});

test("detects duplicate agents separated by many other observations", () => {
  const fillerCount = 2000;
  const context = "synthetic shared item";
  const rows = [makeObservation("agent-repeat", "separated-dup", context, 3)];
  for (let i = 0; i < fillerCount; i += 1) {
    rows.push(
      makeObservation(
        `agent-${String(i).padStart(4, "0")}`,
        "separated-dup",
        context,
        (i % 7) + 1,
      ),
    );
  }
  rows.push(makeObservation("agent-repeat", "separated-dup", context, null));
  for (let i = fillerCount; i < fillerCount * 2; i += 1) {
    rows.push(
      makeObservation(
        `agent-${String(i).padStart(4, "0")}`,
        "separated-dup",
        context,
        (i % 5) + 1,
      ),
    );
  }
  rows.push(makeObservation("agent-repeat", "separated-dup", context, 9));

  const result = estimatePairedAgentSpread(rows);
  assert.equal(result.length, 1);
  assert.equal(result[0].status, "ambiguous-duplicate");
  assert.equal(result[0].sharedEstimatedTokens, null);
  assert.equal(result[0].observedRange, null);
  assert.equal(result[0].agents.length, fillerCount * 2 + 1);

  const repeated = result[0].agents.find(
    (entry) => entry.agent === "agent-repeat",
  );
  assert.deepEqual(repeated, {
    agent: "agent-repeat",
    status: "ambiguous-duplicate",
    observationCount: 3,
    estimatedTokens: null,
    measuredTokens: null,
    signedError: null,
  });
  assert.equal(
    result[0].agents.some((entry) => "context" in entry),
    false,
  );
});

test("handles a large synthetic group without array spread or rescanning", () => {
  const agentCount = 150_000;
  const context = "a\u{10437}bcde"; // 6 Unicode code points -> estimate 2
  const rows = new Array(agentCount);
  for (let i = 0; i < agentCount; i += 1) {
    // Reverse agent order to exercise deterministic sorting.
    const index = agentCount - 1 - i;
    rows[i] = makeObservation(
      `agent-${String(index).padStart(6, "0")}`,
      "large-group",
      context,
      index % 17,
    );
  }

  const result = estimatePairedAgentSpread(rows);
  assert.equal(result.length, 1);
  const group = result[0];
  assert.equal(group.id, "large-group");
  assert.equal(group.stage, "loaded");
  assert.equal(group.textKind, "tool-definition");
  assert.equal(group.status, "comparable");
  assert.equal(group.sharedEstimatedTokens, 2);
  assert.deepEqual(group.observedRange, { min: 0, max: 16 });
  assert.equal(group.agents.length, agentCount);
  assert.deepEqual(group.agents[0], {
    agent: "agent-000000",
    status: "measured",
    observationCount: 1,
    estimatedTokens: 2,
    measuredTokens: 0,
    signedError: 2,
  });
  assert.deepEqual(group.agents[agentCount - 1], {
    agent: `agent-${String(agentCount - 1).padStart(6, "0")}`,
    status: "measured",
    observationCount: 1,
    estimatedTokens: 2,
    measuredTokens: (agentCount - 1) % 17,
    signedError: 2 - ((agentCount - 1) % 17),
  });
  assert.equal("context" in group, false);
  assert.equal("context" in group.agents[0], false);
});

test("rejects blank agent, stage, and textKind fields", () => {
  for (const field of ["agent", "stage", "textKind"]) {
    assert.throws(
      () =>
        estimatePairedAgentSpread([
          makeObservation("agent-a", "item", "abcd", 1, { [field]: " \t " }),
        ]),
      TypeError,
    );
  }
});
