import test from "node:test";
import assert from "node:assert/strict";
import { contextUsage } from "../packages/core/src/estimated-usage.ts";
import { usagePartRoundingAttribution } from "../packages/core/src/usage-part-rounding-attribution.ts";
import { reconcileUsageRemeasurement } from "../packages/core/src/usage-remeasurement-reconciliation.ts";

// Every reported token count in this file is synthetic fixture data for
// bookkeeping checks only, never a real tokenizer measurement.
const estimatedTokens = (text) => Math.ceil([...text].length / 4);

const reportItem = (kind, name, tokens, serverId) => ({
  kind,
  ...(serverId === undefined ? {} : { serverId }),
  name,
  tokens,
  loaded: true,
  resident: false,
});

function allOrders(parts) {
  if (parts.length === 0) return [[]];
  return parts.flatMap((part, index) =>
    allOrders(parts.filter((_, other) => other !== index)).map((tail) => [
      part,
      ...tail,
    ]),
  );
}

function itemTokensFromUsage(usage, kind, name, serverId) {
  const found = usage.items.find(
    (item) =>
      item.kind === kind && item.name === name && item.serverId === serverId,
  );
  assert.ok(found, `expected ${kind} ${serverId ?? ""}/${name} in usage`);
  return found.tokens;
}

function sizeChangeByKey(result) {
  return new Map(
    result.sizeChanges.map((entry) => [
      entry.identity.kind === "tool"
        ? `tool:${entry.identity.serverId}:${entry.identity.name}`
        : `skill:${entry.identity.name}`,
      entry,
    ]),
  );
}

function replayItemOrders({
  kind,
  name,
  serverId,
  summaryPart,
  summary,
  eventName,
  parts,
  repeatPartName,
}) {
  const attribution = usagePartRoundingAttribution({ summary, parts });
  const boundsByName = new Map(
    attribution.parts.map((entry) => [entry.name, entry]),
  );
  const observedByName = new Map(parts.map(({ name: part }) => [part, []]));
  const histories = [];

  for (const order of allOrders(parts)) {
    const events = [
      {
        kind,
        ...(serverId === undefined ? {} : { serverId }),
        name,
        event: "loaded",
        part: summaryPart,
        text: summary,
      },
    ];

    let previous = itemTokensFromUsage(
      contextUsage({ events }),
      kind,
      name,
      serverId,
    );
    assert.equal(previous, attribution.summaryEstimatedTokens);

    const increments = new Map();
    for (const part of order) {
      events.push({
        kind,
        ...(serverId === undefined ? {} : { serverId }),
        name,
        event: eventName,
        part: part.name,
        text: part.text,
      });

      const current = itemTokensFromUsage(
        contextUsage({ events }),
        kind,
        name,
        serverId,
      );
      const delta = current - previous;
      const bounds = boundsByName.get(part.name);
      assert.ok(
        delta >= bounds.minimumMarginalEstimatedTokens &&
          delta <= bounds.maximumMarginalEstimatedTokens,
        `${part.name} increment ${delta} outside [${bounds.minimumMarginalEstimatedTokens}, ${bounds.maximumMarginalEstimatedTokens}]`,
      );
      increments.set(part.name, delta);
      observedByName.get(part.name).push(delta);
      previous = current;

      if (part.name === repeatPartName) {
        events.push({
          kind,
          ...(serverId === undefined ? {} : { serverId }),
          name,
          event: eventName,
          part: part.name,
          text: part.text,
        });
        const afterRepeat = contextUsage({ events, trace: true });
        const repeatedTokens = itemTokensFromUsage(
          afterRepeat,
          kind,
          name,
          serverId,
        );
        const lastTrace = afterRepeat.eventTrace.at(-1);
        assert.equal(repeatedTokens - previous, 0);
        assert.equal(lastTrace.contentEffect, "repeated");
        assert.equal(lastTrace.tokenDelta, 0);
        previous = repeatedTokens;
      }
    }

    histories.push({ events, order, increments, finalTokens: previous });
  }

  for (const bound of attribution.parts) {
    const seen = observedByName.get(bound.name);
    assert.equal(bound.minimumMarginalEstimatedTokens, Math.min(...seen));
    assert.equal(bound.maximumMarginalEstimatedTokens, Math.max(...seen));
  }

  return { attribution, observedByName, histories };
}

test("skill summary and instructions keep identical final estimates and residuals across all orders", () => {
  const summary = "ab";
  const parts = [
    { name: "overview.md", text: "1" },
    { name: "steps.md", text: "22" },
    { name: "checks.md", text: "333" },
  ];
  const expectedFinal = estimatedTokens(
    summary + parts.map(({ text }) => text).join(""),
  );

  const replay = replayItemOrders({
    kind: "skill",
    name: "release-guide",
    summaryPart: "summary",
    summary,
    eventName: "instructions-read",
    parts,
  });

  // Confirm that at least one part actually saw different incremental costs.
  assert.ok(
    replay.attribution.parts.some(
      (part) =>
        part.minimumMarginalEstimatedTokens <
        part.maximumMarginalEstimatedTokens,
    ),
  );

  const previous = [reportItem("skill", "release-guide", 3)];
  const current = [reportItem("skill", "release-guide", 6)];

  let baseline;
  for (const history of replay.histories) {
    assert.equal(history.finalTokens, expectedFinal);
    const reconciled = reconcileUsageRemeasurement({
      events: history.events,
      previous,
      current,
    });
    assert.equal(reconciled.status, "available");
    assert.equal(reconciled.totalSizeChange, 3);
    assert.deepEqual(reconciled.newlyReported, []);
    assert.deepEqual(reconciled.noLongerReported, []);
    assert.deepEqual(reconciled.sizeChanges, [
      {
        identity: { kind: "skill", name: "release-guide" },
        previousTokens: 3,
        currentTokens: 6,
        changeTokens: 3,
        estimatedTokens: expectedFinal,
        previousDifferenceTokens: 3 - expectedFinal,
        currentDifferenceTokens: 6 - expectedFinal,
      },
    ]);
    if (baseline === undefined) baseline = reconciled;
    else assert.deepEqual(reconciled, baseline);
  }
});

test("same-named tools on different servers stay separate across interleaved part orders", () => {
  const serverASummary = "s";
  const serverAParts = [
    { name: "schema", text: "aa" },
    { name: "notes", text: "bbb" },
  ];
  const serverBSummary = "tt";
  const serverBParts = [
    { name: "schema", text: "c" },
    { name: "notes", text: "dddd" },
  ];

  const attributionA = usagePartRoundingAttribution({
    summary: serverASummary,
    parts: serverAParts,
  });
  const attributionB = usagePartRoundingAttribution({
    summary: serverBSummary,
    parts: serverBParts,
  });
  const boundsA = new Map(
    attributionA.parts.map((entry) => [entry.name, entry]),
  );
  const boundsB = new Map(
    attributionB.parts.map((entry) => [entry.name, entry]),
  );

  const expectedA = estimatedTokens(
    serverASummary + serverAParts.map(({ text }) => text).join(""),
  );
  const expectedB = estimatedTokens(
    serverBSummary + serverBParts.map(({ text }) => text).join(""),
  );

  const previous = [
    reportItem("tool", "search", 4, "server-a"),
    reportItem("tool", "search", 5, "server-b"),
  ];
  const current = [
    reportItem("tool", "search", 6, "server-a"),
    reportItem("tool", "search", 3, "server-b"),
  ];

  const stepSets = [
    [
      { serverId: "server-a", ...serverAParts[0] },
      { serverId: "server-b", ...serverBParts[0] },
      { serverId: "server-a", ...serverAParts[1] },
      { serverId: "server-b", ...serverBParts[1] },
    ],
    [
      { serverId: "server-b", ...serverBParts[1] },
      { serverId: "server-a", ...serverAParts[1] },
      { serverId: "server-b", ...serverBParts[0] },
      { serverId: "server-a", ...serverAParts[0] },
    ],
    [
      { serverId: "server-a", ...serverAParts[1] },
      { serverId: "server-a", ...serverAParts[0] },
      { serverId: "server-b", ...serverBParts[1] },
      { serverId: "server-b", ...serverBParts[0] },
    ],
  ];

  const observedA = new Map(serverAParts.map(({ name }) => [name, []]));
  const observedB = new Map(serverBParts.map(({ name }) => [name, []]));
  let baseline;

  for (const steps of stepSets) {
    const events = [
      {
        kind: "tool",
        serverId: "server-a",
        name: "search",
        event: "loaded",
        part: "summary",
        text: serverASummary,
      },
      {
        kind: "tool",
        serverId: "server-b",
        name: "search",
        event: "loaded",
        part: "summary",
        text: serverBSummary,
      },
    ];

    const previousByServer = new Map([
      ["server-a", attributionA.summaryEstimatedTokens],
      ["server-b", attributionB.summaryEstimatedTokens],
    ]);

    for (const step of steps) {
      events.push({
        kind: "tool",
        serverId: step.serverId,
        name: "search",
        event: "definition-shown",
        part: step.name,
        text: step.text,
      });

      const usage = contextUsage({ events });
      const currentTokens = itemTokensFromUsage(
        usage,
        "tool",
        "search",
        step.serverId,
      );
      const otherServer =
        step.serverId === "server-a" ? "server-b" : "server-a";
      const otherTokens = itemTokensFromUsage(
        usage,
        "tool",
        "search",
        otherServer,
      );
      assert.equal(otherTokens, previousByServer.get(otherServer));

      const delta = currentTokens - previousByServer.get(step.serverId);
      const bounds =
        step.serverId === "server-a"
          ? boundsA.get(step.name)
          : boundsB.get(step.name);
      assert.ok(
        delta >= bounds.minimumMarginalEstimatedTokens &&
          delta <= bounds.maximumMarginalEstimatedTokens,
      );
      (step.serverId === "server-a" ? observedA : observedB)
        .get(step.name)
        .push(delta);
      previousByServer.set(step.serverId, currentTokens);
    }

    const reconciled = reconcileUsageRemeasurement({
      events,
      previous,
      current,
    });
    assert.equal(reconciled.status, "available");
    assert.equal(reconciled.totalSizeChange, 0);
    const byKey = sizeChangeByKey(reconciled);
    assert.deepEqual(byKey.get("tool:server-a:search"), {
      identity: { kind: "tool", serverId: "server-a", name: "search" },
      previousTokens: 4,
      currentTokens: 6,
      changeTokens: 2,
      estimatedTokens: expectedA,
      previousDifferenceTokens: 4 - expectedA,
      currentDifferenceTokens: 6 - expectedA,
    });
    assert.deepEqual(byKey.get("tool:server-b:search"), {
      identity: { kind: "tool", serverId: "server-b", name: "search" },
      previousTokens: 5,
      currentTokens: 3,
      changeTokens: -2,
      estimatedTokens: expectedB,
      previousDifferenceTokens: 5 - expectedB,
      currentDifferenceTokens: 3 - expectedB,
    });

    if (baseline === undefined) baseline = reconciled;
    else assert.deepEqual(reconciled, baseline);
  }

  for (const bound of attributionA.parts) {
    assert.ok(observedA.get(bound.name).length === stepSets.length);
  }
  for (const bound of attributionB.parts) {
    assert.ok(observedB.get(bound.name).length === stepSets.length);
  }
});

test("supplementary characters and repeated parts yield identical final estimates and residuals", () => {
  const summary = "😀";
  const parts = [
    { name: "same-a", text: "🧭x" },
    { name: "same-b", text: "🧭x" },
    { name: "rocket", text: "🚀ab" },
  ];
  const combined = summary + parts.map(({ text }) => text).join("");
  // Confirm the fixture genuinely distinguishes Unicode code points from UTF-16 code units.
  assert.notEqual(combined.length, [...combined].length);

  const expectedFinal = estimatedTokens(combined);
  // Attribution deduplicates a repeated part identity while keeping equal text
  // under distinct identities separate.
  const deduplicatedAttribution = usagePartRoundingAttribution({
    summary,
    parts: [parts[0], parts[0], parts[1], parts[2]],
  });
  assert.deepEqual(
    deduplicatedAttribution.parts.map(({ name }) => name),
    ["same-a", "same-b", "rocket"],
  );

  const replay = replayItemOrders({
    kind: "skill",
    name: "unicode-guide",
    summaryPart: "summary",
    summary,
    eventName: "instructions-read",
    parts,
    repeatPartName: "same-a",
  });

  assert.deepEqual(replay.attribution, deduplicatedAttribution);
  assert.ok(
    replay.attribution.parts.some(
      (part) =>
        part.minimumMarginalEstimatedTokens <
        part.maximumMarginalEstimatedTokens,
    ),
  );

  const previous = [reportItem("skill", "unicode-guide", 4)];
  const current = [reportItem("skill", "unicode-guide", 2)];

  for (const history of replay.histories) {
    assert.equal(history.finalTokens, expectedFinal);
    const reconciled = reconcileUsageRemeasurement({
      events: history.events,
      previous,
      current,
    });
    assert.equal(reconciled.status, "available");
    assert.equal(reconciled.totalSizeChange, -2);
    assert.deepEqual(reconciled.sizeChanges, [
      {
        identity: { kind: "skill", name: "unicode-guide" },
        previousTokens: 4,
        currentTokens: 2,
        changeTokens: -2,
        estimatedTokens: expectedFinal,
        previousDifferenceTokens: 4 - expectedFinal,
        currentDifferenceTokens: 2 - expectedFinal,
      },
    ]);
  }
});

test("missing reports stay unknown across every completed part order", () => {
  const summary = "ab";
  const parts = [
    { name: "first", text: "😀" },
    { name: "second", text: "cd" },
    { name: "third", text: "efg" },
  ];
  const expectedFinal = estimatedTokens(
    summary + parts.map(({ text }) => text).join(""),
  );

  const replay = replayItemOrders({
    kind: "skill",
    name: "missing-report-skill",
    summaryPart: "summary",
    summary,
    eventName: "instructions-read",
    parts,
  });

  const snapshot = [reportItem("skill", "missing-report-skill", 5)];
  const missingCases = [
    { previous: null, current: snapshot },
    { previous: snapshot, current: null },
    { previous: undefined, current: snapshot },
    { previous: snapshot, current: undefined },
    { previous: null, current: undefined },
  ];

  for (const history of replay.histories) {
    assert.equal(history.finalTokens, expectedFinal);
    for (const missing of missingCases) {
      assert.deepEqual(
        reconcileUsageRemeasurement({
          events: history.events,
          ...missing,
        }),
        {
          status: "unknown",
          totalSizeChange: null,
          sizeChanges: [],
          newlyReported: [],
          noLongerReported: [],
        },
      );
    }
  }
});
